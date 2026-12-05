import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, powerSaveBlocker, shell } from 'electron'
import { version } from '../../package.json'
import { createAppInfo } from './appInfo'
import { openDb, type Db } from './db'
import { createFirstRun } from './firstRun'
import { systemHour12 } from './hour12'
import { registerDomain } from './ipc'
import { listFolders } from './library/queries'
import { registerPosterScheme, setupLibrary } from './library/setup'
import type { LibraryService } from './library/service'
import { killAllMpv } from './player/launch'
import { setupPlayer } from './player/setup'
import { createAwake } from './stream/awake'
import { setupStream } from './stream/setup'
import type { StreamService } from './stream/service'
import { setupSubtitles } from './subtitles/setup'
import type { PlayerService } from './player/service'
import { binaryPath, sidecarCommand, userDataDir } from './paths'
import { createSettings } from './settings'
import { startOrQuit } from './startup'
import { createSidecar, type Sidecar } from './sync/sidecar'
import { closeAction, loginItem, startHidden } from './tray'
import { setupTray } from './traySetup'
import { setupUpdates } from './updates/setup'

// Must run before 'ready' (and the single-instance lock) so everything sees it.
app.setPath('userData', userDataDir(process.argv, app.getPath('appData')))
registerPosterScheme()

let db: Db | null = null
let library: LibraryService | null = null
let stream: StreamService | null = null
let mainWindow: BrowserWindow | null = null
let player: PlayerService | null = null
let sidecar: Sidecar | null = null
// Set when the app is really quitting (tray Quit, an update), so the window closes
// instead of hiding to the tray.
let quitting = false

const RELAUNCH_TO_TRAY = 'stream.relaunchToTray'
const TRAY_NOTICE = 'stream.trayNoticeShown'

function showMain(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// One process per userData dir, so two instances never open the database at once.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showMain)
  void app.whenReady().then(() =>
    startOrQuit(start, {
      report: (message) => dialog.showErrorBox('Cinewall', message),
      quit: () => app.quit()
    })
  )
}

const webPreferences: Electron.WebPreferences = {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true
}

// Stay on the app page: a dropped file or a link must not replace the UI
// (the preload, and so window.api, would run on whatever loaded instead).
function guard(win: BrowserWindow): void {
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
}

// page is 'index' (the app) or 'overlay' (the player controls).
function loadPage(win: BrowserWindow, page: 'index' | 'overlay'): void {
  guard(win)
  const devUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined
  if (devUrl) {
    void win.loadURL(page === 'index' ? devUrl : `${devUrl}/overlay.html`)
  } else {
    void win.loadFile(join(__dirname, `../renderer/${page}.html`))
  }
}

// show: false starts in the tray (from Windows sign-in, or after a quiet update).
function createWindow(show: Promise<boolean>): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#0b0b0c',
    show: false,
    webPreferences
  })
  win.once('ready-to-show', () => void show.then((yes) => yes && win.show()))
  loadPage(win, 'index')
  return win
}

