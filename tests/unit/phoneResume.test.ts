import { describe, expect, it } from 'vitest'
import type { SearchDoc, TitleDetail } from '@shared/library'
import { nextEpisode, resumeItem, resumeLabel } from '../../src/renderer/phone/resume'

let n = 0
function doc(title: string, extra: Partial<SearchDoc> = {}): SearchDoc {
  n++
  return {
    key: `movie:${n}`, kind: 'movie', order: n, title, year: null, posterUrl: '', backdropUrl: null, matched: true,
    runtimeMin: null, seasonCount: null, episodeCount: null, genres: [], rating: null, overview: null, progress: null,
    playLabel: 'Play', originalTitle: null, cast: [], directors: [], logoUrl: null, addedAt: 0, lastPlayedAt: null,
    inProgress: false, ...extra
  }
}

function title(extra: Partial<TitleDetail>): TitleDetail {
  return {
    key: 'movie:1', kind: 'movie', title: 'Arrival', year: 2016, runtimeMin: 116, seasonCount: null, episodeCount: null, genres: [], rating: null,
    overview: null, posterUrl: '', backdropUrl: null, matched: true, watched: false,
    main: { label: 'Continue watching', videoId: 1, from: 'resume' }, restart: null, remainingS: 1860, playS: 1860, progress: 0.5, seasons: [], openSeason: null,
    ...extra
  }
}

describe('resumeItem', () => {
  it('is the most recently watched title in progress', () => {
    const a = doc('A', { inProgress: true, lastPlayedAt: 5 })
    const b = doc('B', { inProgress: true, lastPlayedAt: 9 })
    expect(resumeItem([a, doc('C'), b])?.title).toBe('B')
  })
  it('is null when nothing is part-watched', () => {
    expect(resumeItem([doc('A'), doc('B')])).toBeNull()
  })
})

describe('resumeLabel', () => {
  it('names a movie and the minutes left', () => {
    expect(resumeLabel(title({}))).toBe('Resume Arrival · 31 min left')
  })
  it('names the episode for a show', () => {
    const ep = (season: number, episode: number, videoId: number) => ({ season, episode, videoId, title: null, stillUrl: '', positionS: 0, durationS: 1800, finished: false })
    const show = title({
      kind: 'show',
      title: 'The Bear',
      main: { label: 'Continue S2 E4', videoId: 24, from: 'resume' },
      seasons: [
        { season: 1, name: 'Season 1', episodes: [ep(1, 1, 11)] },
        { season: 2, name: 'Season 2', episodes: [ep(2, 3, 23), ep(2, 4, 24)] }
      ]
    })
    expect(resumeLabel(show)).toBe('Resume The Bear · S2 E4 · 31 min left')
  })
  it('leaves out the time when it is unknown', () => {
    expect(resumeLabel(title({ remainingS: null }))).toBe('Resume Arrival')
  })
})

describe('nextEpisode', () => {
  const ep = (season: number, episode: number, videoId: number) => ({ season, episode, videoId, title: null, stillUrl: '', positionS: 0, durationS: 1800, finished: false })
  const show = (main: TitleDetail['main']) =>
    title({ key: 'show:1', kind: 'show', title: 'The Bear', main, seasons: [{ season: 1, name: 'Season 1', episodes: [ep(1, 1, 11), ep(1, 2, 12)] }] })

  it('offers the episode the title page now points at, from the start', () => {
    expect(nextEpisode(show({ label: 'Play S1 E2', videoId: 12, from: 'start' }), 11)).toEqual({ label: 'Play next: S1 E2', req: { key: 'show:1', videoId: 12, from: 'start' } })
  })
  it('offers a next episode that was already part-watched, where it was left', () => {
    expect(nextEpisode(show({ label: 'Continue S1 E2', videoId: 12, from: 'resume' }), 11)).toEqual({ label: 'Play next: S1 E2', req: { key: 'show:1', videoId: 12, from: 'resume' } })
  })
  it('offers nothing for a movie, or when the page still points at what just ended', () => {
    expect(nextEpisode(title({}), 1)).toBeNull()
    expect(nextEpisode(show({ label: 'Continue S1 E1', videoId: 11, from: 'resume' }), 11)).toBeNull()
  })
})
