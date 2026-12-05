import type { Track } from '@shared/player'
import type { Transform } from '@shared/subtitleTiming'
import type { Db } from '../db'
import { extractSubtitle } from '../subtitles/extract'
import { readSubtitleFile, type ParsedCue } from '../subtitles/parse'

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

function stamp(s: number): string {
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const sec = Math.floor((ms % 60_000) / 1000)
  return `${pad(h)}:${pad(m)}:${pad(sec)}.${pad(ms % 1000, 3)}`
}

const escape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Cues as WebVTT, with the subtitle's stored timing fix baked in (time × scale + offset,
// the same as the PC's sub-delay). The HLS header pins cue time 0 to the video's start.
export function writeVtt(cues: ParsedCue[], t: Transform, opts: { hls: boolean }): string {
  let out = opts.hls ? 'WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n' : 'WEBVTT\n'
  for (const c of cues) {
    const end = c.end * t.scale + t.offset
    if (end <= 0) continue
    const start = Math.max(0, c.start * t.scale + t.offset)
    const text = c.lines.map(escape).join('\n')
    out += `\n${stamp(start)} --> ${stamp(end)}${c.top ? ' line:0' : ''}\n${c.italic ? `<i>${text}</i>` : text}\n`
  }
  return out
}

export function transformFor(db: Db, videoId: number, key: string): Transform {
  const row = db.prepare('SELECT scale, offset_s FROM subtitle_transforms WHERE video_id = ? AND subtitle_key = ?').get(videoId, key) as
    | { scale: number; offset_s: number }
    | undefined
  return { scale: row?.scale ?? 1, offset: row?.offset_s ?? 0 }
}

// Where a subtitle's text comes from: the user's own file (never the UTF-8 copy, so
// the language guess and key are the user's file's), or a text stream in the video.
export type SubtitleSource = { file: string } | { ffIndex: number }

export async function subtitleVtt(p: {
  db: Db
  videoId: number
  videoPath: string
  track: Track
  source: SubtitleSource
  ffmpegPath: string
  cacheDir: string
  hls: boolean
}): Promise<string> {
  if (p.track.image) throw new Error('Picture subtitles cannot be sent to the phone')
  let cues: ParsedCue[]
  if ('file' in p.source) {
    cues = await readSubtitleFile(p.source.file, p.track.lang)
  } else {
    const path = await extractSubtitle({ ffmpegPath: p.ffmpegPath, video: p.videoPath, ffIndex: p.source.ffIndex, codec: p.track.codec ?? '', cacheDir: p.cacheDir })
    cues = await readSubtitleFile(path, p.track.lang)
  }
  const t = p.track.key ? transformFor(p.db, p.videoId, p.track.key) : { scale: 1, offset: 0 }
  return writeVtt(cues, t, { hls: p.hls })
}
