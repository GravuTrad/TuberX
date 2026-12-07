/**
 * Remembered tool versions (issue #5: slow first launch on Windows).
 *
 * Starting a tool to ask its version costs little on macOS, but on Windows the antivirus scans an unsigned
 * exe inside process creation, and that runs on the app's main thread. ffmpeg (~146 MB) and deno (~97 MB)
 * took the window 10-28 s to appear on a cold launch. A version only changes when the file changes, so a
 * tool whose path, size and modified time match the last good check is not started again.
 *
 * Pure on purpose: no electron or fs imports, so it is tested directly.
 */
export interface ToolFingerprint {
  path: string
  size: number
  mtimeMs: number
  ctimeMs?: number
  ino?: number
  dependencies?: string
}

export interface CachedTool extends ToolFingerprint {
  version: string
  source?: 'manifest' | 'probe' | 'metadata'
  runtimeStamp?: string
}

export function sameFile(a: ToolFingerprint, b: ToolFingerprint): boolean {
  return a.path === b.path && a.size === b.size && a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dependencies === b.dependencies
}

/** The remembered version when the file on disk is the one that was checked; otherwise null (start it). */
export function cachedVersion(entry: CachedTool | undefined, now: ToolFingerprint | null): string | null {
  if (!entry || !now || typeof entry.version !== 'string' || !entry.version.trim() || (entry.source !== undefined && entry.source !== 'manifest' && entry.source !== 'probe' && entry.source !== 'metadata')) return null
  return sameFile(entry, now) ? entry.version : null
}

/** Advisory-only entries must never suppress a verification or repair. */
export function confirmedCachedVersion(entry: CachedTool | undefined, now: ToolFingerprint | null): string | null {
  return entry?.source === 'metadata' ? null : cachedVersion(entry, now)
}
