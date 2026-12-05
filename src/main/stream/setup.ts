import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import QRCode from 'qrcode'
import type { API } from '@shared/api'
import { broadcast } from '../broadcast'
import type { Db } from '../db'
import type { ImageCache } from '../images/cache'
import { registerDomain } from '../ipc'
import { binaryPath } from '../paths'
import { savePosition } from '../player/resume'
import type { StyleStore } from '../subtitles/styleStore'
import { findSubtitles } from '../subtitles/match'
import type { OnlineSubtitles } from '../subtitles/online'
import { defaultRouteAddress, lanAddress } from './address'
import { createEncoderProbe, ffmpegEncoderTest } from './encoders'
import { createPairing } from './pairing'
import { createPreparePlay } from './phoneApi'
import { createPhoneSubtitles } from './phoneSubtitles'
import { createStreamServer } from './server'
import { createSessions, realSpawner } from './sessions'
import { createStreamService, type StreamService } from './service'
import { createStaticFiles } from './static'

export const DEFAULT_PORT = 48080
const CHANGED_EVERY_MS = 60_000

export function setupStream(opts: {
  db: Db
  settings: Pick<API['settings'], 'get' | 'set'>
  userDataPath: string
  binaryBase: string
  images: ImageCache
  styles: StyleStore
  onlineSubtitles: OnlineSubtitles
  packaged: boolean
  onMediaRequest: () => void
  onEnabledChange: (enabled: boolean) => void
}): StreamService {
  const { db } = opts
  const ffmpeg = binaryPath('ffmpeg', opts.binaryBase)
  const sessions = createSessions({
    root: join(opts.userDataPath, 'cache', 'stream'),
    spawn: realSpawner(ffmpeg),
    encoders: createEncoderProbe(ffmpegEncoderTest(ffmpeg)),
    now: Date.now,
    setTimer: setTimeout,
    clearTimer: clearTimeout
  })
  // Converted video left by a crash or power cut.
  void sessions.cleanStale()
  const pairing = createPairing(db)
  // The same search as the PC player's, downloaded subtitles included.
  const subtitleFiles = (v: { id: number; path: string; season: number | null; episode: number | null }) =>
    findSubtitles(v, { userLang: opts.styles.subtitleSettings().language, extraDirs: [join(opts.userDataPath, 'subtitles', String(v.id))] })
  const preparePlay = createPreparePlay({
    db,
    ffmpegPath: ffmpeg,
    cacheDir: join(opts.userDataPath, 'cache', 'subtitles', 'extracted'),
    sessions,
    subtitleSettings: () => opts.styles.subtitleSettings(),
    findSubtitles: subtitleFiles
  })
  let lastChanged = 0
  const devUrl = !opts.packaged ? (process.env['ELECTRON_RENDERER_URL'] ?? null) : null
  const server = createStreamServer({
    db,
    pairing,
    sessions,
    resolveArt: (ref) => opts.images.resolve(ref),
    staticFiles: createStaticFiles({ dir: join(__dirname, '../renderer'), devUrl }),
    preparePlay,
    onProgress: (videoId, positionS, durationS, ended) => {
      savePosition(db, { videoId, positionS, durationS, ended }, Date.now())
      // The PC's Continue watching follows, without redrawing every few seconds.
      if (ended || Date.now() - lastChanged > CHANGED_EVERY_MS) {
        lastChanged = Date.now()
        broadcast('library.changed', {})
      }
    },
    onMediaRequest: opts.onMediaRequest,
    onPaired: () => void service.refresh(),
    phoneSubtitles: createPhoneSubtitles({ db, online: opts.onlineSubtitles, findSubtitles: subtitleFiles, now: Date.now }),
    // The server keeps listening after errors like EMFILE; they only need a note.
    onError: (e) => console.error('Streaming server error:', e)
  })
  const envPort = !opts.packaged ? process.env['VP_STREAM_PORT'] : undefined
  const service = createStreamService({
    settings: opts.settings,
    server,
    pairing,
    sessions,
    lanAddress: async () => lanAddress(networkInterfaces(), await defaultRouteAddress()),
    qr: (text) => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
    emit: (s) => broadcast('stream.changed', s),
    onEnabledChange: opts.onEnabledChange,
    defaultPort: DEFAULT_PORT,
    portOverride: envPort !== undefined && /^\d+$/.test(envPort) ? Number(envPort) : null
  })
  registerDomain(ipcMain, 'stream', {
    status: service.status,
    setEnabled: service.setEnabled,
    newCode: service.newCode,
    forget: service.forget
  })
  return service
}
