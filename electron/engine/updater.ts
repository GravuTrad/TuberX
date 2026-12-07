import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { userBinDir } from './paths'
import { run } from './run'
import { checkTool, knownToolVersion, rememberInstalledVersion } from './tools'
import { sysTool } from './systools'
import { ENGINE_RELEASE_PREFIX, verifyEngineDownload } from './checksum'
import { engineLog } from './log'
import { activateGeneration } from './engineGeneration'
import { fingerprint, runtimeDependencyStamp } from './toolIdentity'
import { sameFile } from './toolCache'
import { startupTasks } from './startupTasks'

const bounded = (ms: number) => AbortSignal.any([startupTasks.signal, AbortSignal.timeout(ms)])

/**
 * Engine self-update: fetch the latest yt-dlp release from GitHub into userData/bin,
 * independent of app releases. Program Files is read-only so the bundled copy is never touched.
 */
const RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'

/** onedir zips: they start in well under a second; the single-file builds unpack a Python runtime per run. */
function assetName(): string {
  if (process.platform === 'win32') return process.arch === 'arm64' ? 'yt-dlp_win_arm64.zip' : 'yt-dlp_win.zip'
  if (process.platform === 'darwin') return 'yt-dlp_macos.zip'
  return 'yt-dlp_linux.zip'
}

function unzip(zip: string, dest: string): Promise<void> {
  // bsdtar ships with Windows 10+ and macOS and reads zip files.
  return new Promise((resolve, reject) => {
    const p = spawn(sysTool('tar'), ['-xf', zip, '-C', dest], { windowsHide: true, stdio: 'ignore', signal: bounded(180_000) })
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))))
  })
}

/** Version information is not a runtime-health assertion. Probe only if no confirmed version is available. */
export async function currentEngineVersion(): Promise<string | null> {
  const known = await knownToolVersion('yt-dlp')
  if (known) return known
  const s = await checkTool('yt-dlp', true)
  return s.ok && s.verification === 'verified' ? (s.version ?? null) : null
}

export interface EngineRelease {
  version: string
  url: string
  /** The release's SHA2-256SUMS file. */
  sumsUrl: string
  /** GitHub's own digest for the asset ("sha256:…"), when the API supplies one. */
  apiDigest: string | null
}

export async function latestEngineVersion(): Promise<EngineRelease> {
  const res = await fetch(RELEASE_API, { headers: { 'User-Agent': 'TuberX', Accept: 'application/vnd.github+json' }, signal: bounded(30_000) })
  if (!res.ok) throw new Error(`GitHub API ${res.status}`)
  const json = (await res.json()) as { tag_name: string; assets: { name: string; browser_download_url: string; digest?: string | null }[] }
  const asset = json.assets.find((a) => a.name === assetName())
  if (!asset) throw new Error(`no asset ${assetName()} in release ${json.tag_name}`)
  const sums = json.assets.find((a) => a.name === 'SHA2-256SUMS')
  if (!sums) throw new Error(`release ${json.tag_name} has no SHA2-256SUMS, so the download could not be verified; update not installed`)
  for (const u of [asset.browser_download_url, sums.browser_download_url])
    if (!u.startsWith(ENGINE_RELEASE_PREFIX)) throw new Error(`unexpected download location ${u}; update not installed`)
  return { version: json.tag_name, url: asset.browser_download_url, sumsUrl: sums.browser_download_url, apiDigest: asset.digest ?? null }
}

let inFlight: Promise<{ updated: boolean; version: string }> | null = null

/**
 * One update at a time. The startup check, a self-heal after an extractor error and the Settings button can all
 * ask within the same second; they share one download, one staging folder and one result. Two running together
 * used to unpack into the same folder and fail with "downloaded yt-dlp failed to run".
 */
export function updateEngine(log: (m: string) => void = () => {}): Promise<{ updated: boolean; version: string }> {
  return (inFlight ??= runEngineUpdate(log).finally(() => (inFlight = null)))
}

