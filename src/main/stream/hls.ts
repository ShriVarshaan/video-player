import type { Encoder } from './encoders'
import { parseProbe, type PlayPlan } from './playMode'

export const SEGMENT_S = 6

const dur = (s: number) => s.toFixed(6)
const quote = (s: string) => s.replace(/"/g, "'")

export function masterPlaylist(p: {
  video: string
  subtitles: { name: string; lang: string | null; uri: string; default: boolean }[]
  bandwidth: number
  codecs: string
}): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS']
  // iOS ignores DEFAULT=YES when other renditions may be auto-selected: it takes the
  // first one in its own language. So the chosen subtitle (the PC's pick) comes first and
  // is the only one auto-selectable; the rest stay in the player's menu.
  const ordered = [...p.subtitles.filter((s) => s.default), ...p.subtitles.filter((s) => !s.default)]
  for (const s of ordered) {
    const lang = s.lang ? `,LANGUAGE="${quote(s.lang)}"` : ''
    const pick = s.default ? 'YES' : 'NO'
    lines.push(`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="${quote(s.name)}"${lang},DEFAULT=${pick},AUTOSELECT=${pick},FORCED=NO,URI="${s.uri}"`)
  }
  const subs = p.subtitles.length ? ',SUBTITLES="subs"' : ''
  lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${Math.max(1, Math.round(p.bandwidth))},CODECS="${p.codecs}"${subs}`, p.video)
  return lines.join('\n') + '\n'
}

// One WebVTT file for the whole film.
export function subtitlePlaylist(durationS: number, vttUri: string): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-TARGETDURATION:${Math.max(1, Math.ceil(durationS))}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXTINF:${dur(durationS)},`,
    vttUri,
    '#EXT-X-ENDLIST',
    ''
  ].join('\n')
}

export function segmentCount(durationS: number): number {
  return Math.max(1, Math.ceil(durationS / SEGMENT_S))
}

// The whole film's segments, listed up front so the phone can seek anywhere; each is
// made when asked for (see sessions).
// startS: where a resume begins. Without EXT-X-START Safari asks for seg0 first, which
// would restart ffmpeg at 0 and then again at the resume point.
export function transcodePlaylist(durationS: number, startS = 0): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${SEGMENT_S}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS']
  if (startS > 0) lines.push(`#EXT-X-START:TIME-OFFSET=${startS.toFixed(3)},PRECISE=YES`)
  lines.push('#EXT-X-MAP:URI="init.mp4"')
  const n = segmentCount(durationS)
  for (let i = 0; i < n; i++) {
    const len = i < n - 1 ? SEGMENT_S : Math.max(0.001, durationS - SEGMENT_S * (n - 1))
    lines.push(`#EXTINF:${dur(len)},`, `seg${i}.m4s`)
  }
  lines.push('#EXT-X-ENDLIST')
  return lines.join('\n') + '\n'
}

function audioArgs(plan: PlayPlan): string[] {
  if (plan.audioIndex === null) return []
  return plan.audio === 'copy' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']
}

function maps(plan: PlayPlan): string[] {
  return ['-map', '0:v:0', ...(plan.audioIndex === null ? [] : ['-map', `0:a:${plan.audioIndex}?`])]
}

const hlsOut = (outDir: string, playlist: string, extra: string[], init = 'init.mp4') => [
  '-f', 'hls',
  '-hls_time', String(SEGMENT_S),
  '-hls_list_size', '0',
  ...extra,
  '-hls_segment_type', 'fmp4',
  '-hls_fmp4_init_filename', init,
  '-hls_segment_filename', `${outDir}/seg%d.m4s`,
  `${outDir}/${playlist}`
]

// The video copied as it is (HEVC tagged hvc1, which iOS requires), into a playlist
// ffmpeg grows as it goes.
export function remuxArgs(p: { input: string; plan: PlayPlan; outDir: string }): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', p.input,
    ...maps(p.plan),
    '-c:v', 'copy',
    ...(p.plan.hevc ? ['-tag:v', 'hvc1'] : []),
    ...audioArgs(p.plan),
    '-sn', '-dn',
    ...hlsOut(p.outDir, 'index.m3u8', ['-hls_playlist_type', 'event', '-hls_flags', 'temp_file+independent_segments']),
    '-progress', 'pipe:1', '-nostats'
  ]
}

const ENCODER_ARGS: Record<Encoder, string[]> = {
  h264_nvenc: ['-preset', 'p4', '-forced-idr', '1', '-pix_fmt', 'yuv420p'],
  h264_qsv: ['-preset', 'faster', '-forced_idr', '1', '-pix_fmt', 'nv12'],
  h264_amf: ['-quality', 'speed', '-forced_idr', '1', '-pix_fmt', 'yuv420p'],
  h264_mf: ['-pix_fmt', 'nv12'],
  libopenh264: ['-pix_fmt', 'yuv420p']
}

// H.264 from segment startSegment on, a keyframe every 6 s so our own playlist's
// segments line up with what ffmpeg cuts. Restarted at the segment the phone seeks to.
export function transcodeArgs(p: { input: string; plan: PlayPlan; outDir: string; encoder: Encoder; height: number; startSegment: number }): string[] {
  const start = String(p.startSegment * SEGMENT_S)
  const rate = p.height > 720 ? 8 : 4
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    ...(p.startSegment > 0 ? ['-ss', start] : []),
    '-i', p.input,
    ...maps(p.plan),
    '-vf', `scale=-2:${p.height}`,
    '-c:v', p.encoder,
    ...ENCODER_ARGS[p.encoder],
    '-b:v', `${rate * 0.75}M`,
    '-maxrate', `${rate}M`,
    '-bufsize', `${rate * 2}M`,
    '-g', '9999',
    '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_S})`,
    ...audioArgs(p.plan),
    '-sn', '-dn',
    '-output_ts_offset', start,
    ...hlsOut(p.outDir, 'ffmpeg.m3u8', ['-hls_playlist_type', 'vod', '-start_number', String(p.startSegment), '-hls_flags', 'temp_file+independent_segments'], TRANSCODE_INIT),
    '-progress', 'pipe:1', '-nostats'
  ]
}

// Each transcode run rewrites its init segment; the session serves a stable copy as init.mp4.
export const TRANSCODE_INIT = 'ff-init.mp4'

export function segmentOf(name: string): number | null {
  const m = /^seg(\d{1,6})\.m4s$/.exec(name)
  return m ? Number(m[1]) : null
}

const AUDIO_CODECS: Record<string, string> = { aac: 'mp4a.40.2', ac3: 'ac-3', eac3: 'ec-3' }

export function codecsString(plan: PlayPlan, probeJson: string): string {
  const streams = parseProbe(probeJson).streams ?? []
  const v = streams.find((s) => s.codec_type === 'video') as { pix_fmt?: string } | undefined
  const video = plan.hevc ? (/10/.test(v?.pix_fmt ?? '') ? 'hvc1.2.4.L150.90' : 'hvc1.1.6.L120.90') : 'avc1.640028'
  if (plan.audioIndex === null) return video
  const a = streams.filter((s) => s.codec_type === 'audio')[plan.audioIndex]?.codec_name ?? ''
  const audio = plan.audio === 'aac' ? AUDIO_CODECS.aac : (AUDIO_CODECS[a] ?? AUDIO_CODECS.aac)
  return `${video},${audio}`
}
