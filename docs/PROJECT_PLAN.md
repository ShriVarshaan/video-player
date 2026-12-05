# Project Plan: Cinewall

The app was called "video player" until milestone 10; the repo, npm package and data folder keep that name. An endless poster wall, Apple TV-style subtitles, Netflix-style search, automatic subtitle sync and volume boost.

## Context
A desktop player (Windows 11) for movies and TV shows stored on this laptop:
- You pick a folder, and its movies and shows appear on an endless 2D poster wall that pans up, down, left and right. When there are fewer titles than the screen can hold, the tiles repeat.
- A show opens a page to pick a season and episode. Its main button reads **Play episode**, or **Continue watching** plus **Restart episode** when you're partway through (rules in `src/main/library/showProgress.ts`).
- It must play every popular format (mp4, mkv, avi, mov, webm, HEVC, AV1 and more).
- Subtitles are styled like Apple TV.
- Search works like Netflix.
- Subtitles can be synced automatically to the speech in the audio, or by hand with offsets.
- Volume can be boosted past 100 %, like VLC.

**Decisions made:** Electron + mpv · TMDB metadata with a local fallback · Auto sync uses speech detection only (ffsubsync + WebRTC VAD): no speech recognition, no Whisper, no model downloads. It fixes a fixed delay and framerate drift; cuts are out of scope (milestone 7, with the user).

Detailed specs for each area are in the project skills in `.claude/skills/`. The skill named in each section below is the source of truth for that area.

## Architecture
```
Electron main process (Node/TS)
 ├─ LibraryService   – folder scan, fs.watch, ffprobe, movie/episode name parse, SQLite (built-in node:sqlite)
 ├─ MetadataService  – TMDB movie + TV lookup, WebP image cache behind poster://, ffmpeg frame fallback
 ├─ PlayerService    – spawns mpv.exe with --wid=<main window HWND>, JSON IPC over a named pipe     [mpv-ipc]
 ├─ Subtitles        – find files next to videos, UTF-8 copies for mpv, style store, OpenSubtitles  [subtitle-formats]
 │                     + the app's own reader, mpv sub-delay offsets, sync-to-line, synced export
 ├─ Auto sync        – src/main/sync: Python sidecar over stdio JSON-lines, synced file via export   [subtitle-sync-ml]
 ├─ Stream           – src/main/stream: paired HTTP server for the phone, ffmpeg HLS sessions          [phone-streaming]
 └─ Tray             – close to tray while streaming, start with Windows, keep awake, quiet updates
Renderer (React + TS + Vite)
 ├─ Menu + pages     – top-left drawer: Search · Home (the wall, title pages) · Settings (folders, TMDB key, about)
 ├─ InfiniteWall     – virtualized, wrapping 2D grid                                                  [infinite-wall]
 ├─ SearchOverlay    – Netflix-style search                                                           [netflix-search]
 └─ Overlay window   – transparent window over the app window: controls, track menus, next episode, subtitles, style, search, timing and auto sync cards
Phone page (React + TS, a third Vite entry served by the stream server to iPhone Safari)
 └─ wall, Resume button, title pages, search, the iPhone's own player                                [phone-streaming]
Python sidecar (PyInstaller onedir)
 └─ ffsubsync (WebRTC VAD) + our own confidence check; measures only, never writes subtitle files
```

### Key technical choices
- **Playback** (design: `docs/superpowers/specs/2026-10-30-milestone-4-playback-design.md`): mpv runs as a child process embedded with `--wid` **in the app window itself** and is controlled over a named pipe.
  - mpv uses FFmpeg internally, so it plays essentially every container and codec.
  - Chromium's own child windows sit above mpv's, so mpv's window is raised with one Win32 call (`SetWindowPos`, via koffi).
  - Controls live in a **transparent owned BrowserWindow** that tracks the app window's content bounds, because HTML can't be layered over mpv's surface in the same window. Layout: one control bar along the bottom (seek, play/skip, volume 0–200 %, time, Audio, Subtitles, full screen).
  - ✕ saves the position and goes to the title's page. Esc closes an open panel, otherwise leaves full screen, otherwise does nothing. Clicking the video pauses or resumes it; double-clicking toggles full screen. Episodes autoplay after a 10 s "Next episode" card.
  - Volume, audio and subtitle choices are remembered **per movie or show** (`title_prefs`), never app-wide.
