import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The phone page runs in Safari, where there is no window.api: it may reuse the pure
// renderer modules, never the ones that talk to Electron.
const DIR = join('src', 'renderer', 'phone')
const FORBIDDEN_IMPORTS = [/wall\/Wall['"]/, /wall\/InfoCard['"]/, /search\/useSearchDocs['"]/, /search\/SearchOverlay['"]/, /from '\.\.\/src\/App'/]

describe('the phone page', () => {
  const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f))
  it('has source files', () => expect(files.length).toBeGreaterThan(5))
  for (const f of files) {
    it(`${f} doesn't use window.api or Electron-only modules`, () => {
      const text = readFileSync(join(DIR, f), 'utf8')
      expect(text).not.toMatch(/window\.api/)
      for (const re of FORBIDDEN_IMPORTS) expect(text).not.toMatch(re)
    })
  }
})
