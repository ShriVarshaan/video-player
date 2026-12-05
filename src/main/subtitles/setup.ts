import { basename, join } from 'node:path'
import { app, ipcMain, safeStorage } from 'electron'
import { MAX_OFFSET_S } from '@shared/subtitleTiming'
import type { API } from '@shared/api'
import { throwAppError } from '@shared/appError'
import { normalizeLang, toOpenSubtitles } from '@shared/lang'
import { sanitizePatch, sanitizeStyle } from '@shared/subtitleStyle'
import type { Db } from '../db'
import { broadcast } from '../broadcast'
import { registerDomain } from '../ipc'
import { createSecretStore, type SecretStore } from '../metadata/credential'
import type { PlayerService } from '../player/service'
import { writeAndShowSynced } from './showSynced'
import { createAutoSync, type AutoSync } from '../sync/autoSync'
import type { Sidecar } from '../sync/sidecar'

import { createOnlineSubtitles, type OnlineSubtitles } from './online'
import { createOpenSubtitles, type OpenSubtitles, type OpenSubtitlesSecrets } from './openSubtitles'
import type { StyleStore } from './styleStore'

const keyOf = (key: unknown): string => {
  if (typeof key !== 'string' || !key) throwAppError({ code: 'invalid_argument', message: 'A title key is needed.' })
  return key
}

const nothingPlaying = (): never => throwAppError({ code: 'invalid_argument', message: 'Nothing is playing.' })

export type SubtitlesDeps = {
  db: Db
  styles: StyleStore
  player: PlayerService
  os: OpenSubtitles
  account: SecretStore // JSON of OpenSubtitlesSecrets
  userDataPath: string
  autoSync?: AutoSync
}

export function readAccount(store: SecretStore): OpenSubtitlesSecrets | null {
  const raw = store.get()
  if (!raw) return null
  const a = JSON.parse(raw) as Partial<OpenSubtitlesSecrets>
  return a.apiKey && a.username && a.password ? { apiKey: a.apiKey, username: a.username, password: a.password } : null
}

