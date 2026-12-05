import { spawn as spawnChild } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { Encoder } from './encoders'
import { outputHeight } from './encoders'
import {
  codecsString,
  masterPlaylist,
  remuxArgs,
  SEGMENT_S,
  segmentOf,
  subtitlePlaylist,
  TRANSCODE_INIT,
  transcodeArgs,
  transcodePlaylist
} from './hls'
import { parseProbe, type PlayPlan } from './playMode'

export type Spawner = (args: string[]) => {
  onProgress(cb: (speed: number, outTimeS: number) => void): void
  done: Promise<number>
  kill(): void
}

export type SessionInfo = { id: string; videoId: number; mode: PlayPlan['mode']; durationS: number; failed: string | null }

export type StartParams = {
  videoId: number
  input: string
  durationS: number
  plan: PlayPlan
  probeJson: string
  sourceHeight: number | null
  // vtt: the text, or a maker run on first request (embedded tracks are read from the whole file).
  subtitles: { name: string; lang: string | null; default: boolean; vtt: string | (() => Promise<string>) }[]
  startS?: number // where the phone will start, so a transcode begins there
}

export type Sessions = {
  start(p: StartParams): Promise<SessionInfo>
  file(id: string, name: string): Promise<{ path: string; contentType: string } | null>
  get(id: string): SessionInfo | null
  // The phone checked in (progress or status): a paused phone keeps its session.
  keepAlive(id: string): SessionInfo | null
  end(id: string): Promise<void>
  endAll(): Promise<void>
  active(): boolean
  cleanStale(): Promise<void>
}

export const TOO_HEAVY = 'This title is too heavy to convert on your PC'
export const NO_ENCODER = 'No video encoder works on this PC'
export const CONVERT_FAILED = "This title couldn't be converted on your PC"

export const isMediaName = (name: string): boolean => NAME.test(name)
const NAME = /^(init\.mp4|seg\d{1,6}\.m4s|index\.m3u8|master\.m3u8|file|sub\d{1,2}\.(vtt|m3u8))$/
const IDLE_MS = 10 * 60_000
const ACTIVE_MS = 2 * 60_000
const WAIT_MS = 20_000
const POLL_MS = 100
const SLOW_MS = 30_000
const AHEAD = 3 // segments: closer than this to what ffmpeg is making, wait instead of restarting

const exists = (p: string) => stat(p).then(() => true, () => false)

function contentType(name: string, input: string): string {
  if (name.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl'
  if (name.endsWith('.vtt')) return 'text/vtt'
  if (name === 'file') return /^\.(mov|qt)$/i.test(extname(input)) ? 'video/quicktime' : 'video/mp4'
  return 'video/mp4'
}

type Run = { start: number; kill(): void; exited: boolean; slowSince: number | null }
type Session = SessionInfo & {
  dir: string
  input: string
  plan: PlayPlan
  encoder: Encoder | null
  height: number
  lastTouch: number
  idle: ReturnType<typeof setTimeout> | null
  run: Run | null
  ended: boolean
  makers: Map<string, () => Promise<string>> // subtitles not written yet
  vtts: Map<string, Promise<boolean>>
}

// FFmpeg reports progress as key=value lines; a block ends with progress=…
export function realSpawner(ffmpegPath: string): Spawner {
  return (args) => {
    const child = spawnChild(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let cb: (speed: number, outTimeS: number) => void = () => {}
    let speed = 0
    let out = 0
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buf += chunk
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const [k, v] = line.split('=', 2)
        if (k === 'speed') speed = parseFloat(v ?? '') || 0
        else if (k === 'out_time_us') out = (parseInt(v ?? '', 10) || 0) / 1e6
        else if (k === 'progress') cb(speed, out)
      }
    })
    child.stderr.resume()
    const done = new Promise<number>((resolve) => {
      child.on('error', () => resolve(-1))
      child.on('exit', (code) => resolve(code ?? -1))
    })
    return {
      onProgress: (f) => (cb = f),
      done,
      kill: () => {
        if (child.exitCode === null) child.kill()
      }
    }
  }
}

