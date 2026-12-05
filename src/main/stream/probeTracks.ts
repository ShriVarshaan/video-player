import { basename } from 'node:path'
import type { LoadedSub } from '../subtitles/match'

type ProbeStream = {
  index?: number
  codec_type?: string
  codec_name?: string
  channels?: number
  tags?: Record<string, string>
  disposition?: Record<string, number>
}

const slashes = (p: string) => p.replace(/\\/g, '/')

// The stored ffprobe JSON → the same shape as mpv's track-list, so toTracks and the
// player's choice rules work on the phone too. mpv numbers each type's tracks from 1
// in stream order, then adds subtitle files after them; that is copied here.
export function probeToTrackList(probeJson: string, externals: LoadedSub[]): unknown[] {
  let streams: ProbeStream[]
  try {
    const parsed = JSON.parse(probeJson) as { streams?: ProbeStream[] }
    streams = Array.isArray(parsed?.streams) ? parsed.streams : []
  } catch {
    return []
  }
  const out: Record<string, unknown>[] = []
  const next = { audio: 0, sub: 0 }
  for (const s of streams) {
    const type = s.codec_type === 'audio' ? 'audio' : s.codec_type === 'subtitle' ? 'sub' : null
    if (!type) continue
    const d = s.disposition ?? {}
    out.push({
      id: ++next[type],
      type,
      lang: s.tags?.language,
      title: s.tags?.title,
      codec: s.codec_name,
      'ff-index': s.index,
      default: d.default === 1,
      forced: d.forced === 1,
      'hearing-impaired': d.hearing_impaired === 1,
      'demux-channel-count': s.channels
    })
  }
  for (const e of externals) {
    // The PC adds files with their name as the title (sub-add … basename), which
    // remembered choices match on.
    out.push({
      id: ++next.sub,
      type: 'sub',
      lang: e.lang ?? undefined,
      title: basename(slashes(e.original ?? e.path)),
      codec: e.format === 'srt' ? 'subrip' : e.format === 'vtt' ? 'webvtt' : 'ass',
      external: true,
      'external-filename': e.path
    })
  }
  return out
}
