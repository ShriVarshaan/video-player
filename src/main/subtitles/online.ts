import { join } from 'node:path'
import { throwAppError } from '@shared/appError'
import { normalizeLang, toOpenSubtitles } from '@shared/lang'
import type { TrackKind } from '@shared/player'
import type { SubtitleResult } from '@shared/subtitleSearch'
import type { Db } from '../db'
import { saveDownload } from './download'
import type { SubFormat } from './match'
import type { OpenSubtitles, SubtitleQuery } from './openSubtitles'
import { osHash } from './osHash'

const FORMATS: SubFormat[] = ['srt', 'vtt', 'ass', 'ssa']

type VideoRow = {
  kind: 'movie' | 'episode'
  tmdb_id: number | null
  show_tmdb_id: number | null
  season: number | null
  episode: number | null
  parsed_title: string
  parsed_year: number | null
  parsed_show: string | null
}

// What to ask OpenSubtitles for: the TMDB match when there is one, else the parsed name.
function queryFor(v: VideoRow, language: string, hash: string | undefined): SubtitleQuery {
  const q: SubtitleQuery = { language, hash }
  if (v.kind === 'movie' && v.tmdb_id !== null) return { ...q, tmdbId: v.tmdb_id }
  if (v.kind === 'episode' && v.show_tmdb_id !== null && v.season !== null && v.episode !== null) {
    return { ...q, parentTmdbId: v.show_tmdb_id, season: v.season, episode: v.episode }
  }
  const base = { ...q, query: v.kind === 'episode' ? (v.parsed_show ?? v.parsed_title) : v.parsed_title }
  if (v.kind === 'episode') return { ...base, season: v.season ?? undefined, episode: v.episode ?? undefined }
  return { ...base, year: v.parsed_year ?? undefined }
}

export type OnlineVideo = { id: number; path: string }
export type SavedDownload = { path: string; lang: string; kind: TrackKind; format: SubFormat; remaining: number | null }

// OpenSubtitles search and download for any video in the library: the PC's player uses
// it for the playing film, the phone for a title page. Downloads are saved next to the
// video (never over an existing file), or in userData when that folder is read-only.
export function createOnlineSubtitles(deps: {
  db: Db
  os: Pick<OpenSubtitles, 'search' | 'download' | 'remaining'>
  hasAccount: () => boolean
  userLang: () => string
  userDataPath: string
  hash?: (path: string) => Promise<string | undefined>
}) {
  const hash = deps.hash ?? ((p: string) => osHash(p).catch(() => undefined))
  // The last search's results, so a download knows its language, kind and format.
  let lastResults = new Map<number, SubtitleResult>()

  return {
    async search(video: OnlineVideo, language?: string): Promise<{ results: SubtitleResult[]; remaining: number | null; language: string }> {
      if (!deps.hasAccount()) throwAppError('opensubtitles_not_set_up')
      const lang = normalizeLang(language) ?? deps.userLang()
      const row = deps.db
        .prepare('SELECT kind, tmdb_id, show_tmdb_id, season, episode, parsed_title, parsed_year, parsed_show FROM videos WHERE id = ?')
        .get(video.id) as VideoRow | undefined
      if (!row) throwAppError({ code: 'invalid_argument', message: 'This title is no longer in your library.' })
      const results = await deps.os.search(queryFor(row!, toOpenSubtitles(lang), await hash(video.path)))
      lastResults = new Map(results.map((r) => [r.fileId, r]))
      return { results, remaining: deps.os.remaining(), language: lang }
    },

    async download(video: OnlineVideo, fileId: number): Promise<SavedDownload> {
      const r = lastResults.get(fileId)
      if (!r) throwAppError({ code: 'invalid_argument', message: 'Search again, then pick a subtitle.' })
      const d = await deps.os.download(fileId)
      const lang = normalizeLang(r!.language) ?? deps.userLang()
      const kind: TrackKind = r!.forced ? 'forced' : r!.sdh ? 'sdh' : 'plain'
      const format: SubFormat = (FORMATS as string[]).includes(r!.format) ? (r!.format as SubFormat) : 'srt'
      const path = await saveDownload({
        videoPath: video.path,
        lang,
        kind,
        format,
        content: d.content,
        fallbackDir: join(deps.userDataPath, 'subtitles', String(video.id))
      })
      return { path, lang, kind, format, remaining: d.remaining }
    }
  }
}

export type OnlineSubtitles = ReturnType<typeof createOnlineSubtitles>
