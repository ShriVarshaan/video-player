import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb, type Db } from '../../src/main/db'
import { setOffset } from '../../src/main/subtitles/transforms'
import { subtitleVtt, transformFor, writeVtt } from '../../src/main/stream/vtt'
import type { Track } from '@shared/player'

const cue = (start: number, end: number, text: string, italic = false, top = false) => ({ start, end, lines: text.split('\n'), italic, top })
const none = { scale: 1, offset: 0 }

describe('writeVtt', () => {
  it('applies the offset, escapes text and keeps italics', () => {
    expect(writeVtt([cue(1, 2.5, 'Hi & bye', true)], { scale: 1, offset: 0.5 }, { hls: false })).toBe(
      'WEBVTT\n\n00:00:01.500 --> 00:00:03.000\n<i>Hi &amp; bye</i>\n'
    )
  })
  it('drops cues that end before 0 and clamps starts to 0', () => {
    const out = writeVtt([cue(1, 2.5, 'gone'), cue(2, 4, 'kept')], { scale: 1, offset: -3 }, { hls: false })
    expect(out).not.toContain('gone')
    expect(out).toContain('00:00:00.000 --> 00:00:01.000\nkept')
  })
  it('adds the HLS timestamp map on line 2', () => {
    expect(writeVtt([], none, { hls: true }).split('\n')[1]).toBe('X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000')
  })
  it('applies the scale', () => {
    expect(writeVtt([cue(1000, 1001, 'x')], { scale: 1.001, offset: 0 }, { hls: false })).toContain('00:16:41.000 --> ')
  })
  it('puts top cues on line 0 and escapes < and >', () => {
    const out = writeVtt([cue(1, 2, 'a <b> c', false, true)], none, { hls: false })
    expect(out).toContain('00:00:01.000 --> 00:00:02.000 line:0\na &lt;b&gt; c')
  })
})

describe('transformFor and subtitleVtt', () => {
  let db: Db
  beforeEach(() => {
    db = openDb(':memory:')
    db.exec(`INSERT INTO library_folders (id, path, added_at) VALUES (1, 'D:/L', 0);
      INSERT INTO videos (id, folder_id, path, size_bytes, mtime_ms, wall_key, parsed_title, added_at) VALUES (7, 1, 'D:/L/a.mkv', 1, 0, 0, 'A', 0)`)
  })
  it('reads the stored offset', () => {
    expect(transformFor(db, 7, 'embedded:2')).toEqual(none)
    setOffset(db, 7, 'embedded:2', -1.2, 1)
    expect(transformFor(db, 7, 'embedded:2')).toEqual({ scale: 1, offset: -1.2 })
  })
  it("reads a subtitle file and applies its offset", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vtt-'))
    const file = join(dir, 'a.en.srt')
    writeFileSync(file, '1\n00:00:05,000 --> 00:00:06,000\nHello\n')
    const track = { type: 'sub', key: 'file:x', external: true, image: false, codec: 'subrip', lang: 'en' } as Track
    setOffset(db, 7, 'file:x', 2, 1)
    const out = await subtitleVtt({ db, videoId: 7, videoPath: 'D:/L/a.mkv', track, source: { file }, ffmpegPath: 'none', cacheDir: dir, hls: false })
    expect(out).toContain('00:00:07.000 --> 00:00:08.000\nHello')
  })
  it('refuses image subtitles', async () => {
    const track = { type: 'sub', key: 'embedded:4', external: false, image: true, codec: 'hdmv_pgs_subtitle', lang: 'en' } as Track
    await expect(subtitleVtt({ db, videoId: 7, videoPath: 'D:/L/a.mkv', track, source: { ffIndex: 4 }, ffmpegPath: 'none', cacheDir: tmpdir(), hls: false })).rejects.toThrow()
  })
})
