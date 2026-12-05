import { execFile } from 'node:child_process'

// H.264 encoders in the vendor (LGPL) ffmpeg, fastest first. Hardware ones fail
// their test on PCs without that GPU; h264_mf is on every Windows PC.
export const ENCODER_ORDER = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf', 'libopenh264'] as const
export type Encoder = (typeof ENCODER_ORDER)[number]

const SLOW = new Set<Encoder>(['h264_mf', 'libopenh264'])

export function outputHeight(encoder: Encoder, sourceHeight: number | null): number {
  const cap = SLOW.has(encoder) ? 720 : 1080
  return sourceHeight && sourceHeight > 0 ? Math.min(sourceHeight, cap) : cap
}

// Tries each encoder once, in order, and keeps the first that works.
export function createEncoderProbe(test: (enc: Encoder) => Promise<boolean>): { pick(): Promise<Encoder | null> } {
  let found: Promise<Encoder | null> | null = null
  return {
    pick() {
      found ??= (async () => {
        for (const enc of ENCODER_ORDER) if (await test(enc).catch(() => false)) return enc
        return null
      })()
      return found
    }
  }
}

export function ffmpegEncoderTest(ffmpegPath: string): (enc: Encoder) => Promise<boolean> {
  return (enc) =>
    new Promise((resolve) => {
      execFile(
        ffmpegPath,
        ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=256x144:d=0.5', '-c:v', enc, '-f', 'null', '-'],
        { timeout: 10_000, windowsHide: true },
        (err) => resolve(!err)
      )
    })
}
