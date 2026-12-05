import { useEffect, useRef, useState } from 'react'
import type { SearchDoc } from '@shared/library'
import { phoneApi } from './api'
import { resumeLabel } from './resume'

const HOLD_MS = 500
const MOVE_PX = 10

// The floating button for the last thing watched. A tap plays it; pressing and
// holding opens the whole Continue watching list.
export function ResumeButton({ doc, version, onPlay, onHold }: { doc: SearchDoc | null; version: number; onPlay: (key: string) => void; onHold: () => void }) {
  const [label, setLabel] = useState<string | null>(null)
  const hold = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null)

  useEffect(() => {
    setLabel(doc ? `Resume ${doc.title}` : null)
    if (!doc) return
    let live = true
    phoneApi.title(doc.key).then(
      (t) => live && setLabel(resumeLabel(t)),
      () => {}
    )
    return () => {
      live = false
    }
  }, [doc, version])

  if (!doc || !label) return null

  const cancel = () => {
    if (hold.current) clearTimeout(hold.current.timer)
  }
  return (
    <button
      type="button"
      className="phone-resume"
      data-testid="phone-resume"
      onPointerDown={(e) => {
        cancel()
        const h = { timer: 0, x: e.clientX, y: e.clientY, fired: false }
        h.timer = window.setTimeout(() => {
          h.fired = true
          onHold()
        }, HOLD_MS)
        hold.current = h
      }}
      onPointerMove={(e) => {
        const h = hold.current
        if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > MOVE_PX) cancel()
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        // The click that ends a long press isn't a tap.
        if (hold.current?.fired) {
          hold.current = null
          return
        }
        onPlay(doc.key)
      }}
    >
      <span className="phone-resume-icon" aria-hidden="true">
        ▶
      </span>
      {label}
    </button>
  )
}