- **Title pages:** Enter/click on a wall tile opens a page for the movie or show: full-bleed backdrop, details on the left (TMDB synopsis and rating), Play / Continue watching + Restart; shows add a season row and an episode strip. The wall's info card button plays directly.
- **Subtitles** (design: `docs/superpowers/specs/2026-10-30-milestone-5-subtitles-design.md`):
  - mpv loads and times every subtitle (embedded, files next to the video, downloads); the overlay draws the current line in HTML/CSS. Image subtitles (PGS/VobSub) stay mpv's.
  - A subtitle file next to the video in the user's language comes on every time; otherwise the per-title choice, then Apple TV's "Auto" rule.
  - Apple TV's style options plus a 0–100 height slider. Changes in the player stay with that title unless "Use for all"; Settings changes are global. A title keeps only the fields changed for it.
  - Online search (OpenSubtitles) only from the player's "Search online…"; downloads are saved next to the video, never over an existing file.
- **Volume boost:** `--volume-max=200` with a UI slider from 0 to 200 %, like VLC.
  - An `alimiter` filter is added automatically above 100 %.
  - "Dialogue boost" is an optional `dynaudnorm` filter.
- **Infinite wall:**
  - Tile `(col,row)` maps to `movies[mod(row*S + col, n)]`, with the stride `S` chosen so neighbouring tiles differ.
  - A recycled DOM pool is moved by `translate3d` in a requestAnimationFrame loop, with no React re-render per frame.
  - Arrow keys, drag with momentum, wheel input, a focus zoom with an info card, and an idle drift.
  - Design: `docs/superpowers/specs/2026-10-29-milestone-3-wall-design.md`. Main sends ready-to-draw `WallItem`s (`library.wall`) in a stable order.
  - The info card is fixed at the bottom left (Apple TV style). Play stays disabled until milestone 4.
- **Navigation:** a menu button at the top left opens a text-only drawer (Search, Home, Settings). The wall stays mounted and paused on other pages, so it keeps its place.
- **Netflix-style search (milestone 8)** (design: `docs/superpowers/specs/2026-11-01-milestone-8-search-design.md`):
  - An overlay over the dimmed wall. Typing on the wall, `/`, Ctrl+F or the menu opens it. A query bar, an "Explore titles related to" chip row, and a grid of wide 16:9 cards.
  - **Titles first**, because the user usually knows the title: exact, then starts-with (leading articles ignored), then word-start, then fuzzy title, people and genre matches (Fuse.js over `library.searchDocs`). A 4-digit number is both title text and a year.
  - The first card is selected; **Enter opens the title page** (never plays). Back from that page returns to the search. Episode titles aren't searched.
  - With nothing typed: "Continue watching" and "Recently added" rows.
- **Library and metadata** (design: `docs/superpowers/specs/2026-10-29-milestone-2-library-design.md`):
  - Folder scan plus ffprobe, and `parse-torrent-title` plus our own rules to tell movies from episodes (`S01E02`, `1x02`, `Show/Season 1/02 - Title`).
  - Episodes group into shows → seasons → episodes. One TMDB search per show.
  - TMDB results are cached in SQLite; artwork as WebP in `userData/cache/images`, served as `poster://<poster|backdrop|logo|still>/<video|show>/<id>`.
  - The user's TMDB key is encrypted with Windows DPAPI (`safeStorage`) and never reaches the renderer.
  - Unmatched or offline files get an ffmpeg frame thumbnail. Renamed files keep their progress (quick hash); unplugged drives keep everything.
- **Database:**
  - Built-in `node:sqlite` (Electron 45 ships Node 24), so there is no native module to rebuild.
  - One database per Windows user at `%APPDATA%\video-player\library.db`. Nothing is stored in movie folders.
  - Schema version lives in `PRAGMA user_version`; migrations are in `src/main/db/migrations.ts`.
