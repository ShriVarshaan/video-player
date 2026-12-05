import { useEffect, useState } from 'react'
import type { TitleDetail } from '@shared/library'
import type { PlayRequest } from '@shared/stream'
import { metaLine } from '../src/wall/text'
import { art, phoneApi, Unpaired } from './api'
import { SubtitleSheet } from './SubtitleSheet'

// What the main button plays: the film, or the show's next-up episode.
function mainHeading(t: TitleDetail): string {
  if (t.kind !== 'show') return t.title
  for (const s of t.seasons) for (const e of s.episodes) if (e.videoId === t.main.videoId) return `${t.title} · S${e.season} E${e.episode}`
  return t.title
}

const mins = (s: number) => `${Math.max(1, Math.ceil(s / 60))} min`

// A title page laid out for a phone held upright: the same buttons as the PC's
// (Play, or Continue + Restart) and, for shows, seasons and episodes.
export function PhoneTitle({
  titleKey,
  version,
  onBack,
  onPlay,
  onUnpaired
}: {
  titleKey: string
  version: number // bumps after playback, so progress shows
  onBack: () => void
  onPlay: (req: PlayRequest) => void
  onUnpaired: () => void
}) {
  const [title, setTitle] = useState<TitleDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [season, setSeason] = useState<number | null>(null)
  const [subs, setSubs] = useState<{ videoId: number; heading: string } | null>(null)

  useEffect(() => {
    let live = true
    phoneApi.title(titleKey).then(
      (t) => {
        if (!live) return
        setTitle(t)
        setSeason((s) => (s !== null && t.seasons.some((x) => x.season === s) ? s : (t.openSeason ?? t.seasons[0]?.season ?? null)))
      },
      (e: unknown) => (e instanceof Unpaired ? onUnpaired() : live && setError("Couldn't load this title."))
    )
    return () => {
      live = false
    }
  }, [titleKey, version, onUnpaired])

  const shown = title?.seasons.find((s) => s.season === season) ?? null
  const hero = art(title?.backdropUrl ?? title?.posterUrl ?? null)
  return (
    <section className="phone-page phone-title" data-testid="phone-title">
      <button type="button" className="phone-back" onClick={onBack} aria-label="Back">
        ‹
      </button>
      {error && <p className="phone-error">{error}</p>}
      {title && (
        <>
          <div className="phone-hero">{hero && <img src={hero} alt="" />}</div>
          <div className="phone-title-body">
            <h1>{title.title}</h1>
            <p className="phone-meta">{metaLine({ ...title, order: 0, progress: title.progress, playLabel: 'Play' })}</p>
            {title.progress !== null && (
              <div className="phone-progress" aria-hidden="true">
                <span style={{ width: `${Math.round(title.progress * 100)}%` }} />
              </div>
            )}
            <div className="phone-actions">
              <button type="button" className="primary" onClick={() => onPlay({ key: title.key })}>
                ▶ {title.main.label}
                {title.remainingS !== null && <span className="phone-left"> · {mins(title.remainingS)} left</span>}
              </button>
              <div className="phone-actions-row">
                {title.restart && (
                  <button type="button" onClick={() => onPlay({ key: title.key, videoId: title.restart!.videoId, from: 'start' })}>
                    {title.restart.label}
                  </button>
                )}
                <button type="button" onClick={() => setSubs({ videoId: title.main.videoId, heading: mainHeading(title) })}>
                  Subtitles…
                </button>
              </div>
            </div>
            {title.overview && <p className="phone-overview">{title.overview}</p>}
            {title.kind === 'show' && title.seasons.length > 0 && (
              <>
                {title.seasons.length > 1 && (
                  <div className="phone-seasons" role="tablist" aria-label="Seasons">
                    {title.seasons.map((s) => (
                      <button
                        key={s.season}
                        type="button"
                        role="tab"
                        aria-selected={s.season === season}
                        className={s.season === season ? 'on' : ''}
                        onClick={() => setSeason(s.season)}
                      >
                        {s.name || `Season ${s.season}`}
                      </button>
                    ))}
                  </div>
                )}
                <ul className="phone-episodes">
                  {shown?.episodes.map((e) => {
                    const part = !e.finished && e.durationS && e.positionS > 0 ? e.positionS / e.durationS : null
                    return (
                      <li key={e.videoId} className="phone-episode">
                        <button type="button" className="phone-episode-play" onClick={() => onPlay({ key: title.key, videoId: e.videoId, from: e.finished ? 'start' : 'resume' })}>
                          <span className="phone-still">
                            <img src={art(e.stillUrl) ?? undefined} alt="" loading="lazy" />
                            {part !== null && (
                              <span className="phone-progress">
                                <span style={{ width: `${Math.round(part * 100)}%` }} />
                              </span>
                            )}
                          </span>
                          <span className="phone-ep-text">
                            <span className="phone-ep-title">
                              {e.episode}. {e.title ?? `Episode ${e.episode}`}
                            </span>
                            <span className="phone-ep-meta">
                              {e.finished ? 'Watched' : e.durationS ? (part !== null ? `${mins(e.durationS - e.positionS)} left` : mins(e.durationS)) : ''}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="phone-episode-subs"
                          aria-label={`Subtitles for episode ${e.episode}`}
                          onClick={() => setSubs({ videoId: e.videoId, heading: `${title.title} · S${e.season} E${e.episode}` })}
                        >
                          CC
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        </>
      )}
      {title && subs && (
        <SubtitleSheet titleKey={title.key} videoId={subs.videoId} heading={subs.heading} onClose={() => setSubs(null)} onUnpaired={onUnpaired} />
      )}
    </section>
  )
}
