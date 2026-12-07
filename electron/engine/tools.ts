import type { ToolStatus } from '../../shared/types'
import { potDir, resolveTool, TOOL_NAMES, type ToolName } from './paths'
import { existsSync } from 'node:fs'
import { fingerprint } from './toolIdentity'
import { join } from 'node:path'
import Store from 'electron-store'
import { run } from './run'
import { tm } from '../i18n'
import { engineLog } from './log'
import { cachedVersion, sameFile, type CachedTool, type ToolFingerprint } from './toolCache'
import { ProbeQueue, stableProbeBatch } from './probeQueue'

type CheckedTool = Exclude<ToolName, 'pot-helper'>

const VERSION_ARGS: Record<CheckedTool, string[]> = {
  'yt-dlp': ['--version'],
  ffmpeg: ['-version'],
  aria2c: ['--version'],
  deno: ['--version'],
}

// Only remembered versions live here: a damaged file is dropped and every tool is simply checked again.
let store: Store<Partial<Record<CheckedTool, CachedTool>>> | null = null
function cache() {
  return (store ??= new Store<Partial<Record<CheckedTool, CachedTool>>>({ name: 'tool-versions', clearInvalidConfig: true }))
}

function parseVersion(name: CheckedTool, out: string): string | undefined {
  const first = out.split(/\r?\n/)[0] ?? ''
  switch (name) {
    case 'yt-dlp':
      return first.trim() || undefined
    case 'ffmpeg':
      return first.match(/version\s+(\S+)/)?.[1]?.replace(/-https?:.*$/, '') // builder URL suffix is noise
    case 'aria2c':
      return first.match(/version\s+(\S+)/)?.[1]
    case 'deno':
      return first.match(/deno\s+(\S+)/)?.[1]
  }
}

// Starting a tool waits for this: main opens it after the window's first paint, so a check that has to run
// (first launch, or after an update replaced a tool) never competes with drawing the window.
let startupGate: Promise<void> = Promise.resolve()
export function holdToolStartsUntil(gate: Promise<void>): void {
  startupGate = gate
}

const probes = new ProbeQueue<string, ToolStatus | null>()
const invalidated = new Set<CheckedTool>()
function readCached(name: CheckedTool, before: ToolFingerprint | null): string | null {
  if (invalidated.has(name)) return null
  try { return cachedVersion(cache().get(name), before) } catch { return null }
}
function remember(name: CheckedTool, identity: ToolFingerprint, version: string): void {
  // A cache write failure is not a tool execution failure.
  try { cache().set(name, { ...identity, version }); invalidated.delete(name) } catch { /* best effort */ }
}
function forget(name: CheckedTool): void {
  invalidated.add(name)
  try { cache().delete(name) } catch { /* ignore a stale persistent entry for this session */ }
}
export function rememberInstalledVersion(name: CheckedTool, path: string, version: string): void {
  if (resolveTool(name) !== path) return
  const identity = fingerprint(path)
  if (identity) remember(name, identity, version)
}

/** Re-resolve after the startup gate and after each probe; never cache a stale result. */
export async function checkTool(name: CheckedTool, fresh = false): Promise<ToolStatus> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const path = resolveTool(name)
    if (!path) return { name, path: '', ok: false, error: tm('tool.notFound') }
    const before = fingerprint(path)
    if (!fresh) {
      const version = readCached(name, before)
      if (version) return { name, path, version, ok: true }
    }
    await startupGate
    const nowPath = resolveTool(name)
    const now = nowPath ? fingerprint(nowPath) : null
    if (!before || !now || !sameFile(before, now)) continue
    if (!fresh) {
      const version = readCached(name, now)
      if (version) return { name, path, version, ok: true }
    }
    const status = await probes.run(JSON.stringify([name, now]), async () => {
      const currentPath = resolveTool(name)
      const current = currentPath ? fingerprint(currentPath) : null
      if (!current || !sameFile(now, current)) return null
      const started = performance.now()
      try {
        const res = await run(path, VERSION_ARGS[name], { timeoutMs: name === 'yt-dlp' ? 90000 : 15000 }).done
        const version = parseVersion(name, res.stdout || res.stderr)
        const ok = res.code === 0 && !!version && !res.timedOut && !res.stalled && !res.orphaned
        engineLog('tools', `${name} ${version ?? '?'} checked in ${Math.round(performance.now() - started)} ms`)
        const afterPath = resolveTool(name)
        const after = afterPath ? fingerprint(afterPath) : null
        if (!after || !sameFile(current, after)) return null
        if (ok && version) remember(name, after, version)
        else forget(name)
        return { name, path, version, ok, error: ok ? undefined : res.code === 0 ? tm('error.generic') : tm('error.exitCode', { code: res.code ?? '?' }) }
      } catch (e) {
        engineLog('tools', `${name} check failed: ${(e as Error).message}`)
        const afterPath = resolveTool(name)
        const after = afterPath ? fingerprint(afterPath) : null
        if (!after || !sameFile(current, after)) return null
        forget(name)
        return { name, path, ok: false, error: (e as Error).message }
      }
    })
    const afterPath = resolveTool(name)
    const after = afterPath ? fingerprint(afterPath) : null
    if (status && after && sameFile(now, after)) return status
  }
  return { name, path: resolveTool(name) ?? '', ok: false, error: tm('tool.notFound') }
}

/**
 * All tools, one at a time. Every caller shares the per-identity probe queue; a direct engine version request
 * cannot start another probe concurrently. Cached successful checks are reused.
 */
export async function checkAllTools(fresh = false): Promise<ToolStatus[]> {
    const tools: ToolStatus[] = await stableProbeBatch(TOOL_NAMES, name => {
      const path = resolveTool(name)
      return JSON.stringify(path ? fingerprint(path) : null)
    }, name => checkTool(name, fresh), name => ({ name, path: resolveTool(name) ?? '', ok: false, error: tm('error.generic') }))
    const pot = potDir()
    const ok = !!pot && existsSync(join(pot, 'plugins', 'bgutil-ytdlp-pot-provider.zip')) && existsSync(join(pot, 'server', 'node_modules', 'canvas'))
    tools.push({ name: 'pot-helper', path: pot ?? '', version: ok ? 'bgutil 1.3.2' : undefined, ok, error: ok ? undefined : tm('tool.notBundled') })
    return tools
}
