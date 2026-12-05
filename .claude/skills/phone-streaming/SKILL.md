---
name: phone-streaming
description: Stream to your phone (milestone 11): the paired home-network HTTP server in src/main/stream/*, pairing and device tokens, play modes (direct / remux / transcode) and ffmpeg HLS sessions, WebVTT subtitles, the tray and keep-awake, and the phone page in src/renderer/phone/* that runs in iPhone Safari. Use for any work on streaming, the phone page, the tray, or iPhone playback bugs.
---

# Stream to your phone

Design: `docs/superpowers/specs/2026-12-05-iphone-streaming-design.md`. Plan: `docs/superpowers/plans/2026-12-05-milestone-11-phone-streaming.md`.

## Shape

- **Off by default.** `stream.enabled` / `stream.port` settings. When on, `node:http` listens on 0.0.0.0:48080 (`VP_STREAM_PORT` overrides in dev builds; `0` = any free port, used by E2E). A taken port turns streaming off with "Port N is in use".
- `src/main/stream/`:
  - `setup.ts` wires everything; `service.ts` = the `stream` IPC domain (`status`, `setEnabled`, `newCode`, `forget`) and the `stream.changed` event.
  - `server.ts` routes: `/pair`, `/api/wall|search-docs|title|play|progress|session/:id`, `/art/...`, `/media/<22-char session id>/<name>`, then static files.
  - `pairing.ts`, `address.ts` (LAN address for the QR; skips virtual/VPN adapters and 169.254), `phoneApi.ts` (`preparePlay`, `forPhone` URL rewrite), `static.ts`.
  - `playMode.ts`, `encoders.ts`, `hls.ts`, `sessions.ts`, `vtt.ts`, `probeTracks.ts`, `awake.ts`.
- `src/main/tray.ts` (pure rules) + `traySetup.ts` (the Electron tray). `src/main/index.ts` owns close-to-tray, `--tray` start, and the idle update install.

## Pairing and the device token

- The QR holds `http://<lan-ip>:<port>/pair?code=<code>`. One in-memory code, 10 minutes, single use; `status()` makes a fresh one when it expires.
- `/pair` swaps the code for a 32-byte base64url token, sets the `cw_device` cookie and redirects to `/?d=<token>`. The DB (`stream_devices`, migration 5) stores only its SHA-256.
- **The token stays in the page address on purpose.** A Home Screen app has its own cookie jar, and Add to Home Screen saves the current address. The phone page never calls `pushState`/`replaceState`, and the manifest has **no `start_url`** (that would drop the token). `withToken()` in `phone/api.ts` adds `?d=` to API and artwork URLs.
- `/media/` needs no device: the session id (22 random characters) is the secret, because iOS's player doesn't send our query string to segment URLs.
- When a phone pairs, `onPaired` → `service.refresh()` so Settings lists it at once. Forget deletes the row; the next request gets the 401 page.

## Play modes (`planPlayback` on the stored `probe_json`)

| Mode | When | How |
|---|---|---|
| direct | mp4/mov, h264 or hevc (not `hev1`, not 10-bit h264), first audio track aac/ac3/eac3/mp3, **and no text subtitle** | `/media/<id>/file` with Range |
| remux | any other container with h264/hevc video, or a direct title with a text subtitle | ffmpeg `-c copy` → fMP4 HLS EVENT playlist; HEVC gets `-tag:v hvc1`; audio transcoded to AAC when needed |
| transcode | anything else | H.264 with the first working encoder (nvenc → qsv → amf → mf → libopenh264), 1080p cap (720p for mf/openh264), keyframe forced every 6 s, our own VOD playlist |

- Transcode seeks restart ffmpeg at the requested segment (`-ss`, `-output_ts_offset`, `-start_number`) when a segment is before the run's start or more than 3 past what's been made. `ff-init.mp4` is copied to a stable `init.mp4`.
- Segment names are fixed (`init.mp4`, `seg<N>.m4s`, `index.m3u8`, `master.m3u8`, `file`, `sub<N>.vtt|m3u8`). `isMediaName` rejects anything else.
- One stream at a time: a new play ends the previous session. Sessions also end after 10 minutes idle, or when the server stops (`stop()` ends sessions *before* awaiting close, or a running ffmpeg keeps it open). A transcode below 1.0× speed for 30 s fails with "too heavy". `cleanStale` empties `cache/stream` at startup.

## Subtitles

- Text tracks only (image subtitles can't go to the phone). The same pick as the PC (`chooseTracks`), with the stored offset and scale applied (`vtt.ts`).
- **Always over HLS.** On a real iPhone, a directly played file fails with `MEDIA_ERR_SRC_NOT_SUPPORTED` (code 4) as soon as any `<track>` is attached, even a valid one-cue WebVTT. So `preparePlay` turns a direct plan into remux whenever the title has a text subtitle (`phonePlay.test.ts`); direct play is only for titles without one. Subtitles go as playlists in the master with `X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:0`, which matches the remux's media time (the copy keeps the source's timestamps). iOS ignores `DEFAULT=YES` while other renditions are `AUTOSELECT=YES` (it took a near-empty "English (Forced)" track, the first in its language), so `masterPlaylist` lists the chosen subtitle first and makes only it auto-selectable; with none chosen, none is. VTTs are made lazily on first request.
- **Online search from the phone** (`phoneSubtitles.ts`, `POST /api/subtitles/search|download`, `phone/SubtitleSheet.tsx`): "Subtitles…" on the title page and CC on each episode. The PC searches OpenSubtitles with its own login (never sent to the phone) through `subtitles/online.ts`, the same code as the PC player's search. A download is saved next to the video (never over a file) and saved as the title's subtitle (`title_prefs`), so the next play on either side shows it. It can't happen inside the iPhone's fullscreen player (a web page can't add buttons there): tap Done, download, Continue.

## The phone page (`src/renderer/phone/`)

- A third Vite entry (`phone.html`), never loaded in Electron. Built files are served from `out/renderer` by `static.ts` (an allowlist; dev builds proxy to Vite).
- **No `window.api`**, no `Wall.tsx`, `InfoCard`, `useSearchDocs` or `SearchOverlay` (enforced by `tests/unit/phoneBoundary.test.ts`). It reuses `WallEngine` (`tapToFocus`, `tileSize` options), `search/rank|query|rows`, `Backdrop`, `wall/text.ts`.
- Pages live in React state, never in the address.
- **iOS player rules** (`Player.tsx`): call `video.play()` synchronously inside the tap, before the fetch (gesture rule); leave out `playsInline` so it goes fullscreen; set `currentTime = startS` on `loadedmetadata` and retry until it lands; save progress only after that. "Landed" (`playback.ts` `placeStep`) needs `readyState >= 3` and no seek in flight: with a growing remux playlist Safari reports the target at `loadedmetadata`, then starts playing from the "live" edge near 0, so `playing`/`timeupdate` re-check it; leaving fullscreen (`webkitendfullscreen`) closes playback; progress every 10 s, on pause, and by beacon on `pagehide`.
- `touch-action: none` on the wall, `overscroll-behavior: none` on html/body, 44 px targets, safe-area insets.

## Tray and power

- While streaming is on, closing the window stops the player and hides to the tray (a one-time notice). Turning streaming off while hidden shows the window again.
- Packaged builds start with Windows (`--tray`, hidden) when streaming is on.
- `powerSaveBlocker` holds while media is requested and for 2 minutes after.
- Updates install quietly when the app sits in the tray with no stream; it relaunches to the tray.

## Tests

- Unit: `streamServer`, `streamService`, `streamSessions` (fake and vendor ffmpeg), `pairing`, `playMode`, `encoders`, `hls`, `vtt`, `probeTracks`, `phoneResume`, `phoneBoundary`, `phoneStatic` (needs `npx electron-vite build`; skips otherwise), `tray`, `awake`.
- E2E: `tests/e2e/stream.spec.ts` with WebKit + `devices['iPhone 15']` (`npx playwright install webkit`). WebKit on Windows can't play HLS, so it fetches the playlist and segments itself. With streaming on, closing the window doesn't quit: use `quitApp` from `pages.ts`.

## Real-iPhone checks (before a release that touches this)

1. Camera scan → Safari → Add to Home Screen; the icon opens straight into the library.
2. An MKV H.264 film plays, seeks and resumes.
3. An HEVC film plays.
4. A file that needs transcoding plays; a far seek works within about 5 s.
5. A `.synced.srt` shows at the synced timing.
6. Stop on the phone → Continue watching on the PC lands at the same spot, and the other way round.
7. An unpaired phone (another phone, or a private Safari tab) is refused.
8. With streaming on, closing the window leaves the tray icon; after a restart, Cinewall is in the tray.
