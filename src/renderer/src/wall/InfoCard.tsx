import type { WallItem } from '@shared/library'
import { catchAppError } from '@shared/appError'
import { firstSentence, metaLine } from './text'

export { metaLine }

// Plays what the title page's main button would: resume, next episode, or from the start.
const play = (key: string) =>
  window.api.player
    .play({ key })
    .catch((err: unknown) => catchAppError(err, { DEFAULT: ({ message }) => console.error(message) }))

// Details for the focused title, fixed at the bottom left of the wall.
export function InfoCard({ item }: { item: WallItem | null }) {
  return (
    <div className={`info-card${item ? ' shown' : ''}`} data-testid="info-card" aria-hidden={!item}>
      {item && (
        <>
          <h2 className="card-title">{item.title}</h2>
          <p className="card-meta">{metaLine(item)}</p>
          {item.overview && <p className="card-synopsis">{firstSentence(item.overview)}</p>}
          <div className="card-actions">
            <button type="button" className="primary" onClick={() => play(item.key)}>
              {item.playLabel}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
