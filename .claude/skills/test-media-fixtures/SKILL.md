---
name: test-media-fixtures
description: Generating and using test media for this project — ffmpeg commands for short clips in every supported container/codec, mkv with embedded subtitles, a TTS speech track with ground-truth SRT for sync tests, shifted/drifted/cut subtitle variants, odd encodings, a fake library folder with realistic filenames, TMDB offline mocks, and the commands to run vitest, Playwright-Electron and pytest. Use when writing or running tests, or when a test needs media.
---

# Test media fixtures

The generator script is committed. Its output is **not** committed (`tests/fixtures/media/` is gitignored). Run it with:

```
node scripts/make-fixtures.mjs          # uses vendor/ffmpeg/ffmpeg.exe, regenerates only missing files
```

## Clips (about 20 s each, 640×360, small)
```bash
FF="vendor/ffmpeg/ffmpeg.exe -y -v error"
SRC="-f lavfi -i testsrc2=size=640x360:rate=24 -f lavfi -i sine=frequency=440:sample_rate=48000 -t 20"

$FF $SRC -c:v libx264 -pix_fmt yuv420p -c:a aac                 h264_aac.mp4
$FF $SRC -c:v libvpx-vp9 -b:v 300k -c:a libopus                webm_vp9_opus.webm
$FF $SRC -c:v mpeg4 -c:a mp3                                   xvid_mp3.avi
$FF $SRC -c:v libx264 -c:a ac3                                 h264_ac3.mov
# HEVC + embedded subs (two tracks: eng text, fre text) — needs speech.srt / any srt first
$FF $SRC -i subs_en.srt -i subs_fr.srt -map 0:v -map 1:a -map 2 -map 3 \
    -c:v libx265 -tag:v hvc1 -c:a aac -c:s srt \
    -metadata:s:s:0 language=eng -metadata:s:s:1 language=fre      hevc_embedded_subs.mkv
$FF $SRC -c:v libsvtav1 -c:a libopus                           av1_opus.mkv   # skip if encoder missing
$FF -i h264_aac.mp4 -c copy -f mpegts                          h264.ts
```
- Check which encoders exist with `ffmpeg -hide_banner -encoders`. Skip missing ones and print a warning; don't fail.
- An LGPL ffmpeg build has no x264/x265 encoders. For HEVC/H.264 fixtures, the script falls back to a GPL ffmpeg on `PATH`, or skips them. The *app* only needs to decode, so LGPL is fine for shipping.
- **Corrupt-file case:** copy `h264_aac.mp4` and truncate it to 30 % → `truncated.mp4`. The app should show an error, not crash.

