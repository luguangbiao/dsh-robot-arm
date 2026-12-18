/**
 * Production plugin auto-updater.
 * 1h heartbeat -> server latest version -> download + sha256 verify -> stage into
 * the installed package directory -> next DSH restart activates it.
 *
 * Dev builds (BUILD_MODE=dev) never run this to avoid overwriting the source tree.
 */
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, writeFile, readdir, copyFile, rm, stat, utimes } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'

export const UPDATE_ENDPOINT = 'https://aijxb.xyz/huiyan/device/plugin/heartbeat'
const PLUGIN_NAME = '@local/dsh-robot-arm'
const MAX_TARBALL = 50 * 1024 * 1024

export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(x => parseInt(x, 10) || 0)
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(x => parseInt(x, 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i += 1) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

function run(command, args, options = {}) {
  const opts = typeof options === 'number' ? { timeout: options } : options
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      timeout: opts.timeout ?? 120_000,
      maxBuffer: 4 * 1024 * 1024,
      cwd: opts.cwd,
      env: opts.env,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${command} ${args.join(' ')} failed: ${String(stderr || error.message).slice(0, 300)}`))
      else resolve(String(stdout))
    })
  })
}

function missingDependencies(root, manifest) {
  const requireFrom = createRequire(join(root, 'package.json'))
  const missing = []
  for (const name of Object.keys(manifest.dependencies || {})) {
    try { requireFrom.resolve(name) } catch { missing.push(name) }
  }
  return missing
}

async function installDependencies(root) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const env = { ...process.env, npm_config_update_notifier: 'false' }
  const attempts = [
    { cmd: npm, args: ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error'] },
    { cmd: pnpm, args: ['install', '--prod', '--ignore-workspace', '--lockfile=false', '--reporter=silent'] },
  ]
  let lastError
  for (const attempt of attempts) {
    try {
      await run(attempt.cmd, attempt.args, { timeout: 600_000, cwd: root, env })
      return attempt.cmd
    } catch (error) {
      lastError = error
    }
  }
  throw lastError || new Error('dependency install failed')
}

async function replaceFiles(root, source) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    await rm(join(root, entry.name), { recursive: true, force: true })
  }
  await copyTree(source, root)
}

async function copyTree(src, dst) {
  await mkdir(dst, { recursive: true })
  for (const entry of await readdir(src, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const from = join(src, entry.name)
    const to = join(dst, entry.name)
    if (entry.isDirectory()) await copyTree(from, to)
    else if (entry.isFile()) await copyFile(from, to)
  }
}

// npm tarballs carry 1985 timestamps. Windows copyFile preserves mtime, so HMR's
// inode/size/mtime comparison misses identical-size files. Touch every file after install.
async function touchTree(root) {
  const now = new Date()
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const target = join(root, entry.name)
    if (entry.isDirectory()) await touchTree(target)
    else if (entry.isFile()) await utimes(target, now, now)
  }
}

export function createUpdater({
  stateDir,
  packageRoot,
  version,
  endpoint = UPDATE_ENDPOINT,
  key = '',
  devMode = false,
  enabled = true,
  intervalMs = 3_600_000,
  initialDelayMs = 60_000,
  allowHttp = false,
  logger,
  getInstallId = async () => '',
  onEvent = () => {},
  onStaged = null,
} = {}) {
  const stateFile = join(stateDir, 'update-state.json')
  const workDir = join(stateDir, 'update')
  let state = { current: version, status: 'idle', stagedVersion: '', checkedAt: 0, error: '', hotReloadAvailable: false, hotReloadError: '' }
  let timer = null
  let initial = null
  let busy = null
  let stopped = false
  let reloadWatchdog = null

  async function load() {
    try {
      const parsed = JSON.parse(await readFile(stateFile, 'utf8'))
      if (parsed && typeof parsed === 'object') state = { ...state, ...parsed, current: version }
      // After a restart on the new version, the staged marker is consumed.
      if (state.stagedVersion && compareVersions(state.stagedVersion, version) <= 0) {
        state = { ...state, status: 'idle', stagedVersion: '', appliedVersion: version, hotReloadError: '' }
        await persist()
      }
    } catch {}
  }
  async function persist() {
    try { await mkdir(stateDir, { recursive: true }); await writeFile(stateFile, JSON.stringify(state, null, 1)) } catch {}
  }

  async function findProfilePackage() {
    let dir = dirname(packageRoot)
    for (let i = 0; i < 8; i += 1) {
      const pkgPath = join(dir, 'package.json')
      if (existsSync(pkgPath)) {
        try {
          const data = JSON.parse(await readFile(pkgPath, 'utf8'))
          if (data?.dependencies && typeof data.dependencies[PLUGIN_NAME] === 'string') return { dir, pkgPath, data }
        } catch {}
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return null
  }

  /** Keep the DSH profile's dependency spec in sync with the installed tarball version. */
  async function syncProfileDependency({ url = '', version = '' } = {}) {
    if (devMode) return false
    const found = await findProfilePackage()
    if (!found) return false
    const oldSpec = found.data.dependencies[PLUGIN_NAME]
    const versionedPattern = /^https:\/\/aijxb\.xyz\/(?:robot-arm\/runtime\/local-dsh-robot-arm-|huiyan\/device\/plugin\/file\/robot-arm-)[^/]+\.tgz$/
    if (!versionedPattern.test(oldSpec)) return false
    // Unify all installed profiles on the stable, versionless install URL.
    const next = oldSpec.includes('/huiyan/device/plugin/file/')
      ? 'https://aijxb.xyz/huiyan/device/plugin/file/robot-arm.tgz'
      : 'https://aijxb.xyz/robot-arm/runtime/local-dsh-robot-arm.tgz'
    if (next === oldSpec) return false
    found.data.dependencies[PLUGIN_NAME] = next
    await writeFile(found.pkgPath, JSON.stringify(found.data, null, 2) + '\n')
    return true
  }

  async function stage(meta) {
    if (meta.name !== PLUGIN_NAME) throw new Error(`unexpected plugin name: ${meta.name}`)
    if (meta.version !== version && compareVersions(meta.version, version) <= 0) throw new Error('not a newer version')
    const url = new URL(String(meta.url || ''))
    const endpointHost = new URL(endpoint).hostname
    if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new Error('update URL must be https')
    if (!allowHttp && url.hostname !== endpointHost) throw new Error(`update URL host mismatch: ${url.hostname}`)
    await mkdir(workDir, { recursive: true })
    const tarball = join(workDir, `robot-arm-${meta.version}.tgz`)
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
    if (!response.ok || !response.body) throw new Error(`download failed HTTP ${response.status}`)
    const hash = createHash('sha256')
    let size = 0
    await pipeline(response.body, async function* (source) {
      for await (const chunk of source) {
        size += chunk.length
        if (size > MAX_TARBALL) throw new Error('tarball too large')
        hash.update(chunk)
        yield chunk
      }
    }, createWriteStream(tarball))
    const digest = hash.digest('hex')
    if (meta.sha256 && digest !== String(meta.sha256).toLowerCase()) {
      await rm(tarball, { force: true })
      throw new Error('sha256 mismatch')
    }
    const listing = await run('tar', ['-tzf', tarball])
    if (listing.split('\n').some(line => line.includes('..') || line.startsWith('/'))) throw new Error('unsafe tar path')
    const extractDir = join(workDir, `extract-${meta.version}`)
    await rm(extractDir, { recursive: true, force: true })
    await mkdir(extractDir, { recursive: true })
    await run('tar', ['-xzf', tarball, '-C', extractDir])
    let contentRoot = join(extractDir, 'package')
    if (!existsSync(join(contentRoot, 'package.json'))) contentRoot = extractDir
    const manifest = JSON.parse(await readFile(join(contentRoot, 'package.json'), 'utf8'))
    if (manifest.name !== PLUGIN_NAME) throw new Error(`tarball package name mismatch: ${manifest.name}`)
    if (String(manifest.version) !== String(meta.version)) throw new Error('tarball version mismatch')
    const currentManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
    if (currentManifest.name !== PLUGIN_NAME) throw new Error('installed package name mismatch')
    const installedVersion = String(currentManifest.version)
    if (installedVersion !== String(version)) {
      // Files may already be a newer staged version while the old Host process is still running.
      // Allow replacing them with the requested newer version instead of permanently blocking updates.
      const ahead = compareVersions(installedVersion, version) > 0
      const notNewerThanTarget = compareVersions(installedVersion, meta.version) <= 0
      if (!(ahead && notNewerThanTarget)) {
        throw new Error(`installed package version mismatch: ${installedVersion} != ${version}`)
      }
    }
    const oldDeps = JSON.stringify(Object.entries(currentManifest.dependencies || {}).sort())
    const newDeps = JSON.stringify(Object.entries(manifest.dependencies || {}).sort())
    const depsChanged = oldDeps !== newDeps
    const missingBefore = missingDependencies(packageRoot, currentManifest)
    const backupDir = join(workDir, `backup-${meta.version}-${Date.now()}`)
    await rm(backupDir, { recursive: true, force: true })
    await copyTree(packageRoot, backupDir)
    const journalFile = join(workDir, 'journal.json')
    await writeFile(journalFile, JSON.stringify({
      from: version, to: meta.version, backupDir, depsChanged,
      oldDependencies: currentManifest.dependencies || {}, startedAt: Date.now(),
    }, null, 1))
    let applied = false
    try {
      await copyTree(contentRoot, packageRoot)
      await touchTree(packageRoot)
      const missingAfter = missingDependencies(packageRoot, manifest)
      if (depsChanged || missingBefore.length > 0 || missingAfter.length > 0) {
        await installDependencies(packageRoot)
      }
      const stillMissing = missingDependencies(packageRoot, manifest)
      if (stillMissing.length > 0) throw new Error(`dependencies missing after install: ${stillMissing.join(', ')}`)
      applied = true
    } catch (error) {
      try {
        await replaceFiles(packageRoot, backupDir)
        if (depsChanged || missingBefore.length > 0) {
          try { await installDependencies(packageRoot) } catch {}
        }
      } catch {}
      await rm(journalFile, { force: true })
      throw error
    }
    if (applied) {
      await rm(journalFile, { force: true })
      // keep the two most recent backups for manual rollback
      try {
        const entries = (await readdir(workDir)).filter(name => name.startsWith('backup-')).sort()
        for (const name of entries.slice(0, Math.max(0, entries.length - 2))) {
          await rm(join(workDir, name), { recursive: true, force: true })
        }
      } catch {}
    }
    try { await syncProfileDependency({ url: meta.url, version: meta.version }) } catch {}
    state = { ...state, status: 'staged', stagedVersion: meta.version, checkedAt: Math.floor(Date.now() / 1000), error: '', sha256: digest, backupDir, hotReloadAvailable: Boolean(onStaged), hotReloadError: '' }
    await persist()
    return state
  }

  async function recover() {
    const journalFile = join(workDir, 'journal.json')
    let journal
    try { journal = JSON.parse(await readFile(journalFile, 'utf8')) } catch { return }
    try {
      if (journal.to === version) {
        // New version loaded successfully; just clear the journal.
        await rm(journalFile, { force: true })
        return
      }
      if (journal.from === version && journal.backupDir && existsSync(journal.backupDir)) {
        await replaceFiles(packageRoot, journal.backupDir)
        try { await installDependencies(packageRoot) } catch {}
      }
    } finally {
      await rm(journalFile, { force: true }).catch(() => {})
    }
  }

  async function check({ manual = false } = {}) {
    if (devMode || stopped) return { checked: false, reason: devMode ? 'dev-mode' : 'stopped' }
    if (!enabled && !manual) return { checked: false, reason: 'disabled' }
    if (busy) return busy
    busy = (async () => {
      try {
        await recover()
        await syncProfileDependency({ version }).catch(() => {})
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key ? { 'x-feedback-key': key } : {}) },
          body: JSON.stringify({
            install_id: await getInstallId().catch(() => ''),
            mode: 'prod',
            plugin_version: version,
            os: process.platform,
            arch: process.arch,
          }),
          signal: AbortSignal.timeout(25_000),
        })
        if (!response.ok) throw new Error(`heartbeat HTTP ${response.status}`)
        const body = await response.json()
        const latest = body?.latest && body.latest.version ? body.latest : null
        state = { ...state, checkedAt: Math.floor(Date.now() / 1000), latestVersion: latest?.version || '', error: '' }
        if (!latest || compareVersions(latest.version, version) <= 0) {
          state.status = state.stagedVersion ? 'staged' : 'idle'
          await persist()
          onEvent('update_check', { outcome: 'up_to_date', current: version, latest: latest?.version || '' })
          return { checked: true, update: false, latest: latest?.version || '' }
        }
        if (state.stagedVersion === latest.version && state.status === 'staged') {
          onEvent('update_check', { outcome: 'already_staged', current: version, latest: latest.version })
          return { checked: true, update: true, staged: latest.version, cached: true }
        }
        onEvent('update_check', { outcome: 'downloading', current: version, latest: latest.version })
        try {
          await stage(latest)
          onEvent('update_installed', { from: version, to: latest.version, pendingRestart: !onStaged })
          logger?.info?.(`robot-arm: 已下载并安装新版本 ${latest.version}`)
          if (onStaged) {
            setTimeout(() => {
              const finish = async error => {
                if (error) {
                  state = { ...state, hotReloadAvailable: true, hotReloadError: String(error?.message ?? error) }
                  await persist()
                  logger?.warn?.(`robot-arm: 热加载失败，需要重启 DSH：${state.hotReloadError}`)
                }
              }
              Promise.resolve()
                .then(() => onStaged({ version: latest.version }))
                .then(result => {
                  if (result === false) return finish(new Error('HMR 未执行'))
                  // HMR 触发后如果 20 秒内仍是旧插件在运行，说明监听/重载没有完成。
                  // 旧插件会继续提供 /robot-arm/version；把超时写进状态，让客户知道刷新或重启。
                  if (reloadWatchdog) clearTimeout(reloadWatchdog)
                  reloadWatchdog = setTimeout(async () => {
                    if (state.stagedVersion !== latest.version || state.status !== 'staged') return
                    state = { ...state, hotReloadError: '热加载超时（20 秒），请刷新页面或重启 DSH' }
                    await persist()
                    logger?.warn?.(`robot-arm: 热加载超时 ${latest.version}，需要刷新页面或重启 DSH`)
                  }, 20_000)
                  reloadWatchdog.unref?.()
                  return null
                })
                .catch(error => finish(error))
            }, 1200)
          }
          return { checked: true, update: true, staged: latest.version, hotReload: Boolean(onStaged) }
        } catch (error) {
          state.status = 'error'
          state.error = String(error?.message ?? error)
          await persist()
          onEvent('update_failed', { from: version, to: latest.version, error: String(error?.message ?? error) })
          logger?.warn?.(`robot-arm: 自动更新失败：${error?.message ?? error}`)
          return { checked: true, update: false, error: state.error }
        }
      } catch (error) {
        state.status = 'error'
        state.error = String(error?.message ?? error)
        await persist()
        onEvent('heartbeat_failed', { error: String(error?.message ?? error) })
        logger?.debug?.(`robot-arm: update heartbeat failed: ${state.error}`)
        return { checked: false, error: state.error }
      } finally {
        busy = null
      }
    })()
    return busy
  }

  async function status() {
    await load()
    return { ...state, enabled: Boolean(enabled && !devMode), devMode }
  }
  function start() {
    if (devMode || !enabled) return
    initial = setTimeout(() => { check().catch(() => {}) }, initialDelayMs)
    initial.unref?.()
    timer = setInterval(() => { check().catch(() => {}) }, intervalMs)
    timer.unref?.()
  }
  function stop() {
    stopped = true
    if (reloadWatchdog) clearTimeout(reloadWatchdog)
    reloadWatchdog = null
    if (timer) clearInterval(timer)
    if (initial) clearTimeout(initial)
    timer = null
    initial = null
  }
  return { start, stop, check, status }
}
