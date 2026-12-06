import { statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ToolFingerprint } from './toolCache'

/** A cheap change detector, not a cryptographic integrity or runtime-health guarantee. */
export function fingerprint(path: string): ToolFingerprint | null {
  try {
    const s = statSync(path)
    if (!s.isFile()) return null
    let dependencies: string | undefined
    if (/^yt-dlp(?:\.exe)?$/i.test(basename(path))) {
      try {
        const d = statSync(join(dirname(path), '_internal'))
        dependencies = `${d.ino}:${d.mtimeMs}:${d.ctimeMs}`
      } catch { /* single-file tool or a missing runtime: a real probe decides health */ }
    }
    return { path, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, ino: s.ino, dependencies }
  } catch { return null }
}
