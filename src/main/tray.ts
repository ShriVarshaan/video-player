// Rules for staying in the tray while phone streaming is on (no Electron here, so
// they're unit-tested in Node; traySetup.ts does the Electron side).

// Closing the window hides it while the phone may need the PC, unless the user (or an
// update) is quitting.
export function closeAction(p: { streaming: boolean; quitting: boolean }): 'hide' | 'close' {
  return p.streaming && !p.quitting ? 'hide' : 'close'
}

// Straight to the tray: started by Windows at sign-in (--tray), or restarted by a
// quiet update that was installed from the tray.
export function startHidden(argv: string[], relaunchToTray: boolean): boolean {
  return relaunchToTray || argv.includes('--tray')
}

export function loginItem(enabled: boolean): { openAtLogin: boolean; args: string[] } {
  return { openAtLogin: enabled, args: ['--tray'] }
}
