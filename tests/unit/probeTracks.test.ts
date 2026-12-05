import { describe, expect, it } from 'vitest'
import { probeToTrackList } from '../../src/main/stream/probeTracks'
import { pickTrack, toTracks } from '../../src/main/player/tracks'
import type { LoadedSub } from '../../src/main/subtitles/match'

const probe = JSON.stringify({
  format: { format_name: 'matroska,webm', duration: '100' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264' },
    { index: 1, codec_type: 'audio', codec_name: 'eac3', channels: 6, tags: { language: 'eng' }, disposition: { default: 1 } },
    { index: 2, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'jpn' }, disposition: { default: 0 } },
    { index: 3, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' }, disposition: { forced: 1 } },
    { index: 4, codec_type: 'subtitle', codec_name: 'hdmv_pgs_subtitle', tags: { language: 'eng' } }
  ]
})

const ext: LoadedSub = { path: 'C:/m/Film.en.synced.srt', lang: 'en', kind: 'plain', format: 'srt', synced: true }

describe('probeToTrackList', () => {
  it("maps an mkv's streams to toTracks input", () => {
    const tracks = toTracks(probeToTrackList(probe, [ext]), [ext])
    const audio = tracks.filter((t) => t.type === 'audio')
    const subs = tracks.filter((t) => t.type === 'sub')
    expect(audio.map((t) => t.id)).toEqual([1, 2])
    expect(audio.map((t) => t.label)).toEqual(['English 5.1', 'Japanese'])
    expect(audio[0]!.default).toBe(true)
    expect(subs.map((t) => t.id)).toEqual([1, 2, 3])
    expect(subs[0]!).toMatchObject({ kind: 'forced', key: 'embedded:3' })
    expect(subs[1]!.image).toBe(true)
    expect(subs[2]!).toMatchObject({ external: true, synced: true })
    expect(subs[2]!.key!.startsWith('file:')).toBe(true)
  })

  it("titles a subtitle file by its name, as the PC's sub-add does, so a remembered file wins", () => {
    const plain: LoadedSub = { path: 'C:/m/Film.en.srt', lang: 'eng', kind: 'plain', format: 'srt' }
    const json = JSON.stringify({
      streams: [{ index: 0, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' } }]
    })
    const subs = toTracks(probeToTrackList(json, [plain]), [plain])
    const hit = pickTrack(subs, { lang: 'eng', kind: 'plain', title: 'Film.en.srt' })
    expect(hit?.external).toBe(true)
  })

  it('returns an empty list for bad JSON', () => {
    expect(probeToTrackList('not json', [])).toEqual([])
  })
})
