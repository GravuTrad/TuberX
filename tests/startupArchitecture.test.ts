import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ProbeQueue } from '../electron/engine/probeQueue'
import { StartupTasks } from '../electron/engine/startupTasks'
import { activateGeneration, generationCandidates, recoverPreviousGeneration, retiredAtLaunch, pruneRetired } from '../electron/engine/engineGeneration'
import { fingerprint, runtimeDependencyStamp } from '../electron/engine/toolIdentity'
import { cachedVersion, confirmedCachedVersion, sameFile } from '../electron/engine/toolCache'
import { observeToolStart, observeToolSuccess, observedSuccess, forgetSuccess } from '../electron/engine/toolRuntime'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const deferred = () => {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}
function sandbox(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'tuberx-startup-test-'))
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('same generation shares one version probe; different generations are independent', async () => {
  const queue = new ProbeQueue<string, string>()
  const gate = deferred()
  let calls = 0
  const a = queue.run('yt-dlp:old', async () => { calls++; await gate.promise; return 'old' })
  const duplicate = queue.run('yt-dlp:old', async () => { throw new Error('duplicate') })
  const b = queue.run('yt-dlp:new', async () => { calls++; return 'new' })
  assert.equal(a, duplicate)
  await tick()
  assert.equal(calls, 1)
  gate.release()
  assert.deepEqual(await Promise.all([a, duplicate, b]), ['old', 'old', 'new'])
  assert.equal(calls, 2)
})

test('a rejected probe does not poison the queue; an explicit new request can retry', async () => {
  const q = new ProbeQueue<string, number>()
  const fail = q.run('yt-dlp', async () => { throw new Error('probe failed') })
  const next = q.run('ffmpeg', async () => 1)
  await assert.rejects(fail, /probe failed/)
  assert.equal(await next, 1)
  assert.equal(await q.run('yt-dlp', async () => 2), 2)
})

test('automatic tasks wait for readiness; priority controls only queued background work', async () => {
  const tasks = new StartupTasks()
  const events: string[] = []
  tasks.schedule(() => events.push('restore'), 1)
  tasks.schedule(() => events.push('update'), 0)
  tasks.schedule(() => events.push('subscriptions'), 2)
  await tick()
  assert.deepEqual(events, [])
  tasks.open()
  await tick()
  assert.deepEqual(events, ['update', 'restore', 'subscriptions'])
  tasks.close()
})

test('pending automatic work yields while an interactive queue operation is active', async () => {
  const tasks = new StartupTasks()
  let busy = true
  let launched = false
  tasks.setCanStart(() => !busy)
  tasks.schedule(() => { launched = true })
  tasks.open()
  await tick()
  assert.equal(launched, false)
  busy = false
  tasks.setCanStart(() => !busy)
  await tick()
  assert.equal(launched, true)
  tasks.close()
})

test('closing before readiness cancels pending automatic tasks and timers', async () => {
  const tasks = new StartupTasks()
  let launched = 0
  tasks.schedule(() => { launched++ })
  tasks.schedule(() => { launched++ }, 1, 5)
  tasks.close()
  tasks.open()
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(launched, 0)
})

test('failed background task is reported and does not prevent subsequent tasks', async () => {
  const errors: unknown[] = []
  const tasks = new StartupTasks(error => errors.push(error))
  let later = false
  tasks.schedule(() => { throw new Error('background') })
  tasks.schedule(() => { later = true })
  tasks.open()
  await tick()
  assert.equal(errors.length, 1)
  assert.equal(later, true)
  tasks.close()
})