async function runEngineUpdate(log: (m: string) => void): Promise<{ updated: boolean; version: string }> {
  const current = await currentEngineVersion()
  const latest = await latestEngineVersion()
  if (current === latest.version) return { updated: false, version: latest.version }
  log(`yt-dlp ${current ?? 'missing'} → ${latest.version}`)

  const dir = userBinDir()
  mkdirSync(dir, { recursive: true })
  const exe = process.platform === 'win32' ? '.exe' : ''
  const staging = join(dir, 'yt-dlp.new')
  const zip = join(dir, 'yt-dlp.download.zip')
  const [res, sumsRes] = await Promise.all([
    fetch(latest.url, { headers: { 'User-Agent': 'TuberX' }, signal: bounded(600_000) }),
    fetch(latest.sumsUrl, { headers: { 'User-Agent': 'TuberX' }, signal: bounded(30_000) }),
  ])
  if (!res.ok) throw new Error(`download ${res.status}`)
  if (!sumsRes.ok) throw new Error(`SHA2-256SUMS download ${sumsRes.status}; update not installed`)
  const data = Buffer.from(await res.arrayBuffer())
  // Verified in memory: an archive that fails never reaches the disk, is never unpacked and is never run.
  try {
    const hash = verifyEngineDownload(data, assetName(), await sumsRes.text(), latest.apiDigest)
    engineLog('engine', `yt-dlp ${latest.version}: ${assetName()} verified, sha256 ${hash}${latest.apiDigest ? ' (SHA2-256SUMS and GitHub digest agree)' : ' (SHA2-256SUMS)'}`)
  } catch (e) {
    engineLog('engine', `yt-dlp ${latest.version}: REJECTED: ${(e as Error).message}`)
    throw e
  }
  writeFileSync(zip, data)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  await unzip(zip, staging)
  rmSync(zip, { force: true })
  // the macOS zip names its executable yt-dlp_macos; normalise so resolveTool() finds it
  if (process.platform === 'darwin' && existsSync(join(staging, 'yt-dlp_macos'))) renameSync(join(staging, 'yt-dlp_macos'), join(staging, 'yt-dlp'))
  const newExe = join(staging, `yt-dlp${exe}`)
  if (process.platform !== 'win32') chmodSync(newExe, 0o755)

  // Validate once at the final path while the previous engine remains active.
  const { result } = await activateGeneration(dir, staging, `yt-dlp${exe}`, async (candidate) => {
    const before = fingerprint(candidate)
    const runtimeBefore = await runtimeDependencyStamp(candidate, startupTasks.signal)
    const probe = await run(candidate, ['--version'], { timeoutMs: 90000, signal: startupTasks.signal }).done
    startupTasks.signal.throwIfAborted()
    const version = probe.stdout.split(/\r?\n/)[0].trim()
    const after = fingerprint(candidate)
    const runtimeStamp = await runtimeDependencyStamp(candidate, startupTasks.signal)
    if (probe.code !== 0 || probe.timedOut || probe.orphaned || probe.stalled || version !== latest.version || !before || !after || !sameFile(before, after) || runtimeStamp !== runtimeBefore) throw new Error('downloaded yt-dlp failed validation')
    return { version, identity: after, runtimeStamp }
  })
  rememberInstalledVersion('yt-dlp', result.identity, result.version, result.runtimeStamp)
  return { updated: true, version: result.version }
}

/**
 * Pre-0.2.7 engine updates left a single-file yt-dlp in userData/bin, which resolveTool() would still
 * prefer over the bundled onedir build and which costs ~8 s per run. Remove it once; the updater
 * re-downloads the onedir form if a newer version exists.
 */
export function removeLegacySingleFileEngine(): boolean {
  const exe = process.platform === 'win32' ? '.exe' : ''
  const legacy = join(userBinDir(), `yt-dlp${exe}`)
  try {
    if (existsSync(legacy) && statSync(legacy).isFile()) {
      rmSync(legacy, { force: true })
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}
