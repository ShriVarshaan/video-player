import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { TitleDetail } from '@shared/library'
import type { PlayRequest, PlayResponse } from '@shared/stream'
import { phoneApi, Unpaired } from './api'
import { episodeOf } from './resume'

export type PlayerHandle = { start(req: PlayRequest): void }

type State =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'playing' }
  | { phase: 'error'; message: string }
  | { phase: 'next'; label: string; req: PlayRequest }

type IOSVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void; webkitDisplayingFullscreen?: boolean }

const SAVE_EVERY_MS = 10_000
const STATUS_EVERY_MS = 5_000
const SEEK_GIVE_UP_MS = 60_000

// The iPhone's own player. One <video> stays mounted: iOS only lets a video start with
// sound from inside a tap, so start() calls play() at once (before the server answers),
// which unlocks the element for the real source a moment later.
export function Player({ ref, onUnpaired, onClosed }: { ref: Ref<PlayerHandle>; onUnpaired: () => void; onClosed: () => void }) {
  const video = useRef<IOSVideo>(null)
  const [state, setState] = useState<State>({ phase: 'idle' })
  const session = useRef<{ res: Extract<PlayResponse, { ok: true }>; req: PlayRequest; landed: boolean; since: number } | null>(null)
  const closed = useRef(onClosed)
  closed.current = onClosed

  function save(ended = false, beacon = false) {
    const s = session.current
    const v = video.current
    // Nothing is saved until the start position has been reached: an early pause at 0
    // would overwrite where the user left off.
    if (!s || !v || (!s.landed && !ended)) return
    const req = { sessionId: s.res.sessionId, positionS: ended ? s.res.durationS : v.currentTime, ended }
    if (beacon) phoneApi.progressBeacon(req)
    else void phoneApi.progress(req)
  }

  function stop() {
    const v = video.current
    session.current = null
    if (!v) return
    v.pause()
    v.removeAttribute('src')
    for (const t of [...v.querySelectorAll('track')]) t.remove()
    v.load()
  }

  function close() {
    save()
    stop()
    setState({ phase: 'idle' })
    closed.current()
  }

  async function start(req: PlayRequest) {
    const v = video.current!
    save()
    stop()
    // Inside the tap: unlocks playback with sound for the source set below.
    v.play().catch(() => {})
    setState({ phase: 'loading' })
    let res: PlayResponse
    try {
      res = await phoneApi.play(req)
    } catch (e) {
      if (e instanceof Unpaired) return onUnpaired()
      setState({ phase: 'error', message: "Couldn't reach Cinewall on your PC." })
      return
    }
    if (!res.ok) {
      setState({ phase: 'error', message: res.error })
      return
    }
    session.current = { res, req, landed: false, since: Date.now() }
    for (const sub of res.subtitles) {
      const t = document.createElement('track')
      t.kind = 'subtitles'
      t.label = sub.label
      if (sub.lang) t.srclang = sub.lang
      t.src = sub.src
      t.default = sub.default
      v.appendChild(t)
    }
    v.src = res.src
    v.load()
    setState({ phase: 'playing' })
    v.play().catch(() => {})
  }

  useImperativeHandle(ref, () => ({ start: (req) => void start(req) }))

  useEffect(() => {
    const v = video.current!
    // Seek to the start position, again if the playlist hasn't reached it yet (a growing
    // remux playlist can look live to Safari at first).
    const place = () => {
      const s = session.current
      if (!s || s.landed) return
      if (Date.now() - s.since > SEEK_GIVE_UP_MS) {
        s.landed = true
        return
      }
      if (Math.abs(v.currentTime - s.res.startS) > 1) v.currentTime = s.res.startS
      else s.landed = true
    }
    const onMeta = () => {
      place()
      try {
        if (!v.webkitDisplayingFullscreen) v.webkitEnterFullscreen?.()
      } catch {
        // Not allowed here (or not an iPhone): the video plays in the page.
      }
    }
    const onSeeked = () => {
      const s = session.current
      if (s && Math.abs(v.currentTime - s.res.startS) <= 1) s.landed = true
      else place()
    }
    const onPause = () => save()
    const onEndFullscreen = () => {
      // Leaving the iPhone's player means done watching for now.
      if (session.current && !v.ended) close()
    }
    const onEnded = () => {
      const s = session.current
      if (!s) return
      save(true)
      void nextAfter(s.req, s.res).then((next) => {
        if (session.current !== s) return
        stop()
        if (next) setState(next)
        else close()
      })
    }
    const onHide = () => save(false, true)
    v.addEventListener('loadedmetadata', onMeta)
    v.addEventListener('durationchange', place)
    v.addEventListener('progress', place)
    v.addEventListener('seeked', onSeeked)
    v.addEventListener('pause', onPause)
    v.addEventListener('ended', onEnded)
    v.addEventListener('webkitendfullscreen', onEndFullscreen)
    window.addEventListener('pagehide', onHide)
    const saver = setInterval(() => {
      if (!v.paused) save()
    }, SAVE_EVERY_MS)
    const status = setInterval(() => {
      const s = session.current
      if (!s) return
      phoneApi.session(s.res.sessionId).then(
        ({ failed }) => {
          if (!failed || session.current !== s) return
          try {
            v.webkitExitFullscreen?.()
          } catch {
            // already out
          }
          stop()
          setState({ phase: 'error', message: failed })
        },
        () => {}
      )
    }, STATUS_EVERY_MS)
    return () => {
      v.removeEventListener('loadedmetadata', onMeta)
      v.removeEventListener('durationchange', place)
      v.removeEventListener('progress', place)
      v.removeEventListener('seeked', onSeeked)
      v.removeEventListener('pause', onPause)
      v.removeEventListener('ended', onEnded)
      v.removeEventListener('webkitendfullscreen', onEndFullscreen)
      window.removeEventListener('pagehide', onHide)
      clearInterval(saver)
      clearInterval(status)
    }
  }, [])

  const shown = state.phase !== 'idle'
  return (
    <div className={`phone-player${shown ? ' shown' : ''}`} aria-hidden={!shown} data-testid="phone-player">
      <video ref={video} controls preload="none" data-testid="phone-video" />
      {shown && (
        <button type="button" className="phone-player-close" onClick={close}>
          Done
        </button>
      )}
      {state.phase === 'loading' && <p className="phone-player-note">Starting…</p>}
      {state.phase === 'error' && (
        <div className="phone-player-note" role="alert">
          <p>{state.message}</p>
          <button type="button" onClick={close}>
            OK
          </button>
        </div>
      )}
      {state.phase === 'next' && (
        <div className="phone-player-note">
          <button type="button" className="primary" onClick={() => void start(state.req)}>
            {state.label}
          </button>
          <button type="button" onClick={close}>
            Not now
          </button>
        </div>
      )}
    </div>
  )
}

// After an episode: the show's next one, if the title page now points at another episode.
async function nextAfter(req: PlayRequest, res: Extract<PlayResponse, { ok: true }>): Promise<State | null> {
  let title: TitleDetail
  try {
    title = await phoneApi.title(req.key)
  } catch {
    return null
  }
  if (title.kind !== 'show') return null
  const next = title.main.videoId
  if (next === res.videoId || title.main.from !== 'start') return null
  const ep = episodeOf(title, next)
  return ep ? { phase: 'next', label: `Play next: S${ep.season} E${ep.episode}`, req: { key: req.key, videoId: next, from: 'start' } } : null
}
