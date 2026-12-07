/** Build-time version metadata. Native builds probe the actual bytes; cross builds may supply a
 * native-generated sidecar for identical bytes. Never guess a version from a release URL. */
const { createHash } = require('node:crypto')
const { createReadStream, existsSync, readFileSync, statSync, writeFileSync, openSync, readSync, closeSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const NAMES = ['yt-dlp', 'ffmpeg', 'aria2c', 'deno']
const ARCH = { win32: 'x64', darwin: 'arm64' }
function version(name, output) {
  const first = output.split(/\r?\n/)[0] || ''
  if (name === 'yt-dlp') return first.trim() || undefined
  if (name === 'deno') return first.match(/deno\s+(\S+)/)?.[1]
  const parsed = first.match(/version\s+(\S+)/)?.[1]
  return name === 'ffmpeg' ? parsed?.replace(/-https?:.*$/, '') : parsed
}
async function sha256(file) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
async function generate(root, platform) {
  if (!ARCH[platform]) throw new Error(`Unsupported manifest platform: ${platform}`)
  const arch = ARCH[platform]
  const manifestPath = join(root, 'tool-manifest.json')
  let old
  try { old = JSON.parse(readFileSync(manifestPath, 'utf8')) } catch { /* optional input */ }
  const native = process.platform === platform && process.arch === arch
  const tools = {}
  for (const name of NAMES) {
    const exe = name + (platform === 'win32' ? '.exe' : '')
    const file = name === 'yt-dlp' ? `yt-dlp/${exe}` : exe
    const path = join(root, file)
    if (!existsSync(path) || !statSync(path).isFile()) continue
    const size = statSync(path).size
    const hash = await sha256(path)
    let v
    if (native) {
      const p = spawnSync(path, [name === 'ffmpeg' ? '-version' : '--version'], { encoding: 'utf8', windowsHide: true, timeout: 90000 })
      if (p.status === 0) v = version(name, p.stdout || p.stderr || '')
    } else {
      const e = old?.schema === 1 && old.platform === platform && old.arch === arch && old.tools?.[name]
      if (e && e.file === file && e.size === size && e.sha256 === hash && typeof e.version === 'string') v = e.version
    }
    if (v) tools[name] = { file, version: v, size, sha256: hash }
    else console.warn(`No confirmed build version for ${platform}/${name}; runtime probing remains available`)
  }
  writeFileSync(manifestPath, JSON.stringify({ schema: 1, platform, arch, tools }, null, 2) + '\n')
  return tools
}
async function afterPack(context) {
  const platform = context.electronPlatformName
  if (!ARCH[platform]) return
  const root = platform === 'darwin'
    ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'bin')
    : join(context.appOutDir, 'resources', 'bin')
  if (!existsSync(root)) { console.warn(`Tool directory absent: ${root}`); return }
  await generate(root, platform)
}
module.exports = afterPack
module.exports.generate = generate
module.exports.version = version
if (require.main === module) {
  const [root, platform] = process.argv.slice(2)
  if (!root || !platform) { console.error('Usage: node scripts/tool-manifest.cjs <bin-directory> <win32|darwin>'); process.exitCode = 1 }
  else generate(resolve(root), platform).catch(e => { console.error(e); process.exitCode = 1 })
}

/** osx-sign 1.3.3 calls the outer-bundle options hook after signing nested tools and before
 * sealing the outer bundle. At that synchronous boundary, measure the final signed bytes.
 */
function sha256Sync(file) {
  const fd = openSync(file, 'r')
  const h = createHash('sha256')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  try {
    let count
    while ((count = readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0,count))
    return h.digest('hex')
  } finally { closeSync(fd) }
}
function sealMacManifest(root, probe = spawnSync) {
  const tools = {}
  for (const name of NAMES) {
    const file = name === 'yt-dlp' ? 'yt-dlp/yt-dlp' : name
    const path = join(root,file)
    if (!existsSync(path) || !statSync(path).isFile()) continue
    const p = probe(path,[name === 'ffmpeg' ? '-version' : '--version'],{encoding:'utf8',timeout:90000})
    const v = p.status === 0 && version(name,p.stdout || p.stderr || '')
    if (!v) throw Error('signed tool failed version validation: ' + name)
    tools[name] = {file,version:v,size:statSync(path).size,sha256:sha256Sync(path)}
  }
  writeFileSync(join(root,'tool-manifest.json'),JSON.stringify({schema:1,platform:'darwin',arch:'arm64',tools},null,2)+'\n')
  return tools
}
function verifySealedMacManifest(root) {
  const m = JSON.parse(readFileSync(join(root,'tool-manifest.json'),'utf8'))
  for (const entry of Object.values(m.tools)) {
    const file = join(root,entry.file)
    if (statSync(file).size !== entry.size || sha256Sync(file) !== entry.sha256) throw Error('signed manifest bytes changed: '+entry.file)
  }
}
module.exports.sealMacManifest = sealMacManifest
module.exports.verifySealedMacManifest = verifySealedMacManifest
