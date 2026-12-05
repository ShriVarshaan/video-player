import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAppError } from '@shared/appError'
import { STREAM_COPY, type PlayResponse } from '@shared/stream'
import { openDb, type Db } from '../../src/main/db'
import { createPairing, type Pairing } from '../../src/main/stream/pairing'
import { createPreparePlay, toPhoneUrl } from '../../src/main/stream/phoneApi'
import { createStreamServer } from '../../src/main/stream/server'
import type { Sessions } from '../../src/main/stream/sessions'
import { createStaticFiles } from '../../src/main/stream/static'

const dir = mkdtempSync(join(tmpdir(), 'srv-'))
const film = join(dir, 'Amélie (2001).mp4')
writeFileSync(film, randomBytes(1000))
const art = join(dir, 'poster.webp')
writeFileSync(art, 'webp')
const www = mkdtempSync(join(tmpdir(), 'www-'))
writeFileSync(join(www, 'phone.html'), '<html>phone</html>')

const probe = JSON.stringify({
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '100' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', height: 720 },
    { index: 1, codec_type: 'audio', codec_name: 'aac', tags: { language: 'eng' } }
  ]
})

function video(db: Db, id: number, cols: Record<string, string | number | null>) {
  const base: Record<string, string | number | null> = { id, folder_id: 1, path: film, size_bytes: 100, mtime_ms: 0, wall_key: id, parsed_title: 'Film', added_at: 0, probe_json: probe, duration_s: 100, match_status: 'unmatched', ...cols }
  const keys = Object.keys(base)
  db.prepare(`INSERT INTO videos (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(base))
}

let db: Db
let pairing: Pairing
let sessions: Sessions & { started: unknown[] }
let server: ReturnType<typeof createStreamServer>
let base: string
const onProgress = vi.fn()
const onMediaRequest = vi.fn()
const onPaired = vi.fn()
const phoneSubtitles = {
  search: vi.fn(async (req: { key: unknown; videoId: unknown; language?: unknown }) =>
    req.videoId === 1 ? { ok: true as const, results: [], remaining: 5, language: 'fre' } : { ok: false as const, error: 'That title is no longer in the library.' }
  ),
  download: vi.fn(async (_req: { key: unknown; videoId: unknown; fileId: unknown }) => ({ ok: true as const, remaining: 4 }))
}

function fakeSessions(): Sessions & { started: unknown[] } {
  const started: unknown[] = []
  return {
    started,
    start: vi.fn(async (p) => {
      started.push(p)
      return { id: 'sessAAAAAAAAAAAAAAAAAA', videoId: p.videoId, mode: p.plan.mode, durationS: p.durationS, failed: null }
    }),
    file: vi.fn(async (id: string, name: string) => (id === 'sessAAAAAAAAAAAAAAAAAA' && name === 'file' ? { path: film, contentType: 'video/mp4' } : null)),
    get: (id: string) => (id === 'sessAAAAAAAAAAAAAAAAAA' ? { id, videoId: 1, mode: 'direct', durationS: 100, failed: null } : null),
    keepAlive: vi.fn((id: string) => (id === 'sessAAAAAAAAAAAAAAAAAA' ? { id, videoId: 1, mode: 'direct' as const, durationS: 100, failed: null } : null)),
    end: vi.fn(async () => {}),
    endAll: vi.fn(async () => {}),
    active: () => false,
    cleanStale: async () => {}
  }
}

beforeEach(async () => {
  db = openDb(':memory:')
  db.exec(`INSERT INTO library_folders (id, path, added_at) VALUES (1, 'D:/L', 0)`)
  video(db, 1, { parsed_title: 'Amelie' })
  video(db, 2, { parsed_title: 'Amelie', missing_since: 5, wall_key: 1, path: 'D:/L/Amelie.old.mp4' })
  video(db, 3, { parsed_title: 'Unplugged', path: 'Z:/nowhere/Unplugged.mp4' })
  db.exec(`INSERT INTO playback_state (video_id, position_s, duration_s, completed, last_played_at) VALUES (1, 30, 100, 0, 1)`)
  pairing = createPairing(db, { now: Date.now, random: randomBytes })
  sessions = fakeSessions()
  const preparePlay = createPreparePlay({
    db,
    ffmpegPath: 'ffmpeg',
    cacheDir: dir,
    sessions,
    subtitleSettings: () => ({ language: 'eng', preferSdh: false }),
    findSubtitles: async () => []
  })
  server = createStreamServer({
    db,
    pairing,
    sessions,
    resolveArt: async (ref) => (ref.type === 'poster' && ref.id === 1 ? art : null),
    staticFiles: createStaticFiles({ dir: www, devUrl: null }),
    preparePlay,
    onProgress,
    onMediaRequest,
    onPaired,
    phoneSubtitles
  })
  await server.listen(0)
  base = `http://127.0.0.1:${server.port()}`
  onProgress.mockClear()
  onMediaRequest.mockClear()
})
afterEach(async () => {
  await server.stop()
})

