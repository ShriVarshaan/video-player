import { useEffect, useRef, useState } from 'react'
import type { WallItem } from '@shared/library'
import { Backdrop } from '../src/wall/Backdrop'
import { WallEngine } from '../src/wall/engine'
import type { TileSize } from '../src/wall/geometry'
import { firstSentence, metaLine } from '../src/wall/text'
import '../src/wall/wall.css'

// Tiles sized for a phone held upright: about three across, closer together than on the PC.
export function phoneTileSize(viewportW: number): TileSize {
  const w = Math.round(Math.min(170, Math.max(100, viewportW * 0.34)))
  const h = Math.round(w * 1.5)
  const gap = Math.round(w * 0.28)
  return { w, h, pitchX: w + gap, pitchY: h + gap }
}

// The home screen: the poster wall dragged with a finger. A tap shows a title's card;
// a second tap on the same poster, or a tap on the card, opens it.
export function PhoneWall({ items, active, onOpen }: { items: WallItem[] | null; active: boolean; onOpen: (key: string) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const plane = useRef<HTMLDivElement>(null)
  const engine = useRef<WallEngine | null>(null)
  const open = useRef(onOpen)
  open.current = onOpen
  const [card, setCard] = useState<WallItem | null>(null)

  useEffect(() => {
    const e = new WallEngine(
      root.current!,
      plane.current!,
      {
        onFocus: () => {},
        onActivate: setCard,
        onOpen: (item) => open.current(item.key),
        onSearch: () => {}
      },
      { tapToFocus: true, tileSize: phoneTileSize }
    )
    engine.current = e
    return () => e.destroy()
  }, [])

  useEffect(() => {
    if (items) engine.current?.setItems(items)
  }, [items])

  useEffect(() => {
    engine.current?.setActive(active && !!items && items.length > 0)
  }, [active, items])

  return (
    <div className="wall phone-wall" ref={root} role="application" aria-label="Poster wall" tabIndex={-1} data-testid="wall">
      <Backdrop url={card ? (card.backdropUrl ?? card.posterUrl) : null} />
      <div className="wall-plane" ref={plane} data-testid="wall-plane" />
      <div className="wall-shade" aria-hidden="true" />
      {card && (
        <button type="button" className="phone-card" data-testid="info-card" onClick={() => onOpen(card.key)}>
          <span className="phone-card-title">{card.title}</span>
          <span className="phone-card-meta">{metaLine(card)}</span>
          {card.overview && <span className="phone-card-synopsis">{firstSentence(card.overview)}</span>}
          <span className="phone-card-open" aria-hidden="true">
            ›
          </span>
        </button>
      )}
      {items !== null && items.length === 0 && (
        <div className="phone-empty">
          <h1>Nothing here yet</h1>
          <p>Add a movie or TV folder in Cinewall on your PC.</p>
        </div>
      )}
    </div>
  )
}
