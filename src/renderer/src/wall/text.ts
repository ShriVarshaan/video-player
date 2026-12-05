import type { WallItem } from '@shared/library'

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'mt', 'prof', 'gen', 'col', 'lt', 'sgt', 'capt', 'no', 'etc'])

// The first sentence of a synopsis. A full stop after a title (Dr.), an initial
// (J.) or a dotted acronym (U.S.) doesn't end the sentence.
export function firstSentence(text: string): string {
  const end = /[.!?](?=\s|$)/g
  for (let m = end.exec(text); m; m = end.exec(text)) {
    if (m[0] === '.') {
      const word = /(\S+)$/.exec(text.slice(0, m.index))?.[1] ?? ''
      if (ABBREVIATIONS.has(word.toLowerCase()) || /^\p{L}$/u.test(word) || /^(\p{L}\.)+\p{L}$/u.test(word)) continue
    }
    return text.slice(0, m.index + 1)
  }
  return text
}

const runtime = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function metaLine(item: WallItem): string {
  const parts: string[] = []
  if (item.year !== null) parts.push(String(item.year))
  if (item.kind === 'show' && item.episodeCount !== null) {
    parts.push(item.seasonCount ? `${plural(item.seasonCount, 'season')} · ${plural(item.episodeCount, 'episode')}` : plural(item.episodeCount, 'episode'))
  } else if (item.runtimeMin) parts.push(runtime(item.runtimeMin))
  if (item.genres.length > 0) parts.push(item.genres.slice(0, 3).join(', '))
  if (item.rating !== null && item.rating > 0) parts.push(`★ ${item.rating.toFixed(1)}`)
  return parts.join(' · ')
}
