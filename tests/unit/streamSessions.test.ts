import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessions, realSpawner, type Spawner } from '../../src/main/stream/sessions'
import type { PlayPlan } from '../../src/main/stream/playMode'
import { planPlayback } from '../../src/main/stream/playMode'

const plan = (p: Partial<PlayPlan>): PlayPlan => ({ mode: 'transcode', video: 'h264', videoCodec: 'mpeg4', audioIndex: 0, audio: 'aac', hevc: false, ...p })

type FakeProc = { args: string[]; killed: boolean; progress: (speed: number, out: number) => void; finish: (code: number) => void }
function fakeSpawner() {
  const procs: FakeProc[] = []
  const spawn: Spawner = (args) => {
    let cb: (s: number, o: number) => void = () => {}
    let finish!: (code: number) => void
    const done = new Promise<number>((r) => (finish = r))
    const p: FakeProc = { args, killed: false, progress: (s, o) => cb(s, o), finish }
    procs.push(p)
    return {
      onProgress: (f) => (cb = f),
      done,
      kill: () => {
        p.killed = true
        finish(1)
      }
    }
  }
  return { spawn, procs }
}

// Lets real file-system work finish while timers are faked.
const realTimeout = globalThis.setTimeout
const settle = async () => {
  await new Promise((r) => realTimeout(r, 30))
}
const tick = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

const base = { videoId: 1, input: 'C:/m/a.avi', durationS: 600, probeJson: '{}', sourceHeight: 360, subtitles: [] }