test('an engine replacement preserves paths used by in-flight operations', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const stage = join(dir, 'yt-dlp.new')
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'old')
    const { path: old } = await activateGeneration(dir, stage, 'yt-dlp', async path => readFileSync(path, 'utf8'))
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'new')
    const { path: next, result } = await activateGeneration(dir, stage, 'yt-dlp', async path => {
      assert.deepEqual(generationCandidates(dir, 'yt-dlp'), [old])
      return readFileSync(path, 'utf8')
    })
    assert.equal(result, 'new')
    assert.notEqual(old, next)
    assert.equal(readFileSync(old, 'utf8'), 'old')
    assert.equal(readFileSync(next, 'utf8'), 'new')
    assert.deepEqual(generationCandidates(dir, 'yt-dlp'), [next, old])
  } finally { cleanup() }
})

test('failure at the pointer replacement step leaves the old generation active', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const stage = join(dir, 'yt-dlp.new')
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'old')
    const { path: old } = await activateGeneration(dir, stage, 'yt-dlp', async path => readFileSync(path, 'utf8'))
    const pointer = join(dir, 'yt-dlp.active.json')
    const before = readFileSync(pointer, 'utf8')
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'new')
    await assert.rejects(activateGeneration(dir, stage, 'yt-dlp', async () => 'new', () => { throw new Error('locked pointer') }), /locked pointer/)
    assert.equal(readFileSync(pointer, 'utf8'), before)
    assert.deepEqual(generationCandidates(dir, 'yt-dlp'), [old])
    assert.equal(readFileSync(old, 'utf8'), 'old')
    assert.equal(readdirSync(join(dir, 'yt-dlp-versions')).length, 1)
  } finally { cleanup() }
})

test('a failed validation at the final path preserves the active generation', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const stage = join(dir, 'yt-dlp.new')
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'old')
    const { path: old } = await activateGeneration(dir, stage, 'yt-dlp', async () => 'old')
    mkdirSync(stage); writeFileSync(join(stage, 'yt-dlp'), 'broken')
    await assert.rejects(activateGeneration(dir, stage, 'yt-dlp', async path => {
      assert.notEqual(path, old)
      assert.equal(readFileSync(path, 'utf8'), 'broken')
      throw new Error('cannot run at final path')
    }), /cannot run at final path/)
    assert.deepEqual(generationCandidates(dir, 'yt-dlp'), [old])
    assert.equal(readdirSync(join(dir, 'yt-dlp-versions')).length, 1)
  } finally { cleanup() }
})

test('an invalid pointer cannot select a path outside the generations directory', () => {
  const { dir, cleanup } = sandbox()
  try {
    writeFileSync(join(dir, 'yt-dlp.active.json'), JSON.stringify({ schema: 1, active: '../../arbitrary' }))
    assert.deepEqual(generationCandidates(dir, 'yt-dlp'), [])
  } finally { cleanup() }
})

test('cache distinguishes metadata from runtime evidence and detects dependency directory changes', () => {
  const { dir, cleanup } = sandbox()
  try {
    const exe = join(dir, 'yt-dlp')
    writeFileSync(exe, 'tool')
    const before = fingerprint(exe)!
    assert.equal(cachedVersion({ ...before, version: 'v', source: 'manifest' }, before), 'v')
    assert.equal(cachedVersion({ ...before, version: 123 as unknown as string }, before), null)
    assert.equal(observedSuccess(before), false)
    observeToolSuccess(observeToolStart(exe))
    assert.equal(observedSuccess(before), true)
    mkdirSync(join(dir, '_internal'))
    const after = fingerprint(exe)!
    assert.equal(sameFile(before, after), false)
    assert.equal(observedSuccess(after), false)
    assert.equal(cachedVersion({ ...before, version: 'v' }, after), null)
    forgetSuccess(exe)
  } finally { cleanup() }
})

test('real successful execution cannot verify a replaced executable', () => {
  const { dir, cleanup } = sandbox()
  try {
    const exe = join(dir, 'ffmpeg')
    writeFileSync(exe, 'old')
    const before = observeToolStart(exe)
    writeFileSync(exe, 'new version')
    observeToolSuccess(before)
    assert.equal(observedSuccess(fingerprint(exe)!), false)
  } finally { cleanup() }
})

