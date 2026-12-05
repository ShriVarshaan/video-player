import { describe, expect, it } from 'vitest'
import { canSave, newPlacement, placeStep, userSeeked } from '../../src/renderer/phone/playback'

// What the page reads from the <video>: HAVE_FUTURE_DATA (3) or more means it can play here.
const playing = (currentTime: number) => ({ currentTime, readyState: 4, seeking: false })
const metadataOnly = (currentTime: number) => ({ currentTime, readyState: 1, seeking: false })
const seekingTo = (currentTime: number) => ({ currentTime, readyState: 1, seeking: true })

describe('getting to the resume point', () => {
  it('seeks until the video is at the start position, then lands', () => {
    const p = newPlacement(3600, 0)
    expect(placeStep(p, playing(0), 1000)).toBe('seek')
    expect(canSave(p, 0, false)).toBe(false)
    expect(placeStep(p, playing(3600.4), 2000)).toBe('none')
    expect(p.landed).toBe(true)
    expect(canSave(p, 3601, false)).toBe(true)
  })

  // Seen on a real iPhone with a growing remux playlist: currentTime reads 747 at
  // loadedmetadata, then Safari starts playing from 15 s (the "live" edge).
  it("doesn't count a position the player only reports before it can play", () => {
    const p = newPlacement(747, 0)
    expect(placeStep(p, metadataOnly(747), 100)).toBe('none')
    expect(p.landed).toBe(false)
    expect(canSave(p, 747, false)).toBe(false)
    expect(placeStep(p, playing(15.1), 400)).toBe('seek')
    expect(canSave(p, 15.1, false)).toBe(false)
    expect(placeStep(p, playing(747.2), 2000)).toBe('none')
    expect(p.landed).toBe(true)
  })

  it("doesn't pile up seeks while one is still going", () => {
    const p = newPlacement(747, 0)
    expect(placeStep(p, seekingTo(747), 100)).toBe('none')
    expect(placeStep(p, seekingTo(20), 200)).toBe('none')
    expect(p.landed).toBe(false)
  })

  it('never overwrites the resume point after giving up on reaching it', () => {
    const p = newPlacement(3600, 0)
    expect(placeStep(p, playing(12), 61_000)).toBe('none')
    // Playing near the start: the saved hour stays.
    expect(canSave(p, 22, false)).toBe(false)
    // Once playback passes the old point, saving is right again.
    expect(canSave(p, 3605, false)).toBe(true)
  })

  it('saves again after the user seeks somewhere themselves', () => {
    const p = newPlacement(3600, 0)
    placeStep(p, playing(12), 61_000)
    userSeeked(p)
    expect(canSave(p, 300, false)).toBe(true)
  })

  it('a start from 0 lands once it can play, and the end is always saved', () => {
    const p = newPlacement(0, 0)
    expect(placeStep(p, playing(0), 10)).toBe('none')
    expect(canSave(p, 0, false)).toBe(true)
    expect(canSave(newPlacement(50, 0), 0, true)).toBe(true)
  })
})