describe('sessions (fake ffmpeg)', () => {
  let root: string
  let fake: ReturnType<typeof fakeSpawner>
  let sessions: ReturnType<typeof createSessions>
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    root = mkdtempSync(join(tmpdir(), 'sess-'))
    fake = fakeSpawner()
    sessions = createSessions({ root, spawn: fake.spawn, encoders: { pick: async () => 'libopenh264' }, now: () => Date.now(), setTimer: setTimeout, clearTimer: clearTimeout })
  })
  afterEach(() => vi.useRealTimers())

  it('ends the old session when a new one starts', async () => {
    const a = await sessions.start({ ...base, plan: plan({}) })
    await sessions.start({ ...base, plan: plan({}) })
    expect(fake.procs[0]!.killed).toBe(true)
    expect(existsSync(join(root, a.id))).toBe(false)
    expect(sessions.get(a.id)).toBeNull()
  })

  it('keeps only the last of two plays started at the same moment (a double tap)', async () => {
    const [a, b] = await Promise.all([sessions.start({ ...base, plan: plan({}) }), sessions.start({ ...base, plan: plan({}) })])
    expect(sessions.get(a.id)).toBeNull()
    expect(sessions.get(b.id)).not.toBeNull()
    expect(fake.procs.filter((p) => !p.killed)).toHaveLength(1)
    expect(existsSync(join(root, a.id))).toBe(false)
  })

  it('writes subtitles and a master playlist', async () => {
    const s = await sessions.start({ ...base, plan: plan({}), subtitles: [{ name: 'English', lang: 'en', default: true, vtt: 'WEBVTT\n' }] })
    expect(readdirSync(join(root, s.id)).sort()).toEqual(expect.arrayContaining(['master.m3u8', 'sub0.m3u8', 'sub0.vtt', 'index.m3u8']))
    expect(readFileSync(join(root, s.id, 'master.m3u8'), 'utf8')).toContain('SUBTITLES="subs"')
    expect((await sessions.file(s.id, 'sub0.vtt'))?.contentType).toBe('text/vtt')
  })

  it('makes a slow subtitle only when it is asked for, once', async () => {
    const make = vi.fn(async () => 'WEBVTT\n\nlazy')
    const s = await sessions.start({ ...base, plan: plan({ mode: 'direct', video: 'copy' }), subtitles: [{ name: 'English', lang: 'en', default: false, vtt: make }] })
    expect(make).not.toHaveBeenCalled()
    const [a, b] = await Promise.all([sessions.file(s.id, 'sub0.vtt'), sessions.file(s.id, 'sub0.vtt')])
    expect(readFileSync(a!.path, 'utf8')).toContain('lazy')
    expect(b).toEqual(a)
    expect(make).toHaveBeenCalledTimes(1)
    const broken = await sessions.start({ ...base, plan: plan({ mode: 'direct', video: 'copy' }), subtitles: [{ name: 'x', lang: null, default: false, vtt: async () => Promise.reject(new Error('no')) }] })
    expect(await sessions.file(broken.id, 'sub0.vtt')).toBeNull()
  })

  it('restarts ffmpeg when the phone seeks far ahead', async () => {
    const s = await sessions.start({ ...base, plan: plan({}) })
    expect(fake.procs).toHaveLength(1)
    const wait = sessions.file(s.id, 'seg40.m4s')
    await tick(10)
    expect(fake.procs[0]!.killed).toBe(true)
    expect(fake.procs).toHaveLength(2)
    const args = fake.procs[1]!.args
    expect(args[args.indexOf('-start_number') + 1]).toBe('40')
    writeFileSync(join(root, s.id, 'seg40.m4s'), 'x')
    await tick(500)
    expect((await wait)?.contentType).toBe('video/mp4')
  })

  it('waits for a segment that is nearly made instead of restarting', async () => {
    const s = await sessions.start({ ...base, plan: plan({}) })
    const wait = sessions.file(s.id, 'seg2.m4s')
    await tick(300)
    writeFileSync(join(root, s.id, 'seg2.m4s'), 'x')
    await tick(500)
    expect(await wait).not.toBeNull()
    expect(fake.procs).toHaveLength(1)
  })

  it('fails a transcode that stays slower than real time for 30 s', async () => {
    const s = await sessions.start({ ...base, plan: plan({}) })
    for (let i = 0; i <= 31; i++) {
      fake.procs[0]!.progress(0.6, i)
      await tick(1000)
    }
    expect(sessions.get(s.id)?.failed).toBe('This title is too heavy to convert on your PC')
    expect(fake.procs[0]!.killed).toBe(true)
  })

  it('fails when no encoder works', async () => {
    const none = createSessions({ root, spawn: fake.spawn, encoders: { pick: async () => null }, now: () => Date.now(), setTimer: setTimeout, clearTimer: clearTimeout })
    const s = await none.start({ ...base, plan: plan({}) })
    expect(s.failed).toBe('No video encoder works on this PC')
    expect(fake.procs).toHaveLength(0)
  })

  it('ends a session after 10 minutes without requests', async () => {
    const s = await sessions.start({ ...base, plan: plan({}) })
    expect(sessions.active()).toBe(true)
    await tick(10 * 60_000 + 1000)
    expect(sessions.get(s.id)).toBeNull()
    expect(existsSync(join(root, s.id))).toBe(false)
    expect(sessions.active()).toBe(false)
  })

  it('stays alive while the phone is paused but still checking in', async () => {
    const s = await sessions.start({ ...base, plan: plan({}) })
    for (let i = 0; i < 4; i++) {
      await tick(5 * 60_000)
      expect(sessions.keepAlive(s.id)).not.toBeNull()
    }
    expect(sessions.get(s.id)).not.toBeNull()
    expect(sessions.keepAlive('nope')).toBeNull()
  })

  it('refuses crafted names and unknown sessions', async () => {
    const s = await sessions.start({ ...base, plan: plan({ mode: 'direct', video: 'copy' }) })
    expect(await sessions.file(s.id, '../library.db')).toBeNull()
    expect(await sessions.file(s.id, 'seg1.m4s/../../x')).toBeNull()
    expect(await sessions.file('nope', 'index.m3u8')).toBeNull()
    expect(await sessions.file(s.id, 'file')).toEqual({ path: 'C:/m/a.avi', contentType: 'video/mp4' })
    expect(fake.procs).toHaveLength(0)
  })

  it('removes leftover folders at startup', async () => {
    mkdirSync(join(root, 'old'))
    writeFileSync(join(root, 'old', 'seg1.m4s'), 'x')
    await sessions.cleanStale()
    expect(readdirSync(root)).toEqual([])
  })
})

