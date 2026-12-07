import { describe, expect, test } from 'bun:test'
import { run } from '../electron/engine/run'

// The child is this same runtime running a short script, never a shell: run() exists to start tools without one,
// and a test that handed it `sh -c` made static analysis (CodeQL alert 2) treat every argument list in the app as
// shell input.
const runtime = process.execPath

describe('run() idle watchdog', () => {
  test('kills a silent process tree and reports stalled', async () => {
    const started = Date.now()
    // A parent that starts a silent child of its own, prints once and then waits: both must be gone afterwards.
    const script = `const c = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(300000)'], { stdio: ['ignore', 'ignore', 'ignore'] }); console.log('started'); await c.exited`
    const { child, done } = run(runtime, ['-e', script], { idleTimeoutMs: 1500 })
    const res = await done
    expect(res.stalled).toBe(true)
    expect(res.stdout).toContain('started')
    expect(Date.now() - started).toBeLessThan(30000)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  }, 40000)

  test('a chatty process is never considered stalled', async () => {
    const script = `for (let i = 0; i < 3; i++) { console.log('tick'); await Bun.sleep(500) }`
    const { done } = run(runtime, ['-e', script], { idleTimeoutMs: 5000 })
    const res = await done
    expect(res.stalled).toBe(false)
    expect(res.code).toBe(0)
  }, 20000)
})

test('hard deadline is reported independently of the exit code', async () => {
  const result = await run(runtime,['-e','await Bun.sleep(30000)'],{timeoutMs:200}).done
  expect(result.timedOut).toBe(true)
},15000)

test('a previously cancelled signal prevents process creation', () => {
  const ac = new AbortController()
  ac.abort()
  expect(() => run(runtime, ['-e', 'throw Error("must not start")'], { signal: ac.signal })).toThrow('cancelled')
})
