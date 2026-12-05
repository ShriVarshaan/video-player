import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'

export type StaticFiles = { serve(path: string, res: ServerResponse): Promise<boolean> }

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
}

// The phone page's files: the built renderer output, or in development the Vite
// dev server (which needs its own module paths, so everything is passed through).
export function createStaticFiles(p: { dir: string | null; devUrl: string | null }): StaticFiles {
  return {
    async serve(path, res) {
      if (p.devUrl) return proxy(p.devUrl, path === '/' ? '/phone.html' : path, res)
      if (!p.dir) return false
      const rel = path === '/' ? 'phone.html' : /^\/(assets\/[\w.-]+|phone-icon\.png|manifest\.webmanifest)$/.exec(path)?.[1]
      if (!rel) return false
      const file = normalize(join(p.dir, rel))
      if (!file.startsWith(normalize(p.dir) + sep)) return false
      const s = await stat(file).catch(() => null)
      if (!s?.isFile()) return false
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-length': s.size,
        // Built assets carry a hash in their name; the page itself must stay fresh.
        'cache-control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
      })
      createReadStream(file).pipe(res)
      return true
    }
  }
}

async function proxy(devUrl: string, path: string, res: ServerResponse): Promise<boolean> {
  const upstream = await fetch(new URL(path, devUrl)).catch(() => null)
  if (!upstream || upstream.status === 404) return false
  const body = Buffer.from(await upstream.arrayBuffer())
  res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' })
  res.end(body)
  return true
}