const FFMPEG = join('vendor', 'ffmpeg', 'ffmpeg.exe')
const FFPROBE = join('vendor', 'ffmpeg', 'ffprobe.exe')
const MEDIA = join('tests', 'fixtures', 'media')
const ready = existsSync(FFMPEG) && existsSync(join(MEDIA, 'h264-ac3.mkv')) && existsSync(join(MEDIA, 'h264_like.mp4'))
const probe = (file: string) => execFileSync(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8' })
const codecs = (file: string) =>
  execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' }).split(/[\s,]+/).filter(Boolean)

describe.skipIf(!ready)('sessions (vendor ffmpeg)', () => {
  const mk = () =>
    createSessions({
      root: mkdtempSync(join(tmpdir(), 'sess-real-')),
      spawn: realSpawner(FFMPEG),
      encoders: { pick: async () => 'libopenh264' },
      now: Date.now,
      setTimer: setTimeout,
      clearTimer: clearTimeout
    })

  it('remuxes an H.264 + AC-3 mkv into HLS', async () => {
    const sessions = mk()
    const input = join(MEDIA, 'h264-ac3.mkv')
    const json = probe(input)
    const s = await sessions.start({ ...base, input, durationS: 20, probeJson: json, plan: planPlayback(json, 0) })
    expect(s.mode).toBe('remux')
    const index = await sessions.file(s.id, 'index.m3u8')
    expect(index).not.toBeNull()
    expect(await sessions.file(s.id, 'init.mp4')).not.toBeNull()
    expect(codecs(index!.path)).toEqual(expect.arrayContaining(['h264', 'ac3']))
    await sessions.endAll()
  }, 30_000)

  it('starts a transcode at the resume point, with segment times that line up', async () => {
    const sessions = mk()
    const input = join(MEDIA, 'h264_like.mp4')
    const json = probe(input)
    const s = await sessions.start({ ...base, input, durationS: 20, probeJson: json, plan: planPlayback(json, 0), startS: 13 })
    expect(readFileSync((await sessions.file(s.id, 'index.m3u8'))!.path, 'utf8')).toContain('#EXT-X-START:TIME-OFFSET=13.000')
    const init = await sessions.file(s.id, 'init.mp4')
    const seg = await sessions.file(s.id, 'seg2.m4s')
    expect(init && seg).toBeTruthy()
    const joined = join(tmpdir(), `joined-seek-${s.id}.mp4`)
    writeFileSync(joined, Buffer.concat([readFileSync(init!.path), readFileSync(seg!.path)]))
    const start = Number(
      execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=start_time', '-of', 'csv=p=0', joined], { encoding: 'utf8' }).trim()
    )
    expect(start).toBeGreaterThan(11.5)
    expect(start).toBeLessThan(12.5)
    await sessions.endAll()
  }, 30_000)

  it('transcodes mpeg4 to H.264 segments', async () => {
    const sessions = mk()
    const input = join(MEDIA, 'h264_like.mp4')
    const json = probe(input)
    const s = await sessions.start({ ...base, input, durationS: 20, probeJson: json, plan: planPlayback(json, 0) })
    expect(s.mode).toBe('transcode')
    const init = await sessions.file(s.id, 'init.mp4')
    const seg = await sessions.file(s.id, 'seg0.m4s')
    expect(init && seg).toBeTruthy()
    const joined = join(tmpdir(), `joined-${s.id}.mp4`)
    writeFileSync(joined, Buffer.concat([readFileSync(init!.path), readFileSync(seg!.path)]))
    expect(codecs(joined)).toContain('h264')
    await sessions.endAll()
  }, 30_000)
})
