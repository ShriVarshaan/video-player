import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { extname } from 'node:path'
import { throwAppError } from '@shared/appError'
import { STREAM_COPY, type PlayRequest, type PlayResponse, type ProgressRequest } from '@shared/stream'
import type { Db } from '../db'
import { parsePosterUrl, type PosterRef } from '../images/posterUrl'
import { getTitle, listSearchDocs, listWall } from '../library/queries'
import type { Pairing, StreamDevice } from './pairing'
import { forPhone } from './phoneApi'
import type { PhoneSubtitles } from './phoneSubtitles'
import { isMediaName, type Sessions } from './sessions'
import type { StaticFiles } from './static'

const COOKIE = 'cw_device'
const TEN_YEARS_S = 10 * 365 * 24 * 3600
const BODY_LIMIT = 64 * 1024
const ART_TYPES: Record<string, string> = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }

export type StreamServer = { listen(port: number): Promise<void>; stop(): Promise<void>; port(): number | null }

const UNPAIRED_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Cinewall</title>
<style>html{background:#0b0b0d;color:#f2f2f4;font:17px/1.45 -apple-system,system-ui,sans-serif}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box}p{max-width:22em;text-align:center}h1{font-size:22px;font-weight:600;text-align:center}</style>
</head><body><main><h1>Cinewall</h1><p>${STREAM_COPY.unpaired}</p></main></body></html>`

function deviceName(ua: string | undefined): string {
  if (!ua) return 'Phone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Android/.test(ua)) return 'Android phone'
  return 'Phone'
}

function cookieToken(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, v] = part.trim().split('=', 2)
    if (k === COOKIE && v) return v
  }
  return null
}

const deviceCookie = (token: string) => `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Max-Age=${TEN_YEARS_S}; Path=/`

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

function unpaired(res: ServerResponse) {
  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(UNPAIRED_PAGE)
}

function notFound(res: ServerResponse) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end('Not found')
}

// JSON only: a plain form on another page can post text/plain without a preflight, and
// SameSite=Lax doesn't stop a page on another port of the same PC.
const isJson = (req: IncomingMessage) => /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new Error('too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')
}

// A file with byte-range support (Safari's player asks for ranges, and needs 206s).
async function sendFile(req: IncomingMessage, res: ServerResponse, path: string, type: string, cache: string) {
  const s = await stat(path).catch(() => null)
  if (!s?.isFile()) return notFound(res)
  const size = s.size
  const headers: Record<string, string | number> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': cache }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '').trim())
  let start = 0
  let end = size - 1
  let status = 200
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1])
      end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    } else {
      start = Math.max(0, size - Number(range[2]))
    }
    if (start >= size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${size}` })
      return res.end()
    }
    status = 206
    headers['content-range'] = `bytes ${start}-${end}/${size}`
  }
  headers['content-length'] = size === 0 ? 0 : end - start + 1
  res.writeHead(status, headers)
  if (req.method === 'HEAD' || size === 0) return res.end()
  const stream = createReadStream(path, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

export function createStreamServer(deps: {
  db: Db
  pairing: Pairing
  sessions: Sessions
  resolveArt(ref: PosterRef): Promise<string | null>
  staticFiles: StaticFiles
  preparePlay(req: PlayRequest): Promise<PlayResponse>
  onProgress(videoId: number, positionS: number, durationS: number | null, ended: boolean): void
  onMediaRequest(): void
  // A phone just paired (Settings lists it at once).
  onPaired?(): void
  // OpenSubtitles from the phone's title page (the PC's login, never sent to the phone).
  phoneSubtitles?: Pick<PhoneSubtitles, 'search' | 'download'>
  // A server error after listening (say EMFILE): reported instead of crashing the app.
  onError?(e: Error): void
  // Tests reach the Node server through this.
  createHttpServer?: (handler: (req: IncomingMessage, res: ServerResponse) => void) => Server
}): StreamServer {
  let server: Server | null = null
  const sockets = new Set<Socket>()

  // A device from the cookie, or from ?d= (a Home Screen icon keeps it in its address,
  // since iOS gives Home Screen apps their own cookie jar). ?d= also sets the cookie.
  function device(req: IncomingMessage, url: URL, res: ServerResponse): StreamDevice | null {
    const fromCookie = cookieToken(req)
    const dev = fromCookie ? deps.pairing.verify(fromCookie) : null
    if (dev) return dev
    const fromUrl = url.searchParams.get('d')
    const viaUrl = fromUrl ? deps.pairing.verify(fromUrl) : null
    if (viaUrl && fromUrl) res.setHeader('set-cookie', deviceCookie(fromUrl))
    return viaUrl
  }

  async function media(req: IncomingMessage, res: ServerResponse, path: string) {
    const parts = path.split('/') // ['', 'media', id, name]
    if (parts.length !== 4) return notFound(res)
    let name: string
    try {
      name = decodeURIComponent(parts[3]!)
    } catch {
      return notFound(res)
    }
    const id = parts[2]!
    if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !isMediaName(name)) return notFound(res)
    const file = await deps.sessions.file(id, name)
    if (!file) return notFound(res)
    deps.onMediaRequest()
    // Playlists change while ffmpeg works; segments never do.
    await sendFile(req, res, file.path, file.contentType, name.endsWith('.m3u8') ? 'no-store' : 'private, max-age=3600')
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://phone.invalid')
    const path = url.pathname
    const get = req.method === 'GET' || req.method === 'HEAD'
    if (path.startsWith('/media/') && get) return media(req, res, path)

    if (path === '/pair' && get) {
      const paired = deps.pairing.pair(url.searchParams.get('code') ?? '', deviceName(req.headers['user-agent']))
      if (!paired) return unpaired(res)
      deps.onPaired?.()
      res.writeHead(302, { location: `/?d=${paired.token}`, 'set-cookie': deviceCookie(paired.token), 'cache-control': 'no-store' })
      return res.end()
    }

    if (!device(req, url, res)) return unpaired(res)

    if (path === '/api/wall' && get) return json(res, 200, forPhone(listWall(deps.db)))
    if (path === '/api/search-docs' && get) return json(res, 200, forPhone(listSearchDocs(deps.db)))
    if (path === '/api/title' && get) {
      const title = getTitle(deps.db, url.searchParams.get('key') ?? '')
      return title ? json(res, 200, forPhone(title)) : json(res, 404, { error: 'Not found' })
    }
    if (req.method === 'POST' && !isJson(req)) return json(res, 415, { ok: false, error: 'Expected JSON' })
    if (path === '/api/play' && req.method === 'POST') {
      const body = (await readJson(req).catch(() => null)) as PlayRequest | null
      if (!body || typeof body.key !== 'string') return json(res, 400, { ok: false, error: 'Bad request' })
      const result = await deps.preparePlay({
        key: body.key,
        videoId: typeof body.videoId === 'number' ? body.videoId : undefined,
        from: body.from === 'start' || body.from === 'resume' ? body.from : undefined
      })
      return json(res, result.ok ? 200 : 404, result)
    }
    if ((path === '/api/subtitles/search' || path === '/api/subtitles/download') && req.method === 'POST' && deps.phoneSubtitles) {
      const body = (await readJson(req).catch(() => null)) as Record<string, unknown> | null
      if (!body || typeof body !== 'object') return json(res, 400, { ok: false, error: 'Bad request' })
      const result =
        path === '/api/subtitles/search'
          ? await deps.phoneSubtitles.search({ key: body.key, videoId: body.videoId, language: body.language })
          : await deps.phoneSubtitles.download({ key: body.key, videoId: body.videoId, fileId: body.fileId })
      return json(res, result.ok ? 200 : 400, result)
    }
    if (path === '/api/progress' && req.method === 'POST') {
      const body = (await readJson(req).catch(() => null)) as ProgressRequest | null
      const session = body && typeof body.sessionId === 'string' ? deps.sessions.keepAlive(body.sessionId) : null
      if (!session || typeof body?.positionS !== 'number' || !Number.isFinite(body.positionS)) return json(res, 404, { error: 'Not found' })
      deps.onProgress(session.videoId, Math.max(0, body.positionS), session.durationS || null, body.ended === true)
      res.writeHead(204, { 'cache-control': 'no-store' })
      return res.end()
    }
    const sessionMatch = /^\/api\/session\/([A-Za-z0-9_-]+)$/.exec(path)
    if (sessionMatch && get) {
      const s = deps.sessions.keepAlive(sessionMatch[1]!)
      return s ? json(res, 200, { failed: s.failed }) : json(res, 404, { failed: 'This playback has ended' })
    }
    if (path.startsWith('/art/') && get) {
      // Only the artwork version counts; the address may also carry the device token.
      const v = url.searchParams.get('v')
      const ref = parsePosterUrl(`poster://${path.slice('/art/'.length)}${v ? `?v=${v}` : ''}`)
      const file = ref ? await deps.resolveArt(ref).catch(() => null) : null
      if (!file) return notFound(res)
      return sendFile(req, res, file, ART_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'private, max-age=86400')
    }
    if (get && (await deps.staticFiles.serve(path, res))) return
    return notFound(res)
  }

  return {
    listen(port) {
      return new Promise((resolve, reject) => {
        const s = (deps.createHttpServer ?? createServer)((req, res) => {
          handle(req, res).catch(() => {
            if (!res.headersSent) json(res, 500, { error: 'Something went wrong' })
            else res.destroy()
          })
        })
        s.on('connection', (socket) => {
          sockets.add(socket)
          socket.on('close', () => sockets.delete(socket))
        })
        s.once('error', (e: NodeJS.ErrnoException) => {
          if (e.code === 'EADDRINUSE') {
            try {
              throwAppError({ code: 'PORT_IN_USE', message: `Port ${port} is in use` })
            } catch (err) {
              reject(err)
            }
          } else reject(e)
        })
        s.listen({ port, host: '0.0.0.0' }, () => {
          server = s
          s.on('error', (e) => deps.onError?.(e))
          resolve()
        })
      })
    },
    async stop() {
      const s = server
      server = null
      // First, and synchronously: kills ffmpeg even when the app quits before this finishes.
      const ended = deps.sessions.endAll()
      if (s) {
        await new Promise<void>((r) => {
          s.close(() => r())
          for (const socket of sockets) socket.destroy()
        })
      }
      await ended
    },
    port: () => (server ? (server.address() as AddressInfo).port : null)
  }
}
