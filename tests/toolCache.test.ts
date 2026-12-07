import { describe, expect, test } from 'bun:test'
import { cachedVersion, sameFile } from '../electron/engine/toolCache'

const ffmpeg = { path: 'C:\\TuberX\\resources\\bin\\ffmpeg.exe', size: 145872384, mtimeMs: 1725256200000 }

describe('remembered tool versions (#5)', () => {
  test('an unchanged file reuses the remembered version, so nothing is started', () => {
    expect(cachedVersion({ ...ffmpeg, version: '7.1' }, { ...ffmpeg })).toBe('7.1')
  })

  test('a changed size, date or path means the tool is checked again', () => {
    const entry = { ...ffmpeg, version: '7.1' }
    expect(cachedVersion(entry, { ...ffmpeg, size: ffmpeg.size + 1 })).toBeNull()
    expect(cachedVersion(entry, { ...ffmpeg, mtimeMs: ffmpeg.mtimeMs + 1000 })).toBeNull()
    expect(cachedVersion(entry, { ...ffmpeg, path: 'C:\\Users\\a\\AppData\\Roaming\\TuberX\\bin\\ffmpeg.exe' })).toBeNull()
  })

  test('nothing remembered, a missing file, or an empty version is a check', () => {
    expect(cachedVersion(undefined, ffmpeg)).toBeNull()
    expect(cachedVersion({ ...ffmpeg, version: '7.1' }, null)).toBeNull()
    expect(cachedVersion({ ...ffmpeg, version: '' }, ffmpeg)).toBeNull()
  })

  test('sameFile compares path, size and modified time', () => {
    expect(sameFile(ffmpeg, { ...ffmpeg })).toBe(true)
    expect(sameFile(ffmpeg, { ...ffmpeg, mtimeMs: 0 })).toBe(false)
  })
})

test('inode, ctime and dependency directory changes invalidate an earlier observation', () => {
  const entry = { ...ffmpeg, version: '7.1', ino: 1, ctimeMs: 42, dependencies: 'one' }
  expect(cachedVersion(entry, {...entry, ino: 2})).toBeNull()
  expect(cachedVersion(entry, {...entry, ctimeMs: 43})).toBeNull()
  expect(cachedVersion(entry, {...entry, dependencies: 'two'})).toBeNull()
})
