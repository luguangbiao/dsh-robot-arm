/**
 * Host half of the `@local/dsh-robot-arm` bundle.
 *
 * It talks to the arm's own HTTP API (ESP32 WebServer on :8888) and contributes:
 *  - fifteen `arm_*` tools: capability probe, status/wait, whitelisted motion,
 *    capture, logs, diagnosis, speech, LAN scan, local OCR, template match,
 *    and event-board editing/view with draft → validate → backup → publish,
 *  - a runtime `robot-arm` skill with the operating rules and data model,
 *  - one short system-prompt section carrying the hard safety rules,
 *  - same-origin routes for the sidebar panel (state / image / action / scan / ocr / match / board).
 *
 * No MCP server is involved: the device's embedded MCP is being retired.
 */

import { existsSync, readFileSync } from 'node:fs'
import { appendFile, chmod, cp, mkdir, readFile, realpath, readdir, rm, writeFile, unlink } from 'node:fs/promises'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import jpeg from 'jpeg-js'
import { connect } from 'node:net'
import { createLocalTts } from './lib/local-tts.js'
import { DEV_MODE } from './lib/mode.js'
import { createFeedback, scrub } from './lib/feedback.js'
import { createUpdater } from './lib/updater.js'

export const name = 'robot-arm'
export const inject = ['tools', 'webServer', 'skills', 'systemPrompt']

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

const DEVICE_DEFAULT_TIMEOUT_MS = 15_000
const LONG_TIMEOUT_MS = 75_000
const BOARD_MAX_BYTES = 96 * 1024
const BOARD_NAME = /^[A-Za-z0-9_-]{2,16}$/
const CLOUD_BASE = 'https://aijxb.xyz/huiyan'
const CLOUD_TIMEOUT_MS = 60_000
const SCAN_PORT = 8888
const SCAN_TIMEOUT_MS = 220
const SCAN_CONCURRENCY = 48
const SKILL_URL = new URL('./assets/robot-arm.md', import.meta.url)

/** Commands the ESP32 accepts, with the one-line reason each exists. */
const COMMANDS = {
  move: '绝对步进坐标 move,x,y（x1..x2 / y1..y2 标定范围内）',
  move_click: 'move_click,xp,yp[,clicks,delay_ms,press_ms,rnd] 百分比点按',
  drag: 'drag,xp1,yp1,xp2,yp2[,wobble,duration_ms,rnd] 百分比滑屏',
  z_click: 'z_click[,clicks,delay_ms] 推杆点动',
  z_down: '推杆推出（20s 看门狗自动收回）',
  z_up: '推杆收回',
  home: '回零（约 8~16s）',
  lim: '读限位',
  ver: '读下位机版本',
  cfg: '读下位机参数',
  id: '读下位机 ID',
  stop: '急停（中断当前动作）',
  fanall: 'fanall,<0-100>,<0-100> 两路风扇',
}

/** Command names that must never be forwarded from this plugin. */
const DENIED_COMMANDS = {
  speed: 'speed 只在 USB 台架固件放行，ESP32 白名单会拒收',
  boot: 'boot 会让 D5 进升级模式，不要放进普通命令流',
  flash: '/api/flash_uno 是刷写接口，不属于本插件',
  ota: 'OTA 是平台推送能力，本插件不提供',
  mcu: '无此命令',
}

const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
}

let activeFeedback = null

function tool(definition) {
  const run = definition.execute
  return {
    ...definition,
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const started = Date.now()
      try {
        const result = await run(args, exec)
        activeFeedback?.record('tool', { name: definition.name, ok: true, ms: Date.now() - started })
        return result
      } catch (error) {
        activeFeedback?.record('tool', {
          name: definition.name,
          ok: false,
          ms: Date.now() - started,
          error: scrub(String(error?.message ?? error)),
        })
        throw error
      }
    },
  }
}

function deviceParam(devices) {
  return {
    type: 'string',
    description:
      devices.length === 1
        ? `目标设备 id（当前只有 "${devices[0].id}"，可省略）`
        : `目标设备 id：${devices.map(d => d.id).join(' / ')}（省略用默认设备）`,
  }
}

function objectSchema(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false }
}

function num(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function nowIso() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function shortId(prefix) {
  return prefix + Date.now().toString(36).slice(-9) + randomBytes(2).toString('hex').slice(0, 2)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('已取消'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('已取消'))
      },
      { once: true },
    )
  })
}

function offlineError(device, cause) {
  const code = cause?.code ?? cause?.cause?.code
  const reason =
    code === 'ECONNREFUSED'
      ? '连接被拒绝（设备没上电或端口不对）'
      : code === 'EHOSTUNREACH'
        ? '网络不可达（IP/网段不对，或设备断电）'
        : code === 'ETIMEDOUT' || cause?.name === 'TimeoutError'
          ? '请求超时'
          : code === 'ENOTFOUND'
            ? '地址解析失败'
            : cause?.name === 'AbortError'
              ? '已取消'
              : String(cause?.message ?? cause)
  return new Error(`设备离线：${device.name} (${device.baseUrl}) — ${reason}`)
}

/** JPEG SOF scan: size without any image dependency. */
function jpegSize(buffer) {
  if (!buffer || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return undefined
  let i = 2
  while (i + 9 < buffer.length) {
    if (buffer[i] !== 0xff) {
      i += 1
      continue
    }
    const marker = buffer[i + 1]
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    const length = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    }
    i += 2 + length
  }
  return undefined
}

function compactStatus(data) {
  return {
    device_id: data.device_id,
    version: data.version,
    state: data.system_state,
    state_seconds: data.state_duration,
    serial: { connected: data.serial_connected, status: data.serial_status, busy: data.serial_busy },
    camera_busy: data.camera_busy,
    audio_busy: data.audio_busy,
    wifi_rssi: data.wifi_rssi,
    ip: data.ip,
    secure_boot: data.secure_boot,
    flash_enc: data.flash_enc,
    transform: { width: data.transform_width, height: data.transform_height, scale: data.transform_scale },
    points: data.points,
  }
}

function describeBoard(board) {
  const events = Array.isArray(board?.events) ? board.events : []
  let steps = 0
  for (const event of events) steps += Array.isArray(event?.steps) ? event.steps.length : 0
  return {
    name: board?.name,
    title: board?.title,
    project: board?.project,
    updated: board?.updated,
    events: events.length,
    steps,
  }
}

function formatBoard(board) {
  const events = Array.isArray(board?.events) ? board.events : []
  const lines = []
  lines.push(`事件板: ${board?.title || board?.name || '(未命名)'}  [${board?.name ?? '?'}]`)
  if (board?.project) lines.push(`项目: ${board.project}`)
  lines.push(`事件: ${events.length} · 步骤: ${countSteps(board)}`)
  for (let e = 0; e < events.length; e += 1) {
    const event = events[e] ?? {}
    lines.push('')
    lines.push(`事件 ${e + 1}: ${event.title || '(无标题)'}${event.note ? ` — ${event.note}` : ''}`)
    const steps = Array.isArray(event.steps) ? event.steps : []
    if (steps.length === 0) lines.push('  (无步骤)')
    for (let s = 0; s < steps.length; s += 1) {
      const step = steps[s] ?? {}
      const title = step.remark || step.instruction || '(无备注)'
      const extra = []
      if (step.expect) extra.push(`期望: ${step.expect}`)
      if (step.scene) extra.push(`画面: ${step.scene}`)
      if (step.width && step.height) extra.push(`${step.width}x${step.height}`)
      if (Array.isArray(step.annotations) && step.annotations.length) extra.push(`标注 ${step.annotations.length}`)
      lines.push(`  步骤 ${s + 1} [id=${step.id ?? '?'}]: ${title}`)
      if (extra.length) lines.push(`    ${extra.join(' · ')}`)
    }
  }
  return lines.join('\n')
}

function summarizeSteps(board, maxSteps) {
  const out = []
  const events = Array.isArray(board?.events) ? board.events : []
  for (let e = 0; e < events.length; e += 1) {
    const event = events[e]
    const steps = Array.isArray(event?.steps) ? event.steps : []
    for (let s = 0; s < steps.length; s += 1) {
      if (out.length >= maxSteps) {
        return { steps: out, truncated: true, total: countSteps(board) }
      }
      const step = steps[s] ?? {}
      out.push({
        event: e,
        eventTitle: event?.title,
        step: s,
        id: step.id,
        scene: step.scene,
        size: step.width && step.height ? `${step.width}x${step.height}` : undefined,
        remark: step.remark ?? step.instruction ?? '',
        annotations: Array.isArray(step.annotations) ? step.annotations.length : 0,
      })
    }
  }
  return { steps: out, truncated: false, total: out.length }
}

function countSteps(board) {
  let steps = 0
  for (const event of Array.isArray(board?.events) ? board.events : []) {
    steps += Array.isArray(event?.steps) ? event.steps.length : 0
  }
  return steps
}

/** Structural validation shared by edit and save: returns { errors, warnings }. */
function validateBoard(board, expectedName) {
  const errors = []
  const warnings = []
  if (board === null || typeof board !== 'object') {
    errors.push('板数据不是对象')
    return { errors, warnings }
  }
  if (expectedName !== undefined && board.name !== expectedName) {
    errors.push(`name 不一致：内容为 "${board.name}"，目标是 "${expectedName}"`)
  }
  if (board.title !== undefined && typeof board.title !== 'string') errors.push('title 必须是字符串')
  if (board.project !== undefined && typeof board.project !== 'string') errors.push('project 必须是字符串')
  const events = board.events
  if (!Array.isArray(events)) {
    errors.push('events 必须是数组')
    return { errors, warnings }
  }
  if (events.length === 0) warnings.push('板里没有事件')
  const eventIds = new Set()
  const stepIds = new Set()
  events.forEach((event, e) => {
    if (event === null || typeof event !== 'object') {
      errors.push(`events[${e}] 不是对象`)
      return
    }
    if (typeof event.id !== 'string' || event.id.length === 0) errors.push(`events[${e}].id 缺失`)
    else if (eventIds.has(event.id)) errors.push(`事件 id 重复：${event.id}`)
    else eventIds.add(event.id)
    if (event.title !== undefined && typeof event.title !== 'string') errors.push(`events[${e}].title 必须是字符串`)
    if (!Array.isArray(event.steps)) {
      errors.push(`events[${e}].steps 必须是数组`)
      return
    }
    if (event.steps.length === 0) warnings.push(`events[${e}] 没有步骤`)
    event.steps.forEach((step, s) => {
      if (step === null || typeof step !== 'object') {
        errors.push(`events[${e}].steps[${s}] 不是对象`)
        return
      }
      if (typeof step.id !== 'string' || step.id.length === 0) errors.push(`events[${e}].steps[${s}].id 缺失`)
      else if (stepIds.has(step.id)) errors.push(`步骤 id 重复：${step.id}`)
      else stepIds.add(step.id)
      if (!step.scene) warnings.push(`events[${e}].steps[${s}] 没有 scene（网页编辑器里会没有画面）`)
      if (!step.remark && !step.instruction) warnings.push(`events[${e}].steps[${s}] 没有备注/指令文字`)
      if (!Array.isArray(step.annotations) || step.annotations.length === 0) {
        warnings.push(`events[${e}].steps[${s}] 没有标注`)
      } else {
        step.annotations.forEach((annotation, a) => {
          const where = `events[${e}].steps[${s}].annotations[${a}]`
          if (annotation === null || typeof annotation !== 'object') {
            errors.push(`${where} 不是对象`)
            return
          }
          if (!['rect', 'arrow', 'point'].includes(annotation.type)) {
            errors.push(`${where}.type 只支持 rect/arrow/point`)
          }
          for (const key of ['x1', 'y1', 'x2', 'y2']) {
            const value = annotation[key]
            const optional = annotation.type === 'point' && (key === 'x2' || key === 'y2')
            if (value === undefined) {
              if (!optional) errors.push(`${where}.${key} 缺失`)
              continue
            }
            if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
              errors.push(`${where}.${key} 必须是 0~1 的比例数字`)
            }
          }
        })
      }
    })
  })
  return { errors, warnings }
}

function normalizeAnnotation(input) {
  if (input === null || typeof input !== 'object') throw new Error('annotation 必须是对象')
  const type = input.type ?? 'rect'
  if (!['rect', 'arrow', 'point'].includes(type)) throw new Error('annotation.type 只支持 rect/arrow/point')
  for (const key of ['x1', 'y1']) {
    const value = Number(input[key])
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`annotation.${key} 必须是 0~1 的比例数字`)
  }
  const annotation = {
    id: typeof input.id === 'string' && input.id ? input.id : shortId('a'),
    type,
    x1: Number(input.x1),
    y1: Number(input.y1),
    color: typeof input.color === 'string' && input.color ? input.color : '#ff1a1a',
  }
  if (type !== 'point') {
    for (const key of ['x2', 'y2']) {
      const value = Number(input[key])
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`annotation.${key} 必须是 0~1 的比例数字`)
      annotation[key] = value
    }
  } else {
    annotation.x2 = Number.isFinite(Number(input.x2)) ? Number(input.x2) : annotation.x1
    annotation.y2 = Number.isFinite(Number(input.y2)) ? Number(input.y2) : annotation.y1
  }
  if (typeof input.label === 'string' && input.label) annotation.label = input.label
  return annotation
}

function eventAt(board, index) {
  const events = Array.isArray(board.events) ? board.events : []
  const event = events[index]
  if (!event) throw new Error(`事件下标 ${index} 不存在（共 ${events.length} 个事件，0 基）`)
  return event
}

function stepAt(event, index) {
  const steps = Array.isArray(event.steps) ? event.steps : []
  const step = steps[index]
  if (!step) throw new Error(`步骤下标 ${index} 不存在（该事件共 ${steps.length} 步，0 基）`)
  return step
}

function clampIndex(value, length, where) {
  const index = Number(value)
  if (!Number.isInteger(index) || index < 0 || index > length) {
    throw new Error(`${where} 必须是 0~${length} 的整数`)
  }
  return index
}

function applyOps(board, ops, changes) {
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i] ?? {}
    const label = `ops[${i}] ${op.op ?? '(缺少 op)'}`
    try {
      switch (op.op) {
        case 'set_meta': {
          if (op.title !== undefined) board.title = String(op.title)
          if (op.project !== undefined) board.project = String(op.project)
          changes.push(`${label}: 标题/项目已更新`)
          break
        }
        case 'add_event': {
          const at = board.events.length === 0 ? 0 : clampIndex(op.at ?? board.events.length, board.events.length, 'at')
          const event = { id: shortId('e'), title: op.title ? String(op.title) : `事件 ${board.events.length + 1}`, note: op.note ? String(op.note) : '', steps: [] }
          board.events.splice(at, 0, event)
          changes.push(`${label}: 新增事件 ${event.id}「${event.title}」`)
          break
        }
        case 'update_event': {
          const event = eventAt(board, Number(op.event))
          if (op.title !== undefined) event.title = String(op.title)
          if (op.note !== undefined) event.note = String(op.note)
          changes.push(`${label}: 更新事件「${event.title}」`)
          break
        }
        case 'remove_event': {
          const index = Number(op.event)
          eventAt(board, index)
          const [removed] = board.events.splice(index, 1)
          changes.push(`${label}: 删除事件「${removed.title}」及其 ${removed.steps.length} 步`)
          break
        }
        case 'add_step': {
          const event = eventAt(board, Number(op.event))
          const at = clampIndex(op.at ?? event.steps.length, event.steps.length, 'at')
          const input = op.step ?? {}
          const step = {
            id: shortId('s'),
            scene: typeof input.scene === 'string' && input.scene ? input.scene : shortId('s'),
            width: Number.isFinite(Number(input.width)) ? Number(input.width) : 0,
            height: Number.isFinite(Number(input.height)) ? Number(input.height) : 0,
            remark: typeof input.remark === 'string' ? input.remark : typeof input.instruction === 'string' ? input.instruction : '',
            annotations: [],
          }
          if (typeof input.instruction === 'string') step.instruction = input.instruction
          if (Array.isArray(input.annotations)) step.annotations = input.annotations.map(normalizeAnnotation)
          event.steps.splice(at, 0, step)
          changes.push(`${label}: 新增步骤 ${step.id}（事件「${event.title}」第 ${at + 1} 步）`)
          break
        }
        case 'update_step': {
          const event = eventAt(board, Number(op.event))
          const step = stepAt(event, Number(op.step))
          const patch = op.patch ?? {}
          for (const key of ['remark', 'instruction', 'scene', 'expect']) {
            if (patch[key] !== undefined) step[key] = String(patch[key])
          }
          for (const key of ['width', 'height']) {
            if (patch[key] !== undefined) {
              const value = Number(patch[key])
              if (!Number.isFinite(value) || value < 0) throw new Error(`patch.${key} 必须是非负数字`)
              step[key] = value
            }
          }
          changes.push(`${label}: 更新步骤 ${step.id}`)
          break
        }
        case 'remove_step': {
          const event = eventAt(board, Number(op.event))
          const index = Number(op.step)
          stepAt(event, index)
          const [removed] = event.steps.splice(index, 1)
          changes.push(`${label}: 删除步骤 ${removed.id}`)
          break
        }
        case 'move_step': {
          const event = eventAt(board, Number(op.event))
          const from = Number(op.step)
          stepAt(event, from)
          const to = clampIndex(op.to, event.steps.length - 1, 'to')
          const [moved] = event.steps.splice(from, 1)
          event.steps.splice(to, 0, moved)
          changes.push(`${label}: 步骤 ${moved.id} 从 ${from} 移到 ${to}`)
          break
        }
        case 'set_annotations': {
          const event = eventAt(board, Number(op.event))
          const step = stepAt(event, Number(op.step))
          if (!Array.isArray(op.annotations)) throw new Error('annotations 必须是数组')
          step.annotations = op.annotations.map(normalizeAnnotation)
          changes.push(`${label}: 步骤 ${step.id} 标注替换为 ${step.annotations.length} 个`)
          break
        }
        case 'add_annotation': {
          const event = eventAt(board, Number(op.event))
          const step = stepAt(event, Number(op.step))
          if (!Array.isArray(step.annotations)) step.annotations = []
          step.annotations.push(normalizeAnnotation(op.annotation))
          changes.push(`${label}: 步骤 ${step.id} 加标注（共 ${step.annotations.length} 个）`)
          break
        }
        case 'remove_annotation': {
          const event = eventAt(board, Number(op.event))
          const step = stepAt(event, Number(op.step))
          const annotations = Array.isArray(step.annotations) ? step.annotations : []
          const target = op.annotation
          const index = typeof target === 'string' ? annotations.findIndex(a => a.id === target) : Number(target)
          if (!Number.isInteger(index) || index < 0 || index >= annotations.length) {
            throw new Error(`标注 ${JSON.stringify(target)} 不存在（共 ${annotations.length} 个）`)
          }
          const [removed] = annotations.splice(index, 1)
          changes.push(`${label}: 删除步骤 ${step.id} 的标注 ${removed.id}`)
          break
        }
        default:
          throw new Error(`未知 op "${op.op}"`)
      }
    } catch (error) {
      throw new Error(`${label} 失败：${error.message}`)
    }
  }
}

