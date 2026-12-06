import Store from 'electron-store'
import { PORTABLE_V3_TEST } from './userData'
import { app } from 'electron'
import { join } from 'node:path'
import { renameSync } from 'node:fs'
import { engineLog } from './engine/log'
import { DEFAULT_SETTINGS, type Settings } from '../shared/types'

let _store: Store<{ settings: Settings }> | undefined
/**
 * Opened on first use, after ./userData has fixed the data folder. A settings.json that no longer parses
 * (crash or power loss mid-write) is set aside as settings.corrupt-<time>.json and the app starts on
 * defaults, rather than dying before its window exists.
 */
const store = () => {
  if (_store) return _store
  try {
    _store = new Store<{ settings: Settings }>({ name: 'settings' })
  } catch (e) {
    const file = join(app.getPath('userData'), 'settings.json')
    const aside = join(app.getPath('userData'), `settings.corrupt-${Date.now()}.json`)
    try {
      renameSync(file, aside)
    } catch {
      /* nothing to set aside */
    }
    engineLog('app', `settings.json unreadable (${(e as Error).message}); moved to ${aside}, starting on defaults`)
    _store = new Store<{ settings: Settings }>({ name: 'settings' })
  }
  return _store
}

export function defaultDestination(): string {
  return PORTABLE_V3_TEST ? join(app.getPath('userData'), 'downloads') : join(app.getPath('videos'), 'TuberX')
}

export function getSettings(): Settings {
  const saved = store().get('settings') ?? ({} as Partial<Settings>)
  const merged: Settings = { ...DEFAULT_SETTINGS, ...saved }
  if (!merged.destination) merged.destination = defaultDestination()
  return migrate(merged, saved.settingsVersion ?? 1)
}

/**
 * One-shot default migrations. v0.1.0 shipped with aria2 off and two concurrent
 * downloads; measurements (ISA Decisions 2026-09-02) made aria2 on / three the better default.
 */
function migrate(s: Settings, from: number): Settings {
  if (from >= DEFAULT_SETTINGS.settingsVersion) return s
  const next = { ...s }
  if (from < 2) {
    next.useAria2 = true
    if (next.concurrentDownloads === 2) next.concurrentDownloads = 3
  }
  if (from < 3) {
    next.potHelper = 'auto'
    next.cookiesFile = next.cookiesFile ?? ''
  }
  if (from < 4) next.forceIpv4 = true
  if (from < 5 && next.mp3Bitrate === 192) next.mp3Bitrate = 320 // old default → new default; explicit other choices stay
  if (from < 7) next.onQueueDone = next.onQueueDone ?? 'none'
  if (from < 9) next.videoCodec = next.videoCodec ?? 'auto'
  if (from < 10) next.rateLimitKbps = next.rateLimitKbps ?? 0
  if (from < 11) next.language = next.language ?? 'auto'
  if (from < 8) {
    next.loginUsername = next.loginUsername ?? ''
    next.videoPassword = next.videoPassword ?? ''
    next.userAgent = next.userAgent ?? 'default'
  }
  if (from < 12) {
    // The helper used to be a boolean; true becomes on-demand, which is what removed the 10-60 s per-run cost.
    const legacy = next.potHelper as unknown
    next.potHelper = legacy === true ? 'auto' : legacy === false ? 'off' : (legacy as Settings['potHelper']) ?? 'auto'
    next.engineMode = next.engineMode ?? 'fast'
  }
  if (from < 14) {
    // 0.3.3: the on/off toggle became a schedule; off stays off, on becomes hourly (was every six hours).
    const legacy = (next as unknown as { autoCheckUpdates?: boolean }).autoCheckUpdates
    if (legacy === false) next.updateCheckEvery = 'never' // the merged defaults already supply 'hour' otherwise
    delete (next as unknown as { autoCheckUpdates?: boolean }).autoCheckUpdates
  }
  next.settingsVersion = DEFAULT_SETTINGS.settingsVersion
  store().set('settings', next)
  return next
}

export function patchSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch }
  store().set('settings', next)
  return next
}
