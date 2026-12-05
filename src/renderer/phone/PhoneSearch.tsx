import { useMemo, useState } from 'react'
import type { SearchDoc } from '@shared/library'
import { buildIndex, search } from '../src/search/rank'
import { parseQuery } from '../src/search/query'
import { emptyRows } from '../src/search/rows'
import { art } from './api'

function Poster({ doc, onOpen }: { doc: SearchDoc; onOpen: (key: string) => void }) {
  return (
    <button type="button" className="phone-poster" onClick={() => onOpen(doc.key)}>
      <img src={art(doc.posterUrl) ?? undefined} alt="" loading="lazy" />
      <span>{doc.title}</span>
    </button>
  )
}

// Search with the PC's ranking and query rules; before typing, Continue watching and
// Recently added.
export function PhoneSearch({ docs, onBack, onOpen }: { docs: SearchDoc[]; onBack: () => void; onOpen: (key: string) => void }) {
  const [text, setText] = useState('')
  const index = useMemo(() => buildIndex(docs), [docs])
  const empty = parseQuery(text).empty
  const results = useMemo(() => (empty ? [] : search(index, text)), [index, text, empty])

  return (
    <section className="phone-page phone-search" data-testid="phone-search">
      <div className="phone-search-bar">
        <input
          type="search"
          placeholder="Titles, people, genres"
          aria-label="Search"
          value={text}
          autoFocus
          autoCapitalize="off"
          autoCorrect="off"
          enterKeyHint="search"
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" onClick={onBack}>
          Cancel
        </button>
      </div>
      {empty ? (
        emptyRows(docs).map((row) => (
          <div key={row.title} className="phone-row">
            <h2>{row.title}</h2>
            <div className="phone-row-scroll">
              {row.docs.map((d) => (
                <Poster key={d.key} doc={d} onOpen={onOpen} />
              ))}
            </div>
          </div>
        ))
      ) : results.length === 0 ? (
        <p className="phone-muted">No titles match “{text.trim()}”.</p>
      ) : (
        <div className="phone-grid">
          {results.map((d) => (
            <Poster key={d.key} doc={d} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  )
}

export function ContinueList({ docs, onBack, onOpen }: { docs: SearchDoc[]; onBack: () => void; onOpen: (key: string) => void }) {
  return (
    <section className="phone-page phone-continue" data-testid="phone-continue">
      <button type="button" className="phone-back" onClick={onBack} aria-label="Back">
        ‹
      </button>
      <h1>Continue watching</h1>
      {docs.length === 0 ? (
        <p className="phone-muted">Nothing part-watched.</p>
      ) : (
        <div className="phone-grid">
          {docs.map((d) => (
            <Poster key={d.key} doc={d} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  )
}
