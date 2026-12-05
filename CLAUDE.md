# Cinewall

A Windows desktop player for local movie and TV folders. It has:
- an endless poster wall that pans in all directions, with tiles repeating when there are few titles
- a show page per TV show (season/episode picker; Play episode / Continue watching + Restart episode)
- Apple TV-style subtitles
- Netflix-style search
- auto subtitle sync to the speech in the audio (ffsubsync + WebRTC VAD; no speech recognition) plus manual offsets
- VLC-style volume boost to 200%
- streaming to a paired iPhone on the home network (a phone page in Safari; direct play, HLS remux or transcode)

**Stack:** Electron 45 + React 19/TypeScript (electron-vite) · mpv (child process, `--wid` embed, JSON IPC) · FFmpeg/ffprobe · SQLite (built-in `node:sqlite`) · TMDB · Python 3.12 sidecar (ffsubsync, WebRTC VAD) packaged with PyInstaller.

The full plan, with architecture, milestones and verification, is in [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md). Keep it up to date when decisions change. Skill details are in `required_skills.md`, which is local only and gitignored.

## Resuming work

- **Where we are:** the milestone table in `docs/PROJECT_PLAN.md` has a Status column. ✅ = merged into `main` and pushed. Start the next milestone without a ✅.
- **Each milestone** has a design doc (`docs/superpowers/specs/<date>-milestone-N-*-design.md`) and a plan (`docs/superpowers/plans/…`). Read the previous milestone's design doc before starting the next one; it records decisions and deferred items.
- **Flow per milestone:** `brainstorming` → design doc approved by the user → `writing-plans` → `executing-plans` on a `milestone-N-<name>` branch, test-first → a fresh reviewer on the whole branch → fix Critical/Important findings with a failing test first → full verification → update `CLAUDE.md` (commands, codebase map, gotchas) and the plan's Status column → fast-forward merge into `main` → push. Keep `CLAUDE.md` short: anything only one area needs goes in that area's skill or design doc.
- **Pushing:** the user has given standing permission to push `main` when a milestone is finished, fully tested, review-fixed and working as intended. Never push mid-milestone; never tag or publish releases without asking.

## Setup and commands (Windows, Node 24)

