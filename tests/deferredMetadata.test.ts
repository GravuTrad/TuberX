import { test, expect } from 'bun:test'
import { DeferredMetadata } from '../electron/queue/deferredMetadata'
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

test('restored metadata waits for readiness, runs serially, and skips consumed entries', async () => {
  const q = new DeferredMetadata()
  for (const id of ['a','b','c']) q.add(id)
  const calls: string[] = []
  await tick()
  expect(calls).toEqual([])
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const run = q.resume(async id => { calls.push(id); if (id === 'a') await gate })
  await tick()
  expect(calls).toEqual(['a'])
  q.delete('b')
  await q.resume(async () => { throw Error('duplicate drain') })
  release()
  await run
  expect(calls).toEqual(['a','c'])
})

test('closing a pending drain prevents subsequent automatic requests', async () => {
  const q = new DeferredMetadata()
  q.add('a'); q.add('b')
  const calls: string[] = []
  await q.resume(async id => { calls.push(id); q.close() })
  expect(calls).toEqual(['a'])
  await q.resume(async () => { throw Error('closed drain') })
})

test('a rejected restoration and a failing reporter do not strand the remaining rows', async () => {
  const failed: string[] = []
  const calls: string[] = []
  const q = new DeferredMetadata(id => { failed.push(id); throw Error('report failure') })
  q.add('a'); q.add('b')
  await q.resume(async id => { calls.push(id); if (id === 'a') throw Error('fetch failure') })
  expect(calls).toEqual(['a','b'])
  expect(failed).toEqual(['a'])
})
