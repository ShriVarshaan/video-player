// How a file reaches the iPhone: the file itself, its video copied into HLS, or
// converted to H.264. Decided from the ffprobe JSON stored at scan time.
export type PlayPlan = {
  mode: 'direct' | 'remux' | 'transcode'
  video: 'copy' | 'h264'
  videoCodec: string
  audioIndex: number | null // ffmpeg's 0:a:<n>
  audio: 'copy' | 'aac'
  hevc: boolean // copied HEVC (tagged hvc1)
}

type Stream = { codec_type?: string; codec_name?: string; codec_tag_string?: string; pix_fmt?: string }
type Probe = { format?: { format_name?: string }; streams?: Stream[] }

const MP4_FORMAT = 'mov,mp4,m4a,3gp,3g2,mj2'
const IPHONE_VIDEO = new Set(['h264', 'hevc'])
const DIRECT_AUDIO = new Set(['aac', 'ac3', 'eac3', 'mp3'])
const COPY_AUDIO = new Set(['aac', 'ac3', 'eac3'])

export function parseProbe(probeJson: string): Probe {
  try {
    const p = JSON.parse(probeJson) as Probe
    return p && typeof p === 'object' ? p : {}
  } catch {
    return {}
  }
}

export function planPlayback(probeJson: string, audioIndex: number | null): PlayPlan {
  const probe = parseProbe(probeJson)
  const streams = Array.isArray(probe.streams) ? probe.streams : []
  const v = streams.find((s) => s.codec_type === 'video')
  const videoCodec = v?.codec_name ?? ''
  const audios = streams.filter((s) => s.codec_type === 'audio')
  const index = audios.length === 0 ? null : Math.min(Math.max(audioIndex ?? 0, 0), audios.length - 1)
  const audioCodec = index === null ? null : (audios[index]?.codec_name ?? '')
  // iPhones can't decode 10-bit H.264 (common in anime releases); 10-bit HEVC is fine.
  const copyVideo = IPHONE_VIDEO.has(videoCodec) && !(videoCodec === 'h264' && /10/.test(v?.pix_fmt ?? ''))
  // HEVC must be tagged hvc1 for iOS; ffmpeg writes hev1 by default, so those are re-tagged.
  const tagOk = videoCodec !== 'hevc' || v?.codec_tag_string !== 'hev1'
  const audio: PlayPlan['audio'] = audioCodec === null || COPY_AUDIO.has(audioCodec) ? 'copy' : 'aac'
  const direct =
    copyVideo &&
    tagOk &&
    probe.format?.format_name === MP4_FORMAT &&
    (index === null || (index === 0 && DIRECT_AUDIO.has(audioCodec ?? '')))
  return {
    mode: direct ? 'direct' : copyVideo ? 'remux' : 'transcode',
    video: copyVideo ? 'copy' : 'h264',
    videoCodec,
    audioIndex: index,
    audio,
    hevc: copyVideo && videoCodec === 'hevc'
  }
}
