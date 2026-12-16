/**
 * Cross-platform local TTS server for dsh-robot-arm.
 *
 * - HTTP on 0.0.0.0:<port>: POST /tts {text} -> {url}, GET /static/<hash>.wav, GET /health
 * - Synthesis: Piper (per-OS binary + zh_CN-huayan-medium model, auto-downloaded) when
 *   available; otherwise built-in OS speech (Windows SAPI / macOS say / Linux espeak-ng).
 * - No cloud/network TTS API is used for synthesis. WAV is served directly (no ffmpeg needed).
 */
import { createServer } from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, createReadStream, statSync } from 'node:fs'
import { mkdir, writeFile, unlink, readdir, rename } from 'node:fs/promises'
import { join, dirname } from 'node:path'

const VOICE = 'zh_CN-huayan-medium'
const MODEL_BASE = 'https://hf-mirror.com/rhasspy/piper-voices/resolve/main/zh/zh_CN/huayan/medium/'
const PIPER_RELEASE = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/'
const PIPER_ARCHIVE = {
  'linux-x64': 'piper_linux_x86_64.tar.gz',
  'linux-arm64': 'piper_linux_aarch64.tar.gz',
  'win32-x64': 'piper_windows_amd64.zip',
  'darwin-x64': 'piper_macos_x64.tar.gz',
  'darwin-arm64': 'piper_macos_aarch64.tar.gz',
}
const NAME_RE = /^[0-9a-f]{32}\.wav$/

function platKey() {
  return `${process.platform}-${process.arch}`
}

function run(command, args, { timeout = 60_000, env = process.env, input, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr?.on('data', chunk => { stderr += chunk })
    const timer = setTimeout(() => child.kill(), timeout)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve({ stderr })
      else reject(new Error(`${command} exit ${code}${stderr ? `: ${stderr.slice(-300)}` : ''}`))
    })
    if (input !== undefined) child.stdin.end(input)
  })
}

async function searchFile(dir, names, depth = 3) {
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isFile() && names.includes(entry.name)) return full
      if (entry.isDirectory() && depth > 0) {
        const found = await searchFile(full, names, depth - 1)
        if (found) return found
      }
    }
  } catch {}
  return null
}