- **Auto sync (milestone 7)** (design: `docs/superpowers/specs/2026-10-31-milestone-7-auto-sync-design.md`):
  - Only when asked: **Auto sync** in the player's subtitle menu, or **A**. Syncs the showing text subtitle to the selected audio track.
  - Main writes the subtitle's own cues to a temp SRT; the sidecar extracts 16 kHz audio (with progress), runs ffsubsync for offset + framerate scale, and checks the match against its own speech mask (`NO_MATCH` below z 8.5, at the ±120 s edge, or with under 20 lines).
  - Output is `<movie>.<lang>[.sdh|.forced].synced.srt` through the manual export path (asks before replacing, after the sync). The original subtitle file is never overwritten.
  - "Already in sync" (under 0.05 s, no speed change) writes nothing and clears a stored offset.
- **Stream to your phone (milestone 11)** (design: `docs/superpowers/specs/2026-12-05-iphone-streaming-design.md`):
  - Off by default. Settings → Stream to your phone turns on an HTTP server on the home network (port 48080) and shows a QR code to pair an iPhone.
  - Pairing: a one-time code in the QR → a device token (only its SHA-256 is stored). The token rides in a cookie and in the page address, which Add to Home Screen keeps. Unpaired requests get a 401.
  - The phone page reuses the wall engine, search ranking and title data; it plays in the iPhone's own player. Progress goes to the same database, so Continue watching works across PC and phone.
  - Each file plays directly (MP4 that Safari can open), remuxed to HLS (MKV with H.264/HEVC), or transcoded to H.264 HLS with the first working hardware encoder. One phone stream at a time.
  - Subtitles go as WebVTT with the stored offset and scale. "Subtitles…" on a phone title page searches OpenSubtitles through the PC (its login never reaches the phone); a download is saved next to the video and becomes the title's subtitle. While streaming, closing the window keeps Cinewall in the tray; the PC stays awake while a stream runs.
- **Manual sync (milestone 6):**
  - G/H shift ±50 ms; Shift+G/H shift ±500 ms. A short note shows the offset.
  - "Set offset…": a slider from −10 s to +10 s that moves the subtitles live.
  - "Sync to a line": a card shows the next line; press S when it's heard (←/→ other lines).
  - Reset timing; Export synced .srt (`<movie>.<lang>[.sdh|.forced].synced.srt`, listed first as "Synced").
  - Applied through mpv's `sub-delay`; saved per video and subtitle.
  - No two-point sync (dropped with the user: drift is left to auto sync).

## Project layout
```
video-player/
  package.json, electron-builder.yml, vite.config.ts, tsconfig.json
  src/main/        index.ts, library/, metadata/, player/, subtitles/, sync/ (sidecar.ts, autoSync.ts), db/, paths.ts
  src/preload/     index.ts (contextBridge API)
  src/renderer/    App.tsx, wall/, search/, player/ (PlayerOverlay, SubtitleView, SyncPanel), settings/
  src/shared/      types.ts, ipc channels
  sidecar/         vp_sync/, tests/, hooks/, requirements*.txt + constraints.txt (every package pinned), build.spec (venv: sidecar/.venv, Python 3.12)
  scripts/         fetch-vendor.mjs, make-fixtures.mjs, setup-sidecar.mjs, make-/publish-third-party.mjs (the mirror)
  vendor/          mpv, ffmpeg (fetched from our third-party mirror release, gitignored; pinned in vendor/manifest.json)
  tests/           unit (vitest), e2e (Playwright-Electron), fixtures/
  docs/            PROJECT_PLAN.md, SHORTCUTS.md (every key and gesture)
  .github/         workflows/checks.yml (CI: typecheck + unit tests on Windows)
```

