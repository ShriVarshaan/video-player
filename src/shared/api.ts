// The one source of truth for renderer ↔ main IPC. Add a method here and to
// apiMethods; the compiler then points at the missing handler and bridge.

import type { LibraryFolder, MetadataStatus, MovieItem, ScanProgress, SearchDoc, ShowDetail, ShowItem, TitleDetail, WallItem } from './library'
import type { AutoSyncOutcome, AutoSyncProgress } from './autoSync'
import type { LinkId } from './links'
import type { Cue, NextEpisode, PlayerCommand, PlayerState } from './player'
import type { SubtitleResult } from './subtitleSearch'
import type { SubtitleStyle } from './subtitleStyle'
import type { StreamStatus } from './stream'
import type { UpdateState } from './updates'

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

export type BinaryName = 'mpv' | 'ffmpeg' | 'ffprobe'

export type AppInfo = {
  version: string
  userDataPath: string
  dbPath: string
  hour12: boolean | null // the clock set in Windows; null when it can't be read
  packaged: boolean // an installed app, not a development run
  binaries: Record<BinaryName, { path: string; exists: boolean }>
}

export type API = {
  app: {
    getInfo: (params: Record<string, never>) => Promise<AppInfo>
    // First-run setup (milestone 10): whether to show it, and that it's done.
    setupState: (params: Record<string, never>) => Promise<{ show: boolean }>
    finishSetup: (params: Record<string, never>) => Promise<void>
    // Opens one of the app's fixed links in the default browser.
    openLink: (params: { id: LinkId }) => Promise<void>
    // The text of THIRD_PARTY_NOTICES.md, for Settings → About.
    notices: (params: Record<string, never>) => Promise<string>
  }
  settings: {
    get: (params: { key: string }) => Promise<Json | null>
    set: (params: { key: string; value: Json }) => Promise<void>
  }
  library: {
    // Opens the folder picker in main; null when the user cancels.
    addFolder: (params: Record<string, never>) => Promise<LibraryFolder | null>
    removeFolder: (params: { id: number }) => Promise<void>
    listFolders: (params: Record<string, never>) => Promise<LibraryFolder[]>
    rescan: (params: Record<string, never>) => Promise<void>
    list: (params: Record<string, never>) => Promise<{ movies: MovieItem[]; shows: ShowItem[] }>
    getShow: (params: { key: string }) => Promise<ShowDetail | null>
    // Home wall tiles, already in wall order.
    wall: (params: Record<string, never>) => Promise<WallItem[]>
    // The title page: a movie ('movie:<videoId>') or a show key.
    getTitle: (params: { key: string }) => Promise<TitleDetail | null>
    // Search (milestone 8): one document per wall title.
    searchDocs: (params: Record<string, never>) => Promise<SearchDoc[]>
  }
  metadata: {
    // Checks the key with TMDB first, unless unchecked (setup, when TMDB can't be reached).
    setTmdbKey: (params: { key: string; unchecked?: boolean }) => Promise<void>
    status: (params: Record<string, never>) => Promise<MetadataStatus>
  }
  player: {
    // Plays a title in the app window. Without videoId, plays the title page's main button.
    play: (params: { key: string; videoId?: number; from?: 'resume' | 'start' }) => Promise<void>
    // Saves the position and closes to the title page (player.closed).
    stop: (params: Record<string, never>) => Promise<void>
    command: (params: PlayerCommand) => Promise<void>
  }
  subtitles: {
    // The global style, and a title's own changes when key is given.
    getStyle: (params: { key?: string }) => Promise<{ global: SubtitleStyle; overrides: Partial<SubtitleStyle> }>
    // From Settings: always global.
    setGlobalStyle: (params: { style: SubtitleStyle }) => Promise<void>
    // From the player: only this title (movie or whole show).
    setTitleStyle: (params: { key: string; patch: Partial<SubtitleStyle> }) => Promise<void>
    // "Use for all movies and shows": the title's look becomes global.
    useForAll: (params: { key: string }) => Promise<void>
    // "Reset to my global style".
    resetTitle: (params: { key: string }) => Promise<void>
    getSettings: (params: Record<string, never>) => Promise<SubtitleSettings>
    setSettings: (params: Partial<SubtitleSettings>) => Promise<void>
    // OpenSubtitles, for the playing video only; nothing is sent until the user asks.
    search: (params: { language?: string }) => Promise<{ results: SubtitleResult[]; remaining: number | null }>
    // Downloads a result, saves it next to the video and shows it.
    download: (params: { fileId: number }) => Promise<{ remaining: number | null }>
    // Never returns the API key or password.
    accountStatus: (params: Record<string, never>) => Promise<{ configured: boolean; username: string | null }>
    setAccount: (params: { apiKey: string; username: string; password: string }) => Promise<void>
    clearAccount: (params: Record<string, never>) => Promise<void>
    testAccount: (params: Record<string, never>) => Promise<{ username: string; remaining: number }>
    // Timing of the showing subtitle (milestone 6). offset null: no subtitle showing.
    nudge: (params: { deltaS: number }) => Promise<{ offset: number | null }>
    resetTiming: (params: Record<string, never>) => Promise<void>
    // The offset slider: an exact offset for the subtitle with this key (Track.key).
    setTiming: (params: { offset: number; key: string }) => Promise<{ offset: number | null }>
    // The showing text subtitle's lines, for "Sync to a line" (embedded ones may take a moment).
    // key: the subtitle these lines belong to (Track.key); the calls below refuse another one.
    syncCues: (params: Record<string, never>) => Promise<{ cues: { start: number; text: string }[]; offset: number; key: string }>
    // The line starting at start is being heard now.
    syncToCue: (params: { start: number; key: string }) => Promise<{ offset: number | null }>
    // Writes <video>.<lang>.synced.srt and shows it; { exists } asks before replacing. Names, not paths.
    exportSynced: (params: { replace: boolean; key: string }) => Promise<{ saved: string; fallback: boolean } | { exists: string }>
    // Auto sync (milestone 7) of the subtitle with this key to the playing audio; progress comes as events.
    autoSync: (params: { key: string }) => Promise<AutoSyncOutcome>
    // After { status: 'exists' }: writes the held result over the existing synced file.
    autoSyncReplace: (params: { key: string }) => Promise<AutoSyncOutcome>
    autoSyncCancel: (params: Record<string, never>) => Promise<void>
  }
  // Updates from GitHub Releases (milestone 10). Nothing downloads until install.
  updates: {
    state: (params: Record<string, never>) => Promise<UpdateState>
    // manual: Settings → Check for updates, which also offers a skipped version and reports the result.
    check: (params: { manual: boolean }) => Promise<void>
    install: (params: Record<string, never>) => Promise<void>
    later: (params: Record<string, never>) => Promise<void>
    skip: (params: Record<string, never>) => Promise<void>
    // Quits and installs a downloaded update. The renderer waits until no film is playing.
    restart: (params: Record<string, never>) => Promise<void>
  }
  // Stream to your phone (milestone 11). Off by default; the server listens only while on.
  stream: {
    status: (params: Record<string, never>) => Promise<StreamStatus>
    setEnabled: (params: { enabled: boolean }) => Promise<StreamStatus>
    // A fresh pairing code and QR.
    newCode: (params: Record<string, never>) => Promise<StreamStatus>
    forget: (params: { id: number }) => Promise<StreamStatus>
  }
}