// Subtitle style, settings and online search. Style changes re-send the playing title's style.
export function createSubtitlesApi(deps: SubtitlesDeps): API['subtitles'] {
  const { styles, player, os, db } = deps
  const changed = () => player.notifyStyle()
  const online = createOnlineSubtitles({
    db,
    os,
    hasAccount: () => readAccount(deps.account) !== null,
    userLang: () => styles.subtitleSettings().language,
    userDataPath: deps.userDataPath
  })

  return {
    getStyle: async ({ key }) => ({ global: styles.global(), overrides: typeof key === 'string' ? styles.overrides(key) : {} }),
    setGlobalStyle: async ({ style }) => {
      styles.setGlobal(sanitizeStyle(style))
      changed()
    },
    setTitleStyle: async ({ key, patch }) => {
      styles.setOverrides(keyOf(key), sanitizePatch(patch))
      changed()
    },
    useForAll: async ({ key }) => {
      styles.useForAll(keyOf(key))
      changed()
    },
    resetTitle: async ({ key }) => {
      styles.reset(keyOf(key))
      changed()
    },
    getSettings: async () => styles.subtitleSettings(),
    setSettings: async (s) => styles.setSubtitleSettings(s),

    search: async ({ language }) => {
      const cur = player.current() ?? nothingPlaying()
      return online.search({ id: cur.videoId, path: cur.path }, language)
    },

    download: async ({ fileId }) => {
      const cur = player.current() ?? nothingPlaying()
      const saved = await online.download({ id: cur.videoId, path: cur.path }, fileId)
      // Still the same video: show it now. Otherwise it is found next time it plays.
      if (player.current()?.videoId === cur.videoId) await player.addSubtitle({ path: saved.path, lang: saved.lang, kind: saved.kind, format: saved.format })
      return { remaining: saved.remaining }
    },

    accountStatus: async () => {
      const a = readAccount(deps.account)
      return { configured: a !== null, username: a?.username ?? null }
    },
    setAccount: async ({ apiKey, username, password }) => {
      const clean = [apiKey, username, password].map((s) => (typeof s === 'string' ? s.trim() : ''))
      if (clean.some((s) => !s)) throwAppError({ code: 'invalid_argument', message: 'Enter the API key, username and password.' })
      deps.account.set(JSON.stringify({ apiKey: clean[0], username: clean[1], password: clean[2] }))
      os.reset()
    },
    clearAccount: async () => {
      deps.account.clear()
      os.reset()
    },
    testAccount: async () => os.account(),

    nudge: async ({ deltaS }) => {
      if (typeof deltaS !== 'number' || !Number.isFinite(deltaS) || Math.abs(deltaS) > MAX_OFFSET_S) {
        throwAppError({ code: 'invalid_argument', message: 'That is not a timing change.' })
      }
      return { offset: await player.nudgeSubtitle(deltaS) }
    },
    resetTiming: async () => player.resetSubtitleTiming(),
    // Picture subtitles too: only mpv's sub-delay changes.
    setTiming: async ({ offset, key }) => {
      if (typeof offset !== 'number' || !Number.isFinite(offset) || Math.abs(offset) > MAX_OFFSET_S) {
        throwAppError({ code: 'invalid_argument', message: 'That is not a timing change.' })
      }
      const sub = player.currentSubtitle()
      if (!sub) throwAppError({ code: 'invalid_argument', message: 'Choose a subtitle first.' })
      if (typeof key !== 'string' || key !== sub.track.key) throwAppError({ code: 'invalid_argument', message: 'The subtitle changed. Try again.' })
      return { offset: await player.setSubtitleOffset(offset) }
    },
    syncCues: async () => {
      const sub = textSubtitle()
      const cues = await player.subtitleCues()
      return { cues: cues.map((c) => ({ start: c.start, text: c.lines.join('\n') })), offset: sub.offset, key: sub.track.key! }
    },
    syncToCue: async ({ start, key }) => {
      if (typeof start !== 'number' || !Number.isFinite(start)) throwAppError({ code: 'invalid_argument', message: 'Pick a line.' })
      sameSubtitle(key)
      return { offset: await player.syncSubtitleTo(start) }
    },
    exportSynced: async ({ replace, key }) => {
      const sub = sameSubtitle(key)
      const cues = await player.subtitleCues()
      const r = await writeAndShowSynced(deps, sub, cues, { scale: 1, offset: sub.offset }, replace === true)
      if ('exists' in r) return { exists: basename(r.exists) }
      return { saved: basename(r.saved), fallback: r.fallback }
    },
    autoSync: async ({ key }) => {
      if (!deps.autoSync) throwAppError('sync_unavailable')
      return deps.autoSync!.start(keyOf(key))
    },
    autoSyncReplace: async ({ key }) => {
      if (!deps.autoSync) throwAppError('sync_unavailable')
      return deps.autoSync!.replace(keyOf(key))
    },
    autoSyncCancel: async () => {
      deps.autoSync?.cancel()
    }
  }

  // The showing subtitle, which must be one the app can read as text.
  function textSubtitle() {
    const sub = player.currentSubtitle()
    if (!sub) throwAppError({ code: 'invalid_argument', message: 'Choose a subtitle first.' })
    if (sub.track.image) throwAppError({ code: 'invalid_argument', message: 'Sync to a line needs a text subtitle' })
    return sub
  }

  // The subtitle the user was looking at (its key) must still be the one showing.
  function sameSubtitle(key: unknown) {
    const sub = textSubtitle()
    if (typeof key !== 'string' || key !== sub.track.key) throwAppError({ code: 'invalid_argument', message: 'The subtitle changed. Try again.' })
    return sub
  }
}

export function setupSubtitles(opts: {
  db: Db
  styles: StyleStore
  player: PlayerService
  userDataPath: string
  // Project root in development (for OpenSubtitles fixtures); null when packaged.
  devRoot: string | null
  version: string
  sidecar: Sidecar
}): { phoneOnline: OnlineSubtitles } {
  const account = createSecretStore(opts.db, safeStorage, 'opensubtitles.account', 'opensubtitles_storage_unavailable')
  // VP_OPENSUBS_MODE=fixtures (tests) reads tests/fixtures/opensubtitles instead of the network.
  const fixtures = opts.devRoot !== null && process.env['VP_OPENSUBS_MODE'] === 'fixtures'
  const os = createOpenSubtitles({
    secrets: () => readAccount(account),
    mode: fixtures ? 'fixtures' : 'live',
    fixturesDir: join(opts.devRoot ?? '', 'tests', 'fixtures', 'opensubtitles'),
    userAgent: `VideoPlayer v${opts.version}`
  })
  const autoSync = createAutoSync({
    player: opts.player,
    sidecar: opts.sidecar,
    db: opts.db,
    userDataPath: opts.userDataPath,
    tempDir: app.getPath('temp'),
    emit: (p) => broadcast('subtitles.autoSyncProgress', p)
  })
  registerDomain(ipcMain, 'subtitles', createSubtitlesApi({ ...opts, os, account, autoSync }))
  // The phone's own searches (its results are kept apart from the PC player's).
  const phoneOnline = createOnlineSubtitles({
    db: opts.db,
    os,
    hasAccount: () => readAccount(account) !== null,
    userLang: () => opts.styles.subtitleSettings().language,
    userDataPath: opts.userDataPath
  })
  return { phoneOnline }
}
