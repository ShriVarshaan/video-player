import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAwake } from '../../src/main/stream/awake'

describe('keeping the PC awake', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const make = () => {
    const start = vi.fn(() => 7)
    const stop = vi.fn()
    return { awake: createAwake({ start, stop, setTimer: setTimeout, clearTimer: clearTimeout }), start, stop }
  }

  it('holds sleep off from a phone request until 2 minutes after the last', () => {
    const { awake, start, stop } = make()
    awake.touch()
    vi.advanceTimersByTime(60_000)
    awake.touch()
    expect(start).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(119_000)
    expect(stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(stop).toHaveBeenCalledWith(7)
    awake.touch()
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('lets go at once when streaming turns off', () => {
    const { awake, stop } = make()
    awake.touch()
    awake.release()
    expect(stop).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(200_000)
    expect(stop).toHaveBeenCalledTimes(1)
    awake.release()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