```
npm install
npm run fetch-vendor          # mpv + LGPL ffmpeg into vendor/ (pinned in vendor/manifest.json, from our third-party mirror release)
node scripts/make-fixtures.mjs  # test clips + fake movie/TV library (gitignored)
npm run dev                   # app with hot reload
npm run typecheck             # tsc for main/preload and renderer
npm test                      # Vitest unit + integration (uses vendor ffmpeg)
npm run test:e2e              # builds, then Playwright-Electron
npx playwright install webkit # once: the phone E2E (stream.spec.ts) uses WebKit with an iPhone viewport
npm run setup-sidecar         # sidecar/.venv (py -3.12) + requirements, every package pinned by constraints.txt
npm run test:sidecar          # pytest (speech fixtures need make-fixtures)
npm run build-sidecar         # PyInstaller → sidecar/dist/vp-sync/ (~58 MB)
npm run package               # installer in release/ (needs the sidecar build); nothing uploaded
npm run test:packaged         # tests release/win-unpacked
npm run make-notices          # regenerates THIRD_PARTY_NOTICES.md; fails if a licence text is missing
npm run release               # draft GitHub release; only with the user's permission (release-windows)
node scripts/make-third-party.mjs     # mpv/FFmpeg binaries + source into release/third-party/
node scripts/publish-third-party.mjs  # uploads them to the mirror pre-release; GH_TOKEN, user's permission only
```
- CI (`.github/workflows/checks.yml`, Windows): typecheck and unit tests on every push to `main` and every PR, with vendor, fixtures and the sidecar venv set up first. E2E stays local. CI has no status in `gh` here (not installed); read runs and failing tests from the public API: `actions/runs?head_sha=…`, then `check-runs/<id>/annotations`.
- Released: 1.3.1 (phone subtitles and resume fix) is the latest; 1.3.2 (phone picks the chosen subtitle) is on `main`.
- Stopping a background `npm run dev` task leaves its Electron app running (it then holds the phone port and the single-instance lock, so the installed app won't open). Kill the `electron`/`node` processes whose command line has `video-player` afterwards.
- Never point `npm run dev` at the real library after a migration that's not released yet: the installed app then refuses the newer database. Use `--user-data-dir`. The mirror pre-release `third-party-2026-11` must never be marked latest: installed copies update from the latest release.
- Adding or changing a key or gesture: update `docs/SHORTCUTS.md`.
- The app is called Cinewall; the repo, npm package and data folder stay `video-player`. Renaming the data folder would lose people's libraries and logins.
- `VP_FIRST_RUN=off` (dev builds only) skips first-run setup; `launchApp` sets it unless a test asks for setup. `VP_UPDATE_MODE=available|fail-check|fail-download` (dev builds only) feeds fake updates.
- The library DB is `%APPDATA%\video-player\library.db` (one per Windows user). `--user-data-dir=<dir>` points the app elsewhere; E2E tests always do.
- `VP_TMDB_MODE=fixtures` (dev builds only) reads `tests/fixtures/tmdb/*.json` instead of the network. Those fixtures are real TMDB responses; re-record with `TMDB_TOKEN=… node scripts/record-tmdb-fixtures.mjs`.
- `VP_STREAM_PORT=<n>` (dev builds only) sets the phone server's port; `0` = any free port (E2E).
- `VP_OPENSUBS_MODE=fixtures` (dev builds only) reads `tests/fixtures/opensubtitles/*.json`; `launchApp` in E2E sets it. Re-record searches with `OS_API_KEY=… OS_USERNAME=… OS_PASSWORD=… node scripts/record-opensubtitles-fixtures.mjs`.
- The user's TMDB key and OpenSubtitles login are entered in the app (stored encrypted with DPAPI). **Never write a TMDB key or token, or an OpenSubtitles key or password, to any file, commit or memory**; pass them through environment variables for one command only.

## Codebase map

- `src/shared/` — `api.ts` (the one IPC contract: `API`, `apiMethods`, `ApiEvents`), `appError.ts`, `library.ts` types (incl. `WallItem`), `normalize.ts`, `hash.ts` (FNV-1a).
- `src/main/` — `index.ts` wiring; `db/` (open + migrations via `PRAGMA user_version`; append new migrations, never edit old ones); `ipc.ts` (`registerDomain`); `library/` (parse, scan, watch, queue, queries, show progress, service, `setup.ts` Electron wiring); `metadata/` (TMDB client, credential, scoring, matching); `images/` (WebP cache, `poster://` URLs); `media/` (ffprobe, quick hash, ffmpeg); `player/` (`mpvIpc` client, `launch` spawn + Win32 raise via koffi (`user32` = the shared koffi load), `service` = `PlayerService`, `overlay` window, `titlePrefs`, `resume`, `tracks` incl. the subtitle pick and `preferSynced`, `subtitleDelay` = stored offset → mpv `sub-delay`, `pip` geometry + `pipWindow` = picture in picture (the main window floats; `win32Frame` takes its frame off)); `subtitles/` (`match` finds files next to a video, `decode` UTF-8 copies for mpv, `cue` mpv line → `Cue`, `parse` the app's own SRT/VTT/ASS reader, `extract` embedded text tracks via ffmpeg, `srt` writer, `export` synced files, `transforms` stored offsets, `styleStore` global + per-title style, `openSubtitles` client, `online` = search + download for any video (PC player and phone), `osHash`, `download`, `setup.ts` = the `subtitles` IPC domain); `sync/` (`sidecar` = the JSON-lines client, `autoSync` = the job: temp SRT → measure → `subtitles/showSynced.ts`, which manual export shares); `updates/` (`service` = the offer rules, `adapter` = electron-updater or fixtures, `setup` = wiring and timers); `firstRun.ts` (when setup shows, plus `openLink`: the renderer asks for links by id from `shared/links.ts`); `broadcast.ts` sends events to every window; `stream/` = Stream to your phone (paired HTTP server, `sessions` = ffmpeg HLS runs, `pairing`, `playMode`, `phoneApi`; see `phone-streaming`); `tray.ts` rules + `traySetup.ts` (close to tray while streaming, start with Windows).
- `sidecar/` — Python auto sync helper: `vp_sync/` (`protocol`, `sync`, `signals`), `tests/`, `build.spec`. In dev main runs `sidecar/.venv/Scripts/python.exe -m vp_sync`; packaged, `resources/sidecar/vp-sync/vp-sync.exe` (`paths.ts` → `sidecarCommand`).
- `src/preload/index.ts` builds `window.api` from `apiMethods`. To add an endpoint: add it to `API` and `apiMethods`, then register a handler with `registerDomain`. Channel names are derived, never hand-written.
- `src/renderer/src/` — `App` (page state: home / settings, plus a title page over Home, the search overlay with back-to-search, and a black cover while playing), `nav/Menu` (top-left drawer), `pages/` (`Title`, `Settings`, `About`), `setup/` (`FirstRun`, `TmdbReminder`), `updates/` (`UpdateCard`, `useUpdates`), `search/` (pure `query`/`rank`/`chips`/`rows`/`gridNav`, unit-tested in Node; `SearchOverlay`, `SearchCard`, `useSearchDocs` over `library.searchDocs`), `wall/` (pure `mapping`/`geometry`/`physics`/`camera`, unit-tested in Node; `engine.ts` = imperative tile pool + rAF loop; `Wall.tsx` React shell, `InfoCard`, `Backdrop`).
- `src/renderer/phone/` — third renderer entry (`phone.html`), served to iPhone Safari by the stream server, never loaded in Electron: `PhoneApp`, `PhoneWall` (reuses `WallEngine`), `PhoneTitle`, `PhoneSearch`, `ResumeButton`, `Player`, `SubtitleSheet` (OpenSubtitles through the PC), `api.ts`. It must not use `window.api` (`phoneBoundary.test.ts`).
- `src/renderer/overlay/` — second renderer entry (`overlay.html`) for the player controls: `Overlay`, `ControlBar`, `TrackMenu`, `NextCard`, `SubtitleView` (+ pure `subtitleLayout`), `StylePanel`, `SearchPanel`, `SyncCard` (S: sync to a line), `OffsetPanel` (offset slider), `TimingNote`, `ConfirmCard`, `AutoSyncCard` (A: auto sync), `AspectLabel` (C: aspect ratio; list in `src/shared/aspect.ts`), `PipControls` + `usePipGestures` (P: picture in picture), `SeekBar`, `icons`. Subtitle timing maths shared by both sides is `src/shared/subtitleTiming.ts`. `src/renderer/src/components/SubtitleStyleControls` is shared by the style panel and Settings → Subtitles. Use `components/Select` for dropdowns, never a native `<select>`: Windows draws its list unstyled.

## Gotchas learned so far

- Electron launched with a file path (as Playwright does) reports `app.getAppPath()` = `out/main` and Electron's own version. Use `join(__dirname, '..', '..')` for the dev root and `package.json` for the version.
- Saving TMDB rows uses upsert, never `INSERT OR REPLACE`: REPLACE deletes first and `ON DELETE SET NULL` unlinks matched videos.
- Git converts files to CRLF on checkout here (`core.autocrlf=true`). Edit with the Edit tool. Shell `sed`/heredoc edits keep mangling backslashes and CRLF text.
- E2E: reach pages with `goTo(win, 'Settings')` from `tests/e2e/pages.ts`. Fixture TMDB mode serves one placeholder image for every TMDB poster, so blue tiles in screenshots are expected.
- Wall keys are handled on `window` and ignored inside `nav`/inputs. Anything that leaves focus in the closing drawer swallows the next key, so menu picks move focus out at once.
- Picture in picture strips the main window's frame through Win32, so while floating the overlay follows `getBounds()`, not `getContentBounds()`. E2E: Playwright mouse moves are in page coordinates, so a drag that moves the window shifts later moves on screen (see `pip.spec.ts`).
- mpv draws into the main window with `--wid`, but Chromium's child windows sit above it: `launch.ts` raises mpv's window with `SetWindowPos` (koffi). Don't remove that call; see `mpv-ipc`.
- The player overlay window exists (hidden) from startup. In E2E, pick the main window by URL (`!url.endsWith('overlay.html')`), never `getAllWindows()[0]`, and close the app with `closeApp(app)` from `pages.ts`: Playwright's `app.close()` stalls while mpv is quitting. Right after launch the overlay's URL is still empty, so it can't be told apart by URL yet. Every spec calls `toSecondDisplay(app)` after `firstWindow()` so test windows stay off the user's primary monitor.
- mpv's `sub-codepage=auto` garbles cp1252/cp1256 subtitles, so files go to mpv as UTF-8 copies (`subtitles/decode.ts`). Text subtitles are drawn by the overlay (`sub-visibility=no`), never by mpv.
- E2E player tests: faded controls take no clicks (move the mouse first), and a seek sent before mpv has opened the file is dropped (wait for the position to move first). Esc never closes the player: use `closeWithX` from `pages.ts`.
- The app has no menu (`Menu.setApplicationMenu(null)`, so no F11, Ctrl+R or Ctrl+Shift+I). Don't bring back a menu bar: it sits in the client area mpv fills, and `getContentBounds()` starts below it and updates late, which puts a line across the video.
- Auto sync E2E needs `sidecar/.venv` and the speech fixtures (it skips without them). `speech.mkv` syncs in ~0.25 s, too fast to act during the card: tests that cancel or press keys mid-sync use `speech-long.mkv`. English audio means subtitles start off: pick one before pressing A.
- Electron 45 doesn't download its binary during `npm ci` (CI has no `node_modules/electron/dist/`). Don't read files from there in scripts or unit tests; Electron's licence comes from `node_modules/electron/LICENSE`.
- After changing a sidecar package, refresh `sidecar/constraints.txt` with `pip freeze` and `docs/third-party-sidecar.md`, or CI's notices test fails on the mismatch.
- Phone page: the device token stays in the page address (`?d=`), because Add to Home Screen saves the address and a Home Screen app has its own cookie jar. Never `pushState`/`replaceState` there, and keep `start_url` out of `manifest.webmanifest`.
- With streaming on, closing the main window hides it to the tray instead of quitting: E2E that turn streaming on quit with `quitApp` from `pages.ts`.
- The vendor ffmpeg is an LGPL build: no x264/x265 encoders (fixtures use mpeg4/VP9), but it has libwebp and librsvg. TMDB SVG logos rasterize badly, so PNG logos are preferred.

## Skill routing

Project skills live in `.claude/skills/`. Before starting the matching kind of work, invoke the listed skill by name. Don't wait for it to trigger on its own.

| Task | Skills to use |
|---|---|
| Starting a new feature or milestone | `brainstorming` → `writing-plans` |
| Implementing a plan | `executing-plans` (inline) or `subagent-driven-development` (parallel tasks) |
| Any feature or bugfix code | `test-driven-development` |
| Any bug, failing test or unexpected behavior | `systematic-debugging` |
| Before saying work is done | `verification-before-completion` |
| End of a milestone | `requesting-code-review`, then `/code-review` and `/security-review` |
| Code structure getting messy | `improve-codebase-architecture`, `/simplify` |
| Electron main/preload/windows | `electron` |
| mpv process, player/overlay windows, playback controls, tracks, volume boost | `mpv-ipc` |
| Subtitle parsing, encodings, auto-matching, offsets, manual sync, export, Apple TV renderer | `subtitle-formats` |
| Python sidecar, auto sync (ffsubsync, speech detection only), sync accuracy | `subtitle-sync-ml` |
| Home-screen poster wall | `infinite-wall` |
| Search overlay and ranking | `netflix-search` |
| Stream to your phone: server, pairing, HLS sessions, phone page, tray | `phone-streaming` |
| Test media, fixtures, running test suites | `test-media-fixtures` |
| Vendor binaries, packaging, installer, signing, licenses, releases | `release-windows` |
| Any IPC endpoint (renderer ↔ main) | `electron-skills` |
| Build config (`vite.config.ts`, electron-vite) | `vite` |
| React components and state | `vercel-react-best-practices`, `vercel-composition-patterns` |
| Visual design of any screen | `frontend-design` + `apple-design`; then audit with `impeccable` and `web-design-guidelines` |
| Overall art direction, palette, type | `design-taste-frontend` (use its app-screen rules, not the landing-page ones) |
| Player overlay and subtitles look (Apple TV feel) | `apple-design`, `emil-design-eng` |
| Wall panning, momentum, drift, focus zoom | `animation-performance`, `apple-design` |
| Transitions and motion polish | `improve-animations`, then `review-animations` |
| Framer Motion code (only if adopted) | `framer-motion` |
| ffmpeg/ffprobe commands: probe, thumbnails, subtitle or audio extraction | `ffmpeg` (ignore its Remotion-specific parts) |
| Unit tests | `vitest` |
| End-to-end tests of the Electron app | `playwright-best-practices` (Electron section) |
| Keyboard navigation, contrast, subtitle readability | `accessibility` |
| Renderer speed, frame budget, memory | `performance`, `animation-performance` |
| Launching the app or taking screenshots to check UI | `/run` |

Project-specific skills are the source of truth for their area: `mpv-ipc`, `subtitle-formats`, `subtitle-sync-ml`, `infinite-wall`, `netflix-search`, `phone-streaming`, `test-media-fixtures` and `release-windows`. When an implementation decision changes, update the matching skill and `docs/PROJECT_PLAN.md` in the same commit.

## Conventions
- Never overwrite a user's original subtitle file. Save synced output as `<movie>.<lang>[.sdh|.forced].synced.srt` (`subtitles/export.ts`); replace an existing synced file only after asking.
- Third-party binaries (mpv, ffmpeg) go in `vendor/`, which is fetched by a script and gitignored.
- Commit `.claude/skills/` and `skills-lock.json`. Restore skills with `npx skills experimental_install`. The eight project-specific skills aren't in the lock file; they live only in this repo.
- Commit at sensible checkpoints. Push only as described in "Resuming work" (end of a finished milestone); **never tag or publish without the user's explicit permission**.