// Native sidecars are reused for cross-builds only when the exact copied executable matches.
// This case never attempts to launch a Windows or macOS binary on the wrong host.
test('cross-build manifest preserves a matching native observation and rejects changed bytes', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const platform = process.platform === 'win32' ? 'darwin' : 'win32'
    const arch = platform === 'win32' ? 'x64' : 'arm64'
    const exe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const path = join(dir, exe)
    const bytes = 'test binary'
    writeFileSync(path, bytes)
    const digest = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(join(dir, 'tool-manifest.json'), JSON.stringify({ schema: 1, platform, arch, tools: { ffmpeg: { file: exe, version: '7.1', size: bytes.length, sha256: digest } } }))
    // The test runner executes this from the repository root.
    const { generate } = require('../scripts/tool-manifest.cjs') as { generate(root: string, platform: string): Promise<Record<string, { version: string }>> }
    assert.equal((await generate(dir, platform)).ffmpeg.version, '7.1')
    writeFileSync(path, 'best binary') // same size, different bytes
    assert.equal((await generate(dir, platform)).ffmpeg, undefined)
  } finally { cleanup() }
})


test('busy state can change before a scheduled task actually starts', async () => {
  const tasks = new StartupTasks()
  let busy = false
  let launched = 0
  tasks.setCanStart(() => !busy)
  tasks.open()
  tasks.schedule(() => { launched++ })
  busy = true
  await tick()
  assert.equal(launched, 0)
  busy = false
  tasks.setCanStart(() => !busy)
  await tick()
  assert.equal(launched, 1)
  tasks.close()
})

test('periodic background requests coalesce while pending and running', async () => {
  const tasks = new StartupTasks()
  const gate = deferred()
  let launched = 0
  const action = async () => { launched++; await gate.promise }
  tasks.schedule(action, 2, 0, 'subscriptions')
  tasks.schedule(action, 2, 0, 'subscriptions')
  tasks.open()
  await tick()
  tasks.schedule(action, 2, 0, 'subscriptions')
  assert.equal(launched, 1)
  gate.release()
  await tick()
  assert.equal(launched, 1)
  tasks.schedule(action, 2, 0, 'subscriptions')
  await tick()
  assert.equal(launched, 2)
  tasks.close()
})


test('closing the scheduler aborts its shared cancellation signal exactly once', () => {
  const tasks = new StartupTasks()
  let aborted = 0
  tasks.signal.addEventListener('abort', () => aborted++)
  tasks.close()
  tasks.close()
  assert.equal(tasks.signal.aborted, true)
  assert.equal(aborted, 1)
})

test('native engine replacement leaves a live old executable usable during activation', async () => {
  const { dir, cleanup } = sandbox()
  const stage = join(dir, 'yt-dlp.new')
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
  let child: ReturnType<typeof Bun.spawn> | undefined
  try {
    mkdirSync(stage)
    copyFileSync(process.execPath, join(stage, exe))
    const { path: old } = await activateGeneration(dir, stage, exe, async path => {
      const probe = Bun.spawn([path, '--version'], { stdout: 'pipe', stderr: 'pipe' })
      assert.equal(await probe.exited, 0)
      return 'old'
    })
    // Keep an actual executable running, including Windows image-file sharing restrictions.
    child = Bun.spawn([old, '-e', "console.log('old-started'); const until = Date.now()+15000; while (!(await Bun.file(process.env.TUBERX_TEST_RELEASE).exists())) { if (Date.now()>until) process.exit(2); await Bun.sleep(50) }; console.log('old-finished')"], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, TUBERX_TEST_RELEASE: join(dir, 'release-old') } })
    const reader = (child.stdout as ReadableStream<Uint8Array>).getReader()
    const first = await reader.read()
    assert.match(new TextDecoder().decode(first.value), /old-started/)
    mkdirSync(stage)
    copyFileSync(process.execPath, join(stage, exe))
    const { path: next } = await activateGeneration(dir, stage, exe, async path => {
      assert.deepEqual(generationCandidates(dir, exe), [old])
      const probe = Bun.spawn([path, '--version'], { stdout: 'pipe', stderr: 'pipe' })
      assert.equal(await probe.exited, 0)
      return 'new'
    })
    assert.deepEqual(generationCandidates(dir, exe), [next, old])
    writeFileSync(join(dir, 'release-old'), '')
    let output = ''
    for (;;) {
      const r = await reader.read()
      if (r.done) break
      output += new TextDecoder().decode(r.value)
    }
    assert.equal(await child.exited, 0)
    assert.match(output, /old-finished/)
  } finally {
    if (child) { child.kill(); await child.exited }
    cleanup()
  }
}, 30000)

