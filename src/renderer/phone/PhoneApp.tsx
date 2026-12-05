import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SearchDoc, WallItem } from '@shared/library'
import type { PlayRequest } from '@shared/stream'
import { art, phoneApi, Unpaired } from './api'
import { PhoneTitle } from './PhoneTitle'
import { ContinueList, PhoneSearch } from './PhoneSearch'
import { PhoneWall } from './PhoneWall'
import { Player, type PlayerHandle } from './Player'
import { continueWatching, resumeItem } from './resume'
import { ResumeButton } from './ResumeButton'

type View = { page: 'title'; key: string } | { page: 'search' } | { page: 'continue' }

// Pages are kept in memory, never in the address: the address carries the device
// token and is what Add to Home Screen saves.
export function PhoneApp() {
  const [items, setItems] = useState<WallItem[] | null>(null)
  const [docs, setDocs] = useState<SearchDoc[]>([])
  const [stack, setStack] = useState<View[]>([])
  const [menu, setMenu] = useState(false)
  const [version, setVersion] = useState(0)
  const [offline, setOffline] = useState(false)
  const player = useRef<PlayerHandle>(null)

  const unpaired = useCallback(() => location.reload(), [])

  const load = useCallback(() => {
    Promise.all([phoneApi.wall(), phoneApi.searchDocs()]).then(
      ([w, d]) => {
        setOffline(false)
        // Posters carry the device token too (a Home Screen app may have no cookie).
        setItems(w.map((i) => ({ ...i, posterUrl: art(i.posterUrl)!, backdropUrl: art(i.backdropUrl) })))
        setDocs(d)
      },
      (e: unknown) => (e instanceof Unpaired ? unpaired() : setOffline(true))
    )
  }, [unpaired])

  useEffect(() => {
    load()
    // Back from the lock screen or another app: the PC may have played something meanwhile.
    const onShow = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [load])

  const view = stack.at(-1) ?? null
  const push = (v: View) => {
    setMenu(false)
    setStack((s) => [...s, v])
  }
  const back = () => setStack((s) => s.slice(0, -1))
  const home = () => {
    setMenu(false)
    setStack([])
  }
  const openTitle = (key: string) => push({ page: 'title', key })
  const play = (req: PlayRequest) => player.current?.start(req)

  const resume = useMemo(() => resumeItem(docs), [docs])

  return (
    <div className="phone-app">
      <div className="phone-home" hidden={view !== null}>
        <PhoneWall items={items} active={view === null && !menu} onOpen={openTitle} />
        <button type="button" className="phone-corner phone-menu-button" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          ☰
        </button>
        <button type="button" className="phone-corner phone-search-button" aria-label="Search" onClick={() => push({ page: 'search' })}>
          ⌕
        </button>
        <ResumeButton doc={resume} version={version} onPlay={(key) => play({ key })} onHold={() => push({ page: 'continue' })} />
        {offline && <p className="phone-offline">Can't reach Cinewall on your PC. Is it on, and on the same Wi-Fi?</p>}
      </div>
      {menu && (
        <>
          <div className="phone-scrim" onClick={() => setMenu(false)} />
          <nav className="phone-menu" aria-label="Menu">
            <button type="button" onClick={home}>
              Home
            </button>
            <button type="button" onClick={() => push({ page: 'continue' })}>
              Continue watching
            </button>
            <button type="button" onClick={() => push({ page: 'search' })}>
              Search
            </button>
          </nav>
        </>
      )}
      {view?.page === 'title' && <PhoneTitle titleKey={view.key} version={version} onBack={back} onPlay={play} onUnpaired={unpaired} />}
      {view?.page === 'search' && <PhoneSearch docs={docs} onBack={back} onOpen={openTitle} />}
      {view?.page === 'continue' && <ContinueList docs={continueWatching(docs)} onBack={back} onOpen={openTitle} />}
      <Player
        ref={player}
        onUnpaired={unpaired}
        onClosed={() => {
          setVersion((v) => v + 1)
          load()
        }}
      />
    </div>
  )
}
