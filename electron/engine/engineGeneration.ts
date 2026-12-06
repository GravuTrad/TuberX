import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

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
  const old = readActive(dir)
  const id = randomUUID()
  const root = join(dir, ROOT)
  const target = join(root, id)
  const temp = join(dir, `${POINTER}.${id}.tmp`)
  mkdirSync(root, { recursive: true })
  renameSync(staging, target)
  try {
    const path = join(target, exe)
    if (!existsSync(path)) throw new Error('staged engine missing before validation')
    const result = await validate(path)
    const previousId = [old?.active, old?.previous].find(candidate => valid(candidate) && existsSync(join(root, candidate, exe)))
    const next: Active = { schema: 1, active: id, previous: previousId }
    const fd = openSync(temp, 'wx')
    try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd) } finally { closeSync(fd) }
    replacePointer(temp, join(dir, POINTER))
    activeByDirectory.set(dir, next)
    return { path, result }
  } catch (e) {
    try { rmSync(temp, { force: true }) } catch { /* preserve original error */ }
    try { rmSync(target, { recursive: true, force: true }) } catch { /* leave orphan for maintenance */ }
    throw e
  }
}
