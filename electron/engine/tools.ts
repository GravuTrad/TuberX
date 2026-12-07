import type { ToolStatus } from '../../shared/types'
import { potDir, resolveTool, userBinDir, TOOL_NAMES, type ToolName } from './paths'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import Store from 'electron-store'
import { run } from './run'
import { tm } from '../i18n'
import { engineLog } from './log'
import { cachedVersion, sameFile, type CachedTool, type ToolFingerprint } from './toolCache'
import { fingerprint, runtimeDependencyStamp } from './toolIdentity'
import { observedSuccess, forgetSuccess, observeToolSuccess, notifyToolChange } from './toolRuntime'
import { bundledVersion, confirmedBundledVersion } from './bundledManifest'
import { ProbeQueue } from './probeQueue'
import { startupTasks } from './startupTasks'
import { recoverPreviousGeneration } from './engineGeneration'

type CheckedTool = Exclude<ToolName, 'pot-helper'>
const VERSION_ARGS: Record<CheckedTool, string[]> = {
  'yt-dlp': ['--version'], ffmpeg: ['-version'], aria2c: ['--version'], deno: ['--version'],
}
let store: Store<Partial<Record<CheckedTool, CachedTool>>> | null = null
const cache = () => (store ??= new Store<Partial<Record<CheckedTool, CachedTool>>>({ name: 'tool-versions', clearInvalidConfig: true }))
const remembered = new Map<CheckedTool, CachedTool | null>()
const failures = new Map<CheckedTool, { identity: ToolFingerprint; error: string }>()
const probes = new ProbeQueue<string, ToolStatus | null>()
function current(name: CheckedTool): ToolFingerprint | null {
  const path = resolveTool(name)
  return path ? fingerprint(path) : null
}
function unchanged(name: CheckedTool, before: ToolFingerprint): boolean {
  const after = current(name)
  return !!after && sameFile(before, after)
}
function readVersion(name: CheckedTool, identity: ToolFingerprint): string | null {
  if (remembered.has(name)) return cachedVersion(remembered.get(name) ?? undefined, identity)
  try {
    const entry = cache().get(name)
    remembered.set(name, entry ?? null)
    return cachedVersion(entry, identity)
  } catch (e) {
    engineLog('tools', `cache read failed: ${(e as Error).message}`)
    remembered.set(name, null)
    return null
  }
}
function remember(name: CheckedTool, entry: CachedTool): void {
  remembered.set(name, entry)
  failures.delete(name)
  notifyToolChange()
  try { cache().set(name, entry) } catch (e) { engineLog('tools', `cache write failed: ${(e as Error).message}`) }
}
function fail(name: CheckedTool, identity: ToolFingerprint, error: string): void {
  remembered.set(name, null)
  failures.set(name, { identity, error })
  forgetSuccess(identity.path)
  notifyToolChange()
  try { cache().delete(name) } catch (e) { engineLog('tools', `cache delete failed: ${(e as Error).message}`) }
}
export function rememberInstalledVersion(name: CheckedTool, validated: ToolFingerprint | null, version: string, runtimeStamp?: string): void {
  const now = current(name)
  if (now && validated && sameFile(now, validated) && version) remember(name, { ...now, version, runtimeStamp, source: 'probe' })
}
function parseVersion(name: CheckedTool, out: string): string | undefined {
  const first = out.split(/\r?\n/)[0] ?? ''
  switch (name) {
    case 'yt-dlp': return first.trim() || undefined
    case 'ffmpeg': return first.match(/version\s+(\S+)/)?.[1]?.replace(/-https?:.*$/, '')
    case 'aria2c': return first.match(/version\s+(\S+)/)?.[1]
    case 'deno': return first.match(/deno\s+(\S+)/)?.[1]
  }
}
function missing(name: CheckedTool): ToolStatus {
  return { name, path: '', ok: false, error: tm('tool.notFound') }
}
/** An inexpensive snapshot: existence, advisory version, and evidence of successful execution are separate. */
export function inspectTool(name: CheckedTool): ToolStatus {
  const now = current(name)
  if (!now) return missing(name)
  const version = readVersion(name, now)
  const success = observedSuccess(now)
  const failed = failures.get(name)
  if (!success && failed && sameFile(failed.identity, now)) return { name, path: now.path, ok: false, error: failed.error }
  return { name, path: now.path, version: version ?? bundledVersion(name, now), ok: true,
    verification: success ? 'verified' : version && (remembered.get(name)?.source === 'probe' || remembered.get(name)?.source === undefined) ? 'previous' : 'unverified' }
}
/** Only the updater needs confirmed version data without a current execution. Never use an advisory version for it. */
export async function knownToolVersion(name: CheckedTool): Promise<string | null> {
  const now = current(name)
  if (!now) return null
  const versionFromCache = readVersion(name, now)
  // Metadata is advisory: a dependency audit invalidated the previous runtime evidence.
  if (versionFromCache && remembered.get(name)?.source === 'metadata') return null
  if (versionFromCache) return versionFromCache
  const failed = failures.get(name)
  if (failed && sameFile(failed.identity, now)) return null
  const version = await confirmedBundledVersion(name, now)
  if (version && unchanged(name, now)) {
    // A real probe may have completed while the hash was being read. Prefer its result.
    const latestFailure = failures.get(name)
    if (latestFailure && sameFile(latestFailure.identity, now)) return null
    const latestVersion = readVersion(name, now)
    if (latestVersion && remembered.get(name)?.source === 'metadata') return null
    if (latestVersion) return latestVersion
    remember(name, { ...now, version, source: 'manifest' })
    return version
  }
  return null
}
/** Explicit diagnostics share real probes by identity and run one at a time. No aggregate single-flight. */
export async function checkTool(name: CheckedTool, fresh = false): Promise<ToolStatus> {
  for (let attempt = 0; attempt < 3 && !startupTasks.isClosed; attempt++) {
    const now = current(name)
    if (!now) return missing(name)
    if (!fresh) {
      const status = inspectTool(name)
      if (status.ok && status.version && status.verification !== 'unverified') return status
    }
    const result = await probes.run(JSON.stringify([name, now]), async () => {
      // Automatic callers are already gated by StartupTasks; an explicit user diagnostic need not wait.
      if (startupTasks.isClosed) return null
      if (!unchanged(name, now)) return null
      const started = performance.now()
      let version: string | undefined
      let error: string | undefined
      let failedExecution = false
      let runtimeStamp: string | undefined
      try {
        const beforeRuntime = name === 'yt-dlp' ? await runtimeDependencyStamp(now.path, startupTasks.signal) : undefined
        if (!unchanged(name, now)) return null
        const spawnStarted = performance.now()
        const proc = run(now.path, VERSION_ARGS[name], { timeoutMs: name === 'yt-dlp' ? 90000 : 15000, signal: startupTasks.signal })
        const spawnMs = performance.now() - spawnStarted
        if (spawnMs > 250) engineLog('tools', `${name} spawn returned in ${Math.round(spawnMs)} ms`)
        const res = await proc.done
        version = parseVersion(name, res.stdout || res.stderr)
        if (res.timedOut || res.stalled || res.orphaned) error = tm('error.generic')
        else if (res.code !== 0) { error = tm('error.exitCode', { code: res.code ?? '?' }); failedExecution = res.code !== null }
        else if (!version) { error = tm('error.generic'); failedExecution = true; engineLog('tools', `${name}: unrecognized version output`) }
        const afterRuntime = name === 'yt-dlp' ? await runtimeDependencyStamp(now.path, startupTasks.signal) : undefined
        runtimeStamp = afterRuntime
        if (beforeRuntime !== afterRuntime) {
          if (unchanged(name, now)) fail(name, now, 'Runtime dependencies changed during validation')
          return null
        }
      } catch (e) { error = (e as Error).message }
      engineLog('tools', `${name} ${error ? `check failed: ${error}` : version} in ${Math.round(performance.now() - started)} ms`)
      if (startupTasks.isClosed || !unchanged(name, now)) return null
      if (error || !version) {
        const message = error || tm('error.exitCode', { code: '?' })
        fail(name, now, message)
        if (name === 'yt-dlp' && failedExecution && !startupTasks.isClosed) {
          try {
            const recovered = await recoverPreviousGeneration(userBinDir(), process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp', now.path, async path => {
              const before = fingerprint(path)
              const beforeRuntime = await runtimeDependencyStamp(path, startupTasks.signal)
              const probe = await run(path, VERSION_ARGS[name], { timeoutMs: 90000, signal: startupTasks.signal }).done
              startupTasks.signal.throwIfAborted()
              const version = parseVersion(name, probe.stdout || probe.stderr)
              const after = fingerprint(path)
              const runtimeStamp = await runtimeDependencyStamp(path, startupTasks.signal)
              if (beforeRuntime !== runtimeStamp) throw Error('previous engine dependencies changed during validation')
              startupTasks.signal.throwIfAborted()
              if (probe.code !== 0 || probe.timedOut || probe.orphaned || probe.stalled || !version || !before || !after || !sameFile(before, after)) throw Error('previous engine failed validation')
              return { version, identity: after, runtimeStamp }
            })
            if (recovered) {
              rememberInstalledVersion(name, recovered.result.identity, recovered.result.version, recovered.result.runtimeStamp)
              engineLog('engine', 'recovered previous yt-dlp ' + recovered.result.version + ' after failed version probe')
              return null
            }
          } catch (e) { engineLog('engine', 'previous engine recovery failed: ' + String(e)) }
        }
        return { name, path: now.path, ok: false, error: message } as ToolStatus
      }
      observeToolSuccess(now)
      remember(name, { ...now, version, runtimeStamp, source: 'probe' })
      return { name, path: now.path, version, ok: true, verification: 'verified' } as ToolStatus
    })
    if (result && unchanged(name, now)) return result
  }
  // Multiple replacements during a check: never publish the retired generation as current.
  return inspectTool(name)
}
function potStatus(): ToolStatus {
  const pot = potDir()
  const ok = !!pot && existsSync(join(pot, 'plugins', 'bgutil-ytdlp-pot-provider.zip')) && existsSync(join(pot, 'server', 'node_modules', 'canvas'))
  return { name: 'pot-helper', path: pot ?? '', version: ok ? 'bgutil 1.3.2' : undefined, ok,
    verification: ok ? 'unverified' : undefined, error: ok ? undefined : tm('tool.notBundled') }
}
export function inspectAllTools(): ToolStatus[] { return [...TOOL_NAMES.map(inspectTool), potStatus()] }
export async function checkAllTools(fresh = true): Promise<ToolStatus[]> {
  await Promise.all(TOOL_NAMES.map(name => checkTool(name, fresh)))
  // Take a fresh snapshot after the last probe; an update may have retired an earlier result.
  return inspectAllTools()
}

/** Check past runtime evidence well after initial rendering, without starting an executable.
 * A changed dependency invalidates the historical health observation, not the known executable version.
 */
export async function auditCachedRuntime(): Promise<void> {
  const name = 'yt-dlp'
  const now = current(name)
  if (!now) return
  const version = readVersion(name, now)
  const entry = remembered.get(name)
  if (!version || !entry?.runtimeStamp) return
  const stamp = await runtimeDependencyStamp(now.path, startupTasks.signal)
  if (startupTasks.isClosed || !unchanged(name, now) || remembered.get(name) !== entry || stamp === entry.runtimeStamp) return
  forgetSuccess(now.path)
  remember(name, { ...now, version, source: 'metadata' })
  engineLog('tools', 'yt-dlp runtime dependencies changed; previous health evidence invalidated')
}