## Milestones
| # | Milestone | Main skills | Status |
|---|---|---|---|
| 1 | **Scaffold:** electron-vite + React + TS, `fetch-vendor` script, SQLite schema, type-safe IPC | `electron`, `electron-skills`, `vite`, `release-windows` (vendor) | ✅ done |
| 2 | **Library:** folder picker, scan and watch, ffprobe, movie and TV filename parse, TMDB movies + shows + cache, thumbnail fallback | `ffmpeg`, `test-media-fixtures` | ✅ done |
| 3 | **Infinite wall:** poster wall on Home, menu drawer (Search · Home · Settings), Settings page, bottom-left info card | `infinite-wall`, `animation-performance`, `apple-design`, `vercel-react-best-practices` | ✅ done |
| 4 | **Playback:** mpv embed + IPC, overlay window, controls, track pickers, volume boost, resume, show page (season/episode picker, Play / Continue / Restart) | `mpv-ipc`, `apple-design`, `emil-design-eng` | ✅ done |
| 5 | **Subtitles:** auto-match files, Apple TV renderer, style settings, OpenSubtitles search | `subtitle-formats`, `apple-design` | ✅ |
| 6 | **Manual sync:** the app's own subtitle reader (parse, extract embedded), G/H hotkeys, offset slider, sync-to-line card, reset, synced export | `subtitle-formats` | ✅ |
| 7 | **Auto sync:** speech-detection sidecar (ffsubsync) → confidence check → player card and A key → PyInstaller packaging (no Whisper, no cuts) | `subtitle-sync-ml`, `test-media-fixtures` | ✅ |
| 8 | **Search:** overlay with titles-first ranking, chips, 16:9 cards, empty-state rows, back-to-search | `netflix-search` | ✅ |
| 9 | **Polish:** fixes from real use: Esc and click in the player, the line over the video, "Ends at" time, menu button in search | `mpv-ipc`, `systematic-debugging`, `apple-design` | ✅ |
| 10 | **Packaging and publishing:** Cinewall name and logo, MIT licence, NSIS installer (unsigned, with an install note), first-run setup, About and notices, updates from GitHub Releases that people choose to install, one-command draft releases (design: `docs/superpowers/specs/2026-11-05-milestone-10-packaging-design.md`) | `release-windows` | ✅ |
| 11 | **Stream to your phone:** paired home-network server, phone page with the wall, Resume and search, direct/remux/transcode playback, subtitles, tray (design: `docs/superpowers/specs/2026-12-05-iphone-streaming-design.md`) | `phone-streaming`, `ffmpeg`, `electron` | ✅ |

After milestone 10: **picture in picture** (P, or the button left of Audio): the app window becomes a small, always-on-top, draggable 16:9 player (design: `docs/superpowers/specs/2026-11-22-picture-in-picture-design.md`). ✅ Released in 1.2.0.

**Releases:** 1.0.0, 1.1.0 (aspect ratio, C), 1.2.0 (picture in picture; published 2026-11-28, the first update delivered to installed copies through GitHub).

**Third-party mirror and CI (with 1.2.0):** FFmpeg-Builds deleted the build we ship, so mpv and FFmpeg, with all their source, now live in the pre-release `third-party-2026-11` in this repo. `fetch-vendor`, the About source link and the notices point there; it must never be marked latest. GitHub Actions runs typecheck and unit tests (with the sidecar venv, which the notices test reads) on every push to `main` and every PR. Python packages are now pinned in full (`sidecar/constraints.txt`), since a fresh venv drifted from the shipped build.

Every milestone follows the same flow: `brainstorming` → `writing-plans` → `executing-plans` with `test-driven-development` → `verification-before-completion` → `requesting-code-review` / `/code-review`.

## Verification
- **Unit (Vitest):**
  - tile→movie mapping, with no adjacent duplicates for n = 1–60
  - subtitle parsing and encodings
  - offset maths
  - filename parsing
  - search ranking
- **Sidecar (pytest):** on the TTS speech fixture, shifted (+3.2 s, −7.5 s) and drifted (24/23.976, 23.976/25, 25/23.976) subtitles must recover with median cue error < 100 ms and p95 < 300 ms. A subtitle from another film and a 6-line subtitle must return `NO_MATCH`. The built exe syncs too.
- **E2E (Playwright-Electron):**
  - the fixture library fills the wall
  - arrow keys move focus
  - search returns the expected card
  - playback starts
  - the subtitle overlay shows the correct cue at a known time
- **Manual checks:**
  - HEVC/AV1/DTS files play
  - 200 % volume is clean
  - G/H offsets work
  - auto sync on a real film: a subtitle a few seconds off and one made for the other framerate; a 2-hour film in under ~90 s without playback stutter
  - the wall holds 60 fps in the DevTools Performance panel
  - the pre-release smoke test in `release-windows` passes