// Subtitle language (ISO 639-2/B, as mpv names it) and whether SDH is preferred.
export type SubtitleSettings = { language: string; preferSdh: boolean }

export type Domain = keyof API

// Runtime list of methods. The mapped type makes leaving one out a compile error.
export const apiMethods: { [D in Domain]: { [M in keyof API[D]]: true } } = {
  app: { getInfo: true, setupState: true, finishSetup: true, openLink: true, notices: true },
  settings: { get: true, set: true },
  library: { addFolder: true, removeFolder: true, listFolders: true, rescan: true, list: true, getShow: true, wall: true, getTitle: true, searchDocs: true },
  metadata: { setTmdbKey: true, status: true },
  player: { play: true, stop: true, command: true },
  subtitles: {
    getStyle: true,
    setGlobalStyle: true,
    setTitleStyle: true,
    useForAll: true,
    resetTitle: true,
    getSettings: true,
    setSettings: true,
    search: true,
    download: true,
    accountStatus: true,
    setAccount: true,
    clearAccount: true,
    testAccount: true,
    nudge: true,
    resetTiming: true,
    setTiming: true,
    syncCues: true,
    syncToCue: true,
    exportSynced: true,
    autoSync: true,
    autoSyncReplace: true,
    autoSyncCancel: true
  },
  updates: { state: true, check: true, install: true, later: true, skip: true, restart: true },
  stream: { status: true, setEnabled: true, newCode: true, forget: true }
}

export const channelFor = (domain: string, method: string): string => `vp:${domain}.${method}`

// Main → renderer notifications.
export type ApiEvents = {
  'updates.state': UpdateState
  'library.progress': ScanProgress
  'library.changed': Record<string, never>
  'player.state': PlayerState
  // A file played to its end; next is the episode that autoplays after the countdown.
  'player.ended': { next: NextEpisode | null }
  // The player closed; the main window shows this title's page.
  'player.closed': { titleKey: string }
  'player.error': { message: string }
  // The subtitle line on screen now (null: none), drawn by the overlay.
  'subtitles.cue': Cue | null
  // The playing title's effective subtitle style.
  'subtitles.style': SubtitleStyle
  // The showing subtitle's timing fix in seconds (null: no subtitle showing).
  'subtitles.timing': { offset: number } | null
  // A running auto sync's stage and progress (pct null: no estimate).
  'subtitles.autoSyncProgress': AutoSyncProgress
  'stream.changed': StreamStatus
}

export const eventChannel = (name: keyof ApiEvents): string => `vp:event.${name}`

// What the preload exposes as window.api.
export type RendererApi = API & {
  on<K extends keyof ApiEvents>(event: K, callback: (payload: ApiEvents[K]) => void): () => void
}
