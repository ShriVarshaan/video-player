import { existsSync } from 'node:fs'
import { parseAppError } from '@shared/appError'
import type { TitleDetail } from '@shared/library'
import { STREAM_COPY, type SubtitleDownloadResponse, type SubtitleSearchResponse } from '@shared/stream'
import type { Db } from '../db'
import { getTitle } from '../library/queries'
import { refOf, toTracks } from '../player/tracks'
import { savePrefs } from '../player/titlePrefs'
import type { ExternalSub } from '../subtitles/match'
import type { OnlineSubtitles } from '../subtitles/online'
import { subtitleKeyForFile } from '../subtitles/transforms'
import { NOT_IN_LIBRARY } from './phoneApi'
import { probeToTrackList } from './probeTracks'

type Fail = { ok: false; error: string }
export type PhoneSubtitleSearch = SubtitleSearchResponse
export type PhoneSubtitleDownload = SubtitleDownloadResponse

const SOMETHING_WRONG = "Couldn't search for subtitles. Try again."

const videoIdsOf = (t: TitleDetail): number[] => [
  t.main.videoId,
  ...(t.restart ? [t.restart.videoId] : []),
  ...t.seasons.flatMap((s) => s.episodes.map((e) => e.videoId))
]

const failWith = (e: unknown): Fail => ({ ok: false, error: parseAppError(e)?.message ?? SOMETHING_WRONG })

// OpenSubtitles from the phone's title page. The PC does the work with its own login
// (which never reaches the phone); a download is saved next to the video, as on the PC,
// and becomes the title's subtitle, so the next play on the phone or the PC shows it.
export function createPhoneSubtitles(deps: {
  db: Db
  online: OnlineSubtitles
  findSubtitles: (v: { id: number; path: string; season: number | null; episode: number | null }) => Promise<ExternalSub[]>
  now: () => number
  exists?: (path: string) => boolean
}) {
  const exists = deps.exists ?? existsSync

  type Row = { path: string; season: number | null; episode: number | null; missing_since: number | null; probe_json: string | null }
  function videoOf(key: unknown, videoId: unknown): { title: TitleDetail; row: Row & { id: number } } | Fail {
    const title = typeof key === 'string' ? getTitle(deps.db, key) : null
    if (!title || typeof videoId !== 'number' || !videoIdsOf(title).includes(videoId)) return { ok: false, error: NOT_IN_LIBRARY }
    const row = deps.db.prepare('SELECT path, season, episode, missing_since, probe_json FROM videos WHERE id = ?').get(videoId) as Row | undefined
    if (!row) return { ok: false, error: NOT_IN_LIBRARY }
    if (row.missing_since !== null || !exists(row.path)) return { ok: false, error: STREAM_COPY.missingFile }
    return { title, row: { ...row, id: videoId } }
  }

  return {
    async search(req: { key: unknown; videoId: unknown; language?: unknown }): Promise<PhoneSubtitleSearch> {
      const v = videoOf(req.key, req.videoId)
      if ('ok' in v) return v
      try {
        const language = typeof req.language === 'string' ? req.language : undefined
        return { ok: true, ...(await deps.online.search({ id: v.row.id, path: v.row.path }, language)) }
      } catch (e) {
        return failWith(e)
      }
    },

    async download(req: { key: unknown; videoId: unknown; fileId: unknown }): Promise<PhoneSubtitleDownload> {
      const v = videoOf(req.key, req.videoId)
      if ('ok' in v) return v
      if (typeof req.fileId !== 'number' || !Number.isInteger(req.fileId)) return { ok: false, error: 'Search again, then pick a subtitle.' }
      try {
        const saved = await deps.online.download({ id: v.row.id, path: v.row.path }, req.fileId)
        // Remember it the way the PC's player does: as the title's chosen subtitle.
        const found = await deps.findSubtitles(v.row).catch(() => [] as ExternalSub[])
        const externals = found.map((s) => ({ ...s, original: s.path }))
        const key = subtitleKeyForFile(saved.path)
        const track = toTracks(probeToTrackList(v.row.probe_json ?? '{}', externals), externals).find((t) => t.type === 'sub' && t.key === key)
        if (track) savePrefs(deps.db, v.title.key, { subtitle: refOf(track) }, deps.now())
        return { ok: true, remaining: saved.remaining }
      } catch (e) {
        return failWith(e)
      }
    }
  }
}

export type PhoneSubtitles = ReturnType<typeof createPhoneSubtitles>