## Speech track with ground truth (for sync tests)
Windows has built-in TTS, so no downloads are needed:
```powershell
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile("line_007.wav"); $s.Speak("Where were you last night?"); $s.Dispose()
```
`scripts/make-fixtures.mjs` builds this (seeded, so it's the same on every machine):
1. The first 80 lines of `tests/fixtures/lines.txt` (committed; the other 20 feed `speech.wrong.srt`).
2. One SAPI WAV per line, placed in a PCM buffer in Node at known starts with seeded gaps of 0.8–4 s.
3. Low pink noise mixed in (`anoisesrc=color=pink:amplitude=0.02`) so the VAD isn't trivially easy.
4. `speech.srt`, the **ground truth**: each cue spans where its WAV is actually loud (SAPI pads both ends).
5. Muxed onto a 320×180 `testsrc2` video, about 7.5 min, as `speech.mkv`. `speech-noaudio.mkv` is 10 s of video with no audio stream.

Variants are written from the same cue list by the script's one SRT formatter (displayed = scale·t + offset):

| File | Transform |
|---|---|
| `speech.shift+3.2.srt` | offset +3.2 s |
| `speech.shift-7.5.srt` | offset −7.5 s |
| `speech.drift1001.srt` | scale 24/23.976 |
| `speech.pal.srt` | scale 23.976/25 |
| `speech.ntsc.srt` | scale 25/23.976 |
| `speech.few.srt` | the first 6 cues only: too few to sync |
| `speech.wrong.srt` | other lines with timings from another seed: auto sync must return `NO_MATCH` |

There's no cut variant: auto sync only fixes a fixed delay and drift (milestone 7).

## Subtitle edge cases (text fixtures, committed in `tests/fixtures/subs/`)
- `cp1252.srt` with accents, `utf16le_bom.srt`, `utf8_bom.srt`
- `messy.srt`: missing indexes, `.` in milliseconds, missing hours, extra blank lines, `{\an8}`, `<i>`, `<font>`
- `sample.vtt` with NOTE/STYLE blocks
- `sample.ass` with commas in text, `\N`, override tags, and a sign style
- `overlapping.srt`

## Fake library (`tests/fixtures/library/`, generated)
`scripts/make-fixtures.mjs` remuxes the clips under realistic names, each with its own title tag so no two share a quick hash:
- `The.Matrix.1999.1080p.BluRay.x264.mkv`
- `Amélie (2001).mp4`
- `inception_2010_720p.webm`
- `Some Unknown Home Video.avi`, which must fall back to a frame thumbnail
- `Breaking Bad/Season 1/Breaking.Bad.S01E01.mkv`, `…S01E02.mkv`, `Breaking Bad/Season 2/Breaking.Bad.S02E01.mkv`
- `The.Matrix.1999.sample.mkv`, which the scanner must skip

The current clips are `h264_like.mp4` (mpeg4 + aac; the vendor LGPL ffmpeg has no x264), `webm_vp9_opus.webm`, `xvid_mp3.avi`, `truncated.mp4`, and for phone streaming `h264.mp4` (libopenh264 + aac, plays directly) and `h264-ac3.mkv` (libopenh264 + ac3, remuxed).

Still to add (milestone 5): a matching `.en.srt` and `.forced.srt` next to one movie, and a `Subs/` folder next to another.

## TMDB in tests
Set `VP_TMDB_MODE=fixtures` (development builds only). The TMDB client then reads `tests/fixtures/tmdb/*.json` instead of the network, and every image download copies the committed `tests/fixtures/tmdb/image.png`. Never call the real TMDB API in tests.
- **Fixture file names** come from `fixtureName(path, params)` in `src/main/metadata/tmdbClient.ts`: `/` → `_`, then `__` and the sorted params with values normalized and spaces as `-` (`api_key`, `language`, `include_image_language`, `append_to_response` are left out). `search/movie {query: 'The Matrix', year: 1999}` → `search_movie__query=the-matrix_year=1999.json`; `tv/1396/season/1` → `tv_1396_season_1.json`.
- A missing fixture behaves like TMDB's 404. The key `invalid` behaves like a rejected key.
- The JSON fixtures are **real TMDB responses**, recorded with `TMDB_TOKEN=<v4 read access token> node scripts/record-tmdb-fixtures.mjs`. The token is read from the environment only; never write it to a file. When the app starts making a new TMDB request for the fixture library, add it to the script's `REQUESTS` list and re-record. Images are not recorded: posters are copyrighted, so tests use `image.png`.

## Subtitle fixtures (milestone 5)
- `make-fixtures.mjs` writes `.srt` files next to the fake library's videos, with lines at 1–4 s and 5–8 s: `The.Matrix…x264.en.srt` ("Wake up, Neo." / "Follow the white rabbit."), `Amélie (2001).fr.srt` **in Windows-1252** ("Le fabuleux destin d'Amélie"), `Breaking Bad/Season 1/Subs/Breaking.Bad.S01E01.English.srt` ("Say my name."), `inception_2010_720p.en.forced.srt`. Delete `tests/fixtures/library/` and rerun the script after changing them.
- E2E reads the drawn line as `[data-testid="subtitle"][data-shown="true"]` (the last line stays in the DOM while it fades out). Pause and seek into a cue (`holdAt`) rather than racing the clock.
- A test that downloads subtitles must use its **own temp library** (copy the video and its `.srt`), so nothing is written into the shared fixture library.

## OpenSubtitles in tests
- `launchApp` sets `VP_OPENSUBS_MODE=fixtures` (development builds only): the client reads `tests/fixtures/opensubtitles/*.json` and a download returns `download.srt` ("There is no spoon." at 1–4 s). Never call the real API in tests.
- **Fixture names** come from `fixtureName(method, path, params)` in `src/main/subtitles/openSubtitles.ts`: `get_subtitles__languages=en_tmdb_id=603.json`. The file hash (`moviehash`) is left out so names don't depend on the generated video.
- `post_login.json`, `post_download.json`, `get_infos_user.json` are hand-written in the API's shape. The search fixtures can be re-recorded with `OS_API_KEY=… OS_USERNAME=… OS_PASSWORD=… node scripts/record-opensubtitles-fixtures.mjs` (searches only, no downloads; credentials from the environment for that command only, never written anywhere).
- Fixture mode still needs an account saved (`window.api.subtitles.setAccount(...)`), so the "not set up" state can be tested.

## Running tests
```
npx vitest run                        # unit (renderer + main pure logic)
npx playwright test                   # e2e, launches Electron via _electron.launch (see playwright-best-practices)
sidecar\.venv\Scripts\python -m pytest sidecar/tests -q
```
E2E runs should point the app at a temp `userData` (`--user-data-dir`) so tests never touch the real library or settings.

`tests/e2e/stream.spec.ts` also needs WebKit for the iPhone viewport: `npx playwright install webkit` (once per machine). It sets `VP_STREAM_PORT=0` so the server takes any free port, and reaches it at 127.0.0.1.

## Player fixtures (milestone 4)

- `tests/fixtures/media/tracks.mkv` (20 s): audio `eng` 5.1 + `jpn` stereo; subtitles `eng` "English", `eng` "English SDH" (hearing-impaired flag), `eng` forced. Copy it into a temp folder (e.g. `Track Test (2020).mkv`) for the Audio/Subtitles menu and track-memory tests.
- Library clips are 20 s, so an episode's end is reachable with `player.command({ type: 'seek', toS: 18.5 })`.