test('validated rollback changes pointer only once and keeps the failed generation on disk', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const stage = join(dir, 'stage')
    mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),'old')
    const old = await activateGeneration(dir,stage,'yt-dlp',async ()=>'old')
    mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),'new')
    const next = await activateGeneration(dir,stage,'yt-dlp',async ()=>'new')
    await assert.rejects(recoverPreviousGeneration(dir,'yt-dlp',next.path,async()=>{throw Error('broken fallback')}))
    assert.equal(generationCandidates(dir,'yt-dlp')[0],next.path)
    const recovered = await recoverPreviousGeneration(dir,'yt-dlp',next.path,async p=>readFileSync(p,'utf8'))
    assert.equal(recovered?.result,'old')
    assert.deepEqual(generationCandidates(dir,'yt-dlp'),[old.path])
    assert.equal(readFileSync(next.path,'utf8'),'new')
    assert.equal(await recoverPreviousGeneration(dir,'yt-dlp',old.path,async()=> 'never'),null)
  } finally { cleanup() }
})
test('pruning preserves active, previous, recent and unrelated directories', async () => {
  const { dir, cleanup } = sandbox()
  try {
    const stage = join(dir,'stage')
    const paths: string[] = []
    for (let i=0;i<3;i++) {
      mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),String(i))
      paths.push((await activateGeneration(dir,stage,'yt-dlp',async()=>i)).path)
    }
    mkdirSync(join(dir,'yt-dlp-versions','unrelated'))
    assert.deepEqual(await retiredAtLaunch(dir),[])
    const retired = await retiredAtLaunch(dir,Date.now()+1000,0)
    assert.equal(retired.length,1)
    assert.equal(await pruneRetired(dir,[...retired, ...generationCandidates(dir,'yt-dlp').map(p=>p.split(/[\\/]/).at(-2)!), 'unrelated']),1)
    assert.equal(readFileSync(paths[1],'utf8'),'1')
    assert.equal(readFileSync(paths[2],'utf8'),'2')
    assert.throws(()=>readFileSync(paths[0]))
    assert.ok(readdirSync(join(dir,'yt-dlp-versions')).includes('unrelated'))
  } finally { cleanup() }
})
test('nested dependency changes are detected without relying on the top-level directory mtime', async () => {
  const {dir,cleanup}=sandbox()
  try {
    const exe=join(dir,'yt-dlp')
    writeFileSync(exe,'exe')
    mkdirSync(join(dir,'_internal','nested'),{recursive:true})
    const dep=join(dir,'_internal','nested','module')
    writeFileSync(dep,'a')
    const before=await runtimeDependencyStamp(exe)
    writeFileSync(dep,'longer replacement')
    assert.notEqual(await runtimeDependencyStamp(exe),before)
  } finally {cleanup()}
})

