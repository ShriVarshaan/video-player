import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createEncoderProbe, ffmpegEncoderTest, outputHeight, type Encoder } from '../../src/main/stream/encoders'

const FFMPEG = join('vendor', 'ffmpeg', 'ffmpeg.exe')

describe('createEncoderProbe', () => {
  it('picks the first encoder that works, and caches it', async () => {
    const test = vi.fn(async (e: Encoder) => e === 'h264_amf' || e === 'libopenh264')
    const probe = createEncoderProbe(test)
    expect(await probe.pick()).toBe('h264_amf')
    expect(test.mock.calls.map((c) => c[0])).toEqual(['h264_nvenc', 'h264_qsv', 'h264_amf'])
    expect(await probe.pick()).toBe('h264_amf')
    expect(test).toHaveBeenCalledTimes(3)
  })
  it('gives null when nothing works', async () => {
    expect(await createEncoderProbe(async () => false).pick()).toBeNull()
  })
})

describe('outputHeight', () => {
  it('caps at 1080p, or 720p for the slow encoders', () => {
    expect(outputHeight('libopenh264', 2160)).toBe(720)
    expect(outputHeight('h264_mf', 1080)).toBe(720)
    expect(outputHeight('h264_nvenc', 2160)).toBe(1080)
    expect(outputHeight('h264_nvenc', 480)).toBe(480)
    expect(outputHeight('h264_qsv', null)).toBe(1080)
  })
})

describe.skipIf(!existsSync(FFMPEG))('ffmpegEncoderTest (vendor ffmpeg)', () => {
  it('finds libopenh264 working', async () => {
    expect(await ffmpegEncoderTest(FFMPEG)('libopenh264')).toBe(true)
  }, 15_000)
})
