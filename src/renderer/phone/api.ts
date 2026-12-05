import type { SearchDoc, TitleDetail, WallItem } from '@shared/library'
import type { PlayRequest, PlayResponse, ProgressRequest, SessionStatus, SubtitleDownloadResponse, SubtitleSearchResponse } from '@shared/stream'

// The phone page talks to Cinewall's streaming server only (Safari has no Electron bridge).
// The device token rides in the page's address (?d=…) as well as a cookie: a Home
// Screen app has its own cookie jar, so the address is what survives. Never change
// the address (no pushState/replaceState): Add to Home Screen saves it as it is.
const token = new URLSearchParams(location.search).get('d')

export function withToken(url: string): string {
  if (!token || !url.startsWith('/')) return url
  return `${url}${url.includes('?') ? '&' : '?'}d=${encodeURIComponent(token)}`
}

export class Unpaired extends Error {}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(withToken(url), { cache: 'no-store' })
  if (res.status === 401) throw new Unpaired()
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as T
}

async function post(url: string, body: unknown): Promise<Response> {
  const res = await fetch(withToken(url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (res.status === 401) throw new Unpaired()
  return res
}

async function postFor<T extends { ok: boolean }>(url: string, body: unknown): Promise<T | { ok: false; error: string }> {
  const res = await post(url, body).catch((e: unknown) => {
    if (e instanceof Unpaired) throw e
    return null
  })
  if (!res) return { ok: false, error: "Couldn't reach Cinewall on your PC." }
  try {
    return (await res.json()) as T
  } catch {
    return { ok: false, error: "Your PC didn't answer. Try again." }
  }
}

export const phoneApi = {
  wall: () => get<WallItem[]>('/api/wall'),
  title: (key: string) => get<TitleDetail>(`/api/title?key=${encodeURIComponent(key)}`),
  searchDocs: () => get<SearchDoc[]>('/api/search-docs'),
  // ended: the PC no longer has this playback (it expired while the phone slept, or streaming stopped and started).
  async session(id: string): Promise<SessionStatus & { ended: boolean }> {
    const res = await fetch(withToken(`/api/session/${encodeURIComponent(id)}`), { cache: 'no-store' })
    if (res.status === 401) throw new Unpaired()
    if (res.status === 404) return { failed: null, ended: true }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return { ...((await res.json()) as SessionStatus), ended: false }
  },
  async play(req: PlayRequest): Promise<PlayResponse> {
    const res = await post('/api/play', req)
    try {
      return (await res.json()) as PlayResponse
    } catch {
      return { ok: false, error: "Your PC didn't answer. Try again." }
    }
  },
  // Errors come back as { ok: false, error } with a message for the sheet.
  subtitleSearch: (req: { key: string; videoId: number; language?: string }) => postFor<SubtitleSearchResponse>('/api/subtitles/search', req),
  subtitleDownload: (req: { key: string; videoId: number; fileId: number }) => postFor<SubtitleDownloadResponse>('/api/subtitles/download', req),
  async progress(req: ProgressRequest): Promise<void> {
    await post('/api/progress', req).catch(() => {})
  },
  // While the page is going away (Safari closed, the phone locked), fetch may not finish.
  progressBeacon(req: ProgressRequest): void {
    const body = new Blob([JSON.stringify(req)], { type: 'application/json' })
    if (!navigator.sendBeacon?.(withToken('/api/progress'), body)) void phoneApi.progress(req)
  }
}

// Artwork from the server, with the token for the same reason as above.
export const art = (url: string | null): string | null => (url ? withToken(url) : null)
