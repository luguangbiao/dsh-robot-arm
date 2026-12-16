/**
 * Functional check of the robot-arm plugin against a local mock of the device HTTP API.
 * Exercises the registered tools through their real execute() bodies; no hardware needed.
 *
 *   node test/mock-device.test.mjs
 */
import http from 'node:http'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const boards = new Map()
const commands = []
let serialStatus = 'ready'
const tinyJpeg = Buffer.from([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xff, 0xd9,
])

function send(res, status, body, type = 'application/json') {
  res.statusCode = status
  res.setHeader('content-type', type)
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  if (req.headers['x-api-key'] !== 'test-key') return send(res, 401, { error: 'unauthorized' })
  if (url.pathname === '/api/status') {
    return send(res, 200, {
      success: true,
      data: {
        device_id: 'MOCK0001', version: 'v20261123c', system_state: 'IDLE', state_duration: 3,
        serial_connected: true, serial_status: serialStatus, serial_busy: false,
        camera_busy: false, audio_busy: false, wifi_rssi: -55, ip: '127.0.0.1',
        secure_boot: true, flash_enc: true, transform_width: 603, transform_height: 1275,
        transform_scale: 1, points: [{ x: 1, y: 2 }],
      },
    })
  }
  if (url.pathname === '/api/coords') return send(res, 200, { x1: 100, y1: 583, x2: 3259, y2: 6837 })
  if (url.pathname === '/api/storage') return send(res, 200, { total: 1000000, used: 200000 })
  if (url.pathname === '/api/logs') return send(res, 200, '[HEAP] free=1 maxAlloc=1 psram=1\nboot ok\n[ERROR] wifi retry\n', 'text/plain')
  if (url.pathname === '/api/logs/clear') return send(res, 200, 'cleared', 'text/plain')
  if (url.pathname === '/api/command') {
    const cmd = new URLSearchParams(body.toString()).get('cmd')
    commands.push(cmd)
    if (cmd.startsWith('lim')) { serialStatus = 'LIM X=open Y=TRIG'; return send(res, 200, { ok: true, message: 'Command sent' }) }
    return send(res, 200, { ok: true, cmd })
  }
  if (url.pathname === '/capture' || url.pathname === '/transform') {
    res.setHeader('content-type', 'image/jpeg')
    return send(res, 200, tinyJpeg, 'image/jpeg')
  }
  if (url.pathname === '/api/huiyan/ocr') return send(res, 200, { ok: true, text: '微信', blocks: [{ text: '微信' }] })
  if (url.pathname === '/api/audio') return send(res, 200, { ok: true, played: true })
  if (url.pathname === '/api/storyboards') {
    const name = url.searchParams.get('name')
    if (!name) return send(res, 200, { boards: [...boards.values()].map(b => ({ name: b.name, title: b.title, project: b.project, steps: b.events.reduce((n, e) => n + e.steps.length, 0) })) })
    if (req.method === 'GET') {
      const board = boards.get(name)
      return board ? send(res, 200, board) : send(res, 404, { error: 'not_found' })
    }
    if (req.method === 'POST') {
      if (body.length > 96 * 1024) return send(res, 400, { error: 'bad json/size' })
      const board = JSON.parse(body.toString())
      if (!board.updated) board.updated = Date.now()
      boards.set(name, board)
      return send(res, 200, { ok: true, name, bytes: body.length })
    }
  }
  return send(res, 404, { error: 'no route ' + url.pathname })
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const stateDir = await mkdtemp(join(tmpdir(), 'robot-arm-test-'))

const tools = new Map()
const ctx = {
  tools: { register: definition => { tools.set(definition.name, definition); return () => {} } },
  webServer: { register: () => () => {} },
  skills: { register: () => () => {} },
  systemPrompt: { section: () => () => {} },
  effect: () => () => {},
  get: () => undefined,
  logger: { warn: () => {} },
}
apply(ctx, {
  devices: [{ id: 'mock', name: 'mock 设备', baseUrl: `http://127.0.0.1:${port}`, apiKey: 'test-key' }],
  defaultDevice: 'mock',
  stateDir,
  tts: { managed: false },
  feedback: { enabled: false },
  update: { enabled: false },
})

const exec = { signal: new AbortController().signal }
let failures = 0
async function call(name, args) {
  const definition = tools.get(name)
  if (!definition) throw new Error(`tool ${name} not registered`)
  return definition.execute(args ?? {}, exec)
}
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok  ${label}`)
  } else {
    failures += 1
    console.log(`FAIL  ${label}${detail === undefined ? '' : ` -> ${detail}`}`)
  }
}
async function expectError(label, fn, needle) {
  try {
    await fn()
    failures += 1
    console.log(`FAIL  ${label} -> expected error`)
  } catch (error) {
    check(label, error.message.includes(needle), error.message)
  }
}

console.log('tools:', [...tools.keys()].join(', '))
check('25 tools registered', tools.size === 25, String(tools.size))
for (const name of ['arm_current_view', 'arm_draft_list', 'arm_draft_brief', 'arm_draft_view', 'arm_draft_create', 'arm_draft_rename', 'arm_draft_delete', 'arm_view_frame']) {
  check(`tool ${name} present`, tools.has(name))
}

console.log('\n[capabilities]')
const caps = JSON.parse(await call('arm_capabilities'))
check('online', caps.status?.device_id === 'MOCK0001', JSON.stringify(caps).slice(0, 200))
check('limits readable', String(typeof caps.limits === 'string' ? caps.limits : JSON.stringify(caps.limits)).includes('LIM'), JSON.stringify(caps.limits))
check('commands listed', typeof caps.commands?.move === 'string')

console.log('\n[status]')
const status = JSON.parse(await call('arm_status'))
check('idle', status.status.state === 'IDLE')
const waited = JSON.parse(await call('arm_status', { waitIdleMs: 2000 }))
check('wait returns immediately when idle', waited.waitedMs !== undefined)

console.log('\n[command gates]')
await expectError('home without confirm', () => call('arm_command', { cmd: 'home' }), 'confirm')
const home = JSON.parse(await call('arm_command', { cmd: 'home', confirm: true }))
check('home confirmed', home.reply?.ok === true, JSON.stringify(home))
await expectError('move out of range', () => call('arm_command', { cmd: 'move,10,10' }), '超出标定')
const move = JSON.parse(await call('arm_command', { cmd: 'move,1500,3000' }))
check('move inside range', move.reply?.ok === true, JSON.stringify(move))
await expectError('speed denied', () => call('arm_command', { cmd: 'speed,5' }), 'speed')
await expectError('unknown command', () => call('arm_command', { cmd: 'reboot' }), '不在白名单')
check('commands reached device', commands.includes('home') && commands.includes('move,1500,3000'), commands.join(' | '))

console.log('\n[capture / logs / ocr / speak]')
const shot = JSON.parse(await call('arm_capture', { space: 'trans' }))
check('capture saved', shot.bytes > 0 && shot.width === 200 && shot.height === 100, JSON.stringify(shot))
const captured = await readFile(shot.path)
check('capture file exists on disk', captured.length === shot.bytes)
const logs = await call('arm_logs', { lines: 5 })
check('logs tail', typeof logs === 'string' && logs.includes('[HEAP]') && logs.includes('[ERROR]'), logs)
const spoken = JSON.parse(await call('arm_speak', { text: '你好' }))
check('speak', spoken.reply?.ok === true)
await expectError('speak too long', () => call('arm_speak', { text: 'x'.repeat(101) }), '100')

console.log('\n[diagnose]')
const diagnose = JSON.parse(await call('arm_diagnose'))
check('diagnose ran', diagnose.status?.state === 'IDLE', JSON.stringify(diagnose).slice(0, 300))
check('diagnose flags log errors', diagnose.issues.some(i => i.includes('错误')), JSON.stringify(diagnose.issues))

console.log('\n[boards]')
const created = JSON.parse(
  await call('arm_board_edit', {
    name: 'b1',
    create: true,
    ops: [
      { op: 'set_meta', title: '测试项目', project: '测试项目' },
      { op: 'add_event', title: '事件1' },
      { op: 'add_step', event: 0, step: { remark: '点微信', scene: 's1', width: 603, height: 1275 } },
      {
        op: 'add_annotation',
        event: 0,
        step: 0,
        annotation: { type: 'rect', x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.4, label: '微信' },
      },
    ],
  }),
)
check('draft edits applied', created.changes.length === 4, JSON.stringify(created.changes))
check('draft has no errors', created.errors.length === 0, JSON.stringify(created.errors))
check('draft not published', created.published === false)
check('device untouched before save', boards.size === 0)

const saved = JSON.parse(await call('arm_board_save', { name: 'b1' }))
check('save ok', saved.ok === true && saved.verified === true, JSON.stringify(saved))
check('device now has board', boards.has('b1'))
check('saved board structure', boards.get('b1').events[0].steps[0].annotations[0].label === '微信')

const read = JSON.parse(await call('arm_board_get', { name: 'b1' }))
check('get summary', read.summary.steps === 1 && read.steps.length === 1, JSON.stringify(read).slice(0, 250))
check('get marks no draft drift', read.draft?.unsaved === false, JSON.stringify(read.draft))
const view = await call('arm_board_view', { name: 'b1' })
check('board view readable', typeof view === 'string' && view.includes('事件 1') && view.includes('点微信'), String(view).slice(0, 300))

// drift: someone edits the device board after our draft baseline
boards.get('b1').updated = 123
await call('arm_board_edit', { name: 'b1', ops: [{ op: 'update_step', event: 0, step: 0, patch: { remark: '改文字' } }] })
await expectError('drift refused', () => call('arm_board_save', { name: 'b1' }), '已被改过')
const forced = JSON.parse(await call('arm_board_save', { name: 'b1', force: true }))
check('force save with backup', forced.ok === true && typeof forced.backup === 'string', JSON.stringify(forced))
const backups = await readdir(join(stateDir, 'backups', 'mock'))
check('backup written', backups.length >= 2, backups.join(','))

console.log('\n[validation]')
await expectError(
  'bad annotation rejected',
  () =>
    call('arm_board_edit', {
      name: 'b1',
      ops: [{ op: 'add_annotation', event: 0, step: 0, annotation: { type: 'rect', x1: 2, y1: 0.2, x2: 0.3, y2: 0.4 } }],
    }),
  '0~1',
)
const oversized = JSON.parse(
  await call('arm_board_edit', { name: 'b1', ops: [{ op: 'update_step', event: 0, step: 0, patch: { remark: 'x'.repeat(100000) } }] }),
)
check('oversize flagged', oversized.errors.some(e => e.includes('96KB')), JSON.stringify(oversized.errors))
await expectError('oversize save refused', () => call('arm_board_save', { name: 'b1' }), '96KB')

await expectError('missing board needs create', () => call('arm_board_edit', { name: 'zz', ops: [{ op: 'add_event' }] }), 'create')
await expectError('bad board name', () => call('arm_board_get', { name: 'a b' }), '2~16')

console.log(`\ncommands sent: ${commands.join(' | ')}`)
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
server.close()
process.exit(failures === 0 ? 0 : 1)