async function paired(): Promise<string> {
  const { code } = pairing.newCode()
  const res = await fetch(`${base}/pair?code=${code}`, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' } })
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toMatch(/^\/\?d=[A-Za-z0-9_-]{43}$/)
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toMatch(/^cw_device=[A-Za-z0-9_-]{43}; /)
  expect(cookie).toContain('HttpOnly')
  expect(onPaired).toHaveBeenCalled()
  return cookie.split(';')[0]!
}

describe('the streaming server', () => {
  it('refuses unpaired requests with the pairing page', async () => {
    for (const path of ['/api/wall', '/', '/art/poster/video/1', '/api/title?key=movie:1']) {
      const res = await fetch(base + path)
      expect(res.status).toBe(401)
      expect(await res.text()).toContain('Pair this phone from Cinewall')
    }
    expect((await fetch(`${base}/pair?code=nope`)).status).toBe(401)
    expect(STREAM_COPY.unpaired).toContain('Pair this phone')
  })

  it('pairs with a code, then serves the wall with phone artwork URLs and no paths', async () => {
    const cookie = await paired()
    const wall = await fetch(`${base}/api/wall`, { headers: { cookie } })
    expect(wall.status).toBe(200)
    expect(wall.headers.get('cache-control')).toBe('no-store')
    const items = (await wall.json()) as { posterUrl: string }[]
    expect(items.length).toBeGreaterThan(0)
    for (const i of items) expect(i.posterUrl.startsWith('/art/')).toBe(true)
    const title = await (await fetch(`${base}/api/title?key=movie:1`, { headers: { cookie } })).text()
    const docs = await (await fetch(`${base}/api/search-docs`, { headers: { cookie } })).text()
    for (const text of [JSON.stringify(items), title, docs]) {
      expect(text).not.toContain('C:')
      expect(text).not.toContain('\\\\')
      expect(text).not.toContain('poster://')
    }
    expect((await fetch(`${base}/api/title?key=movie:999`, { headers: { cookie } })).status).toBe(404)
    const page = await fetch(`${base}/`, { headers: { cookie } })
    expect(await page.text()).toContain('phone')
  })

  it('accepts the token in the address (a Home Screen icon) and sets the cookie again', async () => {
    const cookie = await paired()
    const token = cookie.split('=')[1]
    const res = await fetch(`${base}/?d=${token}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toContain(`cw_device=${token}`)
  })

  it('serves artwork to a paired phone', async () => {
    const cookie = await paired()
    const token = cookie.split('=')[1]
    // A Home Screen app sends its token in the address, next to the artwork version.
    expect((await fetch(`${base}/art/poster/video/1?v=abc&d=${token}`)).status).toBe(200)
    const res = await fetch(`${base}/art/poster/video/1?v=abc`, { headers: { cookie } })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('webp')
    expect((await fetch(`${base}/art/poster/video/2`, { headers: { cookie } })).status).toBe(404)
    expect((await fetch(`${base}/art/../../library.db`, { headers: { cookie } })).status).toBe(404)
  })

  it('cuts off a forgotten phone at once', async () => {
    const cookie = await paired()
    pairing.forget(pairing.list()[0]!.id)
    expect((await fetch(`${base}/api/wall`, { headers: { cookie } })).status).toBe(401)
  })

  it("says a file isn't available when it's missing or its drive is unplugged", async () => {
    const cookie = await paired()
    for (const body of [{ key: 'movie:1', videoId: 2 }, { key: 'movie:3' }]) {
      const res = await fetch(`${base}/api/play`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ ok: false, error: "This file isn't available on your PC right now" })
    }
    expect(sessions.started).toHaveLength(0)
  })

  it('starts playback at the saved position', async () => {
    const cookie = await paired()
    const res = await fetch(`${base}/api/play`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'movie:1' }) })
    expect(res.status).toBe(200)
    const play = (await res.json()) as PlayResponse
    expect(play).toMatchObject({ ok: true, sessionId: 'sessAAAAAAAAAAAAAAAAAA', mode: 'direct', src: '/media/sessAAAAAAAAAAAAAAAAAA/file', startS: 30, durationS: 100 })
    expect(sessions.started[0]).toMatchObject({ videoId: 1, input: film, startS: 30 })
    const restart = (await (await fetch(`${base}/api/play`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'movie:1', from: 'start' }) })).json()) as PlayResponse
    expect(restart).toMatchObject({ ok: true, startS: 0 })
  })

  it('saves progress against the session’s video', async () => {
    const cookie = await paired()
    const res = await fetch(`${base}/api/progress`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'sessAAAAAAAAAAAAAAAAAA', positionS: 7 }) })
    expect(res.status).toBe(204)
    expect(onProgress).toHaveBeenCalledWith(1, 7, 100, false)
    expect((await fetch(`${base}/api/progress`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'nope', positionS: 7 }) })).status).toBe(404)
    expect((await fetch(`${base}/api/progress`, { method: 'POST', body: JSON.stringify({ sessionId: 'sessAAAAAAAAAAAAAAAAAA', positionS: 7 }) })).status).toBe(401)
    // A form on another page (text/plain, no preflight) can't play or save for the phone.
    onProgress.mockClear()
    const form = await fetch(`${base}/api/progress`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: JSON.stringify({ sessionId: 'sessAAAAAAAAAAAAAAAAAA', positionS: 1 }) })
    expect(form.status).toBe(415)
    expect(onProgress).not.toHaveBeenCalled()
    expect((await fetch(`${base}/api/play`, { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: JSON.stringify({ key: 'movie:1' }) })).status).toBe(415)
    // A paused phone still saves and checks in, which keeps its session from expiring.
    expect(sessions.keepAlive).toHaveBeenCalledWith('sessAAAAAAAAAAAAAAAAAA')
    const status = await fetch(`${base}/api/session/sessAAAAAAAAAAAAAAAAAA`, { headers: { cookie } })
    expect(await status.json()).toEqual({ failed: null })
  })

  it('searches and downloads subtitles for a paired phone only', async () => {
    const cookie = await paired()
    const post = (path: string, body: unknown, headers: Record<string, string> = { cookie, 'content-type': 'application/json' }) =>
      fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    const found = await post('/api/subtitles/search', { key: 'movie:1', videoId: 1, language: 'fr' })
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({ ok: true, results: [], remaining: 5, language: 'fre' })
    expect(phoneSubtitles.search).toHaveBeenCalledWith({ key: 'movie:1', videoId: 1, language: 'fr' })
    const refused = await post('/api/subtitles/search', { key: 'movie:1', videoId: 2 })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ ok: false, error: 'That title is no longer in the library.' })
    expect(await (await post('/api/subtitles/download', { key: 'movie:1', videoId: 1, fileId: 7 })).json()).toEqual({ ok: true, remaining: 4 })
    expect(phoneSubtitles.download).toHaveBeenCalledWith({ key: 'movie:1', videoId: 1, fileId: 7 })
    phoneSubtitles.download.mockClear()
    expect((await post('/api/subtitles/download', { key: 'movie:1', videoId: 1, fileId: 7 }, { 'content-type': 'application/json' })).status).toBe(401)
    expect((await post('/api/subtitles/download', { key: 'movie:1', videoId: 1, fileId: 7 }, { cookie, 'content-type': 'text/plain' })).status).toBe(415)
    expect(phoneSubtitles.download).not.toHaveBeenCalled()
  })

  it('serves media by session with byte ranges, and refuses crafted names', async () => {
    const res = await fetch(`${base}/media/sessAAAAAAAAAAAAAAAAAA/file`, { headers: { range: 'bytes=0-99' } })
    expect(res.status).toBe(206)
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-range')).toBe('bytes 0-99/1000')
    expect((await res.arrayBuffer()).byteLength).toBe(100)
    expect(onMediaRequest).toHaveBeenCalled()
    const whole = await fetch(`${base}/media/sessAAAAAAAAAAAAAAAAAA/file`)
    expect(whole.status).toBe(200)
    expect((await whole.arrayBuffer()).byteLength).toBe(1000)
    const tail = await fetch(`${base}/media/sessAAAAAAAAAAAAAAAAAA/file`, { headers: { range: 'bytes=900-' } })
    expect(tail.headers.get('content-range')).toBe('bytes 900-999/1000')
    expect((await fetch(`${base}/media/sessAAAAAAAAAAAAAAAAAA/file`, { headers: { range: 'bytes=5000-' } })).status).toBe(416)
    expect((await fetch(`${base}/media/sessAAAAAAAAAAAAAAAAAA/..%2F..%2Flibrary.db`)).status).toBe(404)
    expect((await fetch(`${base}/media/nope/file`)).status).toBe(404)
    // Only a real session keeps the PC awake.
    onMediaRequest.mockClear()
    expect((await fetch(`${base}/media/sessBBBBBBBBBBBBBBBBBB/file`)).status).toBe(404)
    expect(onMediaRequest).not.toHaveBeenCalled()
    expect(sessions.file).not.toHaveBeenCalledWith('sessAAAAAAAAAAAAAAAAAA', '../../library.db')
  })

  it('reports a port that is already in use', async () => {
    const other = createServer()
    await new Promise<void>((r) => other.listen(0, '0.0.0.0', r))
    const port = (other.address() as { port: number }).port
    const second = createStreamServer({
      db,
      pairing,
      sessions: fakeSessions(),
      resolveArt: async () => null,
      staticFiles: createStaticFiles({ dir: www, devUrl: null }),
      preparePlay: async () => ({ ok: false, error: 'x' }),
      onProgress,
      onMediaRequest
    })
    const e = await second.listen(port).catch((err: unknown) => err)
    expect(parseAppError(e)?.code).toBe('PORT_IN_USE')
    expect(second.port()).toBeNull()
    await new Promise((r) => other.close(r))
  })

  it('survives a server error after it is listening, and reports it', async () => {
    let made: Server | null = null
    const onError = vi.fn()
    const third = createStreamServer({
      db,
      pairing,
      sessions: fakeSessions(),
      resolveArt: async () => null,
      staticFiles: createStaticFiles({ dir: www, devUrl: null }),
      preparePlay: async () => ({ ok: false, error: 'x' }),
      onProgress,
      onMediaRequest,
      onError,
      createHttpServer: (handler) => (made = createServer(handler))
    })
    await third.listen(0)
    const e = Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' })
    // With no listener this would be an uncaught exception that takes the app down.
    expect(() => made!.emit('error', e)).not.toThrow()
    expect(onError).toHaveBeenCalledWith(e)
    await third.stop()
  })

  it('ends every session when it stops, before waiting for connections to close', async () => {
    const stopping = server.stop()
    // ffmpeg must die even if the app quits before close() finishes.
    expect(sessions.endAll).toHaveBeenCalled()
    await stopping
    expect(sessions.endAll).toHaveBeenCalled()
    expect(server.port()).toBeNull()
  })
})

describe('toPhoneUrl', () => {
  it('turns poster:// URLs into /art/ paths', () => {
    expect(toPhoneUrl('poster://poster/video/12?v=ab')).toBe('/art/poster/video/12?v=ab')
    expect(toPhoneUrl('poster://still/show/3')).toBe('/art/still/show/3')
  })
})
