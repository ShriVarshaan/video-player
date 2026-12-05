import { describe, expect, it } from 'vitest'
import { codecsString, masterPlaylist, remuxArgs, segmentOf, subtitlePlaylist, transcodeArgs, transcodePlaylist } from '../../src/main/stream/hls'
import type { PlayPlan } from '../../src/main/stream/playMode'

const plan = (p: Partial<PlayPlan>): PlayPlan => ({ mode: 'remux', video: 'copy', videoCodec: 'h264', audioIndex: 0, audio: 'copy', hevc: false, ...p })
const seq = (args: string[], ...want: string[]) => args.some((_, i) => want.every((w, j) => args[i + j] === w))

describe('playlists', () => {
  it('lists 6 s segments for a transcode, the last one shorter', () => {
    const pl = transcodePlaylist(13)
    expect(pl.match(/#EXTINF:[\d.]+/g)).toEqual(['#EXTINF:6.000000', '#EXTINF:6.000000', '#EXTINF:1.000000'])
    expect(pl).toContain('#EXT-X-MAP:URI="init.mp4"')
    expect(pl).toContain('seg2.m4s')
    expect(pl.trim().endsWith('#EXT-X-ENDLIST')).toBe(true)
  })
  it('tells Safari to start at the resume point, so ffmpeg is not restarted at 0 and back', () => {
    expect(transcodePlaylist(7200, 3600)).toContain('#EXT-X-START:TIME-OFFSET=3600.000,PRECISE=YES')
    expect(transcodePlaylist(7200, 0)).not.toContain('EXT-X-START')
    expect(transcodePlaylist(7200)).not.toContain('EXT-X-START')
  })
  it('puts subtitles in a group the stream refers to', () => {
    const m = masterPlaylist({ video: 'index.m3u8', subtitles: [{ name: 'English', lang: 'en', uri: 'sub0.m3u8', default: true }], bandwidth: 8e6, codecs: 'avc1.640028,mp4a.40.2' })
    expect(m).toContain('TYPE=SUBTITLES')
    expect(m).toContain('DEFAULT=YES')
    expect(m).toContain('SUBTITLES="subs"')
    expect(m).toContain('CODECS="avc1.640028,mp4a.40.2"')
  })
  // Seen on a real iPhone: with every rendition AUTOSELECT=YES, iOS ignored DEFAULT=YES
  // and took the first one in its language (a mostly empty "English (Forced)" track).
  it('lists the chosen subtitle first, and only it is picked automatically', () => {
    const m = masterPlaylist({
      video: 'index.m3u8',
      subtitles: [
        { name: 'English (Forced)', lang: 'eng', uri: 'sub0.m3u8', default: false },
        { name: 'Arabic', lang: 'ara', uri: 'sub1.m3u8', default: false },
        { name: 'English', lang: 'eng', uri: 'sub2.m3u8', default: true }
      ],
      bandwidth: 8e6,
      codecs: 'hvc1.2.4.L120.90,ec-3'
    })
    const media = m.split('\n').filter((l) => l.includes('TYPE=SUBTITLES'))
    expect(media.map((l) => /URI="([^"]+)"/.exec(l)![1])).toEqual(['sub2.m3u8', 'sub0.m3u8', 'sub1.m3u8'])
    expect(media[0]).toContain('DEFAULT=YES,AUTOSELECT=YES')
    for (const l of media.slice(1)) expect(l).toContain('DEFAULT=NO,AUTOSELECT=NO')
  })
  it('picks no subtitle automatically when none is chosen (subtitles off)', () => {
    const m = masterPlaylist({ video: 'index.m3u8', subtitles: [{ name: 'English', lang: 'eng', uri: 'sub0.m3u8', default: false }], bandwidth: 1, codecs: 'avc1.640028' })
    expect(m).toContain('DEFAULT=NO,AUTOSELECT=NO')
  })
  it('has no subtitle group without subtitles', () => {
    expect(masterPlaylist({ video: 'index.m3u8', subtitles: [], bandwidth: 1, codecs: 'avc1.640028' })).not.toContain('SUBTITLES')
  })
  it('makes one VOD segment for a subtitle', () => {
    const s = subtitlePlaylist(100.5, 'sub0.vtt')
    expect(s).toContain('#EXT-X-PLAYLIST-TYPE:VOD')
    expect(s).toContain('#EXTINF:100.500000,\nsub0.vtt')
    expect(s).toContain('#EXT-X-ENDLIST')
  })
})

describe('ffmpeg arguments', () => {
  it('copies HEVC tagged hvc1 and copies E-AC-3', () => {
    const a = remuxArgs({ input: 'x.mkv', plan: plan({ hevc: true, videoCodec: 'hevc' }), outDir: 'o' })
    expect(seq(a, '-tag:v', 'hvc1')).toBe(true)
    expect(seq(a, '-c:a', 'copy')).toBe(true)
    expect(seq(a, '-hls_segment_type', 'fmp4')).toBe(true)
  })
  it('converts DTS to stereo AAC', () => {
    expect(seq(remuxArgs({ input: 'x.mkv', plan: plan({ audio: 'aac' }), outDir: 'o' }), '-c:a', 'aac', '-ac', '2', '-b:a', '192k')).toBe(true)
  })
  it('starts a transcode at a segment', () => {
    const a = transcodeArgs({ input: 'C:/Movies/Amélie (2001).mp4', plan: plan({ mode: 'transcode', video: 'h264', videoCodec: 'mpeg4' }), outDir: 'o', encoder: 'libopenh264', height: 720, startSegment: 10 })
    expect(a.indexOf('-ss')).toBeLessThan(a.indexOf('-i'))
    expect(seq(a, '-ss', '60')).toBe(true)
    expect(seq(a, '-start_number', '10')).toBe(true)
    expect(seq(a, '-output_ts_offset', '60')).toBe(true)
    expect(seq(a, '-i', 'C:/Movies/Amélie (2001).mp4')).toBe(true)
    expect(seq(a, '-c:v', 'libopenh264')).toBe(true)
    expect(seq(a, '-vf', 'scale=-2:720')).toBe(true)
    expect(seq(a, '-maxrate', '4M')).toBe(true)
  })
  it('makes every forced keyframe an IDR on the GPU encoders, so segments from different runs mix', () => {
    const args = (encoder: 'h264_nvenc' | 'h264_qsv' | 'h264_amf') =>
      transcodeArgs({ input: 'a.mkv', plan: plan({ mode: 'transcode', video: 'h264', videoCodec: 'mpeg4' }), outDir: 'o', encoder, height: 1080, startSegment: 0 }).join(' ')
    expect(args('h264_nvenc')).toContain('-forced-idr 1')
    expect(args('h264_qsv')).toContain('-forced_idr 1')
    expect(args('h264_amf')).toContain('-forced_idr 1')
  })

  it('names segments safely', () => {
    expect(segmentOf('seg12.m4s')).toBe(12)
    expect(segmentOf('../seg1.m4s')).toBeNull()
    expect(segmentOf('seg.m4s')).toBeNull()
  })
  it('describes codecs for the master playlist', () => {
    const probe = (v: string, pix: string, a: string) => JSON.stringify({ streams: [{ codec_type: 'video', codec_name: v, pix_fmt: pix }, { codec_type: 'audio', codec_name: a }] })
    expect(codecsString(plan({}), probe('h264', 'yuv420p', 'aac'))).toBe('avc1.640028,mp4a.40.2')
    expect(codecsString(plan({ hevc: true }), probe('hevc', 'yuv420p10le', 'eac3'))).toBe('hvc1.2.4.L150.90,ec-3')
    expect(codecsString(plan({ hevc: true }), probe('hevc', 'yuv420p', 'ac3'))).toBe('hvc1.1.6.L120.90,ac-3')
    expect(codecsString(plan({ audio: 'aac' }), probe('h264', 'yuv420p', 'dts'))).toBe('avc1.640028,mp4a.40.2')
  })
})
