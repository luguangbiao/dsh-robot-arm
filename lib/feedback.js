/**
 * Robot-arm plugin feedback collector.
 * - Structured events only; never screenshots/OCR/TTS text/tool arguments.
 * - Local queue + batched HTTPS upload; failures retry later; never blocks tools.
 * - Production default: off (user must opt in); dev build: on with extra diagnostics.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'

export const FEEDBACK_ENDPOINT = 'https://aijxb.xyz/huiyan/device/plugin_feedback'

const MAX_EVENTS = 200
const MAX_BATCH = 80
const MAX_BATCH_BYTES = 48 * 1024

export function scrub(value) {
  let s = String(value ?? '')
  s = s.replace(/(X-Api-Key|api[_-]?key|token|password|authorization)\s*[:=]\s*\S+/gi, '$1 <redacted>')
  s = s.replace(/\b[a-f0-9]{24,}\b/gi, '<hex>')
  s = s.replace(/\b[A-Za-z0-9_-]{24,}\b/g, '<redacted>')
  s = s.replace(/(?:\/home\/|\/Users\/|[A-Za-z]:\\)[^\s"'`]+/g, '<path>')
  s = s.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
  return s.replace(/\s+/g, ' ').trim().slice(0, 240)
}

function cleanFields(fields) {
  const out = {}
  for (const [key, value] of Object.entries(fields || {})) {
    if (value === undefined || value === null) continue
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value
    else if (Array.isArray(value)) out[key] = value.slice(0, 20).map(item => scrub(item))
    else out[key] = scrub(value)
  }
  return out
}

export function createFeedback({
  stateDir,
  version,
  devMode = false,
  enabled = false,
  endpoint = FEEDBACK_ENDPOINT,
  key = '',
  logger,
  intervalMs = 5 * 60_000,
} = {}) {
  const dir = join(stateDir, 'feedback')
  const installFile = join(stateDir, 'install-id')
  const queueFile = join(dir, 'queue.json')

  let installId = ''
  let events = []
  let loaded = false
  let timer = null
  let initial = null
  let flushing = null
  let lastFlushAt = 0
  let lastError = ''
  let stopped = false

  async function persist() {
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(queueFile, JSON.stringify({ events }))
    } catch {}
  }
  async function load() {
    if (loaded) return
    loaded = true
    try {
      const existing = String(await readFile(installFile, 'utf8')).trim()
      if (/^[a-f0-9]{16,64}$/.test(existing)) installId = existing
    } catch {}
    if (!installId) {
      installId = randomBytes(16).toString('hex')
      try { await mkdir(stateDir, { recursive: true }); await writeFile(installFile, installId) } catch {}
    }
    try {
      const parsed = JSON.parse(await readFile(queueFile, 'utf8'))
      if (Array.isArray(parsed?.events)) events = parsed.events.slice(-MAX_EVENTS)
    } catch {}
  }

  function autoAllowed() {
    return Boolean(enabled) && !stopped
  }
  /** Automatic telemetry event. No-op when automatic feedback is disabled. */
  function record(type, fields = {}) {
    if (!autoAllowed()) return false
    const event = { t: Math.floor(Date.now() / 1000), type: String(type).slice(0, 40), ...cleanFields(fields) }
    events.push(event)
    if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS)
    persist()
    return true
  }
  /** Extra fields only recorded in dev mode. */
  function debug(type, fields = {}) {
    if (!devMode || !autoAllowed()) return false
    return record(type, fields)
  }
  /** Explicit user note (sent even when automatic feedback is disabled). */
  async function note(text) {
    await load()
    const clean = scrub(text)
    if (!clean) throw new Error('note 不能为空')
    events.push({ t: Math.floor(Date.now() / 1000), type: 'user_note', text: clean })
    await persist()
    return flush(true)
  }

  async function flush(forceUserNote = false) {
    await load()
    if (flushing) return flushing
    if (events.length === 0) return { ok: true, sent: 0, queued: 0 }
    if (!enabled && !forceUserNote) return { ok: true, sent: 0, queued: events.length, skipped: true }
    flushing = (async () => {
      const batch = []
      for (const event of events) {
        if (batch.length >= MAX_BATCH) break
        const probe = JSON.stringify({ ...event })
        if (batch.length > 0 && JSON.stringify(batch).length + probe.length > MAX_BATCH_BYTES) break
        batch.push(event)
      }
      const ids = new Set(batch.map(event => event.t + '|' + event.type + '|' + JSON.stringify(event)))
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key ? { 'x-feedback-key': key } : {}) },
          body: JSON.stringify({
            schema: 1,
            install_id: installId,
            mode: devMode ? 'dev' : 'prod',
            plugin_version: version,
            os: process.platform,
            arch: process.arch,
            events: batch,
          }),
          signal: AbortSignal.timeout(20_000),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        events = events.filter(event => !ids.has(event.t + '|' + event.type + '|' + JSON.stringify(event)))
        await persist()
        lastFlushAt = Date.now()
        lastError = ''
        return { ok: true, sent: batch.length, queued: events.length }
      } catch (error) {
        lastError = scrub(error?.message ?? error)
        logger?.debug?.(`robot-arm: feedback flush failed: ${lastError}`)
        return { ok: false, sent: 0, queued: events.length, error: lastError }
      } finally {
        flushing = null
      }
    })()
    return flushing
  }

  function start() {
    if (!enabled) return
    initial = setTimeout(() => { flush().catch(() => {}) }, 20_000)
    initial.unref?.()
    timer = setInterval(() => { flush().catch(() => {}) }, intervalMs)
    timer.unref?.()
  }
  function stop() {
    stopped = true
    if (timer) clearInterval(timer)
    if (initial) clearTimeout(initial)
    timer = null
    initial = null
  }
  async function status() {
    await load()
    return {
      enabled: Boolean(enabled),
      mode: devMode ? 'dev' : 'prod',
      installId,
      queued: events.length,
      endpoint,
      lastFlushAt,
      lastError,
    }
  }
  async function flushNow() {
    await load()
    return flush()
  }

  return { start, stop, record, debug, note, flush: flushNow, status, getInstallId: () => installId, scrub }
}
