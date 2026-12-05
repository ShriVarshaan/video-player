import { useEffect, useState } from 'react'
import { LANGUAGES, languageName } from '@shared/lang'
import type { SubtitleResult } from '@shared/subtitleSearch'
import { phoneApi, Unpaired } from './api'

type State =
  | { phase: 'searching' }
  | { phase: 'results'; results: SubtitleResult[]; remaining: number | null }
  | { phase: 'error'; message: string }

const badges = (r: SubtitleResult) => [r.hashMatch && 'Matches this file', r.sdh && 'SDH', r.forced && 'Forced'].filter(Boolean).join(' · ')

// "Subtitles…" on the title page: OpenSubtitles, searched by Cinewall on the PC with
// the login saved there. A download is saved next to the video on the PC and becomes
// the title's subtitle, so the next play (phone or PC) shows it.
export function SubtitleSheet({
  titleKey,
  videoId,
  heading,
  onClose,
  onUnpaired
}: {
  titleKey: string
  videoId: number
  heading: string
  onClose: () => void
  onUnpaired: () => void
}) {
  // null until the first search answers with the language from the PC's Settings.
  const [language, setLanguage] = useState<string | null>(null)
  const [asked, setAsked] = useState<string | undefined>(undefined)
  const [state, setState] = useState<State>({ phase: 'searching' })
  const [saving, setSaving] = useState<number | null>(null)
  const [saved, setSaved] = useState<number | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    setState({ phase: 'searching' })
    setSaved(null)
    setNote(null)
    phoneApi.subtitleSearch({ key: titleKey, videoId, language: asked }).then(
      (res) => {
        if (!live) return
        if (!res.ok) return setState({ phase: 'error', message: res.error })
        setLanguage(res.language)
        setState({ phase: 'results', results: res.results, remaining: res.remaining })
      },
      (e: unknown) => (e instanceof Unpaired ? onUnpaired() : live && setState({ phase: 'error', message: "Couldn't reach Cinewall on your PC." }))
    )
    return () => {
      live = false
    }
  }, [titleKey, videoId, asked, onUnpaired])

  async function download(r: SubtitleResult) {
    if (saving !== null) return
    setSaving(r.fileId)
    setNote(null)
    try {
      const res = await phoneApi.subtitleDownload({ key: titleKey, videoId, fileId: r.fileId })
      if (!res.ok) return setNote(res.error)
      setSaved(r.fileId)
      if (state.phase === 'results') setState({ ...state, remaining: res.remaining })
    } catch (e) {
      if (e instanceof Unpaired) return onUnpaired()
      setNote("Couldn't reach Cinewall on your PC.")
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <div className="phone-scrim" onClick={onClose} />
      <section className="phone-sheet" role="dialog" aria-modal="true" aria-label={`Subtitles for ${heading}`} data-testid="subtitle-sheet">
        <header className="phone-sheet-head">
          <div>
            <h2>Subtitles</h2>
            <p className="phone-muted">{heading}</p>
          </div>
          <button type="button" onClick={onClose}>
            Done
          </button>
        </header>
        <label className="phone-sheet-lang">
          <span>Language</span>
          <select
            value={language ?? ''}
            disabled={state.phase === 'searching'}
            onChange={(e) => {
              setLanguage(e.target.value)
              setAsked(e.target.value)
            }}
          >
            {language === null && <option value="">…</option>}
            {LANGUAGES.map((l) => (
              <option key={l.code2} value={l.code2}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        {saved !== null && (
          <p className="phone-sheet-saved" role="status">
            ✓ Saved on your PC. It shows the next time you play.
          </p>
        )}
        {note && (
          <p className="phone-sheet-note" role="alert">
            {note}
          </p>
        )}
        {state.phase === 'searching' && <p className="phone-muted">Searching OpenSubtitles…</p>}
        {state.phase === 'error' && (
          <p className="phone-sheet-note" role="alert">
            {state.message}
          </p>
        )}
        {state.phase === 'results' &&
          (state.results.length === 0 ? (
            <p className="phone-muted">No {language ? languageName(language) : ''} subtitles found.</p>
          ) : (
            <ul className="phone-sheet-results">
              {state.results.map((r) => (
                <li key={r.fileId}>
                  <button type="button" disabled={saving !== null} onClick={() => void download(r)}>
                    <span className="phone-sheet-release">{r.release}</span>
                    <span className="phone-sheet-meta">
                      {[badges(r), `${r.downloads.toLocaleString()} downloads`].filter(Boolean).join(' · ')}
                    </span>
                    <span className="phone-sheet-action" aria-hidden="true">
                      {saved === r.fileId ? '✓' : saving === r.fileId ? '…' : '↓'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ))}
        {state.phase === 'results' && state.remaining !== null && <p className="phone-sheet-foot phone-muted">{state.remaining} downloads left today</p>}
      </section>
    </>
  )
}