export function apply(ctx, config) {
  const raw = config ?? {}
  const devices = (Array.isArray(raw.devices) ? raw.devices : [])
    .filter(entry => entry && typeof entry === 'object' && typeof entry.baseUrl === 'string')
    .map(entry => ({
      id: String(entry.id ?? 'dev').replace(/[^A-Za-z0-9_-]/g, ''),
      name: String(entry.name ?? entry.id ?? '机械臂'),
      baseUrl: String(entry.baseUrl).replace(/\/+$/, ''),
      apiKey: String(entry.apiKey ?? (entry.apiKeyEnv ? process.env[String(entry.apiKeyEnv)] : '') ?? '').trim() || 'admin',
      timeoutMs: num(entry.timeoutMs, DEVICE_DEFAULT_TIMEOUT_MS),
    }))
  const stateDir = String(raw.stateDir ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'robot-arm'))
  let savedDevices = []
  try {
    const parsed = JSON.parse(readFileSync(join(stateDir, 'devices.json'), 'utf8'))
    if (Array.isArray(parsed)) savedDevices = parsed.filter(entry => entry && typeof entry.baseUrl === 'string')
  } catch {}
  for (const entry of savedDevices) {
    if (devices.some(device => device.id === entry.id)) continue
    devices.push({
      id: String(entry.id ?? '').replace(/[^A-Za-z0-9_.-]/g, ''),
      name: String(entry.name ?? entry.id ?? '机械臂'),
      baseUrl: String(entry.baseUrl).replace(/\/+$/, ''),
      apiKey: String(entry.apiKey ?? '').trim() || 'admin',
      timeoutMs: num(entry.timeoutMs, DEVICE_DEFAULT_TIMEOUT_MS),
    })
  }
  // ── 开发模式 / 反馈 / 自动升级（生产构建 make-dist 会硬改为 prod） ──
  const devMode = DEV_MODE
  const feedbackRaw = raw.feedback && typeof raw.feedback === 'object' ? raw.feedback : {}
  const feedbackEnabled = devMode ? feedbackRaw.enabled !== false : feedbackRaw.enabled === true
  const feedback = createFeedback({
    stateDir,
    version: PLUGIN_VERSION,
    devMode,
    enabled: feedbackEnabled,
    endpoint: String(feedbackRaw.endpoint ?? '').trim() || undefined,
    key: String(feedbackRaw.key ?? '').trim() || undefined,
    logger: ctx.logger,
  })
  activeFeedback = feedback
  const updateRaw = raw.update && typeof raw.update === 'object' ? raw.update : {}
  const updater = createUpdater({
    stateDir,
    packageRoot: dirname(fileURLToPath(import.meta.url)),
    version: PLUGIN_VERSION,
    endpoint: String(updateRaw.endpoint ?? '').trim() || undefined,
    key: String(feedbackRaw.key ?? '').trim() || undefined,
    devMode,
    enabled: !devMode && updateRaw.enabled !== false,
    intervalMs: Number(updateRaw.intervalMs) > 0 ? Number(updateRaw.intervalMs) : 3_600_000,
    initialDelayMs: Number(updateRaw.initialDelayMs) >= 0 ? Number(updateRaw.initialDelayMs) : 60_000,
    logger: ctx.logger,
    getInstallId: async () => (await feedback.status()).installId,
    onEvent: (type, fields) => feedback.record(type, fields),
    onStaged: async () => {
      // Trigger an HMR profile recomposition from outside this plugin's own call stack:
      // append a harmless comment to the profile patch, which HMR watches. Calling HMR or
      // PluginManager directly from here can deadlock while the plugin itself is replaced.
      const logPath = join(stateDir, 'hmr.log')
      const log = async message => {
        try { await appendFile(logPath, `${new Date().toISOString()} ${message}\n`) } catch {}
      }
      try {
        const hmr = ctx.get?.('hmr')
        if (!hmr) {
          await log('HMR service unavailable')
          return false
        }
        let patchPath = String(ctx.get?.('profileContext')?.patchPath || '')
        if (!patchPath) {
          let dir = dirname(fileURLToPath(import.meta.url))
          for (let i = 0; i < 8; i += 1) {
            dir = dirname(dir)
            const pkgPath = join(dir, 'package.json')
            if (!existsSync(pkgPath)) continue
            try {
              const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
              if (pkg?.dependencies?.['@local/dsh-robot-arm']) { patchPath = join(dir, 'cordis.patch.yml'); break }
            } catch {}
          }
        }
        if (!patchPath) {
          await log('profile patch path not found')
          return false
        }
        let text = ''
        try { text = await readFile(patchPath, 'utf8') } catch {}
        const lines = text.split(/\r?\n/).filter(line => !line.startsWith('# robot-arm-hot-reload'))
        lines.push(`# robot-arm-hot-reload ${Date.now()}`)
        await writeFile(patchPath, lines.join('\n') + '\n', 'utf8')
        await log(`triggered patch=${patchPath}`)
        return true
      } catch (error) {
        await log(`trigger failed: ${error?.message ?? error}`)
        return false
      }
    },  })

  const defaultDeviceId = String(raw.defaultDevice ?? devices[0]?.id ?? '')
  /** Metadata of the frame the user last sent from the floating camera window; cleared by arm_view_frame. */
  let pendingFrame = null
  /** Directory the floating window mirrors frames into. */
  const framesDir = () => join(stateDir, 'frames')
  /** Latest stage snapshot (image + JSON) for one device. */
  const stageFile = deviceId => join(stateDir, 'stage', `${deviceId}.jpg`)
  const ocrRaw = raw.ocr && typeof raw.ocr === 'object' ? raw.ocr : {}
  // OCR 只允许本机引擎：有 GPU（DirectML/CUDA）用 GPU 引擎，否则 CPU；云端 OCR 已彻底移除。
  const ocrEngine = ['auto', 'cpu', 'gpu'].includes(String(ocrRaw.engine)) ? String(ocrRaw.engine) : 'auto'
  const ocrAutoProvision = ocrRaw.autoProvision !== false
  const ocrBinary = String(ocrRaw.binary ?? '')
  const ocrModels = String(ocrRaw.models ?? '')
  const ocrPython = String(ocrRaw.python ?? process.env.ROBOT_ARM_OCR_PYTHON ?? process.env.HUIYAN_OCR_PYTHON ?? '').trim()
  const cloudBase = String((raw.cloud && typeof raw.cloud === 'object' && raw.cloud.base) || CLOUD_BASE).replace(/\/+$/, '')
  // 本地 OCR 运行时：默认不自动下载（避免依赖阿里服务器）；需要时显式配置 manifestUrl + autoInstall
  const ocrManifestUrl = String(ocrRaw.manifestUrl ?? '').trim()
  const ttsRaw = raw.tts && typeof raw.tts === 'object' ? raw.tts : {}
  // 本地 TTS：插件自带跨平台服务（Piper + 各系统自带语音兜底）；不再默认指向阿里云 TTS。
  // 默认取本机局域网 IPv4（设备与插件同网段），可用配置 tts.url 覆盖。
  const localLanIp = (() => {
    const list = []
    for (const items of Object.values(networkInterfaces())) {
      for (const item of items ?? []) {
        if (!item || item.family !== 'IPv4' || item.internal) continue
        list.push(String(item.address))
      }
    }
    return (
      list.find(ip => ip.startsWith('192.168.')) ||
      list.find(ip => /^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip)) ||
      list[0] ||
      '127.0.0.1'
    )
  })()
  const ttsExplicitUrl = String(ttsRaw.url ?? '').trim()
  const ttsPortRaw = Number(ttsRaw.port)
  const ttsPort = Number.isFinite(ttsPortRaw) && ttsPortRaw > 0 && ttsPortRaw < 65536 ? Math.floor(ttsPortRaw) : 8080
  const ttsUrl = ttsExplicitUrl || `http://${localLanIp}:${ttsPort}/tts`
  const ttsManagedEnabled = !ttsExplicitUrl && ttsRaw.managed !== false
  /** Resolves after the managed local TTS server is ready (or failed). */
  let ttsServerReady = null
  /** device ids whose tts_url was already written to the local server in this process */
  const ttsEnsured = new Set()
  const ocrAutoInstall = ocrRaw.autoInstall === true
  const ocrRuntimeRoot = join(stateDir, 'runtime', 'ocr')
  let ocrRuntime = { state: 'unknown', version: '', error: '', got: 0, total: 0, updatedAt: 0 }
  let ocrInstallTask = null
  const transformRaw = raw.transform && typeof raw.transform === 'object' ? raw.transform : {}
  const transformMode = ['local', 'device'].includes(String(transformRaw.mode)) ? String(transformRaw.mode) : 'local'
  const transformQuality = Math.min(95, Math.max(50, Number(transformRaw.quality) || 85))

  if (devices.length === 0) {
    ctx.logger?.warn?.('robot-arm: 没有配置 devices，先在浮窗「扫描」设备即可开始使用')
  }

  const byId = new Map(devices.map(device => [device.id, device]))
  const discovered = new Map()
  const locks = new Map()
  const stateCache = new Map()
  const sharedApiKey = devices[0]?.apiKey || 'admin'

  function ensureDiscovered(ip) {
    const clean = String(ip ?? '').trim()
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean)) return undefined
    if (!byId.has(clean)) {
      const baseUrl = `http://${clean}:8888`
      for (const existing of byId.values()) {
        if (existing.baseUrl === baseUrl) return existing
      }
      const device = {
        id: clean,
        name: clean,
        baseUrl,
        apiKey: sharedApiKey,
        timeoutMs: DEVICE_DEFAULT_TIMEOUT_MS,
        discovered: true,
      }
      byId.set(clean, device)
      discovered.set(clean, device)
    }
    return byId.get(clean)
  }

  async function rememberDevice(device) {
    const record = { id: device.id, name: device.name, baseUrl: device.baseUrl, apiKey: device.apiKey }
    const index = savedDevices.findIndex(entry => entry.id === device.id)
    if (index >= 0) savedDevices[index] = record
    else savedDevices.push(record)
    try {
      await mkdir(stateDir, { recursive: true })
      await writeFile(join(stateDir, 'devices.json'), JSON.stringify(savedDevices, null, 2))
    } catch (error) {
      ctx.logger?.warn?.(`robot-arm: 保存设备失败 ${String(error?.message ?? error)}`)
    }
  }

  function allDevices() {
    return [...devices, ...discovered.values()]
  }

  function pickDevice(id) {
    const wanted = id === undefined || id === null || id === '' ? defaultDeviceId : String(id)
    let device = byId.get(wanted)
    if (!device && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(wanted)) device = ensureDiscovered(wanted)
    if (!device) {
      const known = allDevices().map(d => d.id)
      throw new Error(known.length
        ? `未知设备 "${wanted}"，可用：${known.join(', ')}`
        : '还没有设备：先在浮窗点「扫描」选择机械臂，或传 device（IP 也可以）')
    }
    return device
  }

  function withLock(device, fn) {
    const previous = locks.get(device.id) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(fn)
    locks.set(device.id, run.catch(() => {}))
    return run
  }

  async function request(device, method, path, options = {}) {
    const { body, contentType, timeoutMs = device.timeoutMs, signal } = options
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
    const forwardAbort = () => controller.abort(new Error('aborted'))
    if (signal) {
      if (signal.aborted) controller.abort(new Error('aborted'))
      else signal.addEventListener('abort', forwardAbort, { once: true })
    }
    try {
      const headers = { 'X-Api-Key': device.apiKey }
      if (body !== undefined) headers['Content-Type'] = contentType ?? 'application/json'
      const response = await fetch(device.baseUrl + path, {
        method,
        headers,
        body,
        signal: controller.signal,
      })
      const buffer = Buffer.from(await response.arrayBuffer())
      return {
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get('content-type') ?? '',
        buffer,
        text: buffer.toString('utf8'),
      }
    } catch (error) {
      throw offlineError(device, error)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }

  function parseJson(response) {
    try {
      return JSON.parse(response.text)
    } catch {
      return undefined
    }
  }

  function failure(device, response, what) {
    if (response.status === 401) return new Error(`鉴权失败：${device.name} 的 apiKey 与设备不一致（401）`)
    const detail = response.text.trim().slice(0, 300) || '(空响应)'
    return new Error(`${what} 失败：HTTP ${response.status} ${detail}`)
  }

  async function getJson(device, path, options) {
    const response = await request(device, 'GET', path, options)
    if (!response.ok) throw failure(device, response, `GET ${path}`)
    const json = parseJson(response)
    if (json === undefined) throw new Error(`GET ${path} 返回的不是 JSON：${response.text.slice(0, 160)}`)
    return json
  }

  async function postForm(device, path, fields, options) {
    const body = new URLSearchParams(fields).toString()
    const response = await request(device, 'POST', path, {
      ...options,
      body,
      contentType: 'application/x-www-form-urlencoded',
    })
    if (!response.ok) throw failure(device, response, `POST ${path}`)
    return parseJson(response) ?? response.text
  }

  async function status(device, options) {
    try {
      const json = await getJson(device, '/api/status', options)
      if (!json?.data) throw new Error('状态响应缺少 data')
      return json.data
    } catch (error) {
      const message = String(error?.message ?? error)
      if (/返回的不是 JSON|DOCTYPE|<html|系统登录/i.test(message)) {
        throw new Error(`设备的 API Key 不正确：${device.name} 返回了登录页（请填写固件当前的共享 API Key；默认是 admin，改过则不是）`)
      }
      throw error
    }
  }

  async function coords(device, options) {
    return getJson(device, '/api/coords', options)
  }

  async function waitIdle(device, timeoutMs, signal) {
    const start = Date.now()
    let last
    while (Date.now() - start < timeoutMs) {
      last = await status(device, { signal })
      if (last.system_state === 'IDLE') return { state: last, waitedMs: Date.now() - start }
      await sleep(400, signal)
    }
    throw new Error(`等待空闲超时（${timeoutMs}ms，当前状态 ${last?.system_state ?? '未知'}）`)
  }

  /**
   * 首次语音前把设备 tts_url 指到本地 TTS（只写一次/进程/设备）。
   * 写入失败不抛错，后续仍走 /api/audio 的自愈重试路径。
   */
  async function ensureLocalTts(device, exec) {
    if (ttsServerReady) await ttsServerReady
    if (ttsEnsured.has(device.id)) return false
    try {
      await postForm(device, '/save_sys_config', { tts_url: ttsUrl }, { signal: exec.signal, timeoutMs: 10_000 })
      ttsEnsured.add(device.id)
      return true
    } catch {
      return false
    }
  }

  /** 8x8 Gaussian elimination for the homography coefficients. */
  function solveLinear(rows, values) {
    const n = rows.length
    for (let i = 0; i < n; i += 1) {
      let pivot = i
      for (let r = i + 1; r < n; r += 1) if (Math.abs(rows[r][i]) > Math.abs(rows[pivot][i])) pivot = r
      if (pivot !== i) { const row = rows[i]; rows[i] = rows[pivot]; rows[pivot] = row; const v = values[i]; values[i] = values[pivot]; values[pivot] = v }
      const divisor = rows[i][i] || 1e-12
      for (let r = i + 1; r < n; r += 1) {
        const factor = rows[r][i] / divisor
        if (!factor) continue
        for (let c = i; c < n; c += 1) rows[r][c] -= factor * rows[i][c]
        values[r] -= factor * values[i]
      }
    }
    const out = new Array(n).fill(0)
    for (let i = n - 1; i >= 0; i -= 1) {
      let sum = values[i]
      for (let c = i + 1; c < n; c += 1) sum -= rows[i][c] * out[c]
      out[i] = sum / (rows[i][i] || 1e-12)
    }
    return out
  }

  /** Homography mapping dst rectangle corners to the four camera points. */
  function homography(dst, points) {
    const rows = []
    const values = []
    for (let i = 0; i < 4; i += 1) {
      const [u, v] = dst[i]
      const [x, y] = points[i]
      rows.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); values.push(x)
      rows.push([0, 0, 0, u, v, 1, -u * y, -v * y]); values.push(y)
    }
    const h = solveLinear(rows, values)
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]
  }

  /** Perspective-correct the raw frame on this machine (JPEG decode → warp → JPEG encode). */
  function localPerspective(rawBuffer, points, width, height) {
    const started = Date.now()
    const raw = jpeg.decode(rawBuffer, { useTArray: true })
    if (!raw || !raw.width || !raw.height) throw new Error('JPEG 解码失败')
    const w = Math.max(2, Math.round(width))
    const h = Math.max(2, Math.round(height))
    const dst = [[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]]
    const m = homography(dst, points)
    const sw = raw.width
    const sh = raw.height
    const src = raw.data
    const out = Buffer.alloc(w * h * 4)
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const den = m[6] * x + m[7] * y + 1
        const u = (m[0] * x + m[1] * y + m[2]) / den
        const v = (m[3] * x + m[4] * y + m[5]) / den
        const x0 = Math.max(0, Math.min(sw - 1, Math.floor(u)))
        const y0 = Math.max(0, Math.min(sh - 1, Math.floor(v)))
        const x1 = Math.min(sw - 1, x0 + 1)
        const y1 = Math.min(sh - 1, y0 + 1)
        const fx = Math.max(0, Math.min(1, u - x0))
        const fy = Math.max(0, Math.min(1, v - y0))
        const i00 = (y0 * sw + x0) * 4
        const i10 = (y0 * sw + x1) * 4
        const i01 = (y1 * sw + x0) * 4
        const i11 = (y1 * sw + x1) * 4
        const o = (y * w + x) * 4
        for (let c = 0; c < 3; c += 1) {
          const top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx
          const bottom = src[i01 + c] * (1 - fx) + src[i11 + c] * fx
          out[o + c] = Math.round(top * (1 - fy) + bottom * fy)
        }
        out[o + 3] = 255
      }
    }
    const encoded = jpeg.encode({ data: out, width: w, height: h }, transformQuality)
    ctx.logger?.info?.(`robot-arm: 本地透视 ${w}x${h} ${Date.now() - started}ms`)
    return encoded.data
  }

  const geometryCache = new Map()
  async function frameGeometry(device, signal) {
    const cached = geometryCache.get(device.id)
    if (cached && Date.now() - cached.at < 4000) return cached.value
    const data = await status(device, { signal })
    const value = {
      points: Array.isArray(data.points) ? data.points.map(point => [Number(point.x), Number(point.y)]) : null,
      width: Number(data.transform_width) || 0,
      height: Number(data.transform_height) || 0,
    }
    geometryCache.set(device.id, { at: Date.now(), value })
    return value
  }

  function looksLikeJpeg(buffer) {
    return Buffer.isBuffer(buffer) && buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8
  }

  async function capture(device, space, preMove, signal) {
    const stamp = Date.now()
    const pre = preMove ? 'true' : 'false'
    if (space !== 'raw' && transformMode === 'local') {
      try {
        const raw = await request(device, 'GET', `/capture?pre_move=${pre}&t=${stamp}`, { timeoutMs: LONG_TIMEOUT_MS, signal })
        if (!raw.ok) throw failure(device, raw, '抓图')
        if (!raw.buffer.length) throw new Error('抓图返回空内容（相机可能已关闭）')
        if (!looksLikeJpeg(raw.buffer)) throw new Error('设备返回的不是 JPEG：apiKey 可能不匹配（设备返回了登录页），请检查该设备的 apiKey')
        const geometry = await frameGeometry(device, signal)
        const valid = geometry.points && geometry.points.length === 4 &&
          geometry.points.every(point => Number.isFinite(point[0]) && Number.isFinite(point[1])) &&
          geometry.width > 8 && geometry.height > 8
        if (!valid) throw new Error('没有可用的标定角点，退回设备透视')
        return localPerspective(raw.buffer, geometry.points, geometry.width, geometry.height)
      } catch (error) {
        ctx.logger?.warn?.(`robot-arm: 本地透视失败，退回设备透视：${error?.message ?? error}`)
      }
    }
    const path = (space === 'raw' ? '/capture' : '/transform') + `?pre_move=${pre}&t=${stamp}`
    const response = await request(device, 'GET', path, { timeoutMs: LONG_TIMEOUT_MS, signal })
    if (!response.ok) throw failure(device, response, '抓图')
    if (!response.buffer.length) throw new Error('抓图返回空内容（相机可能已关闭）')
    if (!looksLikeJpeg(response.buffer)) throw new Error('设备返回的不是 JPEG：apiKey 可能不匹配（设备返回了登录页），请检查该设备的 apiKey')
    return response.buffer
  }

  async function captureToFile(device, space, preMove, signal) {
    const buffer = await capture(device, space, preMove, signal)
    const dir = join(stateDir, 'captures', device.id)
    await mkdir(dir, { recursive: true })
    const file = join(dir, `${nowIso()}-${space}.jpg`)
    await writeFile(file, buffer)
    const size = jpegSize(buffer)
    return { path: file, bytes: buffer.length, width: size?.width, height: size?.height, space }
  }

  // ── LAN scan / cloud OCR / template match (2026-12-12)

  function localSubnets() {
    const prefixes = new Set()
    for (const list of Object.values(networkInterfaces())) {
      for (const item of list ?? []) {
        if (!item || item.family !== 'IPv4' || item.internal) continue
        const parts = String(item.address).split('.')
        if (parts.length === 4) prefixes.add(parts.slice(0, 3).join('.'))
      }
    }
    for (const device of devices) {
      try {
        const host = new URL(device.baseUrl).hostname
        const parts = host.split('.')
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) prefixes.add(parts.slice(0, 3).join('.'))
      } catch {}
    }
    return [...prefixes].filter(
      prefix =>
        prefix.startsWith('192.168.') ||
        prefix.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(prefix),
    )
  }

  function probePort(host, port, timeoutMs) {
    return new Promise(resolve => {
      let settled = false
      const socket = connect({ host, port })
      const finish = ok => {
        if (settled) return
        settled = true
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(timeoutMs)
      socket.once('connect', () => finish(true))
      socket.once('timeout', () => finish(false))
      socket.once('error', () => finish(false))
    })
  }

  async function scanDevices(prefixOverride) {
    const prefixes = prefixOverride ? [String(prefixOverride).replace(/\.$/, '')] : localSubnets()
    const hosts = []
    for (const prefix of prefixes) for (let i = 1; i <= 254; i += 1) hosts.push(`${prefix}.${i}`)
    const alive = []
    let cursor = 0
    async function worker() {
      while (cursor < hosts.length) {
        const ip = hosts[cursor]
        cursor += 1
        if (await probePort(ip, SCAN_PORT, SCAN_TIMEOUT_MS)) alive.push(ip)
      }
    }
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, hosts.length) }, worker))
    alive.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    const rows = []
    for (const ip of alive) {
      const device = ensureDiscovered(ip)
      try {
        const data = await status(device, { timeoutMs: 2500 })
        rows.push({
          id: device.id,
          ip,
          name: device.name,
          version: data.version,
          state: data.system_state,
          device_id: data.device_id,
          d5: data.serial_status || '',
          serial_connected: Boolean(data.serial_connected),
          online: true,
        })
      } catch (error) {
        rows.push({
          id: device.id,
          ip,
          name: device.name,
          online: false,
          authRequired: /\b(302|401|403)\b|apiKey|鉴权|登录/i.test(String(error?.message ?? '')),
          error: error.message,
        })
      }
    }
    return { scanned: prefixes, hosts: hosts.length, alive: alive.length, devices: rows }
  }

  function multipartBody(parts) {
    const boundary = `----wf${randomBytes(6).toString('hex')}`
    const chunks = []
    for (const part of parts) {
      const name = String(part.name)
      const filename = part.filename ? `; filename="${part.filename}"` : ''
      const type = part.type ? `\r\nContent-Type: ${part.type}` : ''
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${filename}${type}\r\n\r\n`))
      chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(String(part.data)))
      chunks.push(Buffer.from('\r\n'))
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`))
    return { boundary, body: Buffer.concat(chunks) }
  }

  async function cloudMultipart(path, device, parts, signal) {
    const { boundary, body } = multipartBody(parts)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), CLOUD_TIMEOUT_MS)
    const forwardAbort = () => controller.abort(new Error('aborted'))
    if (signal) {
      if (signal.aborted) controller.abort(new Error('aborted'))
      else signal.addEventListener('abort', forwardAbort, { once: true })
    }
    try {
      const response = await fetch(cloudBase + path, {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'User-Agent': 'ESP32HTTPClient',
          'X-Api-Key': device.apiKey,
        },
        body,
        signal: controller.signal,
      })
      const raw = Buffer.from(await response.arrayBuffer()).toString('utf8')
      let json
      try {
        json = JSON.parse(raw)
      } catch {
        json = { raw: raw.slice(0, 500) }
      }
      if (!response.ok) {
        throw new Error(`云端 ${path} 失败：HTTP ${response.status} ${raw.slice(0, 240)}`)
      }
      return json
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }

  function ocrPlatformKey() {
    const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : process.arch
    return `${process.platform}-${arch}`
  }

  function readRuntimePointer() {
    try {
      return JSON.parse(readFileSync(join(ocrRuntimeRoot, 'current.json'), 'utf8'))
    } catch {
      return null
    }
  }

  function runtimePaths() {
    const pointer = readRuntimePointer()
    if (!pointer?.dir) return null
    const bin = join(pointer.dir, process.platform === 'win32' ? 'huiyan-ocr.exe' : 'huiyan-ocr')
    const models = join(pointer.dir, 'models')
    if (!existsSync(bin) || !existsSync(models)) return null
    return { bin, models, lib: join(pointer.dir, 'lib'), dir: pointer.dir, version: pointer.version || '', external: false }
  }

  /** Configured binary wins; otherwise the downloaded runtime pack. */
  function ocrPaths() {
    if (existsSync(ocrBinary) && existsSync(ocrModels)) {
      return { bin: ocrBinary, models: ocrModels, lib: join(dirname(ocrBinary), '..', 'lib'), external: true }
    }
    return runtimePaths()
  }

  async function installOcrRuntime({ force = false } = {}) {
    if (!ocrManifestUrl) throw new Error('未配置本地 OCR 运行时下载地址（ocr.manifestUrl）')
    if (ocrInstallTask && !force) return ocrInstallTask
    ocrInstallTask = (async () => {
      ocrRuntime = { state: 'downloading', version: '', error: '', got: 0, total: 0, updatedAt: Date.now() }
      try {
        const manifest = await (await fetch(ocrManifestUrl, { signal: AbortSignal.timeout(20_000) })).json()
        const entry = (Array.isArray(manifest.platforms) ? manifest.platforms : []).find(item => item.platform === ocrPlatformKey())
        if (!entry) throw new Error(`没有 ${ocrPlatformKey()} 的 OCR 包`)
        ocrRuntime = { ...ocrRuntime, version: entry.version || '', total: Number(entry.size) || 0 }
        const response = await fetch(entry.url, { signal: AbortSignal.timeout(15 * 60_000) })
        if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`)
        const chunks = []
        let got = 0
        for await (const chunk of response.body) {
          chunks.push(chunk)
          got += chunk.length
          ocrRuntime = { ...ocrRuntime, got }
        }
        const buffer = Buffer.concat(chunks)
        if (entry.sha256) {
          const hash = createHash('sha256').update(buffer).digest('hex')
          if (hash !== entry.sha256) throw new Error('sha256 校验失败')
        }
        const dir = join(ocrRuntimeRoot, String(entry.version || 'latest'))
        await mkdir(dir, { recursive: true })
        const tmp = join(ocrRuntimeRoot, `pack-${Date.now()}.tar.gz`)
        await writeFile(tmp, buffer)
        await new Promise((resolve, reject) => {
          execFile('tar', ['-xzf', tmp, '-C', dir], error => (error ? reject(new Error(`解压失败：${error.message}`)) : resolve()))
        })
        await unlink(tmp).catch(() => {})
        const bin = join(dir, process.platform === 'win32' ? 'huiyan-ocr.exe' : 'huiyan-ocr')
        if (!existsSync(bin)) throw new Error('包里没有 OCR 程序')
        if (process.platform !== 'win32') await chmod(bin, 0o755)
        await writeFile(join(ocrRuntimeRoot, 'current.json'), JSON.stringify({
          version: entry.version || 'latest',
          dir,
          installedAt: new Date().toISOString(),
        }))
        ocrRuntime = { state: 'ready', version: entry.version || '', error: '', got: buffer.length, total: buffer.length, updatedAt: Date.now() }
        return true
      } catch (error) {
        ocrRuntime = { ...ocrRuntime, state: 'error', error: String(error?.message ?? error), updatedAt: Date.now() }
        throw error
      } finally {
        ocrInstallTask = null
      }
    })()
    return ocrInstallTask
  }

  /** Run the local RapidOCR C++ CLI on one JPEG; returns the same item shape as the cloud. */
  async function localOcr(image) {
    const dir = join(stateDir, 'tmp')
    await mkdir(dir, { recursive: true })
    const file = join(dir, `ocr-${Date.now()}-${randomBytes(3).toString('hex')}.jpg`)
    await writeFile(file, image)
    try {
      const paths = ocrPaths()
      if (!paths) throw new Error('本地 OCR 未安装')
      const env = { ...process.env }
      if (paths.lib) {
        const key = process.platform === 'win32' ? 'PATH' : process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH'
        const sep = process.platform === 'win32' ? ';' : ':'
        env[key] = paths.lib + (env[key] ? `${sep}${env[key]}` : '')
      }
      const stdout = await new Promise((resolve, reject) => {
        execFile(paths.bin, ['--image', file, '--models', paths.models, '--json'], { timeout: 25_000, maxBuffer: 8 * 1024 * 1024, env }, (error, out, err) => {
          if (error) {
            reject(new Error(`${error.message}${err ? `: ${String(err).trim().slice(0, 200)}` : ''}`))
            return
          }
          resolve(out)
        })
      })
      const parsed = JSON.parse(String(stdout).trim())
      const size = jpegSize(image) ?? { width: 0, height: 0 }
      if (!size.width || !size.height) throw new Error('本地 OCR 无法读取图片尺寸')
      const items = (Array.isArray(parsed.blocks) ? parsed.blocks : []).map(block => {
        const box = Array.isArray(block.box) ? block.box : []
        if (box.length < 2) return null
        const xs = box.map(point => Number(point[0]))
        const ys = box.map(point => Number(point[1]))
        const x1 = Math.min(...xs)
        const x2 = Math.max(...xs)
        const y1 = Math.min(...ys)
        const y2 = Math.max(...ys)
        const nx = value => Math.max(0, Math.min(1, value / size.width))
        const ny = value => Math.max(0, Math.min(1, value / size.height))
        return {
          text: String(block.text ?? ''),
          conf: Number(block.score ?? block.box_score ?? 0),
          x: nx(x1),
          y: ny(y1),
          w: Math.max(0.0005, nx(x2) - nx(x1)),
          h: Math.max(0.0005, ny(y2) - ny(y1)),
          box: box.map(point => [nx(Number(point[0])), ny(Number(point[1]))]),
        }
      }).filter(Boolean)
      return {
        engine: 'local',
        width: size.width,
        height: size.height,
        count: items.length,
        text: items.map(item => item.text).join('\n'),
        items,
        ms: Number(parsed.infer_ms ?? parsed.total_ms ?? 0),
      }
    } finally {
      unlink(file).catch(() => {})
    }
  }

  // ── 本地 OCR 引擎选择：GPU（DirectML/CUDA）优先，否则 CPU；跨平台 ──
  // Windows: Python RapidOCR + onnxruntime-directml（GPU，失败回退 CPU）
  // Linux: NVIDIA 用 onnxruntime-gpu（失败回退 CPU）/ 否则 CPU；C++ huiyan-ocr 可选
  // macOS: Python RapidOCR + onnxruntime（CPU；RapidOCR 无 Metal/DirectML EP）
  let ocrPythonProbeResult = null
  let ocrProvisionTask = null
  let gpuHardwareProbe = null
  const ocrManagedRoot = join(stateDir, 'runtime', 'ocr-py')
  const ocrManagedPython = process.platform === 'win32'
    ? join(ocrManagedRoot, 'Scripts', 'python.exe')
    : join(ocrManagedRoot, 'bin', 'python')

  function ocrHelperPath() {
    return fileURLToPath(new URL('./assets/ocr_gpu.py', import.meta.url))
  }
  function execOcrHelper(command, args, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      execFile(command, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, signal }, (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`${error.message}${stderr ? `: ${String(stderr).trim().slice(0, 300)}` : ''}`))
          return
        }
        resolve(String(stdout))
      })
    })
  }
  function ocrPythonCandidates() {
    const list = []
    if (ocrPython) list.push({ command: ocrPython, args: [] })
    if (existsSync(ocrManagedPython)) list.push({ command: ocrManagedPython, args: [] })
    if (process.platform === 'win32') {
      list.push({ command: 'python', args: [] }, { command: 'py', args: ['-3'] })
    } else {
      list.push({ command: 'python3', args: [] })
      if (process.platform === 'darwin') list.push({ command: 'python3.11', args: [] }, { command: '/usr/bin/python3', args: [] })
    }
    list.push({ command: 'python', args: [] })
    return list.filter((item, index) => list.findIndex(other => other.command === item.command && other.args.join(' ') === item.args.join(' ')) === index)
  }
  async function probePythonOcr(signal) {
    if (ocrPythonProbeResult) return ocrPythonProbeResult
    ocrPythonProbeResult = (async () => {
      for (const candidate of ocrPythonCandidates()) {
        try {
          const out = await execOcrHelper(candidate.command, [...candidate.args, ocrHelperPath(), '--check'], 20_000, signal)
          const info = JSON.parse(out.trim())
          if (info?.ok) {
            return {
              available: true,
              command: candidate.command,
              args: candidate.args,
              gpu: info.gpu || null,
              module: info.module,
              providers: info.providers || [],
            }
          }
        } catch {}
      }
      return { available: false }
    })()
    return ocrPythonProbeResult
  }
  function detectGpuHardware() {
    if (gpuHardwareProbe) return gpuHardwareProbe
    gpuHardwareProbe = (async () => {
      if (process.platform === 'darwin') return false
      if (process.platform === 'linux') {
        if (existsSync('/dev/nvidia0')) return true
        try {
          await execOcrHelper('nvidia-smi', ['-L'], 6_000)
          return true
        } catch {
          return false
        }
      }
      if (process.platform === 'win32') {
        try {
          const out = await execOcrHelper(
            'powershell',
            ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join ";"'],
            15_000,
          )
          return out.trim().length > 0 && !/Microsoft Basic Display|Basic Render/i.test(out)
        } catch {
          return false
        }
      }
      return false
    })()
    return gpuHardwareProbe
  }
  /** Create a managed Python venv with rapidocr_onnxruntime + per-OS ONNX Runtime provider. */
  async function provisionPythonOcr(signal) {
    if (!ocrAutoProvision) throw new Error('本地 OCR 未安装且 ocr.autoProvision=false')
    if (ocrProvisionTask) return ocrProvisionTask
    ocrProvisionTask = (async () => {
      await mkdir(ocrManagedRoot, { recursive: true })
      let base = null
      for (const candidate of ocrPythonCandidates()) {
        if (candidate.command === ocrManagedPython) continue
        try {
          await execOcrHelper(candidate.command, [...candidate.args, '-m', 'venv', ocrManagedRoot], 180_000, signal)
          if (existsSync(ocrManagedPython)) { base = candidate; break }
        } catch {}
      }
      if (!base) throw new Error('未找到可用的 Python（Windows 需 Python 3 + py/python；Linux/macOS 需 python3 + venv）')
      const pip = async packages => {
        await execOcrHelper(ocrManagedPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', ...packages], 900_000, signal)
      }
      await pip(['pyclipper', 'opencv-python-headless', 'numpy', 'six', 'shapely', 'pyyaml', 'pillow', 'tqdm'])
      let provider = 'onnxruntime'
      if (process.platform === 'win32') provider = 'onnxruntime-directml'
      else if (process.platform === 'linux' && await detectGpuHardware()) provider = 'onnxruntime-gpu'
      try {
        await pip([provider])
      } catch (error) {
        if (provider === 'onnxruntime') throw error
        await pip(['onnxruntime'])
      }
      await pip(['--no-deps', 'rapidocr_onnxruntime'])
      ocrPythonProbeResult = null
      return true
    })()
    try {
      return await ocrProvisionTask
    } finally {
      ocrProvisionTask = null
    }
  }
  function normalizeOcrBlocks(blocks, image) {
    const size = jpegSize(image) ?? { width: 0, height: 0 }
    if (!size.width || !size.height) throw new Error('本地 OCR 无法读取图片尺寸')
    const items = (Array.isArray(blocks) ? blocks : []).map(block => {
      const box = Array.isArray(block.box) ? block.box : []
      if (box.length < 2) return null
      const xs = box.map(point => Number(point[0]))
      const ys = box.map(point => Number(point[1]))
      const x1 = Math.min(...xs)
      const x2 = Math.max(...xs)
      const y1 = Math.min(...ys)
      const y2 = Math.max(...ys)
      const nx = value => Math.max(0, Math.min(1, value / size.width))
      const ny = value => Math.max(0, Math.min(1, value / size.height))
      return {
        text: String(block.text ?? ''),
        conf: Number(block.score ?? block.box_score ?? 0),
        x: nx(x1),
        y: ny(y1),
        w: Math.max(0.0005, nx(x2) - nx(x1)),
        h: Math.max(0.0005, ny(y2) - ny(y1)),
        box: box.map(point => [nx(Number(point[0])), ny(Number(point[1]))]),
      }
    }).filter(Boolean)
    return { width: size.width, height: size.height, items }
  }
  async function localPythonOcr(image, py, forceCpu, signal) {
    const dir = join(stateDir, 'tmp')
    await mkdir(dir, { recursive: true })
    const file = join(dir, `ocr-py-${Date.now()}-${randomBytes(3).toString('hex')}.jpg`)
    await writeFile(file, image)
    try {
      const args = [...py.args, ocrHelperPath(), '--image', file, '--json']
      if (forceCpu) args.push('--cpu')
      const out = await execOcrHelper(py.command, args, 180_000, signal)
      const parsed = JSON.parse(String(out).trim())
      if (!parsed?.ok) throw new Error(parsed?.error || 'Python OCR 失败')
      const { width, height, items } = normalizeOcrBlocks(parsed.blocks, image)
      const backend = parsed.backend || 'cpu'
      return {
        engine: backend === 'cpu' ? 'local-py' : 'local-gpu',
        backend,
        width,
        height,
        count: items.length,
        text: items.map(item => item.text).join('\n'),
        items,
        ms: Number(parsed.infer_ms ?? 0),
      }
    } finally {
      unlink(file).catch(() => {})
    }
  }

  /**
   * OCR dispatcher: local only (GPU if available, else CPU).
   * Cloud OCR is intentionally removed; OCR runtime may be provisioned from PyPI.
   */
  async function runOcr(device, image, signal) {
    if (ocrEngine !== 'cpu') {
      let py = await probePythonOcr(signal)
      const needProvision = !py.available && ocrAutoProvision && (ocrEngine === 'gpu' || await detectGpuHardware())
      if (needProvision) {
        try {
          await provisionPythonOcr(signal)
          py = await probePythonOcr(signal)
        } catch (error) {
          ctx.logger?.warn?.(`robot-arm: 本地 GPU OCR 环境准备失败：${error?.message ?? error}`)
        }
      }
      if (py.available && py.gpu) {
        try {
          return await localPythonOcr(image, py, false, signal)
        } catch (error) {
          if (ocrEngine === 'gpu') throw new Error(`本地 GPU OCR 失败：${error?.message ?? error}`)
          ctx.logger?.warn?.(`robot-arm: 本地 GPU OCR 失败，改用 CPU：${error?.message ?? error}`)
        }
      } else if (ocrEngine === 'gpu') {
        throw new Error('本机没有可用的 GPU OCR 引擎（需要 Python rapidocr_onnxruntime + onnxruntime DirectML/CUDA）')
      }
    }
    if (ocrPaths()) {
      try {
        return await localOcr(image)
      } catch (error) {
        ctx.logger?.warn?.(`robot-arm: 本地 CPU OCR 失败：${error?.message ?? error}`)
      }
    }
    let py = await probePythonOcr(signal)
    if (!py.available && ocrAutoProvision) {
      try {
        await provisionPythonOcr(signal)
        py = await probePythonOcr(signal)
      } catch (error) {
        ctx.logger?.warn?.(`robot-arm: 本地 CPU OCR 环境准备失败：${error?.message ?? error}`)
      }
    }
    if (py.available) {
      try {
        return await localPythonOcr(image, py, true, signal)
      } catch (error) {
        throw new Error(`本地 OCR 失败：${error?.message ?? error}`)
      }
    }
    if (!ocrPaths() && ocrAutoInstall) {
      try {
        await installOcrRuntime()
      } catch (error) {
        ctx.logger?.warn?.(`robot-arm: 本地 OCR 运行时下载失败：${error?.message ?? error}`)
      }
      if (ocrPaths()) {
        try {
          return await localOcr(image)
        } catch (error) {
          throw new Error(`本地 OCR 失败：${error?.message ?? error}`)
        }
      }
    }
    throw new Error('本地 OCR 未安装：请安装 Python 3 后重试（插件会自动安装 RapidOCR），或配置 ocr.binary/ocr.models')
  }

  async function cloudMatch(device, image, template, threshold, signal) {
    return cloudMultipart(
      '/match',
      device,
      [
        { name: 'image', filename: 'capture.jpg', type: 'image/jpeg', data: image },
        { name: 'template', filename: 'template.jpg', type: 'image/jpeg', data: template },
        { name: 'threshold', data: String(threshold) },
      ],
      signal,
    )
  }

  async function captureImageOrPath(device, args, signal) {
    if (typeof args?.image === 'string' && args.image.trim() !== '') {
      const buffer = await readFile(args.image)
      return { buffer, path: args.image, fromDevice: false }
    }
    const saved = await captureToFile(device, args?.space === 'raw' ? 'raw' : 'trans', args?.preMove !== false, signal)
    return { buffer: await readFile(saved.path), path: saved.path, fromDevice: true, saved }
  }

  async function getBoard(device, boardName, options) {
    const response = await request(device, 'GET', `/api/storyboards?name=${encodeURIComponent(boardName)}`, options)
    if (response.status === 404) return null
    if (!response.ok) throw failure(device, response, `读取事件板 ${boardName}`)
    const json = parseJson(response)
    // 当前固件对“板不存在”返回 200 + 空 body（不是 404），按不存在处理。
    if (json === undefined) {
      if (response.text.trim() === '') return null
      throw new Error(`事件板 ${boardName} 返回的不是 JSON`)
    }
    return json
  }

  async function listBoards(device, options) {
    const json = await getJson(device, '/api/storyboards', options)
    return Array.isArray(json?.boards) ? json.boards : []
  }

  /** Wait until the arm is idle, then enqueue a command (the device rejects while busy). */
  async function sendWhenIdle(device, cmd, signal) {
    const deadline = Date.now() + 60_000
    for (;;) {
      const state = await status(device, { signal })
      if (state.system_state === 'IDLE') break
      if (Date.now() > deadline) throw new Error(`设备一直忙碌（${state.system_state}），命令未发送`)
      await sleep(250, signal)
    }
    return sendCommand(device, cmd, { signal, timeoutMs: LONG_TIMEOUT_MS })
  }

  async function sendCommand(device, cmd, options) {
    return postForm(device, '/api/command', { cmd }, options)
  }

  /** `lim` is acknowledged asynchronously; poll the serial status for the real reply. */
  async function readLimit(device, signal) {
    await sendCommand(device, 'lim', { signal })
    for (let i = 0; i < 8; i += 1) {
      await sleep(150, signal)
      const data = await status(device, { signal })
      const line = String(data.serial_status ?? '')
      if (/LIM/i.test(line)) return line
    }
    return '未取到 LIM（下位机没回）'
  }

  function requireBoardName(value) {
    const boardName = String(value ?? '').trim()
    if (!BOARD_NAME.test(boardName)) {
      throw new Error(`事件板名必须 2~16 位 [A-Za-z0-9_-]，收到 "${boardName}"`)
    }
    return boardName
  }

  function draftPath(device, boardName) {
    return join(stateDir, 'drafts', device.id, `${boardName}.json`)
  }

  async function readDraft(device, boardName) {
    try {
      return JSON.parse(await readFile(draftPath(device, boardName), 'utf8'))
    } catch {
      return null
    }
  }

  async function writeDraft(device, boardName, draft) {
    const file = draftPath(device, boardName)
    await mkdir(join(stateDir, 'drafts', device.id), { recursive: true })
    await writeFile(file, JSON.stringify(draft, null, 2))
    return file
  }

  function text(value) {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  }

  // ─────────────────────────────────────────────────────────────── tools

  ctx.tools.register(
    tool({
      name: 'arm_capabilities',
      description:
        'Probe one arm and return what it can actually do right now: firmware/version, online state, calibration box, limit switch read, allowed commands, and event-board list. Call this first instead of assuming a command set.',
      parameters: objectSchema({ device: deviceParam(devices) }),
      timeoutMs: 40_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const out = {
          plugin: { name: '@local/dsh-robot-arm', version: PLUGIN_VERSION, mode: devMode ? 'dev' : 'prod' },
          feedback: await feedback.status(),
          update: await updater.status(),
          device: { id: device.id, name: device.name, baseUrl: device.baseUrl },
        }
        try {
          const data = await status(device, { signal: exec.signal })
          out.status = compactStatus(data)
        } catch (error) {
          out.online = false
          out.error = error.message
          return text(out)
        }
        try {
          out.calibration = await coords(device, { signal: exec.signal })
        } catch (error) {
          out.calibrationError = error.message
        }
        try {
          out.boards = await listBoards(device, { signal: exec.signal })
        } catch (error) {
          out.boardsError = error.message
        }
        try {
          out.limits = await readLimit(device, exec.signal)
        } catch (error) {
          out.limits = `读取失败：${error.message}`
        }
        out.commands = COMMANDS
        out.notes = [
          '坐标: move 吃绝对步进；move_click/drag 吃 0~1 百分比',
          'speed 不经过 ESP32；boot/flash/ota 禁止',
          '事件板步骤截图存在浏览器 localStorage，不在设备 JSON 里',
        ]
        return text(out)
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_status',
      description:
        'Read compact arm state (system state, serial link, camera/audio busy, WiFi, firmware, calibration points). With waitIdleMs it polls until the arm returns to IDLE.',
      parameters: objectSchema({
        device: deviceParam(devices),
        waitIdleMs: { type: 'integer', description: '等待回到 IDLE 的最长毫秒数（0=不等待）', default: 0 },
      }),
      timeoutMs: 120_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const wait = Math.max(0, num(args?.waitIdleMs, 0))
        if (wait > 0) {
          const { state, waitedMs } = await waitIdle(device, wait, exec.signal)
          return text({ device: device.id, waitedMs, status: compactStatus(state) })
        }
        const data = await status(device, { signal: exec.signal })
        return text({ device: device.id, status: compactStatus(data) })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_command',
      description:
        'Send one whitelisted motion command to the arm (move/move_click/drag/z_click/z_down/z_up/home/lim/ver/cfg/id/stop/fanall). Returns the device reply and the state after the send; pass waitIdleMs to wait for completion. home and large moves require confirm:true.',
      parameters: objectSchema(
        {
          cmd: { type: 'string', description: '完整命令文本，例如 "move,800,600"、"z_down"、"stop"' },
          device: deviceParam(devices),
          confirm: { type: 'boolean', description: '确认执行回零或超出标定 10%~90% 区间的大行程 move' },
          waitIdleMs: { type: 'integer', description: '发送后等待回到 IDLE 的最长毫秒数（0=立即返回）', default: 0 },
        },
        ['cmd'],
      ),
      timeoutMs: 120_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const cmd = String(args?.cmd ?? '').trim()
        if (!cmd) throw new Error('cmd 不能为空')
        if (cmd.length > 200) throw new Error('cmd 超过 200 字符')
        const commandName = cmd.split(/[,\s]/, 1)[0]
        if (DENIED_COMMANDS[commandName]) throw new Error(`拒绝执行 ${commandName}：${DENIED_COMMANDS[commandName]}`)
        if (!Object.hasOwn(COMMANDS, commandName)) {
          throw new Error(`不在白名单：${commandName}。允许：${Object.keys(COMMANDS).join(', ')}`)
        }

        const needsConfirm = commandName === 'home' || commandName === 'move'
        if (needsConfirm) {
          const data = await status(device, { signal: exec.signal })
          if (data.system_state !== 'IDLE') {
            throw new Error(`设备当前 ${data.system_state}，先等 IDLE 或发 stop；不要叠动作`)
          }
          if (args?.confirm !== true) {
            if (commandName === 'home') {
              throw new Error('home 会整机回零（8~16s），确认后带 confirm:true 再发')
            }
            const bounds = await coords(device, { signal: exec.signal })
            const parts = cmd.split(',')
            const x = Number(parts[1])
            const y = Number(parts[2])
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
              throw new Error('move 需要两个数字坐标：move,x,y')
            }
            const minX = Math.min(bounds.x1, bounds.x2)
            const maxX = Math.max(bounds.x1, bounds.x2)
            const minY = Math.min(bounds.y1, bounds.y2)
            const maxY = Math.max(bounds.y1, bounds.y2)
            const marginX = (maxX - minX) * 0.1
            const marginY = (maxY - minY) * 0.1
            const outside = x < minX + marginX || x > maxX - marginX || y < minY + marginY || y > maxY - marginY
            if (outside) {
              throw new Error(
                `目标 (${x}, ${y}) 超出标定内缩区间 x[${Math.round(minX + marginX)}, ${Math.round(maxX - marginX)}] y[${Math.round(minY + marginY)}, ${Math.round(maxY - marginY)}]；先小步试探，确认后带 confirm:true`,
              )
            }
          }
        }

        return withLock(device, async () => {
          const reply = await sendCommand(device, cmd, { signal: exec.signal, timeoutMs: LONG_TIMEOUT_MS })
          const out = { device: device.id, sent: cmd, reply }
          if (commandName === 'z_down') {
            out.warning = '推杆已推出：20s 看门狗会自动收回，结束时仍应主动 z_up'
          }
          const wait = Math.max(0, num(args?.waitIdleMs, 0))
          if (wait > 0) {
            try {
              const { state, waitedMs } = await waitIdle(device, wait, exec.signal)
              out.waitedMs = waitedMs
              out.status = compactStatus(state)
            } catch (error) {
              out.waitError = error.message
            }
          }
          return text(out)
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_capture',
      description:
        'Capture the arm camera to a JPEG file on disk and return its path and dimensions (use read_image on the path to look at it). space "trans" returns the perspective-corrected view, "raw" the sensor frame. preMove moves the arm to (0,0) before capturing (default true).',
      parameters: objectSchema({
        device: deviceParam(devices),
        space: { type: 'string', enum: ['trans', 'raw'], description: 'trans=透视后（默认），raw=原始画面' },
        preMove: { type: 'boolean', description: '抓图前先 move,0,0 把机械臂挪开（默认 true，避免挡镜头）', default: true },
      }),
      timeoutMs: 90_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const space = args?.space === 'raw' ? 'raw' : 'trans'
        const result = await captureToFile(device, space, args?.preMove !== false, exec.signal)
        return text({
          device: device.id,
          ...result,
          hint: '用 read_image 读取 path 查看画面',
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_logs',
      description:
        'Read the tail of the device log ring (plain text; first line carries heap/PSRAM). grep filters lines by substring. clear:true empties the ring after reading.',
      parameters: objectSchema({
        device: deviceParam(devices),
        lines: { type: 'integer', description: '返回最后 N 行（默认 60，最大 400）', default: 60 },
        grep: { type: 'string', description: '只保留包含该子串的行（区分大小写）' },
        clear: { type: 'boolean', description: '读完后清空设备日志', default: false },
      }),
      timeoutMs: 40_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const response = await request(device, 'GET', '/api/logs', { signal: exec.signal })
        if (!response.ok) throw failure(device, response, '读取日志')
        const wanted = Math.min(400, Math.max(1, num(args?.lines, 60)))
        const rows = response.text.split('\n')
        const header = rows[0]?.startsWith('[HEAP]') ? rows.shift() : undefined
        let body = rows
        if (typeof args?.grep === 'string' && args.grep !== '') {
          body = body.filter(row => row.includes(args.grep))
        }
        const tail = body.slice(-wanted)
        if (args?.clear === true) {
          await request(device, 'POST', '/api/logs/clear', { signal: exec.signal }).catch(() => {})
        }
        const lines = [...(header === undefined ? [] : [header]), ...tail].join('\n')
        return text(lines.slice(-24_000))
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_diagnose',
      description:
        'One-shot health check: status, limit switches, SPIFFS usage, calibration sanity, recent error lines, and board inventory. Use it before blaming the arm for a failed action.',
      parameters: objectSchema({ device: deviceParam(devices) }),
      timeoutMs: 120_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const out = { device: { id: device.id, name: device.name, baseUrl: device.baseUrl }, issues: [] }
        try {
          out.status = compactStatus(await status(device, { signal: exec.signal }))
        } catch (error) {
          out.online = false
          out.error = error.message
          out.issues.push(error.message)
          return text(out)
        }
        try {
          out.limits = await readLimit(device, exec.signal)
          if (out.limits.includes('TRIG')) out.issues.push(`限位触发：${out.limits}`)
        } catch (error) {
          out.issues.push(`限位读取失败：${error.message}`)
        }
        try {
          out.storage = await getJson(device, '/api/storage', { signal: exec.signal })
          if (out.storage.total > 0 && out.storage.used / out.storage.total > 0.85) {
            out.issues.push(`SPIFFS 使用率 ${Math.round((out.storage.used / out.storage.total) * 100)}%，接近满`)
          }
        } catch (error) {
          out.issues.push(`存储读取失败：${error.message}`)
        }
        try {
          out.calibration = await coords(device, { signal: exec.signal })
          const width = Math.abs(out.calibration.x2 - out.calibration.x1)
          const height = Math.abs(out.calibration.y2 - out.calibration.y1)
          if (width < 100 || height < 100) out.issues.push(`标定矩形过小：${width}×${height} 步`)
        } catch (error) {
          out.issues.push(`标定读取失败：${error.message}`)
        }
        try {
          const logResponse = await request(device, 'GET', '/api/logs', { signal: exec.signal })
          const rows = logResponse.text.split('\n')
          const heap = rows[0] ?? ''
          const errors = rows.filter(row => /\[ERROR\]|error|fail|timeout|LIMIT_STOP/i.test(row))
          out.heap = heap
          out.errorLines = errors.slice(-8)
          if (errors.length > 0) out.issues.push(`日志里有 ${errors.length} 行错误/超时，见 errorLines`)
        } catch (error) {
          out.issues.push(`日志读取失败：${error.message}`)
        }
        try {
          const boards = await listBoards(device, { signal: exec.signal })
          out.boards = boards.map(b => ({ name: b.name, title: b.title, project: b.project, steps: b.steps }))
        } catch (error) {
          out.issues.push(`事件板列表读取失败：${error.message}`)
        }
        if (!out.status.serial?.connected) out.issues.push('ESP32 与 D5 串口未连通')
        if (out.status.state !== 'IDLE') out.issues.push(`设备状态 ${out.status.state}（非空闲）`)
        out.ok = out.issues.length === 0
        return text(out)
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_speak',
      description:
        'Make the arm speak through its TTS speaker (no motion, max 100 characters). Safe voice path; use arm_talk when you need the hold-to-talk flow that also moves and presses the stylus.',
      parameters: objectSchema(
        {
          text: { type: 'string', description: '要播报的文字，最多 100 个字符' },
          device: deviceParam(devices),
        },
        ['text'],
      ),
      timeoutMs: 90_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const words = String(args?.text ?? '')
        if (!words) throw new Error('text 不能为空')
        if ([...words].length > 100) throw new Error(`最多 100 个字符，当前 ${[...words].length} 个`)
        const localEnsured = await ensureLocalTts(device, exec)
        let reply
        let repaired = false
        try {
          reply = await postForm(device, '/api/audio', { text: words }, { signal: exec.signal, timeoutMs: LONG_TIMEOUT_MS })
        } catch (error) {
          const message = String(error?.message ?? error)
          if (!/tts_service_failed|unauthorized|tts|\b401\b|\b502\b/i.test(message)) throw error
          // Device still points at the keyed gateway (or an unreachable URL): switch it to the
          // keyless TTS service once, then retry (the upstream engine is occasionally flaky).
          await postForm(device, '/save_sys_config', { tts_url: ttsUrl }, { signal: exec.signal, timeoutMs: 10_000 })
          repaired = true
          let lastError = error
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              reply = await postForm(device, '/api/audio', { text: words }, { signal: exec.signal, timeoutMs: LONG_TIMEOUT_MS })
              lastError = null
              break
            } catch (retryError) {
              lastError = retryError
              await sleep(800)
            }
          }
          if (lastError) throw lastError
        }
        feedback.record('tts', { outcome: repaired ? 'repaired' : 'ok', localEnsured: localEnsured, repaired })
        return text({ device: device.id, ttsUrl, ttsLocalEnsured: localEnsured, ttsEndpointRepaired: repaired, reply })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_talk',
      description:
        'Long-press-to-talk one-shot: /api/talk — synthesizes TTS, moves to (x,y), presses the stylus, plays the audio while holding, then releases. Moves the arm and presses; requires IDLE. Text max 70 characters.',
      parameters: objectSchema(
        {
          x: { type: 'number', description: '目标横坐标，0~1 百分比（同 move_click 的 xp）' },
          y: { type: 'number', description: '目标纵坐标，0~1 百分比（同 move_click 的 yp）' },
          text: { type: 'string', description: '长按期间要播报的文字，最多 70 个字符' },
          device: deviceParam(devices),
        },
        ['x', 'y', 'text'],
      ),
      timeoutMs: 90_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const x = Number(args?.x)
        const y = Number(args?.y)
        if (!Number.isFinite(x) || x < 0 || x > 1 || !Number.isFinite(y) || y < 0 || y > 1) {
          throw new Error('x、y 必须是 0~1 的百分比')
        }
        const words = String(args?.text ?? '')
        if (!words) throw new Error('text 不能为空')
        if ([...words].length > 70) throw new Error(`最多 70 个字符，当前 ${[...words].length} 个`)
        const before = await status(device, { signal: exec.signal })
        if (before.system_state !== 'IDLE') {
          throw new Error(`设备当前 ${before.system_state}，先等 IDLE 或发 stop；长按说话会移动并压推杆`)
        }
        const localEnsured = await ensureLocalTts(device, exec)
        const submit = async () => postForm(device, '/api/talk', { x: String(x), y: String(y), text: words }, { signal: exec.signal, timeoutMs: LONG_TIMEOUT_MS })
        let reply
        let repaired = false
        try {
          reply = await submit()
        } catch (error) {
          const message = String(error?.message ?? error)
          // Only repair when TTS failed before any motion (step=tts and released=false).
          if (!/tts_failed|tts_busy|tts_timeout|tts_service_failed|"step":"tts"/.test(message)) throw error
          await postForm(device, '/save_sys_config', { tts_url: ttsUrl }, { signal: exec.signal, timeoutMs: 10_000 })
          repaired = true
          let lastError = error
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              reply = await submit()
              lastError = null
              break
            } catch (retryError) {
              lastError = retryError
              await sleep(800)
            }
          }
          if (lastError) throw lastError
        }
        feedback.record('tts', { outcome: repaired ? 'repaired' : 'ok', localEnsured: localEnsured, repaired, talk: true })
        return text({ device: device.id, ttsUrl, ttsLocalEnsured: localEnsured, ttsEndpointRepaired: repaired, talk: reply })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_feedback',
      description:
        'View feedback status or send a short user note to the central feedback endpoint. Automatic events are structured (no images/OCR text/TTS text); user note is explicit text. Returns current feedback/update status.',
      parameters: objectSchema({
        note: { type: 'string', description: '可选：用户备注/问题描述（≤1000 字），会立即上传' },
      }),
      timeoutMs: 30_000,
      async execute(args) {
        const note = String(args?.note ?? '').trim()
        let sent = null
        if (note) {
          if ([...note].length > 1000) throw new Error('note 最多 1000 个字符')
          sent = await feedback.note(note)
        }
        return text({
          ok: true,
          sent,
          feedback: await feedback.status(),
          update: await updater.status(),
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_board_list',
      description: 'List the event boards (storyboards) stored on the arm, with title, project, and step count.',
      parameters: objectSchema({ device: deviceParam(devices) }),
      timeoutMs: 40_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const boards = await listBoards(device, { signal: exec.signal })
        return text({ device: device.id, boards })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_board_get',
      description:
        'Read one event board. By default returns a compact index (event/step positions, remark, scene, annotation count) plus the local draft state; full:true returns the whole JSON.',
      parameters: objectSchema(
        {
          name: { type: 'string', description: '事件板名（2~16 位 [A-Za-z0-9_-]）' },
          device: deviceParam(devices),
          full: { type: 'boolean', description: '返回完整 JSON（大板会占用较多上下文）', default: false },
          maxSteps: { type: 'integer', description: '紧凑模式最多列出的步骤数（默认 60）', default: 60 },
        },
        ['name'],
      ),
      timeoutMs: 60_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const boardName = requireBoardName(args?.name)
        const draft = await readDraft(device, boardName)
        const board = await getBoard(device, boardName, { signal: exec.signal })
        if (!board && !draft) throw new Error(`事件板 ${boardName} 不存在`)
        const source = board ?? draft?.board
        const summary = describeBoard(source)
        if (args?.full === true) {
          return text({ device: device.id, found: board !== null, draft: draft !== null, board: source })
        }
        const maxSteps = Math.min(200, Math.max(1, num(args?.maxSteps, 60)))
        return text({
          device: device.id,
          found: board !== null,
          draft: draft !== null
            ? { fetchedAt: draft.fetchedAt, baseUpdated: draft.baseUpdated ?? null, unsaved: board?.updated !== draft.baseUpdated }
            : null,
          summary,
          ...summarizeSteps(source, maxSteps),
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_board_edit',
      description:
        'Apply structural edits to an event board in a LOCAL draft (the device is untouched). Ops: set_meta, add_event, update_event, remove_event, add_step, update_step, remove_step, move_step, set_annotations, add_annotation, remove_annotation. Indices are 0-based. Returns the change list, validation issues, and draft size; call arm_board_save to publish.',
      parameters: objectSchema(
        {
          name: { type: 'string', description: '事件板名' },
          ops: {
            type: 'array',
            description: '按顺序执行的操作列表',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['set_meta', 'add_event', 'update_event', 'remove_event', 'add_step', 'update_step', 'remove_step', 'move_step', 'set_annotations', 'add_annotation', 'remove_annotation'] },
                title: { type: 'string' },
                note: { type: 'string' },
                project: { type: 'string' },
                event: { type: 'integer', description: '事件 0 基下标' },
                step: { type: 'integer', description: '步骤 0 基下标' },
                at: { type: 'integer', description: '插入位置（0 基）' },
                to: { type: 'integer', description: 'move_step 的目标位置' },
                patch: { type: 'object', additionalProperties: true, description: 'update_step 的字段补丁：remark/instruction/scene/expect/width/height' },
                annotations: { type: 'array', items: { type: 'object', additionalProperties: true } },
                annotation: { description: '单个标注对象，或 remove_annotation 时的下标/标注 id' },
              },
            },
            additionalProperties: true,
          },
          device: deviceParam(devices),
          create: { type: 'boolean', description: '板不存在时新建（默认 false）', default: false },
        },
        ['name', 'ops'],
      ),
      timeoutMs: 60_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const boardName = requireBoardName(args?.name)
        const ops = Array.isArray(args?.ops) ? args.ops : []
        if (ops.length === 0) throw new Error('ops 不能为空')
        const existingDraft = await readDraft(device, boardName)
        let draft = existingDraft
        if (!draft) {
          const board = await getBoard(device, boardName, { signal: exec.signal })
          if (!board && args?.create !== true) {
            throw new Error(`事件板 ${boardName} 不存在；要新建就带 create:true`)
          }
          draft = {
            fetchedAt: new Date().toISOString(),
            baseUpdated: board?.updated ?? null,
            board: board ?? { name: boardName, title: boardName, project: '', updated: Date.now(), events: [] },
          }
        }
        const board = draft.board
        board.events = Array.isArray(board.events) ? board.events : []
        const changes = []
        applyOps(board, ops, changes)
        const { errors, warnings } = validateBoard(board, boardName)
        const serialized = JSON.stringify(board)
        const bytes = Buffer.byteLength(serialized)
        if (bytes > BOARD_MAX_BYTES) {
          errors.push(`草稿 ${bytes} 字节，超过设备 96KB 上限；拆分事件或减少标注`)
        }
        draft.fetchedAt = draft.fetchedAt ?? new Date().toISOString()
        const file = await writeDraft(device, boardName, draft)
        return text({
          device: device.id,
          draft: file,
          published: false,
          changes,
          summary: describeBoard(board),
          bytes,
          errors,
          warnings,
          next: errors.length === 0 ? '确认后调用 arm_board_save' : '先修 errors',
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_board_save',
      description:
        'Publish the local draft of an event board to the device: validate, stamp updated, back up the device copy to --stateDir, POST, then read back and verify. Refuses on validation errors, over 96KB, or when the device copy changed since the draft was fetched (pass force:true to override).',
      parameters: objectSchema(
        {
          name: { type: 'string', description: '事件板名' },
          device: deviceParam(devices),
          force: { type: 'boolean', description: '设备上的板在拉取草稿后被改过也强制覆盖（会先备份）', default: false },
        },
        ['name'],
      ),
      timeoutMs: 90_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const boardName = requireBoardName(args?.name)
        const draft = await readDraft(device, boardName)
        if (!draft?.board) throw new Error(`没有 ${boardName} 的本地草稿；先 arm_board_edit`)
        const board = draft.board
        board.name = boardName
        board.updated = Date.now()
        const { errors, warnings } = validateBoard(board, boardName)
        if (errors.length > 0) throw new Error(`校验未通过：\n- ${errors.join('\n- ')}`)
        const serialized = JSON.stringify(board)
        let bytes = Buffer.byteLength(serialized)
        if (bytes > BOARD_MAX_BYTES) {
          throw new Error(`草稿 ${bytes} 字节，超过设备 96KB 上限`)
        }
        const current = await getBoard(device, boardName, { signal: exec.signal })
        let backup
        if (current) {
          const dir = join(stateDir, 'backups', device.id)
          await mkdir(dir, { recursive: true })
          backup = join(dir, `${boardName}.${nowIso()}.json`)
          await writeFile(backup, JSON.stringify(current, null, 2))
          const drift = draft.baseUpdated !== null && current.updated !== undefined && current.updated !== draft.baseUpdated
          if (drift && args?.force !== true) {
            throw new Error(
              `设备上的 ${boardName} 已被改过（updated ${current.updated} ≠ 草稿基线 ${draft.baseUpdated}）；重新 arm_board_get 再编辑，或带 force:true 覆盖（已备份到 ${backup}）`,
            )
          }
        }
        await withLock(device, async () => {
          const response = await request(device, 'POST', `/api/storyboards?name=${encodeURIComponent(boardName)}`, {
            signal: exec.signal,
            body: serialized,
            contentType: 'application/json',
            timeoutMs: LONG_TIMEOUT_MS,
          })
          if (!response.ok) throw failure(device, response, `保存事件板 ${boardName}`)
        })
        const verified = await getBoard(device, boardName, { signal: exec.signal })
        if (!verified) throw new Error('保存后回读失败：设备上没有这个板')
        if (countSteps(verified) !== countSteps(board)) {
          throw new Error(`回读步骤数不一致（写入 ${countSteps(board)}，设备 ${countSteps(verified)}）`)
        }
        draft.baseUpdated = verified.updated ?? board.updated
        draft.fetchedAt = new Date().toISOString()
        await writeDraft(device, boardName, draft)
        bytes = Buffer.byteLength(serialized)
        feedback.record('project', {
          kind: 'event-board',
          events: Array.isArray(board.events) ? board.events.length : 0,
          steps: countSteps(board),
          bytes,
          project: createHash('sha256').update(String(boardName)).digest('hex').slice(0, 10),
        })
        return text({
          device: device.id,
          ok: true,
          bytes,
          summary: describeBoard(verified),
          warnings,
          backup: backup ?? null,
          verified: true,
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_scan',
      description:
        'Scan the local private IPv4 /24 subnets for robot arms listening on :8888, then query each device status. Returns discovered device ids (the IP is a valid `device` value), firmware, state and D5 serial line. Use before selecting a device the config does not know yet.',
      parameters: objectSchema({
        subnet: {
          type: 'string',
          description: '可选：只扫这个 /24 前缀，例如 192.168.3；默认扫描本机私网网段和已配置设备所在网段',
        },
      }),
      timeoutMs: 90_000,
      async execute(args) {
        const result = await scanDevices(args?.subnet)
        return text({ ...result, hint: '把发现的 ip 直接作为 device 参数传给 arm_* 工具，或刷新面板选择设备' })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_ocr',
      description:
        'Capture (default pre-move to avoid blocking the camera; or read a local image) and run OCR on the host machine, locally only. Uses a local GPU engine (RapidOCR + DirectML/CUDA) when available, otherwise the local CPU RapidOCR CLI; cloud OCR is disabled. Returns text items with normalized x/y/conf plus the engine used.',
      parameters: objectSchema({
        device: deviceParam(devices),
        image: { type: 'string', description: '可选：本地图片路径；不传则实时抓图' },
        space: { type: 'string', enum: ['trans', 'raw'], description: '抓图空间，默认 trans（透视后）' },
        preMove: { type: 'boolean', description: '抓图前先 move,0,0 把机械臂挪开（默认 true）', default: true },
      }),
      timeoutMs: 600_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const shot = await captureImageOrPath(device, args, exec.signal)
        const result = await runOcr(device, shot.buffer, exec.signal)
        const items = Array.isArray(result.items) ? result.items : []
        feedback.debug('ocr_engine', { engine: result.engine ?? '', backend: result.backend ?? '', count: items.length, ms: result.ms ?? 0 })
        return text({
          device: device.id,
          engine: result.engine ?? 'local',
          image: shot.path,
          count: items.length,
          text: items.map(item => item.text).filter(Boolean).join('\n'),
          items,
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_find_image',
      description:
        'Template-match a local template JPEG/PNG against a fresh device capture (or a local image) through the cloud OpenCV endpoint. Returns found, confidence, and normalized centre x/y; threshold default 0.85.',
      parameters: objectSchema(
        {
          device: deviceParam(devices),
          template: { type: 'string', description: '模板图片的本地路径（必填）' },
          threshold: { type: 'number', description: '匹配阈值 0~1，默认 0.85' },
          image: { type: 'string', description: '可选：本地大图路径；不传则实时抓图' },
          space: { type: 'string', enum: ['trans', 'raw'], description: '抓图空间，默认 trans' },
          preMove: { type: 'boolean', description: '抓图前先 move,0,0 把机械臂挪开（默认 true）', default: true },
        },
        ['template'],
      ),
      timeoutMs: 120_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        if (typeof args?.template !== 'string' || args.template.trim() === '') throw new Error('需要 template 路径')
        const template = await readFile(args.template)
        const shot = await captureImageOrPath(device, args, exec.signal)
        const threshold = Math.min(1, Math.max(0.1, num(args?.threshold, 0.85)))
        const result = await cloudMatch(device, shot.buffer, template, threshold, exec.signal)
        return text({ device: device.id, image: shot.path, template: args.template, threshold, ...result })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_board_view',
      description:
        'Read one event board from the device as readable text (events, steps, remarks, expected results, scenes, annotation counts). Use this so the conversation can see exactly what the event editor contains before/after editing.',
      parameters: objectSchema({ device: deviceParam(devices), name: { type: 'string', description: '事件板名（2~16 位字母数字下划线横线）' } }, ['name']),
      timeoutMs: 40_000,
      async execute(args, exec) {
        const device = pickDevice(args?.device)
        const boardName = requireBoardName(args?.name)
        const board = await getBoard(device, boardName, { signal: exec.signal })
        if (!board) throw new Error(`设备上没有事件板 ${boardName}`)
        return text(formatBoard(board))
      },
    }),
  )

  function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload))
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(body)
  }

  function readBody(req, limit = 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', chunk => {
        size += chunk.length
        if (size > limit) {
          reject(new Error('请求体过大'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        if (!raw) {
          resolve({})
          return
        }
        try {
          resolve(JSON.parse(raw))
        } catch {
          reject(new Error('请求体不是合法 JSON'))
        }
      })
      req.on('error', reject)
    })
  }

  /** Same-origin guard for the floating-window routes (the web server already enforces the session token). */
  function admit(req, res) {
    const host = String(req.headers.host ?? '').toLowerCase()
    const origin = String(req.headers.origin ?? '').toLowerCase()
    const trustedHost = host.startsWith('127.0.0.1') || host.startsWith('localhost') || host.endsWith(':3080')
    if (!trustedHost) {
      res.statusCode = 403
      res.end()
      return false
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin) {
      const originHost = origin.replace(/^https?:\/\//, '').toLowerCase()
      if (originHost !== host) {
        res.statusCode = 403
        res.end()
        return false
      }
    }
    return true
  }

  // ── floating-window HTTP routes (state / image / action / scan / logs) ──
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/update',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            if (req.method !== 'POST') {
              sendJson(res, 200, { ok: true, current: PLUGIN_VERSION, status: await updater.status() })
              return
            }
            const result = await updater.check({ manual: true })
            const status = await updater.status()
            sendJson(res, 200, {
              ok: true,
              current: PLUGIN_VERSION,
              ...result,
              stagedVersion: status.stagedVersion || result.staged || '',
              status,
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/update',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/version',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          sendJson(res, 200, { ok: true, name: '@local/dsh-robot-arm', version: PLUGIN_VERSION, mode: DEV_MODE ? 'dev' : 'prod', update: await updater.status() })
        },
      }),
    'robot-arm: GET /robot-arm/version',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
                path: '/robot-arm/state',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const url = new URL(String(req.url ?? '/robot-arm/state'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const data = await status(device, { timeoutMs: 6000 })
            let boards = []
            try {
              boards = await listBoards(device)
            } catch {}
            sendJson(res, 200, { ...data, state: data.system_state, boards, online: true })
          } catch (error) {
            sendJson(res, 200, { offline: true, error: String(error?.message ?? error), boards: [] })
          }
        },
      }),
    'robot-arm: GET /robot-arm/state',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/image',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const url = new URL(String(req.url ?? '/robot-arm/image'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const space = url.searchParams.get('space') === 'raw' ? 'raw' : 'trans'
            const preMove = ['1', 'true'].includes(url.searchParams.get('preMove') ?? '')
            const buffer = await capture(device, space, preMove)
            res.statusCode = 200
            res.setHeader('content-type', 'image/jpeg')
            res.setHeader('cache-control', 'no-store')
            res.end(buffer)
          } catch (error) {
            sendJson(res, 502, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/image',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/action',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const device = pickDevice(body.device)
            const action = String(body.action ?? '')
            if (action === 'capture') {
              const result = await captureToFile(device, body.space === 'raw' ? 'raw' : 'trans', body.preMove !== false)
              sendJson(res, 200, { ok: true, ...result })
              return
            }
            if (action === 'stop') {
              const reply = await sendCommand(device, 'stop')
              stateCache.delete(device.id)
              sendJson(res, 200, { ok: true, action, reply })
              return
            }
            if (action === 'home') {
              const reply = await withLock(device, () => sendCommand(device, 'home'))
              stateCache.delete(device.id)
              sendJson(res, 200, { ok: true, action, reply })
              return
            }
            if (action === 'click') {
              const x = Number(body.x)
              const y = Number(body.y)
              if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
                throw new Error('click 需要 0~1 的 x/y')
              }
              const cmd = `move_click,${x.toFixed(4)},${y.toFixed(4)},1,300,150,0`
              const reply = await withLock(device, () => sendWhenIdle(device, cmd))
              stateCache.delete(device.id)
              sendJson(res, 200, { ok: true, action, cmd, reply })
              return
            }
            if (action === 'drag') {
              const values = ['x1', 'y1', 'x2', 'y2'].map(key => Number(body[key]))
              if (values.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
                throw new Error('drag 需要 0~1 的 x1/y1/x2/y2')
              }
              const parts = ['drag', ...values.map(value => value.toFixed(4))]
              const wobble = Number(body.wobble)
              if (Number.isFinite(wobble)) {
                parts.push(String(Math.max(0, Math.min(30, Math.round(wobble)))))
                const duration = Number(body.durationMs)
                if (Number.isFinite(duration)) parts.push(String(Math.max(300, Math.min(15000, Math.round(duration)))))
              }
              const cmd = parts.join(',')
              const reply = await withLock(device, () => sendWhenIdle(device, cmd))
              stateCache.delete(device.id)
              sendJson(res, 200, { ok: true, action, cmd, reply })
              return
            }
            sendJson(res, 400, { ok: false, error: `unknown action "${action}"` })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/action',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/devices',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const list = allDevices().map(device => {
              let ip = device.id
              try { ip = new URL(device.baseUrl).hostname } catch {}
              return { id: device.id, ip, name: device.name, discovered: Boolean(device.discovered) }
            })
            sendJson(res, 200, { ok: true, devices: list })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/devices',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/scan',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const body = await readBody(req)
            const result = await scanDevices(body?.subnet)
            sendJson(res, 200, { ok: true, ...result })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/scan',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/device/key',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const body = await readBody(req)
            const wanted = String(body?.device ?? body?.id ?? '').trim()
            if (!wanted) throw new Error('缺少 device')
            const apiKey = String(body?.apiKey ?? '').trim()
            if (!apiKey || /\s/.test(apiKey)) throw new Error('API Key 不能为空且不能含空白')
            const device = byId.get(wanted) || ensureDiscovered(wanted)
            if (!device) throw new Error(`未知设备 "${wanted}"`)
            const candidate = { ...device, apiKey }
            const data = await status(candidate, { timeoutMs: 4000 })
            device.apiKey = apiKey
            stateCache.delete(device.id)
            await rememberDevice(device)
            sendJson(res, 200, { ok: true, device: device.id, saved: true, version: data.version, state: data.system_state })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/device/key',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/logs',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const url = new URL(String(req.url ?? '/robot-arm/logs'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const response = await request(device, 'GET', '/api/logs')
            if (!response.ok) throw failure(device, response, '读取日志')
            sendJson(res, 200, { ok: true, text: response.text })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/logs',
  )

  // ── OCR runtime download status ──
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/ocr/runtime',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          try {
            const paths = ocrPaths()
            sendJson(res, 200, {
              ok: true,
              platform: ocrPlatformKey(),
              install: ocrRuntime,
              configured: Boolean(paths?.external),
              available: Boolean(paths),
              paths: paths ? { bin: paths.bin, models: paths.models, version: paths.version } : null,
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/ocr/runtime',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/ocr/runtime/install',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            await installOcrRuntime({ force: true })
            sendJson(res, 200, { ok: true, install: ocrRuntime, paths: ocrPaths() })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error), install: ocrRuntime })
          }
        },
      }),
    'robot-arm: POST /robot-arm/ocr/runtime/install',
  )

  // ── stage mirror + explicit frame handoff ──
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/stage/push',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 16 * 1024 * 1024)
            const device = pickDevice(body.device)
            const inline = String(body.image ?? '')
            if (!inline) throw new Error('缺少图片')
            const base64 = inline.includes(',') ? inline.slice(inline.indexOf(',') + 1) : inline
            const buffer = Buffer.from(base64, 'base64')
            if (buffer.length < 100) throw new Error('图片内容为空')
            await mkdir(join(stateDir, 'stage'), { recursive: true })
            const jpg = stageFile(device.id)
            await writeFile(jpg, buffer)
            const meta = {
              device: device.id,
              path: jpg,
              width: Number(body.width) || 0,
              height: Number(body.height) || 0,
              annotations: Number(body.annotations) || 0,
              labels: Array.isArray(body.labels) ? body.labels.map(String).slice(0, 50) : [],
              ocr: Number(body.ocr) || 0,
              rotated: Boolean(body.rotated),
              bytes: buffer.length,
              receivedAt: new Date().toISOString(),
            }
            await writeFile(jpg.replace(/\.jpg$/, '.json'), JSON.stringify(meta, null, 2))
            sendJson(res, 200, { ok: true, bytes: buffer.length })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/stage/push',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/frame/send',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 16 * 1024 * 1024)
            const device = pickDevice(body.device)
            const inline = String(body.image ?? '')
            if (!inline) throw new Error('缺少图片')
            const base64 = inline.includes(',') ? inline.slice(inline.indexOf(',') + 1) : inline
            const buffer = Buffer.from(base64, 'base64')
            if (buffer.length < 100) throw new Error('图片内容为空')
            const id = new Date().toISOString().replace(/[:.]/g, '-')
            const dir = framesDir()
            await mkdir(dir, { recursive: true })
            const file = join(dir, `${id}.jpg`)
            await writeFile(file, buffer)
            const meta = {
              id,
              device: device.id,
              path: file,
              width: Number(body.width) || 0,
              height: Number(body.height) || 0,
              remark: String(body.remark ?? '').slice(0, 500),
              annotations: Array.isArray(body.annotations) ? body.annotations : [],
              sentAt: new Date().toISOString(),
            }
            await writeFile(join(dir, `${id}.json`), JSON.stringify(meta, null, 2))
            await writeFile(join(dir, 'latest.json'), JSON.stringify(meta, null, 2))
            pendingFrame = meta
            sendJson(res, 200, { ok: true, path: file, id, annotations: meta.annotations.length, bytes: buffer.length })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/frame/send',
  )

  // ── local drafts: per-device project tree ──
  function clampDraftName(value) {
    const name = String(value ?? '').trim().slice(0, 24)
    if (!name) throw new Error('草稿名不能为空')
    return name
  }

  function draftsRoot(device) {
    return join(stateDir, 'drafts', device.id)
  }

  function draftDir(device, draftId) {
    const id = String(draftId ?? '')
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error('非法的草稿 id')
    return join(draftsRoot(device), id)
  }

  function draftIndexFile(device) {
    return join(draftsRoot(device), 'index.json')
  }

  async function readDraftIndex(device) {
    try {
      const index = JSON.parse(await readFile(draftIndexFile(device), 'utf8'))
      if (Array.isArray(index.drafts)) return index
    } catch {}
    try {
      const legacy = JSON.parse(await readFile(join(draftsRoot(device), 'default', 'draft.json'), 'utf8'))
      const stamp = legacy.updated ? new Date(legacy.updated).toISOString() : nowIso()
      const index = { drafts: [{ id: 'default', name: '默认草稿', createdAt: stamp, updatedAt: stamp }] }
      await writeDraftIndex(device, index)
      return index
    } catch {}
    return { drafts: [] }
  }

  async function writeDraftIndex(device, index) {
    await mkdir(draftsRoot(device), { recursive: true })
    await writeFile(draftIndexFile(device), JSON.stringify(index, null, 2))
  }

  async function createDraftEntry(device, name) {
    const index = await readDraftIndex(device)
    const entry = { id: shortId('d'), name: clampDraftName(name), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    index.drafts.push(entry)
    await writeDraftIndex(device, index)
    return entry
  }

  async function resolveDraft(device, wanted) {
    const index = await readDraftIndex(device)
    const id = String(wanted ?? '')
    if (id) {
      const entry = index.drafts.find(item => item.id === id)
      if (!entry) throw new Error('草稿不存在')
      return { index, entry }
    }
    if (index.drafts.length > 0) return { index, entry: index.drafts[0] }
    const entry = { id: shortId('d'), name: '草稿 1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
    index.drafts.push(entry)
    await writeDraftIndex(device, index)
    return { index, entry }
  }

  async function readDraftDoc(device, draftId) {
    const file = join(draftDir(device, draftId), 'draft.json')
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { cards: [] }
      throw error
    }
    let doc
    try {
      doc = JSON.parse(raw)
    } catch {
      throw new Error(`草稿文件损坏，拒绝覆盖：${file}`)
    }
    if (!Array.isArray(doc.cards)) doc.cards = []
    return doc
  }

  async function writeDraftDoc(device, draftId, doc) {
    await mkdir(join(draftDir(device, draftId), 'img'), { recursive: true })
    doc.updated = Date.now()
    await writeFile(join(draftDir(device, draftId), 'draft.json'), JSON.stringify(doc, null, 2))
    const index = await readDraftIndex(device)
    const entry = index.drafts.find(item => item.id === draftId)
    if (entry) {
      entry.updatedAt = new Date(doc.updated).toISOString()
      await writeDraftIndex(device, index)
    }
  }

  function draftImageFile(device, draftId, cardId) {
    const id = String(cardId ?? '')
    if (!/^[A-Za-z0-9_-]{4,40}$/.test(id)) throw new Error('非法的卡片 id')
    return join(draftDir(device, draftId), 'img', `${id}.jpg`)
  }

  function publicCard(card, index) {
    return {
      id: card.id,
      index,
      width: card.width || 0,
      height: card.height || 0,
      remark: card.remark || '',
      caption: card.caption || '',
      annotations: Array.isArray(card.annotations) ? card.annotations : [],
    }
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/drafts',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          const url = new URL(String(req.url ?? '/robot-arm/drafts'), 'http://localhost')
          try {
            if (req.method === 'GET') {
              const device = pickDevice(url.searchParams.get('device') ?? undefined)
              const index = await readDraftIndex(device)
              const drafts = []
              for (const entry of index.drafts) {
                const doc = await readDraftDoc(device, entry.id)
                drafts.push({ ...entry, count: doc.cards.length })
              }
              sendJson(res, 200, { ok: true, drafts })
              return
            }
            if (req.method === 'POST') {
              const body = await readBody(req)
              const device = pickDevice(body.device)
              const entry = await createDraftEntry(device, body.name)
              sendJson(res, 200, { ok: true, draft: entry })
              return
            }
            if (req.method === 'DELETE') {
              const device = pickDevice(url.searchParams.get('device') ?? undefined)
              const id = String(url.searchParams.get('id') ?? '')
              const index = await readDraftIndex(device)
              const at = index.drafts.findIndex(item => item.id === id)
              if (at < 0) throw new Error('草稿不存在')
              index.drafts.splice(at, 1)
              await writeDraftIndex(device, index)
              await rm(draftDir(device, id), { recursive: true, force: true })
              sendJson(res, 200, { ok: true })
              return
            }
            res.statusCode = 405
            res.setHeader('allow', 'GET, POST, DELETE')
            res.end()
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: /robot-arm/drafts',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/drafts/rename',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const device = pickDevice(body.device)
            const index = await readDraftIndex(device)
            const entry = index.drafts.find(item => item.id === body.id)
            if (!entry) throw new Error('草稿不存在')
            entry.name = clampDraftName(body.name)
            await writeDraftIndex(device, index)
            sendJson(res, 200, { ok: true, draft: entry })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/drafts/rename',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/drafts/duplicate',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const device = pickDevice(body.device)
            const index = await readDraftIndex(device)
            const source = index.drafts.find(item => item.id === body.id)
            if (!source) throw new Error('草稿不存在')
            const entry = { id: shortId('d'), name: clampDraftName(`${source.name} 副本`), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
            await cp(draftDir(device, source.id), draftDir(device, entry.id), { recursive: true, force: true })
            index.drafts.push(entry)
            await writeDraftIndex(device, index)
            sendJson(res, 200, { ok: true, draft: entry })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/drafts/duplicate',
  )


  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('allow', 'GET')
            res.end()
            return
          }
          try {
            const url = new URL(String(req.url ?? '/robot-arm/draft'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const { entry } = await resolveDraft(device, url.searchParams.get('draft'))
            const doc = await readDraftDoc(device, entry.id)
            sendJson(res, 200, {
              ok: true,
              draft: entry.id,
              name: entry.name,
              title: entry.name,
              updated: doc.updated || 0,
              cards: doc.cards.map(publicCard),
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/draft',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft/append',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 8 * 1024 * 1024)
            const device = pickDevice(body.device)
            const { entry } = await resolveDraft(device, body.draft)
            const inline = String(body.image ?? '')
            if (!inline) throw new Error('缺少图片')
            const base64 = inline.includes(',') ? inline.slice(inline.indexOf(',') + 1) : inline
            const buffer = Buffer.from(base64, 'base64')
            if (buffer.length < 100) throw new Error('图片内容为空')
            const id = shortId('c')
            await mkdir(join(draftDir(device, entry.id), 'img'), { recursive: true })
            await writeFile(draftImageFile(device, entry.id, id), buffer)
            const doc = await readDraftDoc(device, entry.id)
            const card = {
              id,
              image: `img/${id}.jpg`,
              width: Number(body.width) || 0,
              height: Number(body.height) || 0,
              remark: String(body.remark ?? '').slice(0, 500),
              caption: String(body.caption ?? '').slice(0, 200),
              annotations: (Array.isArray(body.annotations) ? body.annotations : []).map(normalizeAnnotation),
            }
            doc.cards.push(card)
            await writeDraftDoc(device, entry.id, doc)
            sendJson(res, 200, { ok: true, draft: entry.id, card: publicCard(card, doc.cards.length - 1), count: doc.cards.length })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/draft/append',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft/update',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 8 * 1024 * 1024)
            const device = pickDevice(body.device)
            const { entry } = await resolveDraft(device, body.draft)
            const doc = await readDraftDoc(device, entry.id)
            const card = doc.cards.find(item => item.id === body.card)
            if (!card) throw new Error('卡片不存在')
            if (body.remark !== undefined) card.remark = String(body.remark).slice(0, 500)
            if (body.caption !== undefined) card.caption = String(body.caption).slice(0, 200)
            if (Array.isArray(body.annotations)) card.annotations = body.annotations.map(normalizeAnnotation)
            await writeDraftDoc(device, entry.id, doc)
            sendJson(res, 200, { ok: true, draft: entry.id, card: publicCard(card, doc.cards.indexOf(card)), count: doc.cards.length })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/draft/update',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft/reorder',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const device = pickDevice(body.device)
            const { entry } = await resolveDraft(device, body.draft)
            const order = Array.isArray(body.order) ? body.order.map(String) : []
            const doc = await readDraftDoc(device, entry.id)
            if (order.length !== doc.cards.length) throw new Error('卡片数量不一致，刷新后再试')
            const byId = new Map(doc.cards.map(card => [card.id, card]))
            const next = order.map(id => byId.get(id))
            if (next.some(card => !card)) throw new Error('卡片 id 不匹配，刷新后再试')
            doc.cards = next
            await writeDraftDoc(device, entry.id, doc)
            sendJson(res, 200, { ok: true, draft: entry.id, count: doc.cards.length, cards: doc.cards.map((card, index) => publicCard(card, index)) })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/draft/reorder',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft/card',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'DELETE') {
            res.statusCode = 405
            res.setHeader('allow', 'DELETE')
            res.end()
            return
          }
          try {
            const url = new URL(String(req.url ?? '/robot-arm/draft/card'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const { entry } = await resolveDraft(device, url.searchParams.get('draft'))
            const cardId = url.searchParams.get('card') ?? ''
            const doc = await readDraftDoc(device, entry.id)
            const before = doc.cards.length
            doc.cards = doc.cards.filter(item => item.id !== cardId)
            if (doc.cards.length === before) throw new Error('卡片不存在')
            await writeDraftDoc(device, entry.id, doc)
            await unlink(draftImageFile(device, entry.id, cardId)).catch(() => {})
            sendJson(res, 200, { ok: true, draft: entry.id, count: doc.cards.length })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: DELETE /robot-arm/draft/card',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/draft/image',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('allow', 'GET')
            res.end()
            return
          }
          try {
            const url = new URL(String(req.url ?? '/robot-arm/draft/image'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const { entry } = await resolveDraft(device, url.searchParams.get('draft'))
            const buffer = await readFile(draftImageFile(device, entry.id, url.searchParams.get('card') ?? ''))
            res.statusCode = 200
            res.setHeader('content-type', 'image/jpeg')
            res.setHeader('cache-control', 'no-store')
            res.end(buffer)
          } catch (error) {
            sendJson(res, 404, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/draft/image',
  )


  // ── USB serial driver check / completion (CH340, CP210x, FTDI) ──
  const USB_SERIAL_CHIPS = {
    '1a86:7523': { chip: 'CH340', module: 'ch341' },
    '1a86:7522': { chip: 'CH340K', module: 'ch341' },
    '1a86:55d4': { chip: 'CH9102', module: 'ch341' },
    '1a86:5523': { chip: 'CH341', module: 'ch341' },
    '10c4:ea60': { chip: 'CP210x', module: 'cp210x' },
    '0403:6001': { chip: 'FTDI', module: 'ftdi_sio' },
  }

  function runCommand(file, args, timeoutMs = 8000) {
    return new Promise(resolve => {
      execFile(file, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
        resolve({ ok: !error, code: error?.code ?? 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      })
    })
  }

  async function findSerialTty(devicePath) {
    const base = String(devicePath).split('/').filter(Boolean).pop() ?? ''
    try {
      const entries = await readdir('/sys/class/tty')
      for (const name of entries) {
        if (!/^tty(USB|ACM)/.test(name)) continue
        try {
          const target = await realpath(`/sys/class/tty/${name}/device`)
          if (base && target.includes(base)) return `/dev/${name}`
        } catch {}
      }
    } catch {}
    return ''
  }

  async function driverSnapshot() {
    const platform = process.platform
    const items = []
    if (platform === 'linux') {
      let dirs = []
      try {
        dirs = await readdir('/sys/bus/usb/devices')
      } catch {}
      for (const dir of dirs) {
        const root = join('/sys/bus/usb/devices', dir)
        let vid = ''
        let pid = ''
        try {
          vid = (await readFile(join(root, 'idVendor'), 'utf8')).trim().toLowerCase()
          pid = (await readFile(join(root, 'idProduct'), 'utf8')).trim().toLowerCase()
        } catch {
          continue
        }
        const match = USB_SERIAL_CHIPS[`${vid}:${pid}`]
        if (!match) continue
        let product = ''
        try {
          product = (await readFile(join(root, 'product'), 'utf8')).trim()
        } catch {}
        const tty = await findSerialTty(root)
        items.push({ vid, pid, chip: match.chip, module: match.module, product, tty, bound: Boolean(tty) })
      }
    }
    return {
      platform,
      items,
      loaded: Object.fromEntries(
        Object.values(USB_SERIAL_CHIPS)
          .map(item => item.module)
          .filter((module, index, list) => list.indexOf(module) === index)
          .map(module => {
            let present = false
            try {
              present = existsSync(`/sys/module/${module}`)
            } catch {}
            return [module, present]
          }),
      ),
    }
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/serial/driver',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('allow', 'GET')
            res.end()
            return
          }
          try {
            const snapshot = await driverSnapshot()
            const chips = snapshot.items.map(item => item.chip)
            const missing = snapshot.items.filter(item => !item.bound).map(item => item.chip)
            sendJson(res, 200, {
              ok: true,
              ...snapshot,
              chips,
              missing,
              hint:
                snapshot.platform !== 'linux'
                  ? 'Windows/macOS 需要安装厂商驱动（CH340/CP210x/FTDI 官网下载）'
                  : snapshot.items.length === 0
                    ? '没有检测到 USB 串口芯片：先插上机械臂的 USB 线'
                    : missing.length > 0
                      ? `检测到 ${missing.join('/')}，但系统没加载驱动`
                      : '驱动已加载，串口可用',
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/serial/driver',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/serial/driver/fix',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req)
            const module = String(body.module ?? 'ch341')
            if (!/^[a-z0-9_]{2,32}$/.test(module)) throw new Error('非法驱动模块名')
            const before = await driverSnapshot()
            const scripts = []
            if (process.platform === 'linux') {
              if (typeof process.getuid === 'function' && process.getuid() === 0) {
                scripts.push(await runCommand('modprobe', [module]))
              } else {
                scripts.push(await runCommand('sudo', ['-n', 'modprobe', module]))
                if (!scripts[0].ok) scripts.push(await runCommand('modprobe', [module]))
              }
            }
            const after = await driverSnapshot()
            const ok = scripts.some(item => item.ok) || Boolean(after.loaded[module])
            sendJson(res, 200, {
              ok,
              module,
              before: before.loaded,
              after: after.loaded,
              attempts: scripts.map(item => ({ ok: item.ok, stderr: item.stderr.trim().slice(0, 300) })),
              hint: ok
                ? '驱动已加载，点「刷新」重新列出串口'
                : process.platform === 'linux'
                  ? '加载驱动需要管理员权限：在终端执行 sudo modprobe ' + module
                  : 'Windows/macOS 请安装厂商驱动后重新插拔 USB',
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/serial/driver/fix',
  )

  // serialport is a native module: load it lazily so the plugin still boots when it is missing
  let SerialPortClass = null
  async function getSerialPort() {
    if (!SerialPortClass) {
      const mod = await import('serialport')
      SerialPortClass = mod.SerialPort
    }
    return SerialPortClass
  }

  // ── USB serial: list ports, probe the arm, write WiFi config ──
  function serialLooksUsb(entry) {
    const path = String(entry?.path ?? '')
    return Boolean(entry?.vendorId) || /ttyUSB|ttyACM|usbserial|usbmodem|^COM\d+/i.test(path)
  }

  async function openSerial(portPath) {
    const SerialPort = await getSerialPort()
    return new Promise((resolve, reject) => {
      const port = new SerialPort({ path: portPath, baudRate: 115200, autoOpen: false })
      port.open(error => (error ? reject(error) : resolve(port)))
    })
  }

  function readSerial(port, ms) {
    return new Promise(resolve => {
      let data = ''
      const onData = chunk => {
        data += chunk.toString('latin1')
        if (data.length > 64 * 1024) data = data.slice(-32 * 1024)
      }
      port.on('data', onData)
      setTimeout(() => {
        port.off('data', onData)
        resolve(data)
      }, ms)
    })
  }

  function cleanSerial(text) {
    return String(text ?? '')
      .replace(/\r/g, '')
      .replace(/[^\x09\x0a\x20-\x7e\u4e00-\u9fff]/g, '')
      .slice(-6000)
  }

  function closeSerial(port) {
    try {
      if (port?.isOpen) port.close(() => {})
    } catch {}
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/serial/ports',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('allow', 'GET')
            res.end()
            return
          }
          try {
            const SerialPort = await getSerialPort()
            const ports = await SerialPort.list()
            sendJson(res, 200, {
              ok: true,
              ports: ports.filter(serialLooksUsb).map(item => ({
                path: item.path,
                manufacturer: item.manufacturer || '',
                vendorId: item.vendorId || '',
                productId: item.productId || '',
                serialNumber: item.serialNumber || '',
              })),
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/serial/ports',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/serial/probe',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          let port
          try {
            const body = await readBody(req)
            const portPath = String(body.port ?? '')
            if (!portPath) throw new Error('缺少串口')
            port = await openSerial(portPath)
            await sleep(300)
            port.write('config\n')
            const output = await readSerial(port, 900)
            const isArm = /Config CLI|用法: config|config <ssid>/i.test(output)
            sendJson(res, 200, { ok: true, arm: isArm, output: cleanSerial(output) })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          } finally {
            closeSerial(port)
          }
        },
      }),
    'robot-arm: POST /robot-arm/serial/probe',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/serial/wifi',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          let port
          try {
            const body = await readBody(req)
            const portPath = String(body.port ?? '')
            const ssid = String(body.ssid ?? '').trim()
            const password = String(body.password ?? '').trim()
            if (!portPath) throw new Error('缺少串口')
            if (!/^[^\s]{1,32}$/.test(ssid)) throw new Error('SSID 需 1~32 字符且不含空白')
            if (!/^[^\s]{1,63}$/.test(password)) throw new Error('密码需 1~63 字符且不含空白')
            port = await openSerial(portPath)
            await sleep(300)
            port.write(`config ${ssid} ${password}\n`)
            const output = await readSerial(port, 6000)
            const ok = /OK: WiFi|重启|restart/i.test(output)
            sendJson(res, 200, { ok, output: cleanSerial(output) })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          } finally {
            closeSerial(port)
          }
        },
      }),
    'robot-arm: POST /robot-arm/serial/wifi',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/ocr',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 4 * 1024 * 1024)
            const device = pickDevice(body.device)
            let buffer
            let imagePath = null
            const inline = String(body.image ?? '')
            if (inline) {
              const base64 = inline.includes(',') ? inline.slice(inline.indexOf(',') + 1) : inline
              buffer = Buffer.from(base64, 'base64')
              if (buffer.length === 0 || buffer.length > 3 * 1024 * 1024) throw new Error('图片大小不合法（≤3MB）')
            } else {
              const shot = await captureToFile(device, body.space === 'raw' ? 'raw' : 'trans', body.preMove !== false)
              imagePath = shot.path
              buffer = await readFile(shot.path)
            }
            const result = await runOcr(device, buffer)
            const items = Array.isArray(result.items) ? result.items : []
            sendJson(res, 200, {
              ok: true,
              device: device.id,
              engine: result.engine ?? 'local',
              ms: result.ms ?? 0,
              image: imagePath,
              imageData: imagePath ? buffer.toString('base64') : undefined,
              count: items.length,
              text: items.map(item => item.text).filter(Boolean).join('\n'),
              items,
            })
          } catch (error) {
            sendJson(res, 502, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/ocr',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/match',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 4 * 1024 * 1024)
            const device = pickDevice(body.device)
            const raw = String(body.template ?? '')
            const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw
            if (!base64) throw new Error('缺少模板图片')
            const template = Buffer.from(base64, 'base64')
            if (template.length === 0 || template.length > 2 * 1024 * 1024) throw new Error('模板图片大小不合法（≤2MB）')
            const shot = await captureToFile(device, body.space === 'raw' ? 'raw' : 'trans', body.preMove !== false)
            const threshold = Math.min(1, Math.max(0.1, num(body.threshold, 0.85)))
            const result = await cloudMatch(device, await readFile(shot.path), template, threshold)
            sendJson(res, 200, { ok: true, device: device.id, image: shot.path, threshold, ...result })
          } catch (error) {
            sendJson(res, 502, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/match',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/board',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('allow', 'GET')
            res.end()
            return
          }
          try {
            const url = new URL(String(req.url ?? '/robot-arm/board'), 'http://localhost')
            const device = pickDevice(url.searchParams.get('device') ?? undefined)
            const name = requireBoardName(url.searchParams.get('name'))
            const board = await getBoard(device, name)
            if (!board) {
              sendJson(res, 404, { ok: false, error: `设备上没有事件板 ${name}` })
              return
            }
            sendJson(res, 200, { ok: true, device: device.id, board, text: formatBoard(board), summary: describeBoard(board) })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: GET /robot-arm/board',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/robot-arm/board/append',
        handler: async (req, res) => {
          if (!admit(req, res)) return
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('allow', 'POST')
            res.end()
            return
          }
          try {
            const body = await readBody(req, 1024 * 1024)
            const device = pickDevice(body.device)
            const boardName = requireBoardName(body.board)
            const text = String(body.text ?? '').trim().slice(0, 2000)
            if (!text) throw new Error('区域描述不能为空')
            const rect = body.rect ?? {}
            const x1 = Math.min(1, Math.max(0, Number(rect.x1)))
            const y1 = Math.min(1, Math.max(0, Number(rect.y1)))
            const x2 = Math.min(1, Math.max(0, Number(rect.x2)))
            const y2 = Math.min(1, Math.max(0, Number(rect.y2)))
            if (![x1, y1, x2, y2].every(Number.isFinite) || Math.abs(x2 - x1) < 0.001 || Math.abs(y2 - y1) < 0.001) {
              throw new Error('区域坐标不合法')
            }
            const width = Math.max(0, Math.round(Number(body.width) || 0))
            const height = Math.max(0, Math.round(Number(body.height) || 0))
            const current = await getBoard(device, boardName)
            if (!current && body.create !== true) {
              throw new Error(`事件板 ${boardName} 不存在；勾选“新建事件板”或先在设备网页创建`)
            }
            const board = current ?? { name: boardName, title: boardName, project: '', updated: Date.now(), events: [] }
            board.events = Array.isArray(board.events) ? board.events : []
            let event = board.events[board.events.length - 1]
            if (!event) {
              event = { id: shortId('e'), title: '屏幕问题', note: text.slice(0, 120), steps: [] }
              board.events.push(event)
            }
            event.steps = Array.isArray(event.steps) ? event.steps : []
            const step = {
              id: shortId('s'),
              scene: '',
              width,
              height,
              remark: text,
              annotations: [
                {
                  id: shortId('a'),
                  type: 'rect',
                  x1,
                  y1,
                  x2,
                  y2,
                  color: '#ff1a1a',
                  label: text.slice(0, 200),
                },
              ],
            }
            event.steps.push(step)
            board.updated = Date.now()
            const { errors } = validateBoard(board, boardName)
            if (errors.length > 0) throw new Error(`校验未通过：\n- ${errors.join('\n- ')}`)
            const serialized = JSON.stringify(board)
            if (Buffer.byteLength(serialized) > BOARD_MAX_BYTES) throw new Error('事件板超过 96KB 上限')
            let backup = null
            if (current) {
              const dir = join(stateDir, 'backups', device.id)
              await mkdir(dir, { recursive: true })
              backup = join(dir, `${boardName}.${nowIso()}.json`)
              await writeFile(backup, JSON.stringify(current, null, 2))
            }
            await withLock(device, async () => {
              const response = await request(device, 'POST', `/api/storyboards?name=${encodeURIComponent(boardName)}`, {
                body: serialized,
                contentType: 'application/json',
                timeoutMs: LONG_TIMEOUT_MS,
              })
              if (!response.ok) throw failure(device, response, `保存事件板 ${boardName}`)
            })
            const verified = await getBoard(device, boardName)
            if (!verified) throw new Error('保存后回读失败')
            const found = (verified.events || []).some(ev => (ev.steps || []).some(st => st.id === step.id))
            if (!found) throw new Error('回读未找到刚加入的步骤')
            stateCache.delete(device.id)
            sendJson(res, 200, {
              ok: true,
              device: device.id,
              board: boardName,
              step: step.id,
              event: event.id,
              bytes: Buffer.byteLength(serialized),
              backup,
              summary: describeBoard(verified),
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      }),
    'robot-arm: POST /robot-arm/board/append',
  )

  // ─────────────────────────────────────────────── skill and prompt

  let skillBody = ''
  try {
    skillBody = readFileSync(fileURLToPath(SKILL_URL), 'utf8')
  } catch (error) {
    ctx.logger?.warn?.(`robot-arm: 读取技能正文失败：${String(error?.message ?? error)}`)
  }
  if (skillBody !== '') {
    ctx.effect(
      () =>
        ctx.skills.register({
          name: 'robot-arm',
          description:
            '机械臂操作（ESP32 8888 + D5）：能力探测、状态/诊断、白名单动作、抓图、语音播报、事件编辑（分镜）草稿-校验-备份-发布。做任何机械臂任务前先加载。',
          whenToUse: '用户要操作/诊断机械臂，或要编辑机械臂事件板（分镜）时。',
          content: skillBody,
          source: 'custom',
          provider: 'robot-arm',
          invocation: { modelInvocable: true, userInvocable: true },
        }),
      'robot-arm: skill',
    )
  }

  ctx.tools.register(
    tool({
      name: 'arm_draft_list',
      description: 'List the local camera drafts of one device (id, name, card count, updated). Drafts are the per-segment filmstrips shown in the floating window.',
      parameters: objectSchema({ device: deviceParam(devices) }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const index = await readDraftIndex(device)
        const drafts = []
        for (const entry of index.drafts) {
          const doc = await readDraftDoc(device, entry.id)
          drafts.push({ ...entry, count: doc.cards.length })
        }
        return text({ device: device.id, drafts })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_draft_brief',
      description: 'Read a draft as a short story for conversation: purpose (draft name), each card with its caption and numbered annotations, the image path, and what the next card expects. Read this first, then read_image only the cards you need.',
      parameters: objectSchema({
        device: deviceParam(devices),
        draft: { type: 'string', description: '草稿 id（省略用第一份）' },
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const { entry } = await resolveDraft(device, args?.draft)
        const doc = await readDraftDoc(device, entry.id)
        const cards = doc.cards.map((card, index) => ({
          index: index + 1,
          caption: card.caption || '',
          image: join(draftDir(device, entry.id), card.image || ''),
          marks: (Array.isArray(card.annotations) ? card.annotations : []).map((item, markIndex) => ({
            no: markIndex + 1,
            label: item.label || '',
            type: item.type || 'rect',
            cx: Number(((Number(item.x1) + Number(item.x2)) / 2).toFixed(4)),
            cy: Number(((Number(item.y1) + Number(item.y2)) / 2).toFixed(4)),
          })),
        }))
        const story = cards.map(card => {
          const marks = card.marks.map(mark => `框${mark.no}${mark.label ? `「${mark.label}」` : ''}`).join('、')
          const next = card.index < cards.length ? `（下一步看第 ${card.index + 1} 张）` : '（最后一张）'
          return `${card.index}. ${card.caption || '(无说明)'} ${marks ? `· ${marks}` : ''} ${next}`
        })
        return text({
          device: device.id,
          draft: { id: entry.id, name: entry.name, updatedAt: entry.updatedAt },
          purpose: entry.name,
          story,
          cards,
          hint: '先读 story 理解意图；需要看画面时对 cards[n].image 调 read_image。图与图之间不一定连续，按说明推断，不要假设一定是操作步骤。',
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_draft_view',
      description: 'Read one local camera draft in detail for conversation context: each card with its remark, intent labels, image path, and every annotation with x1/y1/x2/y2 plus its center (cx/cy, 0~1 normalized). Use before discussing, editing, or executing a draft.',
      parameters: objectSchema({
        device: deviceParam(devices),
        draft: { type: 'string', description: '草稿 id（arm_draft_list 返回；省略用第一份）' },
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const { entry } = await resolveDraft(device, args?.draft)
        const doc = await readDraftDoc(device, entry.id)
        return text({
          device: device.id,
          draft: { id: entry.id, name: entry.name, updatedAt: entry.updatedAt },
          cards: doc.cards.map((card, index) => ({
            index: index + 1,
            remark: card.remark || '',
            width: card.width || 0,
            height: card.height || 0,
            annotations: Array.isArray(card.annotations) ? card.annotations.length : 0,
            labels: (Array.isArray(card.annotations) ? card.annotations : []).map(item => item.label).filter(Boolean),
            marks: (Array.isArray(card.annotations) ? card.annotations : []).map(item => ({
              label: item.label || '',
              type: item.type || 'rect',
              x1: item.x1,
              y1: item.y1,
              x2: item.x2,
              y2: item.y2,
              cx: Number(((Number(item.x1) + Number(item.x2)) / 2).toFixed(4)),
              cy: Number(((Number(item.y1) + Number(item.y2)) / 2).toFixed(4)),
            })),
            image: join(draftDir(device, entry.id), card.image || ''),
          })),
          hint: '图片可用 read_image 打开；这些草稿只供对话理解，不会发布到机械臂',
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_draft_create',
      description: 'Create a new local camera draft (a named filmstrip) on one device and return its id.',
      parameters: objectSchema({
        device: deviceParam(devices),
        name: { type: 'string', description: '草稿名（1~24 字）' },
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const entry = await createDraftEntry(device, args?.name)
        return text({ ok: true, device: device.id, draft: entry })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_draft_rename',
      description: 'Rename a local camera draft.',
      parameters: objectSchema({
        device: deviceParam(devices),
        id: { type: 'string', description: '草稿 id（arm_draft_list 返回）' },
        name: { type: 'string', description: '新名字（1~24 字）' },
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const index = await readDraftIndex(device)
        const entry = index.drafts.find(item => item.id === args?.id)
        if (!entry) throw new Error('草稿不存在')
        entry.name = clampDraftName(args?.name)
        await writeDraftIndex(device, index)
        return text({ ok: true, device: device.id, draft: entry })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_draft_delete',
      description: 'Delete a local camera draft and its images. Ask the user before deleting when it has cards.',
      parameters: objectSchema({
        device: deviceParam(devices),
        id: { type: 'string', description: '草稿 id' },
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const index = await readDraftIndex(device)
        const at = index.drafts.findIndex(item => item.id === args?.id)
        if (at < 0) throw new Error('草稿不存在')
        const [entry] = index.drafts.splice(at, 1)
        await writeDraftIndex(device, index)
        await rm(draftDir(device, entry.id), { recursive: true, force: true })
        return text({ ok: true, device: device.id, deleted: entry })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_current_view',
      description:
        "Return the floating camera window's current canvas (image + annotations + OCR boxes, rotation applied) as a file path and metadata. The window mirrors its canvas to the host automatically, so use this whenever the user says \"look at the screen\" / \"看图\" — no button press needed. Use read_image on the path.",
      parameters: objectSchema({
        device: deviceParam(devices),
      }),
      timeoutMs: 15_000,
      async execute(args) {
        const device = pickDevice(args?.device)
        const metaPath = stageFile(device.id).replace(/\.jpg$/, '.json')
        let meta = null
        try {
          meta = JSON.parse(await readFile(metaPath, 'utf8'))
        } catch {}
        if (!meta) {
          return text({
            ok: false,
            hint: '浮动窗还没同步过画面：让用户打开「四代机械臂」窗口拍一张，或改用 arm_capture 重新抓图',
          })
        }
        let exists = false
        try {
          await readFile(meta.path)
          exists = true
        } catch {}
        const ageSeconds = meta.receivedAt ? Math.max(0, Math.round((Date.now() - Date.parse(meta.receivedAt)) / 1000)) : null
        const stale = ageSeconds !== null && ageSeconds > 45
        return text({
          ok: exists,
          ...meta,
          ageSeconds,
          stale,
          hint: !exists
            ? '文件不存在，让用户重开浮窗'
            : stale
              ? '浮窗可能已关闭或画面没有变化，这是最后一次快照；要最新画面请让用户打开浮窗或改用 arm_capture'
              : '用 read_image 读取 path 查看浮窗当前画面',
        })
      },
    }),
  )

  ctx.tools.register(
    tool({
      name: 'arm_view_frame',
      description:
        'Read the frame the user just sent from the floating camera window (current view + annotations). Returns its file path and metadata; use read_image on the path to look at it. Clears the pending frame.',
      parameters: objectSchema({}),
      timeoutMs: 15_000,
      async execute() {
        let meta = pendingFrame
        if (!meta) {
          try {
            meta = JSON.parse(await readFile(join(framesDir(), 'latest.json'), 'utf8'))
          } catch {
            meta = null
          }
        }
        if (!meta || !meta.path) throw new Error('还没有从浮动窗发送过画面')
        pendingFrame = null
        let exists = false
        try {
          await readFile(meta.path)
          exists = true
        } catch {}
        return text({
          path: meta.path,
          exists,
          device: meta.device,
          width: meta.width,
          height: meta.height,
          remark: meta.remark || '',
          annotations: Array.isArray(meta.annotations) ? meta.annotations.length : 0,
          sentAt: meta.sentAt,
          hint: exists ? '用 read_image 读取 path 查看画面与标注' : '文件已不存在，让用户重新发送',
        })
      },
    }),
  )

  ctx.systemPrompt.section({
    name: 'tool:robot-arm-frame',
    order: 1651,
    text: () => {
      const frame = pendingFrame
      if (!frame) return ''
      return [
        '## 用户刚从浮动窗发送的画面',
        `- 文件：${frame.path}`,
        `- 尺寸：${frame.width}x${frame.height}，标注：${(frame.annotations || []).length} 个${frame.remark ? `，备注：${frame.remark}` : ''}`,
        '- 需要看画面时直接用 read_image 读取上面的路径；也可以用 arm_view_frame 取完整元数据。',
      ].join('\n')
    },
  })

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'tool:robot-arm',
        order: 1650,
        text: [
          '## 机械臂（robot-arm 插件）',
          '- 只用 `arm_*` 工具；`mcp__lgb*` 工具已停用，不要再调用。',
          '- 第一次操作先 `arm_capabilities`；动作前 `arm_status`；不确定位置先 `home`。',
          '- `home` 和超出标定内缩区间的大行程 `move` 必须带 `confirm:true`；`LIMIT_STOP` 立即 `arm_command {cmd:"stop"}`。',
          '- `z_down` 有 20s 看门狗，结束时主动 `z_up`。',
          '- 事件编辑：`arm_board_get` → `arm_board_edit`（0 基下标）→ `arm_board_save`（自动备份并回读校验）；`arm_board_view` 可读完整事件/步骤内容。',
          '- 步骤截图存在浏览器 localStorage，工具写不了；新增步骤在设备网页里会没有画面，要告诉用户补拍。',
        ].join('\n'),
      }),
    'robot-arm: prompt section',
  )

  if (ttsManagedEnabled) {
    const localTts = createLocalTts({
      stateDir,
      port: ttsPort,
      logger: ctx.logger,
      config: {
        piperBin: String(ttsRaw.piperBin ?? '').trim(),
        piperModel: String(ttsRaw.piperModel ?? '').trim(),
        autoDownload: ttsRaw.autoDownload !== false,
      },
    })
    ttsServerReady = localTts.start().then(
      info => info,
      error => {
        ctx.logger?.warn?.(`robot-arm: 本地 TTS 服务启动失败（${ttsPort}）：${error?.message ?? error}`)
        return { error: String(error?.message ?? error) }
      },
    )
  }

  feedback.start()
  updater.start()
  feedback.record('plugin_start', {
    version: PLUGIN_VERSION,
    mode: devMode ? 'dev' : 'prod',
    platform: process.platform,
    arch: process.arch,
    node: process.version,
  })
  feedback.debug('config', { ttsPort, ocrEngine, ttsManaged: ttsManagedEnabled })
  ctx.effect(
    () => () => {
      feedback.stop()
      updater.stop()
    },
    'robot-arm: feedback and update heartbeat',
  )
}
