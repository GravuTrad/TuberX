import { test, expect } from 'bun:test'
import { ProbeQueue, stableProbeBatch } from '../electron/engine/probeQueue'

test('all callers share one probe per identity and different probes are serialized', async () => {
  const q = new ProbeQueue<string, number>()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const starts: string[] = []
  const a = q.run('yt-dlp:old', async () => { starts.push('old'); await gate; return 1 })
  const b = q.run('yt-dlp:old', async () => { throw Error('duplicate probe') })
  const c = q.run('ffmpeg', async () => { starts.push('ffmpeg'); return 2 })
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(starts).toEqual(['old'])
  release()
  expect(await Promise.all([a,b,c])).toEqual([1,1,2])
  expect(starts).toEqual(['old','ffmpeg'])
})
test('a failed probe releases its queue slot', async () => {
  const q = new ProbeQueue<string, number>()
  await expect(q.run('yt-dlp', async () => { throw Error('failed') })).rejects.toThrow('failed')
  expect(await q.run('yt-dlp', async () => 1)).toBe(1)
})

test('batch refreshes a tool replaced during a later probe', async () => {
  let version = 'old'
  const result = await stableProbeBatch(['engine', 'other'], key => key === 'engine' ? version : key, async key => {
    if (key === 'other') { version = 'new'; return 'other' }
    return version
  }, () => 'unstable')
  expect(result).toEqual(['new','other'])
})
test('batch never reports a continuously changing generation as valid', async () => {
  let n = 0
  expect(await stableProbeBatch(['engine'], () => String(n), async () => { n++; return 'stale' }, () => 'unstable')).toEqual(['unstable'])
})
