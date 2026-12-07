const asar = require('@electron/asar')
const path = require('node:path')
function inspect(archive) {
  // ASAR's filesystem lookup uses the host's native separators (including
  // Windows). Use POSIX only for resolving the HTML URLs, not for extraction.
  const normalize = file => file.replace(/\\/g, '/').replace(/^\/+/, '')
  const entries = new Map(asar.listPackage(archive).map(file => [normalize(file), file]))
  const extract = file => {
    const key = normalize(file)
    if (!entries.has(key)) throw Error('Missing ASAR entry: '+key)
    return asar.extractFile(archive, path.join(...key.split('/')))
  }
  const html = extract('dist/index.html').toString('utf8')
  const files = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map(m => path.posix.normalize('dist/'+m[1].replace(/^\/+/,'')))
  if (!files.length) throw Error('No initial renderer JavaScript references')
  const bytes = [...new Set(files)].map(file => ({file,bytes:extract(file).length}))
  return {initialJS:bytes,initialJSBytes:bytes.reduce((a,b)=>a+b.bytes,0),allJSFiles:[...entries.keys()].filter(x=>/^dist\/.*\.js$/.test(x)).length}
}
const [v4,v5]=process.argv.slice(2).map(inspect)
console.log(JSON.stringify({v4,v5,reductionPercent:100*(1-v5.initialJSBytes/v4.initialJSBytes)},null,2))
if(v5.initialJSBytes>=v4.initialJSBytes)throw Error('Initial renderer JS was not reduced')
