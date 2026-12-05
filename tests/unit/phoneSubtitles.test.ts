import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appErrorMessages, throwAppError } from '@shared/appError'
import { STREAM_COPY } from '@shared/stream'
import type { SubtitleResult } from '@shared/subtitleSearch'
import { openDb, type Db } from '../../src/main/db'
import { getPrefs } from '../../src/main/player/titlePrefs'
import { createPhoneSubtitles } from '../../src/main/stream/phoneSubtitles'
import { createPreparePlay } from '../../src/main/stream/phoneApi'
import type { Sessions } from '../../src/main/stream/sessions'
import { createOnlineSubtitles } from '../../src/main/subtitles/online'
import { findSubtitles } from '../../src/main/subtitles/match'

const probe = JSON.stringify({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '100' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', height: 720 },
    { index: 1, codec_type: 'audio', codec_name: 'aac', tags: { language: 'fra' } }
  ]
})

const result = (over: Partial<SubtitleResult> = {}): SubtitleResult => ({
  fileId: 11,
  language: 'eng',
  release: 'Amelie.2001.1080p.BluRay',
  hashMatch: true,
  sdh: false,
  forced: false,
  downloads: 1200,
  format: 'srt',
  ...over
})

let db: Db
let dir: string
let film: string
let userData: string
let account: boolean
let unplugged: boolean
const os = {
  search: vi.fn(async (_q: unknown) => [result(), result({ fileId: 12, sdh: true, release: 'Amelie.SDH' })]),
  download: vi.fn(async (_id: number) => ({ content: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nBonjour\n'), fileName: 'x.srt', remaining: 18, resetAt: null })),
  remaining: () => 19
}

function video(id: number, cols: Record<string, string | number | null>) {
  const base: Record<string, string | number | null> = { id, folder_id: 1, path: film, size_bytes: 100, mtime_ms: 0, wall_key: id, parsed_title: 'Amelie', parsed_year: 2001, added_at: 0, probe_json: probe, duration_s: 100, match_status: 'unmatched', ...cols }
  const keys = Object.keys(base)
  db.prepare(`INSERT INTO videos (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(base))
}

const make = () => {
  const online = createOnlineSubtitles({ db, os, hasAccount: () => account, userLang: () => 'eng', userDataPath: userData, hash: async () => 'abc' })
  const finder = (v: { id: number; path: string; season: number | null; episode: number | null }) =>
    findSubtitles(v, { userLang: 'eng', extraDirs: [join(userData, 'subtitles', String(v.id))] })
  return createPhoneSubtitles({ db, online, findSubtitles: finder, now: () => 1000, exists: (p) => !unplugged && existsSync(p) })
}

beforeEach(() => {
  db = openDb(':memory:')
  dir = mkdtempSync(join(tmpdir(), 'phsub-'))
  userData = mkdtempSync(join(tmpdir(), 'phsub-ud-'))
  film = join(dir, 'Amélie (2001).mp4')
  writeFileSync(film, randomBytes(1000))
  db.exec(`INSERT INTO library_folders (id, path, added_at) VALUES (1, '${dir.replace(/'/g, "''")}', 0)`)
  video(1, {})
  video(2, { parsed_title: 'Other', path: join(dir, 'Other.mp4'), wall_key: 2 })
  account = true
  unplugged = false
  os.search.mockClear()
  os.download.mockClear()
})

describe('subtitles from the phone', () => {
  it('searches for a video of the title, in the chosen language, and sends no paths', async () => {
    const res = await make().search({ key: 'movie:1', videoId: 1, language: 'fr' })
    expect(res).toMatchObject({ ok: true, remaining: 19, language: 'fre' })
    if (!res.ok) throw new Error()
    expect(res.results.map((r) => r.fileId)).toEqual([11, 12])
    expect(os.search.mock.calls[0]![0]).toMatchObject({ language: 'fr', query: 'Amelie', year: 2001, hash: 'abc' })
    expect(JSON.stringify(res)).not.toContain(dir)
  })

  it('uses the language from Settings when none is chosen', async () => {
    await make().search({ key: 'movie:1', videoId: 1 })
    expect(os.search.mock.calls[0]![0]).toMatchObject({ language: 'en' })
  })

  it('refuses a video that is not part of the title, a missing file, and an unknown title', async () => {
    const p = make()
    expect(await p.search({ key: 'movie:1', videoId: 2 })).toMatchObject({ ok: false })
    expect(await p.search({ key: 'nope', videoId: 1 })).toMatchObject({ ok: false })
    unplugged = true
    expect(await p.search({ key: 'movie:1', videoId: 1 })).toMatchObject({ ok: false, error: STREAM_COPY.missingFile })
    expect(os.search).not.toHaveBeenCalled()
  })

  it('says to set up OpenSubtitles on the PC when there is no account', async () => {
    account = false
    expect(await make().search({ key: 'movie:1', videoId: 1 })).toEqual({ ok: false, error: appErrorMessages.opensubtitles_not_set_up })
  })

  it('passes on OpenSubtitles errors as a message', async () => {
    os.search.mockImplementationOnce(async () => throwAppError('opensubtitles_quota'))
    expect(await make().search({ key: 'movie:1', videoId: 1 })).toEqual({ ok: false, error: appErrorMessages.opensubtitles_quota })
  })

  it('saves a download next to the film, and the next play shows it', async () => {
    // A plain English file is there already; the SDH one downloaded from the phone wins.
    writeFileSync(join(dir, 'Amélie (2001).en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n')
    const p = make()
    await p.search({ key: 'movie:1', videoId: 1, language: 'en' })
    expect(await p.download({ key: 'movie:1', videoId: 1, fileId: 12 })).toEqual({ ok: true, remaining: 18 })
    const saved = join(dir, 'Amélie (2001).en.sdh.srt')
    expect(existsSync(saved)).toBe(true)
    expect(readFileSync(saved, 'utf8')).toContain('Bonjour')
    expect(getPrefs(db, 'movie:1').subtitle).toMatchObject({ lang: 'eng', kind: 'sdh' })

    const started: { subtitles: { name: string; default: boolean }[] }[] = []
    const sessions = {
      start: async (s: { subtitles: { name: string; default: boolean }[] }) => {
        started.push(s)
        return { id: 'sessAAAAAAAAAAAAAAAAAA', videoId: 1, mode: 'direct' as const, durationS: 100, failed: null }
      }
    } as unknown as Sessions
    const play = createPreparePlay({
      db,
      ffmpegPath: 'ffmpeg',
      cacheDir: dir,
      sessions,
      subtitleSettings: () => ({ language: 'eng', preferSdh: false }),
      findSubtitles: (v) => findSubtitles(v, { userLang: 'eng', extraDirs: [] })
    })
    const res = await play({ key: 'movie:1' })
    // With subtitles the film goes over HLS (iOS refuses <track>s on a direct play),
    // so they're in the session's playlist, not in the response.
    expect(res).toMatchObject({ ok: true, mode: 'hls', subtitles: [] })
    const subs = started[0]!.subtitles
    expect(subs.map((s) => s.name).sort()).toEqual(['English', 'English (SDH)'])
    expect(subs.find((s) => s.default)?.name).toBe('English (SDH)')
  })

  it('never replaces a subtitle file that is already there', async () => {
    const existing = join(dir, 'Amélie (2001).en.srt')
    writeFileSync(existing, 'mine')
    const p = make()
    await p.search({ key: 'movie:1', videoId: 1 })
    expect(await p.download({ key: 'movie:1', videoId: 1, fileId: 11 })).toMatchObject({ ok: true })
    expect(readFileSync(existing, 'utf8')).toBe('mine')
  })

  it('asks for a new search when the result is unknown', async () => {
    expect(await make().download({ key: 'movie:1', videoId: 1, fileId: 99 })).toEqual({ ok: false, error: 'Search again, then pick a subtitle.' })
    expect(os.download).not.toHaveBeenCalled()
  })
})
