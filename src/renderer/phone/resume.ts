import type { SearchDoc, TitleDetail } from '@shared/library'
import type { PlayRequest } from '@shared/stream'
import { emptyRows } from '../src/search/rows'

// The floating Resume button: the last title watched, the first of the PC's
// Continue watching row.
export function resumeItem(docs: SearchDoc[]): SearchDoc | null {
  return emptyRows(docs).find((r) => r.title === 'Continue watching')?.docs[0] ?? null
}

export function continueWatching(docs: SearchDoc[]): SearchDoc[] {
  return emptyRows(docs).find((r) => r.title === 'Continue watching')?.docs ?? []
}

export function episodeOf(title: TitleDetail, videoId: number): { season: number; episode: number } | null {
  for (const s of title.seasons) {
    const ep = s.episodes.find((e) => e.videoId === videoId)
    if (ep) return { season: ep.season, episode: ep.episode }
  }
  return null
}

export function resumeLabel(title: TitleDetail): string {
  const parts = [`Resume ${title.title}`]
  const ep = title.kind === 'show' ? episodeOf(title, title.main.videoId) : null
  if (ep) parts.push(`S${ep.season} E${ep.episode}`)
  if (title.remainingS !== null) parts.push(`${Math.ceil(title.remainingS / 60)} min left`)
  return parts.join(' · ')
}

// After an episode ends: the one the show's page now points at, from wherever it was
// left (a next episode may already be part-watched on the PC).
export function nextEpisode(title: TitleDetail, endedVideoId: number): { label: string; req: PlayRequest } | null {
  if (title.kind !== 'show' || title.main.videoId === endedVideoId) return null
  const ep = episodeOf(title, title.main.videoId)
  return ep ? { label: `Play next: S${ep.season} E${ep.episode}`, req: { key: title.key, videoId: title.main.videoId, from: title.main.from } } : null
}
