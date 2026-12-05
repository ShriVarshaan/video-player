const HOLD_MS = 2 * 60_000

// Keeps Windows from sleeping while a phone is watching: from the first media request
// until 2 minutes after the last.
export function createAwake(deps: {
  start: () => number
  stop: (id: number) => void
  setTimer: typeof setTimeout
  clearTimer: typeof clearTimeout
}): { touch(): void; release(): void } {
  let id: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  function release() {
    if (timer) deps.clearTimer(timer)
    timer = null
    if (id !== null) deps.stop(id)
    id = null
  }

  return {
    touch() {
      if (id === null) id = deps.start()
      if (timer) deps.clearTimer(timer)
      timer = deps.setTimer(release, HOLD_MS)
    },
    release
  }
}
