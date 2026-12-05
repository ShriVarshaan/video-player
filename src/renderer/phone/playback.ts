// Getting the iPhone's player to the resume point, and when it's safe to save a position.
// A growing remux playlist can look live to Safari at first, so the seek is retried;
// if the point still isn't reachable, the saved position is protected until playback
// passes it or the user seeks somewhere themselves.

export const SEEK_GIVE_UP_MS = 60_000
const NEAR_S = 1

export type Placement = { startS: number; since: number; landed: boolean; gaveUp: boolean; userSeeked: boolean }

export const newPlacement = (startS: number, now: number): Placement => ({ startS, since: now, landed: false, gaveUp: false, userSeeked: false })

// One try: 'seek' means set currentTime = startS.
export function placeStep(p: Placement, currentTime: number, now: number): 'seek' | 'none' {
  if (p.landed || p.gaveUp) return 'none'
  if (Math.abs(currentTime - p.startS) <= NEAR_S) {
    p.landed = true
    return 'none'
  }
  if (now - p.since > SEEK_GIVE_UP_MS) {
    p.gaveUp = true
    return 'none'
  }
  return 'seek'
}

export function userSeeked(p: Placement): void {
  if (p.gaveUp) p.userSeeked = true
}

export function canSave(p: Placement, currentTime: number, ended: boolean): boolean {
  if (ended || p.landed || p.userSeeked) return true
  return p.gaveUp && currentTime >= p.startS - NEAR_S
}