export function createSessions(deps: {
  root: string
  spawn: Spawner
  encoders: { pick(): Promise<Encoder | null> }
  now: () => number
  setTimer: typeof setTimeout
  clearTimer: typeof clearTimeout
}): Sessions {
  const all = new Map<string, Session>()
  const sleep = (ms: number) => new Promise<void>((r) => deps.setTimer(r, ms))

  const info = (s: Session): SessionInfo => ({ id: s.id, videoId: s.videoId, mode: s.mode, durationS: s.durationS, failed: s.failed })

  function touch(s: Session) {
    s.lastTouch = deps.now()
    if (s.idle) deps.clearTimer(s.idle)
    s.idle = deps.setTimer(() => void end(s.id), IDLE_MS)
  }

  function fail(s: Session, message: string) {
    s.failed ??= message
    s.run?.kill()
  }

  function launch(s: Session, startSegment: number) {
    s.run?.kill()
    const args =
      s.mode === 'remux'
        ? remuxArgs({ input: s.input, plan: s.plan, outDir: s.dir })
        : transcodeArgs({ input: s.input, plan: s.plan, outDir: s.dir, encoder: s.encoder!, height: s.height, startSegment })
    const proc = deps.spawn(args)
    const run: Run = { start: startSegment, kill: () => proc.kill(), exited: false, slowSince: null }
    s.run = run
    proc.onProgress((speed) => {
      if (s.run !== run) return
      if (speed >= 1) {
        run.slowSince = null
        return
      }
      run.slowSince ??= deps.now()
      if (deps.now() - run.slowSince >= SLOW_MS) fail(s, TOO_HEAVY)
    })
    void proc.done.then((code) => {
      run.exited = true
      // An exit we didn't ask for, part-way, means ffmpeg couldn't read or convert it.
      if (s.run === run && code !== 0 && !s.ended) s.failed ??= CONVERT_FAILED
    })
  }

  // The first segment at or after the run's start that isn't on disk yet.
  async function frontier(s: Session, run: Run): Promise<number> {
    let n = run.start
    while (await exists(join(s.dir, `seg${n}.m4s`))) n++
    return n
  }

  async function waitFor(s: Session, check: () => Promise<boolean>): Promise<boolean> {
    const until = deps.now() + WAIT_MS
    for (;;) {
      if (s.ended || s.failed) return false
      if (await check()) return true
      if (deps.now() >= until) return false
      await sleep(POLL_MS)
    }
  }

  async function segment(s: Session, n: number): Promise<string | null> {
    const path = join(s.dir, `seg${n}.m4s`)
    if (await exists(path)) return path
    if (s.mode === 'transcode') {
      if (n >= Math.ceil(s.durationS / SEGMENT_S) + 1) return null
      const run = s.run
      const near = run && !run.exited && n >= run.start && n <= (await frontier(s, run)) + AHEAD
      if (!near) launch(s, n)
    }
    return (await waitFor(s, () => exists(path))) ? path : null
  }

  async function init(s: Session): Promise<string | null> {
    const path = join(s.dir, 'init.mp4')
    if (await exists(path)) return path
    if (s.mode === 'remux') return (await waitFor(s, () => listsSegment(s))) ? path : null
    if (!s.run || s.run.exited) launch(s, s.run?.start ?? 0)
    // An init segment is complete once its run has written a media segment.
    const ok = await waitFor(s, async () => (await exists(join(s.dir, TRANSCODE_INIT))) && (await frontier(s, s.run!)) > s.run!.start)
    if (!ok) return null
    if (!(await exists(path))) await copyFile(join(s.dir, TRANSCODE_INIT), path)
    return path
  }

  // A subtitle made on first request, once; a track that can't be read is left out.
  function vtt(s: Session, name: string): Promise<boolean> {
    let made = s.vtts.get(name)
    if (!made) {
      const make = s.makers.get(name)!
      made = make().then(
        (text) => (s.ended ? false : writeFile(join(s.dir, name), text).then(() => true)),
        () => false
      )
      s.vtts.set(name, made)
    }
    return made
  }

  async function listsSegment(s: Session): Promise<boolean> {
    const text = await readFile(join(s.dir, 'index.m3u8'), 'utf8').catch(() => '')
    return text.includes('#EXTINF')
  }

  // One start at a time: a second play (a double tap) waits, then ends the first.
  let starting: Promise<unknown> = Promise.resolve()
  function start(p: StartParams): Promise<SessionInfo> {
    const run = starting.then(() => startNow(p))
    starting = run.catch(() => {})
    return run
  }

  async function startNow(p: StartParams): Promise<SessionInfo> {
    await endAll()
    const id = randomBytes(16).toString('base64url')
    const dir = join(deps.root, id)
    await mkdir(dir, { recursive: true })
    const s: Session = {
      id,
      videoId: p.videoId,
      mode: p.plan.mode,
      durationS: p.durationS,
      failed: null,
      dir,
      input: p.input,
      plan: p.plan,
      encoder: null,
      height: 0,
      lastTouch: deps.now(),
      idle: null,
      run: null,
      ended: false,
      makers: new Map(),
      vtts: new Map()
    }
    all.set(id, s)
    touch(s)
    const hls = s.mode !== 'direct'
    for (const [i, sub] of p.subtitles.entries()) {
      const name = `sub${i}.vtt`
      if (typeof sub.vtt === 'string') await writeFile(join(dir, name), sub.vtt)
      else s.makers.set(name, sub.vtt)
      if (hls) await writeFile(join(dir, `sub${i}.m3u8`), subtitlePlaylist(p.durationS, `sub${i}.vtt`))
    }
    if (!hls) return info(s)
    const bitRate = Number((parseProbe(p.probeJson).format as { bit_rate?: string } | undefined)?.bit_rate) || 8_000_000
    await writeFile(
      join(dir, 'master.m3u8'),
      masterPlaylist({
        video: 'index.m3u8',
        subtitles: p.subtitles.map((sub, i) => ({ name: sub.name, lang: sub.lang, uri: `sub${i}.m3u8`, default: sub.default })),
        bandwidth: s.mode === 'transcode' ? 8_000_000 : bitRate,
        codecs: codecsString(p.plan, p.probeJson)
      })
    )
    if (s.mode === 'remux') {
      launch(s, 0)
      return info(s)
    }
    s.encoder = await deps.encoders.pick()
    if (!s.encoder) {
      s.failed = NO_ENCODER
      return info(s)
    }
    s.height = outputHeight(s.encoder, p.sourceHeight)
    await writeFile(join(dir, 'index.m3u8'), transcodePlaylist(p.durationS, p.startS ?? 0))
    launch(s, Math.max(0, Math.floor((p.startS ?? 0) / SEGMENT_S)))
    return info(s)
  }

  async function file(id: string, name: string): Promise<{ path: string; contentType: string } | null> {
    const s = all.get(id)
    if (!s || !NAME.test(name)) return null
    touch(s)
    const type = contentType(name, s.input)
    if (name === 'file') return s.mode === 'direct' ? { path: s.input, contentType: type } : null
    if (s.mode === 'direct' && !name.startsWith('sub')) return null
    let path: string | null = join(s.dir, name)
    const n = segmentOf(name)
    if (n !== null) path = await segment(s, n)
    else if (name === 'init.mp4') path = await init(s)
    else if (name === 'index.m3u8' && s.mode === 'remux') path = (await waitFor(s, () => listsSegment(s))) ? path : null
    else if (s.makers.has(name)) path = (await vtt(s, name)) ? path : null
    else if (!(await exists(path))) path = null
    return path ? { path, contentType: type } : null
  }

  async function end(id: string): Promise<void> {
    const s = all.get(id)
    if (!s) return
    s.ended = true
    all.delete(id)
    if (s.idle) deps.clearTimer(s.idle)
    s.run?.kill()
    // Windows keeps a file locked for a moment after ffmpeg exits.
    for (let i = 0; i < 5; i++) {
      try {
        await rm(s.dir, { recursive: true, force: true })
        return
      } catch {
        await sleep(200)
      }
    }
  }

  async function endAll(): Promise<void> {
    await Promise.all([...all.keys()].map(end))
  }

  return {
    start,
    file,
    get: (id) => {
      const s = all.get(id)
      return s ? info(s) : null
    },
    keepAlive: (id) => {
      const s = all.get(id)
      if (!s) return null
      touch(s)
      return info(s)
    },
    end,
    endAll,
    active: () => [...all.values()].some((s) => deps.now() - s.lastTouch < ACTIVE_MS),
    async cleanStale() {
      const names = await readdir(deps.root).catch(() => [] as string[])
      await Promise.all(names.filter((n) => !all.has(n)).map((n) => rm(join(deps.root, n), { recursive: true, force: true })))
    }
  }
}
