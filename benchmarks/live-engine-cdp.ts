import assert from 'node:assert/strict'
const phase = process.argv[2]
const old = process.env.TEST_OLD_VERSION
const latest = process.env.TEST_LATEST_VERSION
const base = 'http://127.0.0.1:9334/json'
let page: {webSocketDebuggerUrl:string}|undefined
for(let i=0;i<200;i++){
  try {const targets=await (await fetch(base)).json() as {type:string;webSocketDebuggerUrl:string}[];page=targets.find(t=>t.type==='page');if(page)break}catch{}
  await Bun.sleep(200)
}
if(!page)throw Error('no CDP page')
const ws=new WebSocket(page.webSocketDebuggerUrl)
await new Promise<void>((resolve,reject)=>{ws.onopen=()=>resolve();ws.onerror=()=>reject(Error('CDP connection failed'))})
let id=0
async function evaluate(expression:string):Promise<any>{
  const n=++id
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{ws.removeEventListener('message',listener);reject(Error('CDP timeout '+phase))},420000)
    const listener=(e:MessageEvent)=>{
      const m=JSON.parse(String(e.data))
      if(m.id!==n)return
      clearTimeout(timer)
      ws.removeEventListener('message',listener)
      if(m.error||m.result?.exceptionDetails)reject(Error(JSON.stringify(m.error||m.result.exceptionDetails)))
      else resolve(m.result?.result?.value)
    }
    ws.addEventListener('message',listener)
    ws.send(JSON.stringify({id:n,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}))
  })
}
async function status(verify=false){
  const rows=await evaluate(verify?'window.tuberx.tools.verify()':'window.tuberx.tools.status()')
  const s=rows.find((x:any)=>x.name==='yt-dlp')
  console.log('status',JSON.stringify(s))
  return s
}
async function check(version:string|undefined,verify=true){
  const s=await status(verify)
  assert.equal(s.ok,true)
  assert.equal(s.version,version)
  if(verify)assert.equal(s.verification,'verified')
  return s
}
try {
  let ready=false
  for(let i=0;i<150;i++){if(await evaluate("Boolean(window.tuberx?.tools && document.querySelector('header'))")){ready=true;break}await Bun.sleep(200)}
  assert(ready,'renderer not ready')
  if(phase==='initial'){await check(old)}
  else if(phase==='locked'){
    const result=await evaluate("window.tuberx.tools.updateEngine().then(x=>({ok:true,x}),e=>({ok:false,error:String(e)}))")
    console.log('locked update',JSON.stringify(result))
    assert.equal(result.ok,false)
    assert.match(result.error,/EPERM|EBUSY|EACCES|rename/i)
    await check(old)
  }else if(phase==='update'){
    const result=await evaluate('Promise.all([window.tuberx.tools.updateEngine(),window.tuberx.tools.updateEngine()])')
    console.log('real update',JSON.stringify(result))
    assert.deepEqual(result,[{updated:true,version:latest},{updated:true,version:latest}])
    await check(latest)
  }else if(phase==='restart'){
    await check(latest,false)
    await check(latest)
  }else if(phase==='unchanged'){
    const result=await evaluate('window.tuberx.tools.updateEngine()')
    console.log('no-op update',JSON.stringify(result))
    assert.deepEqual(result,{updated:false,version:latest})
  }else if(phase==='rollback'||phase==='rollback-restart'){
    const s=await check(old)
    assert(s.path.includes(process.env.TEST_OLD_ID!))
  }else throw Error('unknown phase')
  console.log('PASS: '+phase)
}finally{ws.close()}
