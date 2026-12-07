const base='http://127.0.0.1:9334/json'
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
    const listener=(e:MessageEvent)=>{
      const m=JSON.parse(String(e.data))
      if(m.id!==n)return
      ws.removeEventListener('message',listener)
      if(m.error||m.result?.exceptionDetails)reject(Error(JSON.stringify(m.error||m.result.exceptionDetails)))
      else resolve(m.result?.result?.value)
    }
    ws.addEventListener('message',listener)
    ws.send(JSON.stringify({id:n,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}))
  })
}
try {
  for(let i=0;i<150;i++){if(await evaluate("Boolean(document.querySelector('header'))"))break;await Bun.sleep(200)}
  const buttons=await evaluate("Array.from(document.querySelectorAll('header button')).map(b=>({title:b.title,label:b.getAttribute('aria-label')}))")
  console.log('Header controls',JSON.stringify(buttons))
  for(const label of ['later','history','subscriptions','settings']){
    const clicked=await evaluate("(()=>{const b=[...document.querySelectorAll('header button')].find(x=>[x.title,x.getAttribute('aria-label')].some(s=>s&&s.toLowerCase().includes("+JSON.stringify(label)+")));if(!b)return false;b.click();return true})()")
    if(!clicked)throw Error('Missing header control '+label)
    let opened=false
    for(let i=0;i<100;i++){if(await evaluate("Boolean(document.querySelector('aside')?.innerText.trim())")){opened=true;break}await Bun.sleep(100)}
    if(!opened)throw Error('Deferred panel did not render: '+label)
    console.log('PASS: '+label+' rendered')
    await evaluate("(()=>{const b=[...document.querySelectorAll('header button')].find(x=>[x.title,x.getAttribute('aria-label')].some(s=>s&&s.toLowerCase().includes("+JSON.stringify(label)+")));b?.click()})()")
    let closed=false
    for(let i=0;i<100;i++){if(await evaluate("!document.querySelector('aside')")){closed=true;break}await Bun.sleep(100)}
    if(!closed)throw Error('Panel did not close: '+label)
  }
}finally{ws.close()}
export {}