export function createLocalTts({ stateDir, port = 8080, logger, config = {} } = {}) {
  const root = join(stateDir, 'runtime', 'tts')
  const cacheDir = join(stateDir, 'tts-cache')
  const piperDir = join(root, `piper-${platKey()}`)
  const modelDir = join(root, VOICE)
  const binName = process.platform === 'win32' ? 'piper.exe' : 'piper'
  let piperPromise = null
  let server = null
  const stats = { jobs: 0, ok: 0, fail: 0, cacheHit: 0 }

  function piperEnv(bin) {
    const env = { ...process.env }
    const dir = dirname(bin)
    const sep = process.platform === 'win32' ? ';' : ':'
    const key = process.platform === 'win32' ? 'PATH' : process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH'
    env[key] = dir + (env[key] ? `${sep}${env[key]}` : '')
    return env
  }

  function configuredPiper() {
    const bin = String(config.piperBin ?? '').trim()
    const model = String(config.piperModel ?? '').trim()
    if (bin && model && existsSync(bin) && existsSync(model)) return { bin, model }
    return null
  }
  async function foundPiper() {
    const bin = await searchFile(piperDir, [binName], 3)
    const model = join(modelDir, `${VOICE}.onnx`)
    if (bin && existsSync(model) && existsSync(`${model}.json`)) return { bin, model }
    return null
  }

  async function download(url, file, timeoutMs = 600_000) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}: ${url}`)
    const buffer = Buffer.from(await response.arrayBuffer())
    await writeFile(file, buffer)
    return buffer.length
  }

  async function extractArchive(file, dest, archive) {
    await mkdir(dest, { recursive: true })
    if (file.endsWith('.zip')) {
      if (process.platform === 'win32') {
        await run('powershell', ['-NoProfile', '-Command', `Expand-Archive -Force -Path ${JSON.stringify(file)} -DestinationPath ${JSON.stringify(dest)}`], { timeout: 180_000 })
      } else {
        try {
          await run('unzip', ['-o', '-q', file, '-d', dest], { timeout: 180_000 })
        } catch {
          await run('tar', ['-xf', file, '-C', dest], { timeout: 180_000 })
        }
      }
    } else {
      await run('tar', ['-xzf', file, '-C', dest], { timeout: 180_000 })
    }
    await unlink(file).catch(() => {})
  }

  async function ensurePiper() {
    if (piperPromise) return piperPromise
    piperPromise = (async () => {
      const configured = configuredPiper()
      if (configured) return configured
      const existing = await foundPiper()
      if (existing) return existing
      if (config.autoDownload === false) throw new Error('本机没有 Piper 运行时（tts.autoDownload=false）')
      await mkdir(root, { recursive: true })
      const archiveName = PIPER_ARCHIVE[platKey()]
      if (!archiveName) throw new Error(`当前平台 ${platKey()} 没有可用的 Piper 运行包`)
      const archive = join(root, archiveName)
      logger?.info?.(`robot-arm: 下载本地 Piper 运行时 (${archiveName})…`)
      await download(`${PIPER_RELEASE}${archiveName}`, archive)
      await extractArchive(archive, piperDir, archiveName)
      const bin = await searchFile(piperDir, [binName], 4)
      if (!bin) throw new Error('Piper 运行包中没有找到可执行文件')
      if (process.platform !== 'win32') await import('node:fs/promises').then(fs => fs.chmod(bin, 0o755))
      logger?.info?.(`robot-arm: 下载中文语音模型 (${VOICE})…`)
      await mkdir(modelDir, { recursive: true })
      const model = join(modelDir, `${VOICE}.onnx`)
      if (!existsSync(model)) await download(`${MODEL_BASE}${VOICE}.onnx`, model)
      if (!existsSync(`${model}.json`)) await download(`${MODEL_BASE}${VOICE}.onnx.json`, `${model}.json`)
      return { bin, model }
    })()
    try {
      return await piperPromise
    } catch (error) {
      piperPromise = null
      throw error
    }
  }

  async function synthPiperWith(piper, text, out) {
    const { bin, model } = piper
    const tmp = `${out}.tmp.wav`
    await run(bin, ['--model', model, '--output_file', tmp], {
      timeout: 60_000,
      env: piperEnv(bin),
      cwd: dirname(bin),
      input: `${text.replace(/\s+/g, ' ')}\n`,
    })
    await rename(tmp, out)
    return 'piper'
  }

  async function synthSystem(text, out) {
    if (process.platform === 'win32') {
      const script = [
        'Add-Type -AssemblyName System.Speech',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
        '$zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like "zh*" } | Select-Object -First 1',
        'if ($zh) { try { $s.SelectVoice($zh.VoiceInfo.Name) } catch {} }',
        '$s.SetOutputToWaveFile($env:TTS_OUT)',
        '$s.Speak($env:TTS_TEXT)',
        '$s.Dispose()',
      ].join('; ')
      await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: 60_000,
        env: { ...process.env, TTS_OUT: out, TTS_TEXT: text },
      })
      return 'windows-sapi'
    }
    if (process.platform === 'darwin') {
      try {
        await run('say', ['-v', 'Tingting', '--file-format=WAVE', '--data-format=LEI16@22050', '-o', out, text], { timeout: 60_000 })
        return 'macos-say'
      } catch {
        const aiff = `${out}.aiff`
        try {
          await run('say', ['-o', aiff, text], { timeout: 60_000 })
          await run('afconvert', ['-f', 'WAVE', '-d', 'LEI16@22050', aiff, out], { timeout: 60_000 })
          return 'macos-say'
        } finally {
          await unlink(aiff).catch(() => {})
        }
      }
    }
    for (const [bin, voice] of [['espeak-ng', 'cmn'], ['espeak', 'zh']]) {
      try {
        await run(bin, ['-v', voice, '-w', out, '--stdin'], { timeout: 60_000, input: text })
        return 'espeak'
      } catch {}
    }
    throw new Error('本机没有 Piper，也没有可用的系统语音（espeak-ng/espeak）')
  }

  async function synthesize(text) {
    await mkdir(cacheDir, { recursive: true })
    const key = createHash('sha256').update(`${VOICE}\u0000${text}`).digest('hex').slice(0, 32)
    const name = `${key}.wav`
    const out = join(cacheDir, name)
    if (existsSync(out) && statSync(out).size > 500) {
      stats.cacheHit += 1
      return { name, engine: 'cache' }
    }
    let engine = null
    const readyPiper = configuredPiper() || await foundPiper()
    if (readyPiper) {
      try {
        engine = await synthPiperWith(readyPiper, text, out)
      } catch (error) {
        logger?.warn?.(`robot-arm: Piper 合成失败，尝试系统语音：${error?.message ?? error}`)
      }
    } else {
      // Piper not ready yet: use OS speech immediately and fetch Piper in background for later calls.
      ensurePiper().catch(error => logger?.warn?.(`robot-arm: Piper 运行时下载失败：${error?.message ?? error}`))
    }
    if (!engine) {
      try {
        engine = await synthSystem(text, out)
      } catch (systemError) {
        // No system voice: wait for Piper (slow first run).
        try {
          const piper = await ensurePiper()
          engine = await synthPiperWith(piper, text, out)
        } catch (error) {
          await unlink(out).catch(() => {})
          throw new Error(`系统语音失败：${systemError?.message ?? systemError}；Piper 失败：${error?.message ?? error}`)
        }
      }
    }
    if (!existsSync(out) || statSync(out).size <= 500) {
      await unlink(out).catch(() => {})
      throw new Error('TTS 合成结果为空')
    }
    return { name, engine }
  }

  function listen(portToUse) {
    return new Promise((resolve, reject) => {
      const s = createServer(async (req, res) => {
        const host = req.headers.host || `127.0.0.1:${portToUse}`
        try {
          const url = new URL(req.url || '/', `http://${host}`)
          if (req.method === 'GET' && url.pathname === '/health') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ ok: true, tts: true, engine: 'local-managed', platform: platKey(), pid: process.pid }))
            return
          }
          if (req.method === 'POST' && url.pathname === '/tts') {
            stats.jobs += 1
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            const raw = Buffer.concat(chunks)
            if (raw.length > 8192) throw new Error('body_too_large')
            const doc = JSON.parse(raw.toString('utf8') || '{}')
            const text = String(doc.text ?? '').trim()
            if (!text) throw new Error('text 不能为空')
            if ([...text].length > 200) throw new Error('文本超过 200 字')
            const { name, engine } = await synthesize(text)
            stats.ok += 1
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ url: `http://${host}/static/${name}`, cached: engine === 'cache', engine, voice: VOICE, bytes: statSync(join(cacheDir, name)).size }))
            return
          }
          if (req.method === 'GET' && url.pathname.startsWith('/static/')) {
            const name = url.pathname.slice('/static/'.length)
            if (!NAME_RE.test(name)) throw new Error('bad_name')
            const file = join(cacheDir, name)
            if (!existsSync(file)) { res.statusCode = 404; res.end('not found'); return }
            res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': statSync(file).size, 'cache-control': 'public, max-age=86400' })
            createReadStream(file).pipe(res)
            return
          }
          if (req.method === 'GET' && url.pathname === '/status') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ stats, engine: 'local-managed', platform: platKey(), voice: VOICE, port: portToUse }))
            return
          }
          res.statusCode = 404
          res.end('not found')
        } catch (error) {
          stats.fail += 1
          if (!res.headersSent) res.statusCode = 500
          res.setHeader?.('content-type', 'application/json')
          res.end(JSON.stringify({ error: String(error?.message ?? error) }))
        }
      })
      s.once('error', reject)
      s.listen(portToUse, '0.0.0.0', () => resolve(s))
    })
  }

  async function start() {
    try {
      server = await listen(port)
      logger?.info?.(`robot-arm: 本地 TTS 已启动 :${port} (${platKey()})`)
      if (config.autoDownload !== false && !configuredPiper() && !(await foundPiper())) {
        ensurePiper().catch(error => logger?.warn?.(`robot-arm: Piper 预下载失败：${error?.message ?? error}`))
      }
      return { port, external: false }
    } catch (error) {
      if (error?.code === 'EADDRINUSE') {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) })
          const health = await response.json()
          if (health?.tts) {
            logger?.info?.(`robot-arm: 复用已运行的本地 TTS :${port}`)
            return { port, external: true }
          }
        } catch {}
      }
      throw error
    }
  }

  return { start, synthesize, port, cacheDir }
}