test('interactive IPC work holds pending automatic tasks without queueing the user', async () => {
  const q = new StartupTasks()
  const gate = deferred()
  let started = false
  const user = q.runInteractive(()=>gate.promise)
  q.schedule(()=>{started=true})
  q.open()
  await tick()
  assert.equal(started,false)
  gate.release()
  await user
  await tick()
  assert.equal(started,true)
  q.close()
})
test('aged maintenance is not overtaken forever by newly arriving high-priority work', async () => {
  let now=0
  const q=new StartupTasks(()=>{},()=>now)
  const events:string[]=[]
  q.schedule(()=>events.push('maintenance'),3)
  now=100000
  q.schedule(()=>events.push('new'),0)
  q.open()
  await tick()
  assert.deepEqual(events,['maintenance','new'])
  q.close()
})
test('mac manifest can be sealed from changed signed bytes and detects later mutations', () => {
  const {dir,cleanup}=sandbox()
  try {
    const {sealMacManifest,verifySealedMacManifest}=require('../scripts/tool-manifest.cjs')
    const file=join(dir,'ffmpeg')
    writeFileSync(file,'signed bytes')
    const tools=sealMacManifest(dir,()=>({status:0,stdout:'ffmpeg version 8.0'}))
    assert.equal(tools.ffmpeg.version,'8.0')
    verifySealedMacManifest(dir)
    writeFileSync(file,'different bytes')
    assert.throws(()=>verifySealedMacManifest(dir))
  } finally {cleanup()}
})

test('rollback does not overwrite a newer activation that completed during its validation', async () => {
  const {dir,cleanup}=sandbox()
  try {
    const stage=join(dir,'stage')
    mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),'first')
    await activateGeneration(dir,stage,'yt-dlp',async()=> 'first')
    mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),'second')
    const second=await activateGeneration(dir,stage,'yt-dlp',async()=> 'second')
    const gate=deferred()
    const rollback=recoverPreviousGeneration(dir,'yt-dlp',second.path,async()=>{await gate.promise; return 'old'})
    mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),'third')
    const third=await activateGeneration(dir,stage,'yt-dlp',async()=> 'third')
    gate.release()
    assert.equal(await rollback,null)
    assert.equal(generationCandidates(dir,'yt-dlp')[0],third.path)
  } finally {cleanup()}
})

test('retired directory age alone does not bypass the retirement grace period', async () => {
  const {dir,cleanup}=sandbox()
  try {
    const stage=join(dir,'stage')
    for(let i=0;i<3;i++) {
      mkdirSync(stage); writeFileSync(join(stage,'yt-dlp'),String(i))
      await activateGeneration(dir,stage,'yt-dlp',async()=>i)
    }
    const future=Date.now()+10*86400_000
    assert.deepEqual(await retiredAtLaunch(dir,future),[])
    assert.equal((await retiredAtLaunch(dir,future)).length,1)
  } finally {cleanup()}
})

test('runtime audit may retain advisory version but cannot confirm it for updater', () => {
  const identity = { path: '/test/yt-dlp', size: 100, mtimeMs: 42 }
  const entry = { ...identity, version: '2026.01.01', source: 'metadata' as const }
  assert.equal(cachedVersion(entry, identity), entry.version)
  assert.equal(confirmedCachedVersion(entry, identity), null)
  assert.equal(confirmedCachedVersion({...entry, source:'probe'}, identity), entry.version)
  assert.equal(confirmedCachedVersion({...entry, source:'manifest'}, identity), entry.version)
})

test('shutdown cancellation is not reported as a failed background task', async () => {
  const reported: unknown[]=[]
  const q=new StartupTasks(e=>reported.push(e))
  const started=deferred()
  q.schedule(async()=>{
    started.release()
    await new Promise<void>((_resolve,reject)=>q.signal.addEventListener('abort',()=>reject(q.signal.reason),{once:true}))
  })
  q.open()
  await started.promise
  q.close()
  await tick()
  assert.deepEqual(reported,[])
})
test('unrelated failures during shutdown remain visible', async () => {
  const reported: unknown[]=[]
  const q=new StartupTasks(e=>reported.push(e))
  const gate=deferred()
  const err=new Error('unrelated failure')
  q.schedule(async()=>{await gate.promise;throw err})
  q.open()
  await tick()
  q.close()
  gate.release()
  await tick()
  assert.deepEqual(reported,[err])
})
