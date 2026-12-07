const asar = require('@electron/asar')
const {posix}=require('node:path')
function inspect(archive) {
  const html=asar.extractFile(archive,'dist/index.html').toString('utf8')
  const files=[...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map(m=>posix.normalize('dist/'+m[1].replace(/^\/+/,'')))
  const unique=[...new Set(files)]
  const bytes=unique.map(file=>({file,bytes:asar.extractFile(archive,file).length}))
  return {initialJS:bytes,initialJSBytes:bytes.reduce((a,b)=>a+b.bytes,0),allJSFiles:asar.listPackage(archive).filter(x=>/^[/\\]dist[/\\].*\.js$/.test(x)).length}
}
const [v4,v5]=process.argv.slice(2).map(inspect)
if(v5.initialJSBytes>=v4.initialJSBytes)throw Error('Initial renderer JS was not reduced')
console.log(JSON.stringify({v4,v5,reductionPercent:100*(1-v5.initialJSBytes/v4.initialJSBytes)},null,2))
