# Stream to iPhone (Milestone 11) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the user browses the whole Cinewall library on their iPhone over home Wi-Fi and watches in the iPhone's own player. The PC serves it, converts files on demand, and shares progress.

**Architecture:**
- **Server:** a `node:http` server in the Electron main process (`src/main/stream/`). It is opt-in and gated by pairing.
- **Phone page:** served by that server. It is a third renderer entry (`src/renderer/phone.html`) that reuses the wall engine and the search modules.
- **Video:** each file plays one of three ways:
  - **Direct:** the file itself, with byte ranges.
  - **Remux:** ffmpeg copies the video into an HLS EVENT playlist that ffmpeg writes itself.
  - **Transcode:** ffmpeg encodes H.264 with a keyframe forced every 6 s, behind a VOD playlist of our own, and restarts ffmpeg when the phone seeks.
- **Subtitles:** WebVTT, made from the app's own parser plus the stored offset.
- **PC side:** a tray, start at login, close to tray, idle updates, and keeping the PC awake while streaming.

**Tech Stack:** Electron 45, `node:http`, `node:sqlite`, vendor ffmpeg/ffprobe (fMP4 HLS), React 19 (phone page), Vitest, Playwright (Electron + WebKit iPhone emulation). One new runtime dependency: `qrcode` (MIT).

**Spec:** `docs/superpowers/specs/2026-12-05-iphone-streaming-design.md`. Read it first; this plan argues from it.

**Branch:** `milestone-11-phone-streaming` from `main`. Commit after every task. Never push mid-milestone.

## Global Constraints

**Off by default; who can reach it**
- Streaming is **off by default**. The server listens only while `stream.enabled` is `true`. With streaming off, closing the window quits the app, as today.
- Unpaired requests get only the "pair this phone" page (HTTP 401): no library data, artwork or media.
- **Never send** settings, secrets, the TMDB key, OpenSubtitles details or file-system paths to the phone. Phone JSON is built from an allowlist.

**Files**
- Never write to the user's video or subtitle files.
- Converted output lives only under `<userData>/cache/stream/<sessionId>/`. It is deleted when a session ends, after 10 minutes with no requests, when streaming is turned off, and on startup.

**Pairing**
- Pairing codes: 10 minutes, single use.
- Device tokens: 32 random bytes, base64url. Only their SHA-256 is stored.
- Media session ids: 16 random bytes, base64url.

**Network**
- Default port `48080` (setting `stream.port`).
- Plain HTTP, listening on `0.0.0.0` only while enabled.

