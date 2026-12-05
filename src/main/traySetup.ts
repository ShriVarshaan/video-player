import { Menu, nativeImage, Tray } from 'electron'

// The tray icon, present only while phone streaming is on.
export function setupTray(deps: {
  iconPath: string
  open(): void
  quit(): void
  streaming(): boolean
  setStreaming(on: boolean): void
}): { refresh(): void; destroy(): void } {
  let tray: Tray | null = null

  function menu() {
    return Menu.buildFromTemplate([
      { label: 'Open Cinewall', click: deps.open },
      { label: 'Streaming', type: 'checkbox', checked: deps.streaming(), click: (item) => deps.setStreaming(item.checked) },
      { type: 'separator' },
      { label: 'Quit', click: deps.quit }
    ])
  }

  return {
    refresh() {
      if (!deps.streaming()) {
        tray?.destroy()
        tray = null
        return
      }
      if (!tray) {
        tray = new Tray(nativeImage.createFromPath(deps.iconPath))
        tray.setToolTip('Cinewall — streaming to your phone')
        tray.on('click', deps.open)
      }
      tray.setContextMenu(menu())
    },
    destroy() {
      tray?.destroy()
      tray = null
    }
  }
}
