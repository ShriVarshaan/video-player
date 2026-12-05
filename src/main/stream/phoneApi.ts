import { existsSync } from 'node:fs'
import type { SubtitleSettings } from '@shared/api'
import { STREAM_COPY, type PhoneSubtitle, type PlayRequest, type PlayResponse } from '@shared/stream'
import type { Db } from '../db'
import { getTitle } from '../library/queries'
import { resumePoint } from '../player/resume'
import { getPrefs } from '../player/titlePrefs'
import { audioStreamIndex, chooseTracks, toTracks } from '../player/tracks'
import { TEXT_CODECS } from '../subtitles/extract'
import type { ExternalSub, LoadedSub } from '../subtitles/match'
import { originalLanguage } from '../subtitles/titleInfo'
import { parseProbe, planPlayback } from './playMode'
import { probeToTrackList } from './probeTracks'
import type { Sessions } from './sessions'
import { subtitleVtt, type SubtitleSource } from './vtt'

export const NOT_IN_LIBRARY = 'That title is no longer in the library.'

// poster://poster/video/12?v=… → /art/poster/video/12?v=…, the phone's artwork route.
export function toPhoneUrl(url: string): string {
  return url.startsWith('poster://') ? `/art/${url.slice('poster://'.length)}` : url
}

// Library JSON for the phone: every artwork URL rewritten, wherever it is nested.
export function forPhone<T>(value: T): T {
  if (typeof value === 'string') return toPhoneUrl(value) as T
  if (Array.isArray(value)) return value.map(forPhone) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = forPhone(v)
    return out as T
  }
  return value
}

type VideoRow = {
  path: string
  season: number | null
  episode: number | null
  missing_since: number | null
  probe_json: string | null
  duration_s: number | null
  height: number | null
}

// Play on the phone what the PC would play: the title's main button (or the episode
// asked for), the PC's audio and subtitle choice, from the saved position.
export function createPreparePlay(deps: {
  db: Db
  ffmpegPath: string
  cacheDir: string
  sessions: Sessions
  subtitleSettings: () => SubtitleSettings
  findSubtitles: (video: { id: number; path: string; season: number | null; episode: number | null }) => Promise<ExternalSub[]>
  exists?: (path: string) => boolean
}): (req: PlayRequest) => Promise<PlayResponse> {
  const { db } = deps
  const exists = deps.exists ?? existsSync

  return async (req) => {
    const title = typeof req.key === 'string' ? getTitle(db, req.key) : null
    if (!title) return { ok: false, error: NOT_IN_LIBRARY }
    const videoId = typeof req.videoId === 'number' ? req.videoId : title.main.videoId
    const from = req.videoId === undefined ? (req.from ?? title.main.from) : (req.from ?? 'resume')
    const row = db.prepare('SELECT path, season, episode, missing_since, probe_json, duration_s, height FROM videos WHERE id = ?').get(videoId) as
      | VideoRow
      | undefined
    if (!row) return { ok: false, error: NOT_IN_LIBRARY }
    if (row.missing_since !== null || !exists(row.path)) return { ok: false, error: STREAM_COPY.missingFile }

    const probeJson = row.probe_json ?? '{}'
    const found = await deps.findSubtitles({ id: videoId, path: row.path, season: row.season, episode: row.episode }).catch(() => [])
    // The user's own files (never UTF-8 copies), so each track's key is the PC's.
    const externals: LoadedSub[] = found.map((s) => ({ ...s, original: s.path }))
    const tracks = toTracks(probeToTrackList(probeJson, externals), externals)
    const audio = tracks.filter((t) => t.type === 'audio')
    const subs = tracks.filter((t) => t.type === 'sub')
    const settings = deps.subtitleSettings()
    const chosen = chooseTracks({
      audio,
      subs,
      prefs: getPrefs(db, title.key),
      ctx: { userLang: settings.language, preferSdh: settings.preferSdh },
      originalLang: () => originalLanguage(db, videoId)
    })
    const subFiles = tracks.filter((t) => t.type === 'sub' && t.external)
    const text = subs.filter((t) => {
      if (t.image) return false
      return t.external || TEXT_CODECS.has(t.codec ?? '')
    })

    const planned = planPlayback(probeJson, audioStreamIndex(audio, chosen.audio?.id ?? null))
    // iOS rejects a directly played file once any <track> is attached (even a valid
    // one-cue WebVTT), so a file with subtitles is remuxed and they go in the HLS playlist.
    const plan = planned.mode === 'direct' && text.length > 0 ? { ...planned, mode: 'remux' as const } : planned
    const hls = plan.mode !== 'direct'
    const subtitles = text.map((t) => {
      const ext = t.external ? externals[subFiles.indexOf(t)] : undefined
      const source: SubtitleSource | null = ext ? { file: ext.path } : t.key?.startsWith('embedded:') ? { ffIndex: Number(t.key.slice('embedded:'.length)) } : null
      return {
        name: t.label,
        lang: t.lang,
        default: t === chosen.sub,
        vtt: () => {
          if (!source) return Promise.reject(new Error('no source'))
          return subtitleVtt({ db, videoId, videoPath: row.path, track: t, source, ffmpegPath: deps.ffmpegPath, cacheDir: deps.cacheDir, hls })
        }
      }
    })

    const format = parseProbe(probeJson).format as { duration?: string } | undefined
    const durationS = row.duration_s ?? (Number(format?.duration) || 0)
    const startS = from === 'resume' ? resumePoint(db, videoId) : 0
    const info = await deps.sessions.start({ videoId, input: row.path, durationS, plan, probeJson, sourceHeight: row.height, subtitles, startS })
    if (info.failed) {
      await deps.sessions.end(info.id)
      return { ok: false, error: info.failed }
    }
    const media = `/media/${info.id}`
    const phoneSubs: PhoneSubtitle[] = hls
      ? []
      : subtitles.map((s, i) => ({ label: s.name, lang: s.lang, src: `${media}/sub${i}.vtt`, default: s.default }))
    return { ok: true, sessionId: info.id, videoId, mode: hls ? 'hls' : 'direct', src: hls ? `${media}/master.m3u8` : `${media}/file`, startS, durationS, subtitles: phoneSubs }
  }
}
