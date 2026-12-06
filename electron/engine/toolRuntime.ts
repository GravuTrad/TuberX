import { basename } from 'node:path'
import { fingerprint } from './toolIdentity'
import { sameFile, type ToolFingerprint } from './toolCache'

// A real successful operation is evidence of execution, not of every codec/feature working.
// A non-zero exit can be a network/input error, so it must not mark the tool broken.
const successful = new Map<string, ToolFingerprint>()
export function observeToolStart(path: string): ToolFingerprint | null {
  if (!/^(?:yt-dlp|ffmpeg|aria2c|deno)(?:\.exe)?$/i.test(basename(path))) return null
  return fingerprint(path)
}
export function observeToolSuccess(before: ToolFingerprint | null): void {
  if (!before) return
  const after = fingerprint(before.path)
  if (!after || !sameFile(before, after)) return
  successful.delete(before.path)
  successful.set(before.path, after)
  if (successful.size > 64) successful.delete(successful.keys().next().value!)
}
export function observedSuccess(now: ToolFingerprint): boolean {
  const previous = successful.get(now.path)
  return !!previous && sameFile(previous, now)
}
export function forgetSuccess(path: string): void { successful.delete(path) }