function start(): void {
  // No default menu. Its bar (File, Edit, View…) sits inside the client area that mpv fills,
  // and content bounds start below it, updating late when it shows or hides: the overlay and
  // mpv's window would no longer match. Its shortcuts would also act on the overlay while
  // playing (Ctrl+R reloads the controls, F11 fullscreens them alone).
  Menu.setApplicationMenu(null)
  const userDataPath = app.getPath('userData')
  const dbPath = join(userDataPath, 'library.db')
  db = openDb(dbPath)

  // In development vendor/ is in the project root, two levels above out/main.
  // (getAppPath() is out/main when Electron is launched with a file path.)
  const binaryBase = app.isPackaged ? process.resourcesPath : join(__dirname, '..', '..')
  // Unpackaged, app.getVersion() reports Electron's version when launched by file path. Packaged,
  // it's what the updater compares, so the two can't disagree.
  const appVersion = app.isPackaged ? app.getVersion() : version
  const settings = createSettings(db)
  const database = db
  registerDomain(ipcMain, 'app', {
    ...createAppInfo({
      version: appVersion,
      userDataPath,
      dbPath,
      packaged: app.isPackaged,
      resolve: (name) => binaryPath(name, binaryBase),
      exists: existsSync,
      hour12: systemHour12,
      readNotices: () => readFile(join(binaryBase, 'THIRD_PARTY_NOTICES.md'), 'utf8')
    }),
    ...createFirstRun({
      settings,
      folderCount: () => listFolders(database, existsSync).length,
      disabled: !app.isPackaged && process.env['VP_FIRST_RUN'] === 'off',
      openExternal: (url) => shell.openExternal(url)
    })
  })
  registerDomain(ipcMain, 'settings', settings)
  setupUpdates(settings, () => player?.current() != null, {
    idleInTray: () => stream?.enabled() === true && mainWindow?.isVisible() === false && player?.current() == null && !stream.busy(),
    beforeIdleInstall: () => settings.set({ key: RELAUNCH_TO_TRAY, value: true })
  })
  const lib = setupLibrary({
    db,
    userDataPath,
    binaryBase,
    devRoot: app.isPackaged ? null : join(__dirname, '..', '..'),
    getWindow: () => mainWindow
  })
  library = lib.library

  // Read once: a quiet update leaves this set so the app comes back to the tray.
  const relaunched = settings.get({ key: RELAUNCH_TO_TRAY }).then(async (v) => {
    if (v === true) await settings.set({ key: RELAUNCH_TO_TRAY, value: false })
    return v === true
  })
  let streamReady: () => void = () => {}
  const streamStarted = new Promise<void>((r) => (streamReady = r))
  // Hidden only when streaming really is on: otherwise there'd be no window and no tray.
  const show = Promise.all([relaunched, streamStarted]).then(([r]) => !(startHidden(process.argv, r) && stream?.enabled() === true))
  const main = createWindow(show)
  mainWindow = main
  const playback = setupPlayer({ db, binaryBase, userDataPath, main, loadOverlay: (w) => loadPage(w, 'overlay'), webPreferences })
  player = playback.player
  // Auto sync's Python helper: started on the first sync, not now.
  sidecar = createSidecar({ command: sidecarCommand(binaryBase, app.isPackaged, existsSync), ffmpeg: binaryPath('ffmpeg', binaryBase) })
  const { phoneOnline } = setupSubtitles({ db, ...playback, userDataPath, devRoot: app.isPackaged ? null : join(__dirname, '..', '..'), version: appVersion, sidecar })
  stream = setupStream({
    db,
    settings,
    userDataPath,
    binaryBase,
    images: lib.images,
    styles: playback.styles,
    onlineSubtitles: phoneOnline,
    packaged: app.isPackaged,
    onMediaRequest: () => awake.touch(),
    onEnabledChange: (on) => {
      if (!on) awake.release()
      tray.refresh()
      if (app.isPackaged) app.setLoginItemSettings(loginItem(on))
      // Turned off from the tray with the window hidden: bring it back, or nothing is left.
      if (!on && mainWindow && !mainWindow.isVisible()) showMain()
    }
  })
  const service = stream
  const awake = createAwake({
    start: () => powerSaveBlocker.start('prevent-app-suspension'),
    stop: (id) => powerSaveBlocker.stop(id),
    setTimer: setTimeout,
    clearTimer: clearTimeout
  })
  const tray = setupTray({
    iconPath: app.isPackaged ? join(process.resourcesPath, 'tray.ico') : join(binaryBase, 'build', 'icon.ico'),
    open: showMain,
    quit: () => app.quit(),
    streaming: () => service.enabled(),
    setStreaming: (on) => void service.setEnabled({ enabled: on })
  })
  void stream
    .start()
    .catch((e: unknown) => console.error('Streaming failed to start:', e))
    .finally(streamReady)
  // Closing the window mid-film saves the position and stops mpv first. With streaming
  // on, the window then hides to the tray so the phone can still reach the PC.
  let saved = false
  main.on('close', (event) => {
    if (saved || !player) return
    event.preventDefault()
    const hide = closeAction({ streaming: service.enabled(), quitting }) === 'hide'
    void (hide ? player.stop({}) : player.shutdown())
      .catch((e: unknown) => console.error('Saving playback failed:', e))
      .finally(() => {
        if (!hide) {
          saved = true
          main.close()
          return
        }
        main.hide()
        void trayNotice(settings)
      })
  })
  main.on('closed', () => {
    mainWindow = null
  })

  // Catch up on changes made while the app was closed, then keep watching.
  library.startWatching()
  library.rescan().catch((e: unknown) => console.error('Startup rescan failed:', e))
}

// With streaming on the hidden main window stays, so this only runs when it's really closing.
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => {
  quitting = true
})

// The first time the window hides to the tray, say where the app went.
async function trayNotice(settings: ReturnType<typeof createSettings>): Promise<void> {
  if ((await settings.get({ key: TRAY_NOTICE })) === true || !Notification.isSupported()) return
  await settings.set({ key: TRAY_NOTICE, value: true })
  new Notification({ title: 'Cinewall', body: 'Cinewall is still running in the tray so your phone can reach it.' }).show()
}

// Last resort: if the main process goes down any other way, take mpv with it.
process.on('exit', killAllMpv)

app.on('will-quit', () => {
  library?.stopWatching()
  void stream?.shutdown()
  sidecar?.dispose()
  db?.close()
  db = null
})
