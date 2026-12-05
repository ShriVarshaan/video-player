import { describe, expect, it } from 'vitest'
import { canSave, newPlacement, placeStep, userSeeked } from '../../src/renderer/phone/playback'

describe('getting to the resume point', () => {
  it('seeks until the video is at the start position, then lands', () => {
    const p = newPlacement(3600, 0)
    expect(placeStep(p, 0, 1000)).toBe('seek')
    expect(canSave(p, 0, false)).toBe(false)
    expect(placeStep(p, 3600.4, 2000)).toBe('none')
    expect(p.landed).toBe(true)
    expect(canSave(p, 3601, false)).toBe(true)
  })

  it('never overwrites the resume point after giving up on reaching it', () => {
    const p = newPlacement(3600, 0)
    expect(placeStep(p, 12, 61_000)).toBe('none')
    // Playing near the start: the saved hour stays.
    expect(canSave(p, 22, false)).toBe(false)
    // Once playback passes the old point, saving is right again.
    expect(canSave(p, 3605, false)).toBe(true)
  })

  it('saves again after the user seeks somewhere themselves', () => {
    const p = newPlacement(3600, 0)
    placeStep(p, 12, 61_000)
    userSeeked(p)
    expect(canSave(p, 300, false)).toBe(true)
  })

  it('a start from 0 lands at once, and the end is always saved', () => {
    const p = newPlacement(0, 0)
    expect(placeStep(p, 0, 10)).toBe('none')
    expect(canSave(p, 0, false)).toBe(true)
    expect(canSave(newPlacement(50, 0), 0, true)).toBe(true)
  })
})
