import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createStaticFiles } from '../../src/main/stream/static'

// Every file the built phone page loads must get through the server's allowlist.
const OUT = join('out', 'renderer')
const built = existsSync(join(OUT, 'phone.html'))

describe.skipIf(!built)('the built phone page (run npx electron-vite build first)', () => {
  let server: Server
  let base: string
  beforeAll(async () => {
    const files = createStaticFiles({ dir: OUT, devUrl: null })
    server = createServer((req, res) => {
      void files.serve(new URL(req.url!, 'http://x').pathname, res).then((ok) => {
        if (!ok) res.writeHead(404).end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('serves the page and everything it references', async () => {
    const html = readFileSync(join(OUT, 'phone.html'), 'utf8')
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!.replace(/^\.\//, '/'))
    expect(refs.length).toBeGreaterThan(3)
    for (const path of ['/', ...refs]) {
      const res = await fetch(base + path)
      expect(res.status, path).toBe(200)
    }
    const js = refs.filter((r) => r.endsWith('.js'))
    for (const path of js) {
      // Chunks the entry imports in turn.
      const text = await (await fetch(base + path)).text()
      for (const m of text.matchAll(/"\.\/([\w.-]+\.(?:js|css))"/g)) expect((await fetch(`${base}/assets/${m[1]}`)).status, m[1]).toBe(200)
    }
  })

  it('refuses everything else', async () => {
    for (const path of ['/index.html', '/overlay.html', '/assets/../phone.html', '/../library.db', '/assets/x/y.js']) {
      expect((await fetch(base + path)).status, path).toBe(404)
    }
  })
})
