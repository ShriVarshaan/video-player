import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlayResponse } from '@shared/stream'
import { openDb, type Db } from '../../src/main/db'
import { createPreparePlay } from '../../src/main/stream/phoneApi'
import type { Sessions, StartParams } from '../../src/main/stream/sessions'
import type { ExternalSub } from '../../src/main/subtitles/match'

const dir = mkdtempSync(join(tmpdir(), 'phoneplay-'))
const film = join(dir, 'Film.mp4')
writeFileSync(film, 'x')
const srt = join(dir, 'Film.en.srt')
writeFileSync(srt, '1\n00:00:01,000 --> 00:00:02,000\nHello\n')

// An MP4 the iPhone plays as it is (direct play).
const mp4 = JSON.stringify({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '100' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', codec_tag_string: 'avc1', pix_fmt: 'yuv420p', height: 720 },
    { index: 1, codec_type: 'audio', codec_name: 'aac', tags: { language: 'eng' } }
  ]
})
const withEmbeddedText = JSON.stringify({
  ...JSON.parse(mp4),
  streams: [...JSON.parse(mp4).streams, { index: 2, codec_type: 'subtitle', codec_name: 'mov_text', tags: { language: 'eng' } }]
})

let db: Db
let started: StartParams[]

function sessions(): Sessions {
  return {
    start: vi.fn(async (p: StartParams) => {
      started.push(p)
      return { id: 'sessAAAAAAAAAAAAAAAAAA', videoId: p.videoId, mode: p.plan.mode, durationS: p.durationS, failed: null }
    }),
    file: vi.fn(async () => null),
    get: () => null,
    keepAlive: () => null,
    end: vi.fn(async () => {}),
    endAll: vi.fn(async () => {}),
    active: () => false,
    cleanStale: async () => {}
  }
}

function prepare(probe: string, subs: ExternalSub[]) {
  db.prepare('UPDATE videos SET probe_json = ? WHERE id = 1').run(probe)
  return createPreparePlay({
    db,
    ffmpegPath: 'ffmpeg',
    cacheDir: dir,
    sessions: sessions(),
    subtitleSettings: () => ({ language: 'eng', preferSdh: false }),
    findSubtitles: async () => subs
  })
}

beforeEach(() => {
  started = []
  db = openDb(':memory:')
  db.exec(`INSERT INTO library_folders (id, path, added_at) VALUES (1, 'D:/L', 0)`)
  db.prepare(
    `INSERT INTO videos (id, folder_id, path, size_bytes, mtime_ms, wall_key, parsed_title, added_at, probe_json, duration_s, match_status)
     VALUES (1, 1, ?, 1, 0, 1, 'Film', 0, ?, 100, 'unmatched')`
  ).run(film, mp4)
})

describe('playing on the phone with subtitles', () => {
  it('keeps direct play for an MP4 with no subtitles', async () => {
    const res = (await prepare(mp4, [])({ key: 'movie:1' })) as Extract<PlayResponse, { ok: true }>
    expect(res).toMatchObject({ ok: true, mode: 'direct', src: '/media/sessAAAAAAAAAAAAAAAAAA/file', subtitles: [] })
    expect(started[0]!.plan.mode).toBe('direct')
  })

  // iOS refuses a directly played file (MEDIA_ERR_SRC_NOT_SUPPORTED) as soon as a
  // <track> is attached, even a valid one-cue WebVTT; over HLS the same file and
  // subtitle play. So a direct-play file with subtitles is remuxed instead.
  it('sends an MP4 with a subtitle file over HLS, with the subtitle in the playlist and no <track>', async () => {
    const res = (await prepare(mp4, [{ path: srt, lang: 'eng', kind: 'plain', format: 'srt' }])({ key: 'movie:1' })) as Extract<PlayResponse, { ok: true }>
    expect(res).toMatchObject({ ok: true, mode: 'hls', src: '/media/sessAAAAAAAAAAAAAAAAAA/master.m3u8', subtitles: [] })
    expect(started[0]!.plan).toMatchObject({ mode: 'remux', video: 'copy', audio: 'copy' })
    expect(started[0]!.subtitles).toHaveLength(1)
    expect(await (started[0]!.subtitles[0]!.vtt as () => Promise<string>)()).toContain('X-TIMESTAMP-MAP')
  })

  it('does the same for an MP4 with an embedded text subtitle', async () => {
    const res = (await prepare(withEmbeddedText, [])({ key: 'movie:1' })) as Extract<PlayResponse, { ok: true }>
    expect(res).toMatchObject({ ok: true, mode: 'hls', subtitles: [] })
    expect(started[0]!.plan.mode).toBe('remux')
  })
})