**Playback rules**
- **Direct play:** container `mov,mp4,m4a,3gp,3g2,mj2` (ffprobe's `format_name`), video `h264` or `hevc`, and audio `aac`, `ac3`, `eac3` or `mp3`.
- **Remux:** video `h264` or `hevc` in any other container.
- **Transcode:** anything else.
- **Audio:**
  - Copy `aac`, `ac3` and `eac3`.
  - Convert anything else to AAC stereo at 192 kb/s.
  - Use one audio track: the one the PC would pick.
- **HEVC** output is tagged `hvc1`.
- **Transcode output:**
  - H.264, capped at 1080p (720p when the encoder is `h264_mf` or `libopenh264`).
  - `maxrate` 8 Mb/s at 1080p, 4 Mb/s at 720p.
  - Encoder order: `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf`, `libopenh264`.
- **Speed check:** if ffmpeg's reported speed stays below `1.0` for 30 s, the session fails with "This title is too heavy to convert on your PC".
- `SEGMENT_S = 6`.
- **Image subtitles** (`hdmv_pgs_subtitle`, `dvd_subtitle`, `dvb_subtitle`) are never offered.
- **Subtitle timing:** apply `offset_s` and `scale` from `subtitle_transforms` (`Transform` from `@shared/subtitleTiming`). `segments_json` is never written by the app today, so it is ignored.
- **Progress** is saved only through `savePosition` (`src/main/player/resume.ts`).

**PC behaviour**
- **Keep the PC awake** (`powerSaveBlocker` `'prevent-app-suspension'`) from the first media request until 2 minutes after the last.
- **One phone stream at a time:** a new play request ends the previous session. The PC player and the phone never stop each other.

**Copy**
- The Settings section title is **"Stream to your phone"**.
- Firewall note: "If your phone can't connect, allow Cinewall on Private networks in Windows Firewall, and make sure your Wi-Fi is set to Private."
- Unpaired page: "Pair this phone from Cinewall → Settings → Stream to your phone on your PC."
- **Tray menu:** Open Cinewall · Streaming (checkbox) · Quit.

**Project rules**
- DB changes are appended migrations only (`src/main/db/migrations.ts`).
- Follow `CLAUDE.md`: edit with the Edit tool (CRLF). IPC endpoints go through `API` + `apiMethods` + `registerDomain`. Use `components/Select` for dropdowns. In E2E, `closeApp` and `toSecondDisplay`.

## Review Focus

1. **The PC has several network adapters** (Hyper-V `vEthernet`, VPN, VirtualBox), so the QR code could show an address the phone can't reach. Expected: the private-range Wi-Fi or Ethernet IPv4 is chosen. Test in Task 6 (`lanAddress`).
2. **The phone presses Play on a title whose file is missing** (`missing_since` set, or the drive unplugged). Expected: a clear "This file isn't available on your PC right now" (HTTP 404 with JSON `{ error }`), not a hang or a 500. Test in Task 7.
3. **The phone locks, Safari is closed mid-transcode, or streaming is switched off mid-play.** Expected: ffmpeg is killed and the temp folder deleted (idle expiry, or the server stopping). Test in Task 5 (sessions) and Task 7 (server `stop`).
4. **Paths with spaces or non-ASCII characters** (`Amélie (2001).mp4`), and crafted media URLs such as `/media/<id>/../../library.db`. Expected: ffmpeg gets the path as one argument (never through a shell), and segment names must match `^(init\.mp4|seg\d{1,6}\.m4s|index\.m3u8|master\.m3u8|file|sub\d{1,2}\.(vtt|m3u8))$`. Test in Task 7.
5. **The port is already in use** (a second copy of something, or another app). Expected: Settings shows "Port 48080 is in use", streaming stays off and nothing crashes. Test in Task 7 (server) and Task 9 (service status).

---

### Task 1: Track lists from ffprobe, and one shared track choice

The PC picks audio and subtitles from mpv's `track-list`. The phone has no mpv, so the same `Track[]` is built from the stored `probe_json`, and the choice logic is pulled out of `PlayerService` so both sides use it.

**Files:**
- Create: `src/main/stream/probeTracks.ts`
- Modify: `src/main/player/tracks.ts` (add `chooseTracks`), `src/main/player/service.ts:309-316` (use `chooseTracks`)
- Test: `tests/unit/probeTracks.test.ts`, `tests/unit/tracks.test.ts` (add cases)

**Interfaces:**
- **Produces** `probeToTrackList(probeJson: string, externals: LoadedSub[]): unknown[]`, the mpv-shaped list that `toTracks` already accepts:
  - **Ids:** for each audio and subtitle stream in stream order, `id` = 1-based per-type index. External subtitle files come after the embedded ones, numbered on.
  - **Fields:** `type` (`'audio'|'sub'`), `lang` (`tags.language`), `title` (`tags.title`), `codec` (`codec_name`), `'ff-index'` (`stream.index`), `default`, `forced` and `'hearing-impaired'` from `disposition`, `'demux-channel-count'` (`channels`), `external: true` and `'external-filename'` for files.
- **Produces** `chooseTracks(p: { audio: Track[]; subs: Track[]; prefs: TitlePrefs; ctx: Omit<PickContext, 'audioLang'>; originalLang: string | null }): { audio: Track | null; sub: Track | null }`. It is the same logic as `service.ts:312-316`:
  1. `pickTrack(audio, prefs.audio)`, else the default audio track, else the first.
  2. `audioLang` is that track's `lang`, else `originalLang`, else `ctx.userLang`.
  3. Then `preferSynced(subs, pickSubtitle(...))`.

- [ ] **Step 1: Write failing tests**
  - `probeTracks.test.ts › maps an mkv's streams to toTracks input`:
    - **Input:** a probe JSON with video(0), audio eng 6ch default(1), audio jpn(2), subrip eng forced(3) and PGS eng(4), plus one external `{path:'C:/m/Film.en.synced.srt', lang:'en', kind:'plain', format:'srt', synced:true}`.
    - **Expect** `toTracks(probeToTrackList(json, [ext]), [ext])` to give:
      - audio ids `[1,2]`, with labels `'English 5.1'` and `'Japanese'`
      - subs ids `[1,2,3]`
      - sub 1: `kind:'forced'`, `key:'embedded:3'`
      - sub 2: `image:true`
      - sub 3: `external:true`, `synced:true`, `key` starting `'file:'`
  - `tracks.test.ts › chooseTracks matches the player's rule`:
    - With empty prefs, Japanese default audio, `userLang:'en'`, and subs = [embedded eng plain, external eng `.synced` plain]: `sub` is the synced external.
    - With `prefs.subtitle:'off'`: `sub` is null.

- [ ] **Step 2: Run** `npx vitest run tests/unit/probeTracks.test.ts tests/unit/tracks.test.ts`. Expected: FAIL (missing exports).

- [ ] **Step 3: Implement `probeToTrackList` and `chooseTracks`.** Replace the inline logic at `service.ts:312-316` with a `chooseTracks` call. Behaviour must not change.

- [ ] **Step 4: Run** `npx vitest run tests/unit/probeTracks.test.ts tests/unit/tracks.test.ts tests/unit/playerService.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `refactor(player): chooseTracks shared with streaming; track lists from ffprobe`.

---

### Task 2: How a file plays, and which H.264 encoder works

**Files:**
- Create: `src/main/stream/playMode.ts`, `src/main/stream/encoders.ts`
- Test: `tests/unit/playMode.test.ts`, `tests/unit/encoders.test.ts`

**Interfaces:**
- **Produces** `type PlayPlan = { mode: 'direct' | 'remux' | 'transcode'; video: 'copy' | 'h264'; videoCodec: string; audioIndex: number | null; audio: 'copy' | 'aac'; hevc: boolean }`.
- **Produces** `planPlayback(probeJson: string, audioIndex: number | null): PlayPlan`.
  - `audioIndex` is the ffmpeg audio-relative index (`0:a:<n>`), from `audioStreamIndex`. Direct play is only possible when the chosen audio is the file's first audio track, so index 0 or null.
  - The values come from Global Constraints.
- **Produces** `ENCODER_ORDER = ['h264_nvenc','h264_qsv','h264_amf','h264_mf','libopenh264'] as const`.
- **Produces** `type Encoder = (typeof ENCODER_ORDER)[number]`.
- **Produces** `createEncoderProbe(test: (enc: Encoder) => Promise<boolean>): { pick(): Promise<Encoder | null> }`. It tries each encoder in order once and caches the first success, or `null`.
- **Produces** `ffmpegEncoderTest(ffmpegPath: string): (enc: Encoder) => Promise<boolean>`. It runs `-hide_banner -f lavfi -i testsrc2=s=256x144:d=0.5 -c:v <enc> -f null -` and is true on exit 0, with a 10 s timeout.
- **Produces** `outputHeight(encoder: Encoder, sourceHeight: number | null): number`. The result is `min(source, 1080)`, or `min(source, 720)` for `h264_mf` and `libopenh264`. Unknown source → the cap.

- [ ] **Step 1: Write failing tests** (`playMode.test.ts`). Probe JSON is built inline. Expect:
  - **MP4:** `h264` + `aac`, index 0 → `{mode:'direct', video:'copy', audio:'copy'}`.
  - **MP4:** `h264` + `dts` → `{mode:'remux', audio:'aac'}`.
  - **MKV:** `hevc` + `eac3` → `{mode:'remux', hevc:true, audio:'copy'}`.
  - **MP4:** `h264` + `aac`, with audio index 1 chosen → `mode:'remux'`.
  - **AVI/MP4:** `mpeg4` → `{mode:'transcode', video:'h264'}`.
  - **MKV:** `vp9` + `opus` → `{mode:'transcode', audio:'aac'}`.
  - **No audio stream:** `audioIndex: null`, and the mode follows from the video alone.

- [ ] **Step 2: Write failing tests** (`encoders.test.ts`):
  - **First success wins:** `pick()` with a fake `test` that fails nvenc and qsv and passes amf returns `'h264_amf'`.
  - **Cached:** a second `pick()` doesn't call `test` again.
  - **All fail:** `pick()` returns `null`.
  - **Output height:** `outputHeight('libopenh264', 2160) === 720`, `outputHeight('h264_nvenc', 2160) === 1080` and `outputHeight('h264_nvenc', 480) === 480`.
  - **Integration, vendor ffmpeg:** `ffmpegEncoderTest(vendorFfmpeg)('libopenh264')` resolves `true`.

- [ ] **Step 3: Run** `npx vitest run tests/unit/playMode.test.ts tests/unit/encoders.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** both files. Use `execFile` with an argument array, never a shell.

- [ ] **Step 5: Run the same command.** Expected: PASS.

- [ ] **Step 6: Commit** `feat(stream): decide direct, remux or transcode; find a working H.264 encoder`.

---

### Task 3: WebVTT with stored timing

**Files:**
- Create: `src/main/stream/vtt.ts`
- Test: `tests/unit/vtt.test.ts`

**Interfaces:**
- **Consumes:**
  - `ParsedCue` and `readSubtitleFile` (`subtitles/parse`)
  - `extractSubtitle` (`subtitles/extract`)
  - `Transform` (`@shared/subtitleTiming`); check that module for the existing cue-time function, and reuse it if there is one
  - `subtitle_transforms` rows
- **Produces** `writeVtt(cues: ParsedCue[], t: Transform, opts: { hls: boolean }): string`.
  - The output starts with `WEBVTT`.
  - With `hls`, the next line is `X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000`.
  - Times are `HH:MM:SS.mmm`.
  - Cues that end before 0 after the transform are dropped; starts below 0 are clamped to 0.
  - Italic cues are wrapped in `<i>…</i>`.
  - `top` cues get `line:0`.
  - `&`, `<` and `>` are escaped.
- **Produces** `transformFor(db: Db, videoId: number, key: string): Transform`, from `subtitle_transforms.scale` and `offset_s`. The default is `{ scale: 1, offset: 0 }`.
- **Produces** `subtitleVtt(p: { db: Db; videoId: number; videoPath: string; track: Track; ffmpegPath: string; cacheDir: string; hls: boolean }): Promise<string>`.
  - **External files:** read with `readSubtitleFile`, using the original path from the `LoadedSub` the track came from.
  - **Embedded text tracks:** extract first.
  - **Image tracks:** throws.

- [ ] **Step 1: Write failing tests:**
  - **Offset:** `writeVtt([{start:1,end:2.5,lines:['Hi & bye'],italic:true,top:false}], {scale:1, offset:0.5}, {hls:false})` equals `'WEBVTT\n\n00:00:01.500 --> 00:00:03.000\n<i>Hi &amp; bye</i>\n'`.
  - **Dropped and clamped:** with offset -3, a cue at 1–2.5 is dropped, and a cue at 2–4 becomes 00:00:00.000 → 00:00:01.000.
  - **HLS header:** with `hls:true`, line 2 is the `X-TIMESTAMP-MAP` line.
  - **Scale:** with `scale` 1.001 and `offset` 0, a cue at 1000 s starts at `00:16:41.000`.
  - **Stored transform:** `transformFor` on an in-memory DB with a stored offset of -1.2 returns `{scale:1, offset:-1.2}`.

- [ ] **Step 2: Run** `npx vitest run tests/unit/vtt.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `src/main/stream/vtt.ts`.

- [ ] **Step 4: Run the same command.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(stream): WebVTT with the stored subtitle offset`.

---

### Task 4: HLS playlists and ffmpeg arguments

**Files:**
- Create: `src/main/stream/hls.ts`
- Test: `tests/unit/hls.test.ts`

**Interfaces:**
- **Consumes:** `PlayPlan`, `Encoder`, `outputHeight` (Task 2).
- **Produces** `SEGMENT_S = 6`.
- **Produces** `masterPlaylist(p: { video: string; subtitles: { name: string; lang: string | null; uri: string; default: boolean }[]; bandwidth: number; codecs: string }): string`.
  - Subtitles are an `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs"` group, with `AUTOSELECT=YES`, and `DEFAULT=YES` only on the default track.
  - The stream line is `#EXT-X-STREAM-INF:BANDWIDTH=…,CODECS="…"`, followed by `SUBTITLES="subs"` when there are subtitles.
- **Produces** `subtitlePlaylist(durationS: number, vttUri: string): string`: one segment for the whole film, `#EXT-X-PLAYLIST-TYPE:VOD`, ending with `#EXT-X-ENDLIST`.
- **Produces** `transcodePlaylist(durationS: number): string`, a VOD playlist:
  - `#EXT-X-VERSION:7`, `#EXT-X-TARGETDURATION:6`, `#EXT-X-MAP:URI="init.mp4"`
  - `ceil(duration/6)` segments `seg<n>.m4s`, the last one shorter, then `#EXT-X-ENDLIST`
- **Produces** `remuxArgs(p: { input: string; plan: PlayPlan; outDir: string }): string[]`:
  - `-i <input> -map 0:v:0 -map 0:a:<audioIndex>?`
  - `-c:v copy` (plus `-tag:v hvc1` for HEVC), and `-c:a copy`, or `-c:a aac -ac 2 -b:a 192k`
  - `-f hls -hls_time 6 -hls_playlist_type event -hls_flags temp_file -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_filename <outDir>/seg%d.m4s <outDir>/index.m3u8`
- **Produces** `transcodeArgs(p: { input: string; plan: PlayPlan; outDir: string; encoder: Encoder; height: number; startSegment: number }): string[]`:
  - **Seeking:** `-ss <startSegment*6>` before `-i`, plus `-output_ts_offset <startSegment*6>`.
  - **Scaling:** `-vf scale=-2:<height>`, using the `maxrate` from Global Constraints.
  - **Keyframes:** `-force_key_frames expr:gte(t,n_forced*6)` and `-g` large.
  - **Output:** `-f hls -hls_time 6 -hls_playlist_type vod -hls_segment_type fmp4 -start_number <startSegment> -hls_flags temp_file`, with segments `seg%d.m4s` and the playlist written to `<outDir>/ffmpeg.m3u8`. That file is ignored; our own playlist is served.
  - **Progress:** `-progress pipe:1 -nostats`.
- **Produces** `segmentOf(name: string): number | null` for `seg<n>.m4s`.
- **Produces** `codecsString(plan: PlayPlan, probeJson: string): string`. It joins the video and audio strings with a comma:

  | Track | `CODECS` string |
  |---|---|
  | H.264 output or copy | `avc1.640028` |
  | HEVC copy, Main | `hvc1.1.6.L120.90` |
  | HEVC copy, Main 10 (`pix_fmt` contains `10`) | `hvc1.2.4.L150.90` |
  | AAC | `mp4a.40.2` |
  | AC-3 | `ac-3` |
  | E-AC-3 | `ec-3` |

- [ ] **Step 1: Write failing tests:**
  - **Segment count:** `transcodePlaylist(13)` has 3 `#EXTINF` lines: `6.000000`, `6.000000` and `1.000000`, in that order, then `#EXT-X-ENDLIST`.
  - **Remux, HEVC:** `remuxArgs` contains `'-tag:v','hvc1'` and `'-c:a','copy'`.
  - **Remux, DTS:** `remuxArgs` contains `'-c:a','aac','-ac','2','-b:a','192k'`.
  - **Transcode seek:** `transcodeArgs` with `startSegment` 10 contains `'-ss','60'` before `'-i'`, `'-start_number','10'` and `'-output_ts_offset','60'`.
  - **Input path:** `transcodeArgs` keeps the input path `'C:/Movies/Amélie (2001).mp4'` as one element.
  - **Master playlist:** with one subtitle, it contains `TYPE=SUBTITLES` and `SUBTITLES="subs"`.
  - **Segment names:** `segmentOf('seg12.m4s') === 12`, and `segmentOf('../seg1.m4s') === null`.

- [ ] **Step 2: Run** `npx vitest run tests/unit/hls.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `src/main/stream/hls.ts`.

- [ ] **Step 4: Run the same command.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(stream): HLS playlists and ffmpeg arguments`.

---

### Task 5: Playback sessions (ffmpeg lifecycle, seeking, cleanup, speed check)

**Files:**
- Create: `src/main/stream/sessions.ts`
- Modify: `scripts/make-fixtures.mjs`. Add `media/h264.mp4` (libopenh264 + aac, 20 s) and `media/h264-ac3.mkv` (libopenh264 + ac3, 20 s) if they're not already there, and update the `test-media-fixtures` skill's list.
- Test: `tests/unit/streamSessions.test.ts` (unit tests with a fake spawner, plus integration tests on vendor ffmpeg and fixtures)

**Interfaces:**
- **Consumes:** Tasks 2–4.
- **Produces** `type Spawner = (args: string[]) => { onProgress(cb: (speed: number, outTimeS: number) => void): void; done: Promise<number>; kill(): void }`.
- **Produces** `realSpawner(ffmpegPath: string): Spawner`. It parses `speed=` and `out_time_us=` from `-progress pipe:1`.
- **Produces** `createSessions(deps: { root: string; spawn: Spawner; encoders: { pick(): Promise<Encoder | null> }; now: () => number; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout }): Sessions`, where:

```ts
type SessionInfo = { id: string; videoId: number; mode: PlayPlan['mode']; durationS: number; failed: string | null }
type Sessions = {
  // sourceHeight: the video's height (videos.height); the output height comes from outputHeight(encoder, sourceHeight).
  start(p: { videoId: number; input: string; durationS: number; plan: PlayPlan; probeJson: string; sourceHeight: number | null; subtitles: { name: string; lang: string | null; default: boolean; vtt: string }[] }): Promise<SessionInfo>
  // Resolves the file to serve for a request, or null (404). Waits up to 20 s for a segment that is being made.
  file(id: string, name: string): Promise<{ path: string; contentType: string } | null>
  get(id: string): SessionInfo | null
  end(id: string): Promise<void>
  endAll(): Promise<void>
  active(): boolean // any session touched in the last 2 minutes (for keeping the PC awake and for updates)
  cleanStale(): Promise<void> // deletes every folder under root
}
```

- **Session rules:**
  - **Starting:** `start` ends every other session first, then makes `<root>/<id>/`.
    - Each subtitle's `vtt` is written as `sub<i>.vtt`.
    - In HLS modes, `sub<i>.m3u8` (`subtitlePlaylist`) and `master.m3u8` are written too. The master uses `masterPlaylist`, with `video: 'index.m3u8'`, `codecsString` and bandwidth: 8 Mb/s for transcode, or the file's `format.bit_rate` for remux.
    - The phone's `src` is `/media/<id>/master.m3u8` for HLS and `/media/<id>/file` for direct.
  - **Direct:** `file(id,'file')` returns the original path. No ffmpeg runs.
  - **Remux:** runs `remuxArgs`. `file(id,'index.m3u8')` serves ffmpeg's growing playlist once it lists a first segment.
  - **Transcode:** picks the encoder; `null` fails the session with "No video encoder works on this PC". It serves `transcodePlaylist`.
    - When `seg<n>` is requested and not on disk, and `n` is more than 3 segments past what the running ffmpeg has written (or before its start), ffmpeg is killed and restarted at `n`.
  - **Speed check:** speed below 1.0 for 30 s in a row → `failed = 'This title is too heavy to convert on your PC'` and ffmpeg is killed.
  - **Idle expiry:** no `file()` call for 10 minutes → `end(id)`.
  - **Ending:** `end` kills ffmpeg and removes the folder (`rm -r`, `force`).

- [ ] **Step 1: Write failing unit tests** (fake spawner, fake timers):
  - **A new session ends the old one:** `start` twice → the first session's process is killed and its folder is gone.
  - **Seeking far restarts ffmpeg:** in transcode, after a start at segment 0, requesting `seg40.m4s` kills the process and spawns again with args containing `'-start_number','40'`.
  - **Seeking near doesn't:** requesting `seg2.m4s` doesn't restart.
  - **Speed check:** the fake reports speed 0.6 for 31 s of fake time → `get(id).failed` is the copy above, and the process is killed.
  - **Idle expiry:** after 10 min 1 s with no requests, the folder is deleted and `get(id)` is null.
  - **Crafted names:** `file(id, '../library.db')` → null. So is `file('nope', 'index.m3u8')`.
  - **Startup cleanup:** `cleanStale()` removes leftover folders.

- [ ] **Step 2: Write failing integration tests** (vendor ffmpeg; skip when fixtures are missing, like the other media tests):
  - **Remux:** `h264-ac3.mkv` → `index.m3u8` and `init.mp4` appear within 20 s, and `ffprobe` on `index.m3u8` reports `h264` and `ac3`.
  - **Transcode:** `h264_like.mp4` (mpeg4) with the encoder forced to `libopenh264` → `seg0.m4s` can be served, and ffprobe on `init.mp4` + `seg0.m4s` concatenated reports `h264`.

- [ ] **Step 3: Run** `node scripts/make-fixtures.mjs`, then `npx vitest run tests/unit/streamSessions.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** `src/main/stream/sessions.ts`.

- [ ] **Step 5: Run the same command.** Expected: PASS.

- [ ] **Step 6: Commit** `feat(stream): playback sessions with on-demand ffmpeg, seeking and cleanup`.

---

### Task 6: Pairing, devices and the LAN address

**Files:**
- Modify: `src/main/db/migrations.ts`. Append a migration with `stream_devices(id INTEGER PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, paired_at INTEGER NOT NULL, last_seen_at INTEGER)`.
- Create: `src/main/stream/pairing.ts`, `src/main/stream/address.ts`
- Test: `tests/unit/pairing.test.ts`, `tests/unit/streamAddress.test.ts`, `tests/unit/db.test.ts` (it expects the new `user_version`)

**Interfaces:**
- **Produces** `createPairing(db: Db, opts: { now: () => number; random: (n: number) => Buffer }): Pairing`:

```ts
type StreamDevice = { id: number; name: string; pairedAt: number; lastSeenAt: number | null }
type Pairing = {
  newCode(): { code: string; expiresAt: number } // replaces any earlier unused code; 10 min
  pair(code: string, name: string): { token: string } | null // single use; null if wrong/expired
  verify(token: string): StreamDevice | null // also updates last_seen_at (at most once a minute)
  list(): StreamDevice[]
  forget(id: number): void
}
```

- **Produces** `lanAddress(ifaces: ReturnType<typeof os.networkInterfaces>): string | null`.
  - It takes IPv4, non-internal addresses only.
  - Private ranges come first, in this order: `192.168/16`, then `10/8`, then `172.16/12`.
  - It skips adapters named like `/vEthernet|VirtualBox|VMware|Hyper-V|WSL|Tailscale|ZeroTier|VPN|Loopback/i`.
  - It falls back to any remaining IPv4 address, else `null`.

- [ ] **Step 1: Write failing tests** (`pairing.test.ts`):
  - **Wrong code:** `pair` with a wrong code returns null.
  - **Single use:** a code pairs once and is null the second time.
  - **Expiry:** a code used at 10 min + 1 ms returns null.
  - **Only one code:** `newCode()` invalidates the earlier code.
  - **Tokens:** `verify(token)` returns the device, and the DB holds no column equal to the token, only its SHA-256 hex.
  - **Forget:** after `forget(id)`, `verify` returns null.
  - **Token shape:** tokens are 43 base64url characters.

- [ ] **Step 2: Write failing tests** (`streamAddress.test.ts`):
  - **Adapters skipped:** with `{ 'vEthernet (WSL)': 172.29.0.1, 'Wi-Fi': 192.168.1.23, 'Tailscale': 100.64.0.2 }`, the result is `'192.168.1.23'`.
  - **Order:** with only `10.0.0.5` and `172.20.1.1` on `Ethernet`/`Ethernet 2`, the result is `'10.0.0.5'`.
  - **Nothing usable:** only internal addresses → `null`.

- [ ] **Step 3: Run** `npx vitest run tests/unit/pairing.test.ts tests/unit/streamAddress.test.ts tests/unit/db.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** the migration and both files. Use `crypto.randomBytes` in production and `timingSafeEqual` for the hash lookup.

- [ ] **Step 5: Run the same command.** Expected: PASS.

- [ ] **Step 6: Commit** `feat(stream): pairing codes, device tokens and the LAN address`.

---

### Task 7: The HTTP server and phone API

**Files:**
- Create: `src/shared/stream.ts` (phone ↔ server JSON types), `src/main/stream/server.ts`, `src/main/stream/phoneApi.ts`, `src/main/stream/static.ts`
- Test: `tests/unit/streamServer.test.ts`. It uses real HTTP on port 0, an in-memory DB with fixture rows, a fake `Sessions` and a temp static folder.

**Interfaces:**
- **Produces** in `src/shared/stream.ts`:

```ts
export type PhoneSubtitle = { label: string; lang: string | null; src: string; default: boolean }
export type PlayResponse =
  | { ok: true; sessionId: string; mode: 'direct' | 'hls'; src: string; startS: number; durationS: number; subtitles: PhoneSubtitle[] } // subtitles only for direct; HLS carries them
  | { ok: false; error: string }
export type PlayRequest = { key: string; videoId?: number; from?: 'resume' | 'start' }
export type ProgressRequest = { sessionId: string; positionS: number; ended?: boolean }
export type SessionStatus = { failed: string | null }
```

- **Produces** `toPhoneUrl(url: string): string`, which rewrites `poster://a/b/c?v=x` to `/art/a/b/c?v=x`. `phoneApi` applies it to every `posterUrl`, `backdropUrl` and `stillUrl`, including the ones nested in `seasons`.
- **Produces** `createStreamServer(deps: { db: Db; pairing: Pairing; sessions: Sessions; resolveArt(ref: PosterRef): Promise<string | null>; staticFiles: StaticFiles; preparePlay(req: PlayRequest): Promise<PlayResponse>; onProgress(videoId: number, positionS: number, durationS: number | null, ended: boolean): void; onMediaRequest(): void }): { listen(port: number): Promise<void>; stop(): Promise<void>; port(): number | null }`.
  - `listen` rejects with `AppError` code `PORT_IN_USE` on `EADDRINUSE`.
  - `stop` closes the server and calls `sessions.endAll()`.
- **Produces** `createStaticFiles(p: { dir: string | null; devUrl: string | null }): StaticFiles`, as `{ serve(path: string, res: ServerResponse): Promise<boolean> }`.
  - **What it serves:** only `/` (→ `phone.html`), `/assets/*`, `/phone-icon.png` and `/manifest.webmanifest`. Anything else returns false.
  - **Dev mode:** with `devUrl` set, it proxies those paths to the dev server.
- **Produces** `createPreparePlay(deps: { db: Db; ffmpegPath: string; cacheDir: string; sessions: Sessions; subtitleSettings: () => SubtitleSettings; findSubtitles: (video: { path: string; season: number | null; episode: number | null }) => Promise<ExternalSub[]> }): (req: PlayRequest) => Promise<PlayResponse>`.
  - `findSubtitles` is wired in `setup.ts` exactly as `PlayerService` calls it (`service.ts:192`: the user's language and the same extra folders, which include the download folder).
  - `subtitleSettings` reads the style store.
  - Art comes from the library's image cache: export `images` from `setupLibrary`'s return value for `resolveArt`. It resolves the title's main button (or `videoId`, `from`) exactly as `getTitle` does. Then:
  1. Missing files are refused.
  2. Tracks come from `probeToTrackList` and `chooseTracks`.
  3. The play mode comes from `planPlayback`.
  4. The VTTs are built for every text subtitle, with the chosen one as default.
  5. `sessions.start` is called.
  6. `startS` is the resume position (0 for `from:'start'`).
- **Add** `AppError` code `PORT_IN_USE` to `src/shared/appError.ts`.

**Routes.** Every one except `/pair` and static needs a device (the `cw_device` cookie, or `?d=<token>`, which also sets the cookie). Media routes need only a valid session id.

| Method · path | Result |
|---|---|
| `GET /pair?code=` | Pairs, sets the `cw_device` cookie (`HttpOnly; SameSite=Lax; Max-Age=10 years; Path=/`), then 302 to `/?d=<token>` (so Add to Home Screen keeps the token; see the spec). A bad code → 401 page. |
| `GET /` and static | `phone.html` or assets if paired, otherwise the 401 page with the unpaired copy |
| `GET /api/wall` | `listWall(db)` with phone URLs |
| `GET /api/title?key=` | `getTitle`, or 404 |
| `GET /api/search-docs` | `listSearchDocs` |
| `POST /api/play` | `preparePlay` (`PlayRequest` → `PlayResponse`). A missing file → 404 `{ok:false,error:"This file isn't available on your PC right now"}` |
| `POST /api/progress` | Looks up the session's videoId, then `onProgress`. 204 |
| `GET /api/session/:id` | `SessionStatus` |
| `GET /art/<type>/<owner>/<id>` | Artwork via `resolveArt(parsePosterUrl('poster://…'))` |
| `GET /media/:id/:name` | `sessions.file`, then streams the file. `Range` support is required (206, `Accept-Ranges`, `Content-Range`) for Direct mode. Calls `onMediaRequest` |

Response rules:
- JSON responses are `Cache-Control: no-store`.
- Content types: `application/vnd.apple.mpegurl` (`.m3u8`), `video/mp4` (`.m4s`, `init.mp4`, direct mp4), `text/vtt`.

- [ ] **Step 1: Write failing tests:**
  - **Unpaired:** `GET /api/wall` → 401 with the unpaired copy in the body.
  - **No library data leaks:** `GET /art/poster/video/1` without a device → 401.
  - **Pairing:**
    - `GET /pair?code=<good>` → 302 to `/?d=…` with a `Set-Cookie: cw_device=` header.
    - After that, `GET /api/wall` with the cookie → 200, and every `posterUrl` starts with `/art/`.
  - **No paths leak:** `JSON.stringify` of `/api/title` and `/api/wall` contains no `C:` and no `\\`.
  - **Play:**
    - `POST /api/play` for a video with `missing_since` set → 404 and the exact copy.
    - Otherwise it returns `ok:true` with `startS` equal to the stored position.
  - **Progress:** `POST /api/progress` calls `onProgress` with the session's videoId.
  - **Media:**
    - `GET /media/<id>/..%2F..%2Flibrary.db` → 404.
    - `GET /media/<id>/file` with `Range: bytes=0-99` → 206 and 100 bytes.
  - **Port in use:** `listen` on a port already held by another `http` server rejects with `PORT_IN_USE`.
  - **Stop:** `stop()` calls `sessions.endAll`.

- [ ] **Step 2: Run** `npx vitest run tests/unit/streamServer.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `server.ts` (a small router over `node:http`, no framework), `phoneApi.ts` (handlers and `toPhoneUrl`), `static.ts` and `preparePlay` (in `phoneApi.ts`).

- [ ] **Step 4: Run** the test file and `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(stream): paired HTTP server, phone API and media routes`.

---

### Task 8: Stream service, IPC and Settings → Stream to your phone

**Files:**
- Create: `src/main/stream/service.ts`, `src/main/stream/setup.ts`, `src/renderer/src/pages/StreamSettings.tsx`
- Modify: `src/shared/api.ts` (`stream` domain and `stream.changed` event), `src/main/index.ts` (wiring), `src/renderer/src/pages/Settings.tsx` (a section between Subtitles and About), `package.json` (add `qrcode` and `@types/qrcode`), `THIRD_PARTY_NOTICES.md` (via `npm run make-notices`)
- Test: `tests/unit/streamService.test.ts`, `tests/unit/api.test.ts` (it covers the new methods automatically)

**Interfaces:**
- **Produces**, in `API`:

```ts
stream: {
  status: (params: Record<string, never>) => Promise<StreamStatus>
  setEnabled: (params: { enabled: boolean }) => Promise<StreamStatus>
  newCode: (params: Record<string, never>) => Promise<StreamStatus> // fresh QR
  forget: (params: { id: number }) => Promise<StreamStatus>
}
```

  - **Status type:** `StreamStatus = { enabled: boolean; address: string | null; port: number; error: string | null; qrSvg: string | null; pairUrl: string | null; codeExpiresAt: number | null; devices: StreamDevice[] }`, in `src/shared/stream.ts`.
  - **Event:** `'stream.changed': StreamStatus`.
- **Produces** `createStreamService(deps: { settings: API['settings']; server: ReturnType<typeof createStreamServer>; pairing: Pairing; sessions: Sessions; lanAddress: () => string | null; qr: (text: string) => Promise<string>; emit: (s: StreamStatus) => void; onEnabledChange: (enabled: boolean) => void }): API['stream'] & { start(): Promise<void>; enabled(): boolean; busy(): boolean }`.
  - **Startup:** `start()` reads `stream.enabled` and listens if it's on.
  - **Turning it on** saves the setting and listens.
    - On `PORT_IN_USE`, the setting is saved off and the status shows `error: 'Port 48080 is in use'`.
    - On success it makes a code, and the status has `pairUrl = http://<address>:<port>/pair?code=<code>` plus its QR SVG.
  - **Turning it off** stops the server and clears the code.
  - **`busy()`** is `sessions.active()`.
  - **Callbacks:** `onEnabledChange` is called after each change (Task 9 uses it for the tray and start at login).
- **The Settings UI:**
  - **Switch:** "Stream to your phone" (a toggle).
  - **When on:**
    - the QR code (from `qrSvg`, rendered with `dangerouslySetInnerHTML`, which is safe because it's generated in main from our own URL)
    - the address in text
    - "Scan with your iPhone's Camera, then tap Share → Add to Home Screen"
    - "New code" when the code has expired
    - a device list with **Forget** on each
    - the firewall note (Global Constraints)
    - an error line when `error` is set

- [ ] **Step 1: Write failing tests** (`streamService.test.ts`, with a fake server and settings):
  - **On:** `setEnabled({enabled:true})` → `server.listen(48080)` is called, and `status.pairUrl` matches `^http://192\.168\.1\.23:48080/pair\?code=`.
  - **Port in use:** when listen rejects with `PORT_IN_USE`, the result is `{enabled:false, error:'Port 48080 is in use'}`, and the stored setting is false.
  - **Off:** `setEnabled({enabled:false})` → `server.stop` is called.
  - **Startup:** `start()` with the setting false doesn't listen.
  - **Forget:** `forget` removes the device from `status.devices`.

- [ ] **Step 2: Run** `npx vitest run tests/unit/streamService.test.ts tests/unit/api.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the service and `setup.ts`, then wire them in `index.ts` after `setupSubtitles`:
  - `setup.ts` builds the encoder probe, sessions (`root = <userData>/cache/stream`, plus `cleanStale()` at startup), pairing and the server, using `images.resolve` for art and `staticFiles`. For `staticFiles`, the dir is `join(__dirname, '../renderer')` when built, and `devUrl` is `ELECTRON_RENDERER_URL` in dev.
  - It hooks `onProgress` to `savePosition`, plus `broadcast('library.changed')` when a session ends or `ended` is true.
  - It hooks `onMediaRequest` to keeping the PC awake (Task 9).
  - It registers the domain. Then build `StreamSettings.tsx` and the section.

- [ ] **Step 4: Run** the tests, `npm run typecheck` and `npm run make-notices`. Expected: PASS, and the notices list `qrcode`.

- [ ] **Step 5: Commit** `feat(stream): Settings → Stream to your phone with QR pairing`.

---

### Task 9: Tray, close to tray, start with Windows, keeping awake, idle updates

**Files:**
- Create: `src/main/tray.ts`, `src/main/stream/awake.ts`
- Modify:
  - `src/main/index.ts`:
    - the close handler, `window-all-closed` and `second-instance` (show the window)
    - start hidden with `--tray`, or when the `stream.relaunchToTray` setting is true (clear it after reading)
  - `src/main/updates/service.ts` and `src/main/updates/setup.ts` (idle install)
  - `resources/` (a tray icon, from the existing app icon)
- Test: `tests/unit/tray.test.ts`, `tests/unit/awake.test.ts`, `tests/unit/updates.test.ts` (add cases)

**Interfaces:**
- **Produces** `closeAction(p: { streaming: boolean; quitting: boolean }): 'hide' | 'close'`. `'hide'` only when streaming and not quitting from the tray or an update.
- **Produces** `startHidden(argv: string[], relaunchToTray: boolean): boolean`.
- **Produces** `loginItem(enabled: boolean): Electron.Settings`, which returns `{ openAtLogin: enabled, args: ['--tray'] }`. It's applied with `app.setLoginItemSettings` in `onEnabledChange`, and only when packaged.
- **Produces** `setupTray(deps: { open(): void; quit(): void; streaming(): boolean; setStreaming(on: boolean): void }): { refresh(): void; destroy(): void }`.
  - It exists only while streaming is on.
  - Tooltip: "Cinewall — streaming to your phone".
- **Produces** `createAwake(deps: { start: () => number; stop: (id: number) => void; setTimer: typeof setTimeout; clearTimer: typeof clearTimeout }): { touch(): void; release(): void }`. `release()` stops the blocker at once; it's called when streaming turns off.
  - `touch()` starts `powerSaveBlocker('prevent-app-suspension')` if it isn't running, and (re)arms a 2-minute timer that stops it.
- **Updates:** `createUpdateService` gets `idleInTray: () => boolean` and `beforeIdleInstall: () => Promise<void>`.
  - **When:** once `phase === 'ready'`, a check every 5 minutes (and right away) installs when `idleInTray()` is true.
  - **How:** `await beforeIdleInstall()` (which sets `stream.relaunchToTray = true`), then `quitAndInstall`.
  - **The idle rule:** `idleInTray` = streaming enabled, the main window hidden, no PC film open and `!stream.busy()`.
  - **Unchanged:** the existing `restart` path.

- [ ] **Step 1: Write failing tests:**
  - **Close action:**
    - `closeAction({streaming:true, quitting:false}) === 'hide'`
    - `closeAction({streaming:false, quitting:false}) === 'close'`
    - `closeAction({streaming:true, quitting:true}) === 'close'`
  - **Start hidden:**
    - `startHidden(['app.exe','--tray'], false) === true`
    - `startHidden(['app.exe'], true) === true`
    - `startHidden(['app.exe'], false) === false`
  - **Awake:** two `touch()` calls 1 minute apart start the blocker once. 2 min after the last touch, `stop` is called once.
  - **Idle updates** (`updates.test.ts`):
    - With the state `ready` and `idleInTray` true, the idle check calls `beforeIdleInstall`, then `quitAndInstall`.
    - With `idleInTray` false, neither is called.

- [ ] **Step 2: Run** `npx vitest run tests/unit/tray.test.ts tests/unit/awake.test.ts tests/unit/updates.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement and wire it.**
  - **The close handler:** it keeps today's "stop the PC player first" behaviour, then hides instead of closing when `closeAction` says `'hide'`. On the first hide only, it shows a Windows notification: "Cinewall is still running in the tray so your phone can reach it."
  - **`window-all-closed`** quits only when streaming is off.
  - **Quit from the tray** sets `quitting`, then `app.quit()`.
  - **Starting hidden** means the window is created but `ready-to-show` doesn't show it.

- [ ] **Step 4: Run** the tests and `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(stream): tray, start with Windows, keep awake, install updates when idle`.

---

### Task 10: The phone page

**Files:**
- Create in `src/renderer/phone/`:
  - `phone.html` (at `src/renderer/phone.html`)
  - `main.tsx`, `PhoneApp.tsx`, `api.ts`, `PhoneWall.tsx`, `ResumeButton.tsx`, `ContinueList.tsx`, `PhoneTitle.tsx`, `PhoneSearch.tsx`, `Player.tsx`, `phone.css`
  - `resume.ts` (pure)
  - the icons `public/phone-icon.png` and `public/manifest.webmanifest`
- Modify: `electron.vite.config.mts` (third input `phone`), `src/renderer/src/wall/engine.ts` (a `tapToFocus` option)
- Test: `tests/unit/phoneResume.test.ts`, `tests/unit/wallEngineTap.test.ts` (only if the engine can be driven in jsdom; otherwise this is covered in E2E, Task 11)

**Interfaces:**
- **Consumes:** the `src/shared/stream.ts` types; the routes from Task 7; `WallEngine` and `WallCallbacks`; search `query`, `rank` and `emptyRows` (`search/rows.ts`).
- **Produces:** `WallEngine` constructor option `opts?: { tapToFocus?: boolean }`. With it, a tap on an unfocused tile focuses it and calls `onActivate`; a tap on the focused tile calls `onOpen`. The desktop default is unchanged.
- **Produces** `resumeItem(docs: SearchDoc[]): SearchDoc | null`: the first doc of `emptyRows(docs)`'s "Continue watching" row, else null.
- **Produces** `resumeLabel(title: TitleDetail): string`:
  - For a movie: `Resume <title> · <n> min left`.
  - For a show: `Resume <title> · S<s> E<e> · <n> min left`.
  - `n` is `ceil(remainingS/60)`. The "· n min left" part is dropped when `remainingS` is null.

**Behaviour (spec):**
- **Home:** the wall fills the screen.
  - The info card shows on the first tap, and the second tap opens `PhoneTitle`.
  - ☰ is at top-left (Home, Continue watching, Search) and ⌕ at top-right.
  - The floating `ResumeButton` (from the spec mockup C) sits above the bottom safe area. It's hidden when `resumeItem` is null.
  - A long press (500 ms) or the ☰ entry opens `ContinueList`.
- **Phone layout:** follow the `apple-design` skill.
  - Use `env(safe-area-inset-*)` and tap targets of at least 44 px, with the colours from `app.css` variables (copy the tokens).
  - Head tags: `<meta name="apple-mobile-web-app-capable" content="yes">`, `apple-touch-icon` = `/phone-icon.png`, and `viewport-fit=cover`.
  - The manifest has **no** `start_url`, so the Home Screen icon keeps `/?d=<token>`.
- **`PhoneTitle`:** the same content as the desktop title page: Play or Continue watching + Restart, and for shows the season picker as a segmented control plus an episode list.
- **`Player`:**
  1. Play `POST /api/play`, then mount `<video playsinline={false} controls src=…>`. Direct mode adds `<track kind="subtitles">` elements for each `subtitles` entry, with `default` on the chosen one.
  2. Set `currentTime = startS` on `loadedmetadata`, then `play()` and `webkitEnterFullscreen()`.
  3. `POST /api/progress` every 10 s while playing, on `pause`, on `webkitendfullscreen` and on `pagehide` (`navigator.sendBeacon`). Send `ended:true` on `ended`.
  4. Poll `GET /api/session/:id` every 5 s. When `failed` is set, exit fullscreen and show the message.
  5. On `ended` for an episode, refetch the show's title and offer "Play next: S<s> E<e>" when `main.videoId` changed.
  6. Errors from `/api/play` show their `error` text.

- [ ] **Step 1: Write failing tests** (`phoneResume.test.ts`):
  - **Resume item:** `resumeItem` returns the most recent in-progress doc, and null when none are in progress.
  - **Movie label:** `resumeLabel` for a movie with `remainingS` 1860 → `'Resume Arrival · 31 min left'`.
  - **Show label:** for a show whose main button is S2 E4 → `'Resume The Bear · S2 E4 · 31 min left'`. Take the season and episode from the `seasons` entry matching `main.videoId`.

- [ ] **Step 2: Run** `npx vitest run tests/unit/phoneResume.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `resume.ts`, the engine option (keep `npx vitest run tests/unit/wall*` green) and the components. Add the vite input.

- [ ] **Step 4: Run** `npx vitest run`, `npm run typecheck` and `npx electron-vite build`. Expected: PASS, with `out/renderer/phone.html` present.

- [ ] **Step 5: Commit** `feat(phone): the phone page: wall, Resume, title pages, search, iPhone player`.

---

### Task 11: End-to-end and the real-iPhone check

**Files:**
- Create: `tests/e2e/stream.spec.ts`
- Modify: `tests/e2e/pages.ts` (helper `enableStreaming(win): Promise<{ pairUrl: string }>`). Add the `webkit` browser to the local Playwright install (`npx playwright install webkit`) and note it in the `test-media-fixtures` skill.

**Interfaces:**
- **Consumes:** everything above.
- **Test environment:** the spec starts the app with a temp `--user-data-dir` and sets `VP_STREAM_PORT=0` (dev builds only; the service listens on a free port and reports it in `status`). Add that env var to `setup.ts` in this task, and add a line to `CLAUDE.md`.

- [ ] **Step 1: Write the E2E tests:**
  - **`streaming is off until turned on; an unpaired phone is refused`:**
    - In a fresh app, `stream.status` shows `enabled:false` and no port listening.
    - Turn it on in Settings, using `goTo(win,'Settings')` and the switch.
    - In WebKit (`devices['iPhone 15']`), `GET /` without pairing shows the unpaired copy.
  - **`pairing shows the wall; a title opens; Play starts a session and saves progress`:**
    - Open `pairUrl` in WebKit; wall tiles appear.
    - Tap a tile: the info card shows. Tap again: the title page opens.
    - Press Play: wait for a request to `/media/.../index.m3u8` or `/media/.../file`.
    - Post progress at 7 s through `page.evaluate(fetch…)`. The desktop `library.getTitle` for that key then shows `remainingS` below the duration.
  - **`Forget cuts the phone off`:** Forget in Settings, reload the WebKit page and see the unpaired copy.
  - **`closing the window with streaming on keeps the app in the tray`:**
    - Close the main window. The app process is still alive, and the WebKit page still loads `/api/wall`.
    - Quit through the tray-quit IPC path, or `app.quit()` via `app.evaluate`.

- [ ] **Step 2: Run** `npm run test:e2e -- tests/e2e/stream.spec.ts`. Expected: PASS. If it doesn't, use `systematic-debugging`.

- [ ] **Step 3: Run the full suites:**
  - `npm run typecheck`, `npm test` and `npm run test:e2e`: all must pass.
  - `npm run package` and `npm run test:packaged`: must pass, which checks that `phone.html` and its assets are in the package.

- [ ] **Step 4: Manual checks on a real iPhone.** Stop and ask the user to do these with the dev app; their results go in the milestone notes:
  1. Pairing works by Camera scan → Safari → Add to Home Screen, and the Home Screen icon opens straight into the library.
  2. An MKV H.264 film plays, seeks and resumes.
  3. An HEVC film plays.
  4. A file that needs transcoding plays, and seeking far ahead works within about 5 s.
  5. A `.synced.srt` shows at the synced timing.
  6. Stop on the phone, then Continue watching on the PC lands at the same spot, and the other way round.
  7. A second phone, or a private Safari tab, is refused.
  8. With streaming on, closing the window leaves the tray icon. After a restart, Cinewall is in the tray.

- [ ] **Step 5: Commit** `test(stream): end-to-end streaming and pairing`.

---

### Task 12: Docs and finish

**Files:**
- Modify:
  - `docs/PROJECT_PLAN.md`: add a milestone row 11 "Stream to your phone", which gets ✅ at merge; also the architecture section
  - `CLAUDE.md`:
    - **Codebase map:** `src/main/stream/`, `src/renderer/phone/`, `tray.ts`
    - **Commands:** `npx playwright install webkit` for E2E
    - **Gotchas:** the token in the Home Screen URL; the manifest without `start_url`; HLS segment names; `VP_STREAM_PORT`
  - the `test-media-fixtures` skill
- Create: `.claude/skills/phone-streaming/SKILL.md`. It's a project skill: the play modes, the session lifecycle, pairing, the phone page, and the real-iPhone checks. Add it to the CLAUDE.md skill routing table.

- [ ] **Step 1: Write the docs.** Keep `CLAUDE.md` short; the details go in the new skill.

- [ ] **Step 2: Run** `npm run typecheck` and `npm test`. Expected: PASS.

- [ ] **Step 3: Commit** `docs: milestone 11 stream to your phone`.

After the tasks, follow the milestone flow in `CLAUDE.md`:
1. a fresh whole-branch review (`requesting-code-review`, then `/code-review` and `/security-review`, which this milestone matters most for: it opens a port)
2. fix the findings test-first
3. full verification
4. mark the Status column ✅
5. fast-forward merge into `main`, then push

Don't tag or release without asking.
