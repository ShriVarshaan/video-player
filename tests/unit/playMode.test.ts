import { describe, expect, it } from 'vitest'
import { planPlayback } from '../../src/main/stream/playMode'

const probe = (format: string, video: string | null, audio: string[]) =>
  JSON.stringify({
    format: { format_name: format, duration: '60' },
    streams: [
      ...(video ? [{ index: 0, codec_type: 'video', codec_name: video, height: 1080 }] : []),
      ...audio.map((a, i) => ({ index: i + 1, codec_type: 'audio', codec_name: a }))
    ]
  })
const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2'

describe('planPlayback', () => {
  it('plays an h264 + aac mp4 directly', () => {
    expect(planPlayback(probe(MP4, 'h264', ['aac']), 0)).toMatchObject({ mode: 'direct', video: 'copy', audio: 'copy', hevc: false })
  })
  it('remuxes an mp4 whose audio the iPhone cannot play, converting the audio', () => {
    expect(planPlayback(probe(MP4, 'h264', ['dts']), 0)).toMatchObject({ mode: 'remux', audio: 'aac' })
  })
  it('remuxes an hevc mkv, copying E-AC-3', () => {
    expect(planPlayback(probe('matroska,webm', 'hevc', ['eac3']), 0)).toMatchObject({ mode: 'remux', hevc: true, audio: 'copy', video: 'copy' })
  })
  it('remuxes when the chosen audio is not the first track', () => {
    expect(planPlayback(probe(MP4, 'h264', ['aac', 'aac']), 1)).toMatchObject({ mode: 'remux', audioIndex: 1 })
  })
  it('transcodes mpeg4 video', () => {
    expect(planPlayback(probe('avi', 'mpeg4', ['mp3']), 0)).toMatchObject({ mode: 'transcode', video: 'h264', audio: 'aac' })
    expect(planPlayback(probe(MP4, 'mpeg4', ['aac']), 0)).toMatchObject({ mode: 'transcode', video: 'h264', audio: 'copy' })
  })
  it('transcodes vp9 + opus, converting the audio', () => {
    expect(planPlayback(probe('matroska,webm', 'vp9', ['opus']), 0)).toMatchObject({ mode: 'transcode', audio: 'aac', videoCodec: 'vp9' })
  })
  it('follows the video alone when there is no audio', () => {
    expect(planPlayback(probe(MP4, 'h264', []), null)).toMatchObject({ mode: 'direct', audioIndex: null })
    expect(planPlayback(probe('matroska,webm', 'h264', []), 0)).toMatchObject({ mode: 'remux', audioIndex: null })
  })
})

describe("planPlayback, files an iPhone can't take as they are", () => {
  const one = (format: string, video: Record<string, unknown>, audio = 'aac') =>
    JSON.stringify({ format: { format_name: format }, streams: [{ index: 0, codec_type: 'video', ...video }, { index: 1, codec_type: 'audio', codec_name: audio }] })
  it('remuxes HEVC tagged hev1 in an mp4, so it gets the hvc1 tag', () => {
    expect(planPlayback(one(MP4, { codec_name: 'hevc', codec_tag_string: 'hev1' }), 0)).toMatchObject({ mode: 'remux', hevc: true })
    expect(planPlayback(one(MP4, { codec_name: 'hevc', codec_tag_string: 'hvc1' }), 0)).toMatchObject({ mode: 'direct' })
  })
  it('transcodes 10-bit H.264, which iPhones cannot decode', () => {
    expect(planPlayback(one('matroska,webm', { codec_name: 'h264', pix_fmt: 'yuv420p10le' }), 0)).toMatchObject({ mode: 'transcode', video: 'h264' })
    expect(planPlayback(one('matroska,webm', { codec_name: 'hevc', pix_fmt: 'yuv420p10le' }), 0)).toMatchObject({ mode: 'remux' })
  })
})
