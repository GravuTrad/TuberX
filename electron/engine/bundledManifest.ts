import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { bundledBinDir } from './paths'
import { fingerprint } from './toolIdentity'
import { sameFile, type ToolFingerprint } from './toolCache'

interface ManifestEntry { file: string; version: string; size: number; sha256: string }
interface Manifest { schema: 1; platform: string; arch: string; tools: Record<string, ManifestEntry> }
let loaded: { root: string; manifest: Manifest | null } | undefined
function manifest(): { root: string; manifest: Manifest | null } {
  const root = bundledBinDir()
  if (loaded?.root === root) return loaded
  try {
    const m = JSON.parse(readFileSync(join(root, 'tool-manifest.json'), 'utf8')) as Manifest
    if (m.schema !== 1 || m.platform !== process.platform || m.arch !== process.arch || !m.tools) throw new Error('incompatible tool manifest')
    return (loaded = { root, manifest: m })
  } catch { return (loaded = { root, manifest: null }) }
}
function entry(name: string, file: ToolFingerprint): ManifestEntry | undefined {
  const { root, manifest: m } = manifest()
  const e = m?.tools[name]
  if (!e || typeof e.version !== 'string' || !e.version || !/^[a-f0-9]{64}$/.test(e.sha256) || e.size !== file.size) return
  // Do not attribute a bundled version to an override or an arbitrary PATH executable.
  const expected = name === 'yt-dlp' ? `yt-dlp/yt-dlp${process.platform === 'win32' ? '.exe' : ''}` : `${name}${process.platform === 'win32' ? '.exe' : ''}`
  if (e.file !== expected || relative(root, file.path).split(sep).join('/') !== expected) return
  return e
}
/** Advisory display only. Does not read/hash the executable and does not claim that it works. */
export function bundledVersion(name: string, file: ToolFingerprint): string | undefined {
  return entry(name, file)?.version
}
/** Before using a manifest version for an updater decision, check actual bytes off the startup path. */
export async function confirmedBundledVersion(name: string, file: ToolFingerprint): Promise<string | undefined> {
  const e = entry(name, file)
  if (!e) return
  try {
    const h = createHash('sha256')
    for await (const chunk of createReadStream(file.path)) h.update(chunk)
    const after = fingerprint(file.path)
    if (after && sameFile(file, after) && h.digest('hex') === e.sha256) return e.version
  } catch { /* optional metadata: fall back to a real probe */ }
}
