import { statSync } from 'node:fs'
import { lstat, readdir, readlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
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

/** Recursive metadata audit around actual diagnostics, never the renderer startup snapshot.
 * Detects ordinary nested changes during validation. No directory symlink traversal or DLL reads.
 */
export async function runtimeDependencyStamp(path: string, signal?: AbortSignal): Promise<string> {
  const root = join(dirname(path), '_internal')
  const h = createHash('sha256')
  async function visit(dir: string, rel: string): Promise<void> {
    signal?.throwIfAborted()
    const children = await readdir(dir, { withFileTypes: true })
    children.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    for (const child of children) {
      signal?.throwIfAborted()
      const full = join(dir, child.name)
      const name = rel + '/' + child.name
      const st = await lstat(full)
      h.update(JSON.stringify([name, st.mode, st.size, st.ino, st.mtimeMs, st.ctimeMs]))
      if (st.isSymbolicLink()) h.update(await readlink(full))
      else if (st.isDirectory()) await visit(full, name)
    }
  }
  try {
    const st = await lstat(root)
    if (!st.isDirectory() || st.isSymbolicLink()) return 'no-runtime-directory'
    await visit(root, '')
    return h.digest('hex')
  } catch (e) {
    signal?.throwIfAborted()
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing-or-changed'
    throw e
  }
}
