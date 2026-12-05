// Getting the iPhone's player to the resume point, and when it's safe to save a position.
// A growing remux playlist can look live to Safari at first, so the seek is retried;
// if the point still isn't reachable, the saved position is protected until playback
// passes it or the user seeks somewhere themselves.

export const SEEK_GIVE_UP_MS = 60_000
const NEAR_S = 1

export type Placement = { startS: number; since: number; landed: boolean; gaveUp: boolean; userSeeked: boolean }

export const newPlacement = (startS: number, now: number): Placement => ({ startS, since: now, landed: false, gaveUp: false, userSeeked: false })

// What the step reads from the <video>.
export type VideoState = { currentTime: number; readyState: number; seeking: boolean }
const HAVE_FUTURE_DATA = 3

// One try: 'seek' means set currentTime = startS. A position only counts once the
// player can play there: Safari reports the seek target at loadedmetadata, then may
// start a growing playlist from its "live" edge instead.
export function placeStep(p: Placement, v: VideoState, now: number): 'seek' | 'none' {
  if (p.landed || p.gaveUp) return 'none'
  const near = Math.abs(v.currentTime - p.startS) <= NEAR_S
  if (near && !v.seeking && v.readyState >= HAVE_FUTURE_DATA) {
    p.landed = true
    return 'none'
  }
  if (now - p.since > SEEK_GIVE_UP_MS) {
    p.gaveUp = true
    return 'none'
  }
  // Near but not playable yet, or a seek still going: wait for the next event.
  return near || v.seeking ? 'none' : 'seek'
}

export function userSeeked(p: Placement): void {
  if (p.gaveUp) p.userSeeked = true
}

export function canSave(p: Placement, currentTime: number, ended: boolean): boolean {
  if (ended || p.landed || p.userSeeked) return true
  return p.gaveUp && currentTime >= p.startS - NEAR_S
}
