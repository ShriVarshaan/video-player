import { describe, expect, it } from 'vitest'
import { closeAction, loginItem, startHidden } from '../../src/main/tray'

describe('closing the window', () => {
  it('hides to the tray only while streaming, unless quitting', () => {
    expect(closeAction({ streaming: true, quitting: false })).toBe('hide')
    expect(closeAction({ streaming: false, quitting: false })).toBe('close')
    expect(closeAction({ streaming: true, quitting: true })).toBe('close')
  })
})

describe('starting hidden', () => {
  it('starts in the tray from Windows sign-in or after a quiet update', () => {
    expect(startHidden(['app.exe', '--tray'], false)).toBe(true)
    expect(startHidden(['app.exe'], true)).toBe(true)
    expect(startHidden(['app.exe'], false)).toBe(false)
  })
})

describe('loginItem', () => {
  it('starts with Windows, in the tray, only while streaming', () => {
    expect(loginItem(true)).toEqual({ openAtLogin: true, args: ['--tray'] })
    expect(loginItem(false)).toEqual({ openAtLogin: false, args: ['--tray'] })
  })
})
