import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { rm, readdir, lstat, writeFile } from 'node:fs/promises'

const POINTER = 'yt-dlp.active.json'
const ROOT = 'yt-dlp-versions'
interface Active { schema: 1; active: string; previous?: string }
const valid = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
// The app is single-instance. Read once per directory, then publish only after pointer replacement.
const activeByDirectory = new Map<string, Active | null>()
function readActive(dir: string): Active | null {
  if (activeByDirectory.has(dir)) return activeByDirectory.get(dir) ?? null
  try {
    const a = JSON.parse(readFileSync(join(dir, POINTER), 'utf8')) as Active
    if (a.schema !== 1 || !valid(a.active)) throw new Error('invalid engine pointer')
    const result: Active = { schema: 1, active: a.active, previous: valid(a.previous) ? a.previous : undefined }
    activeByDirectory.set(dir, result)
    return result
  } catch { activeByDirectory.set(dir, null); return null }
}
export function generationCandidates(dir: string, exe: string): string[] {
  const a = readActive(dir)
  if (!a) return []
  return [a.active, a.previous].filter(valid).map(id => join(dir, ROOT, id, exe))
}

/**
 * Move into a final generation directory, validate there, then replace a small pointer on the same volume.
 * Old directories remain intact: an existing operation may hold an absolute path for a later stage.
 * On pointer failure the old pointer remains unchanged; the unactivated generation is removed best-effort.
 */
export async function activateGeneration<T>(dir: string, staging: string, exe: string, validate: (path: string) => Promise<T>, replacePointer: typeof renameSync = renameSync): Promise<{ path: string; result: T }> {
  const id = randomUUID()
  const root = join(dir, ROOT)
  const target = join(root, id)
  mkdirSync(root, { recursive: true })
  renameSync(staging, target)
  try {
    const path = join(target, exe)
    if (!existsSync(path)) throw new Error('staged engine missing before validation')
    const result = await validate(path)
    const old = readActive(dir) // recovery may have changed the pointer while validation ran
    const previousId = [old?.active, old?.previous].find(candidate => valid(candidate) && existsSync(join(root, candidate, exe)))
    const next: Active = { schema: 1, active: id, previous: previousId }
    publish(dir, next, replacePointer)
    return { path, result }
  } catch (e) {
    try { rmSync(target, { recursive: true, force: true }) } catch { /* leave orphan for maintenance */ }
    throw e
  }
}

function publish(dir: string, next: Active, replacePointer: typeof renameSync = renameSync): void {
  const temp = join(dir, POINTER + '.' + randomUUID() + '.tmp')
  try {
    const fd = openSync(temp, 'wx')
    try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd) } finally { closeSync(fd) }
    replacePointer(temp, join(dir, POINTER))
    activeByDirectory.set(dir, next)
  } finally { try { rmSync(temp, { force: true }) } catch { /* best effort */ } }
}

/** Roll back only a confirmed failed active executable, and validate its fallback first.
 * Never overwrite a pointer changed while validating; do not make a failed generation the next fallback.
 */
export async function recoverPreviousGeneration<T>(dir: string, exe: string, failedPath: string,
  validate: (path: string) => Promise<T>, replacePointer: typeof renameSync = renameSync): Promise<{ path: string; result: T } | null> {
  const before = readActive(dir)
  if (!before?.previous || failedPath !== join(dir, ROOT, before.active, exe)) return null
  const path = join(dir, ROOT, before.previous, exe)
  if (!existsSync(path)) return null
  const result = await validate(path)
  if (readActive(dir) !== before) return null
  publish(dir, { schema: 1, active: before.previous }, replacePointer)
  return { path, result }
}

/** Snapshot only at launch, before new generations can be created. No removal in the update path.
 * Retain active and previous plus a seven-day grace period. Unknown/corrupt pointers disable pruning.
 */
export async function retiredAtLaunch(dir: string, now = Date.now(), graceMs = 7 * 86400_000): Promise<string[]> {
  const active = readActive(dir)
  if (!active) return []
  const keep = new Set([active.active, active.previous])
  const root = join(dir, ROOT)
  try {
    const entries = await readdir(root, { withFileTypes: true })
    const retired: string[] = []
    for (const e of entries) {
      if (!e.isDirectory() || !valid(e.name) || keep.has(e.name)) continue
      try {
        const s = await lstat(join(root, e.name))
        if (!s.isDirectory() || s.isSymbolicLink()) continue
        // The grace period begins when the directory is first observed retired, not when it was created.
        const marker = join(root, e.name, '.retired')
        let stamp
        try { stamp = await lstat(marker) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            await writeFile(marker, '', { flag: 'wx' }).catch(() => {})
          }
          continue
        }
        if (stamp.isFile() && !stamp.isSymbolicLink() && now - Math.max(stamp.mtimeMs, stamp.ctimeMs) >= graceMs) retired.push(e.name)
      } catch { /* disappeared or inaccessible */ }
    }
    return retired
  } catch { return [] }
}

export async function pruneRetired(dir: string, candidates: string[], signal?: AbortSignal): Promise<number> {
  let removed = 0
  for (const id of candidates) {
    if (signal?.aborted) break
    const a = readActive(dir)
    if (!a || !valid(id) || id === a.active || id === a.previous) continue
    const path = join(dir, ROOT, id)
    try {
      const s = await lstat(path)
      if (!s.isDirectory() || s.isSymbolicLink()) continue
      const current = readActive(dir)
      if (!current || id === current.active || id === current.previous) continue
      await rm(path, { recursive: true, force: false })
      removed++
    } catch { /* locks and I/O errors are nonfatal */ }
  }
  return removed
}
