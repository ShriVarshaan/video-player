import type { SubtitleResult } from './subtitleSearch'

// Phone ↔ PC streaming: the JSON the phone page and the streaming server exchange,
// and what Settings shows.

export type StreamDevice = { id: number; name: string; pairedAt: number; lastSeenAt: number | null }

export type PhoneSubtitle = { label: string; lang: string | null; src: string; default: boolean }

// subtitles only for direct play; HLS carries them in its playlist.
export type PlayResponse =
  | { ok: true; sessionId: string; videoId: number; mode: 'direct' | 'hls'; src: string; startS: number; durationS: number; subtitles: PhoneSubtitle[] }
  | { ok: false; error: string }

export type PlayRequest = { key: string; videoId?: number; from?: 'resume' | 'start' }
export type ProgressRequest = { sessionId: string; positionS: number; ended?: boolean }
export type SessionStatus = { failed: string | null }

export type StreamStatus = {
  enabled: boolean
  address: string | null
  port: number
  error: string | null
  qrSvg: string | null
  pairUrl: string | null
  codeExpiresAt: number | null
  devices: StreamDevice[]
}

export const STREAM_COPY = {
  unpaired: 'Pair this phone from Cinewall → Settings → Stream to your phone on your PC.',
  missingFile: "This file isn't available on your PC right now",
  firewall: "If your phone can't connect, allow Cinewall on Private networks in Windows Firewall, and make sure your Wi-Fi is set to Private."
} as const

// Subtitles searched and downloaded from the phone's title page (OpenSubtitles, through the PC).
// language: the ISO 639-2/B code that was searched.
export type SubtitleSearchResponse = { ok: true; results: SubtitleResult[]; remaining: number | null; language: string } | { ok: false; error: string }
export type SubtitleDownloadResponse = { ok: true; remaining: number | null } | { ok: false; error: string }
