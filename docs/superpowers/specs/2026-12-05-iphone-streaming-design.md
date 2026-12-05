# Stream to iPhone — design

## Intent

Watch the Cinewall library on the user's iPhone while it is on the same home Wi-Fi as the PC. The PC stays where it is, for example in another room, and does all the work. On the phone the user browses the whole library, picks a title and watches it in the iPhone's own player. Nothing is installed from the App Store: the phone uses a web page served by Cinewall, added to the Home Screen.

Just the user watches this way. Progress is shared with the PC: stop on the phone and the PC's "Continue watching" picks up there, and the other way round.

## Goals

- **Browse on the phone:** the full library, with the endless poster wall as the home screen, title pages, show pages (season/episode picker) and search.
- **Watch in the iPhone's player:** native controls, picture in picture, lock-screen controls and AirPlay all come free.
- **Most files play:** MP4, MKV, H.264, HEVC and the common audio formats. Files the iPhone can't take are converted on the PC while the user watches.
- **Subtitles:** the phone shows the subtitle the PC would have picked, with the offsets the user synced on the PC already applied.
- **Shared progress:** one set of positions for the PC and the phone.
- **Always reachable while the PC is on:** with streaming on, Cinewall keeps running in the tray when its window closes, and starts with Windows, straight to the tray.

## Non-goals

- Downloading to the phone or watching offline. This is home only.
- Watching away from home, outside the Wi-Fi.
- Changing subtitle timing on the phone. Fix it on the PC.
- Apple TV-style subtitles on the phone. iOS draws them in its own style.
- Changing the library, settings, TMDB key or OpenSubtitles login from the phone.
- Profiles or per-person progress. Only the user uses this.
- Android and other browsers. They may work, but they're not designed or tested for.
- Converting the library in advance.

## Anti-goals

These would make it a failure even if it technically works:
- **Opening a network port on anyone's PC without them turning streaming on.** The app auto-updates onto other people's PCs, so the server is off by default.
- **Anyone else on the Wi-Fi browsing or playing the library without pairing first.**
- **A changed experience on the PC for people who never turn streaming on.** Closing the window must still quit the app.
- **Any write to the user's original video or subtitle files.**
- **Leaving gigabytes of converted video behind on disk.**

## Constraints

- **The browser engine:** every iOS browser uses Safari's engine (WebKit) and the same media system, so switching browsers doesn't help. MKV, DTS, TrueHD and similar can't be played directly. Anything that isn't a plain MP4 or MOV with iPhone-friendly codecs must go through HLS (Apple's streaming format), made by ffmpeg.
- **The vendor ffmpeg is an LGPL build without x264.** The H.264 encoders available are `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf` (Windows Media Foundation, on every PC) and `libopenh264` (software). HEVC encoders also exist, but H.264 is the safer output.
- **Electron main process.** The server runs inside the existing main process, so heavy work must stay in ffmpeg child processes, never in JavaScript on the main thread.
- **Plain HTTP on the home network.** HTTPS would need a certificate profile installed on the iPhone, which is too clunky (see "Calls made by Claude").
- **Windows Firewall** prompts the first time the app listens. It must be allowed on **private** networks. If the Wi-Fi is marked Public in Windows, incoming connections are blocked; Settings must say so plainly.
- **A sleeping PC can't be woken from Safari.** Windows' own sleep settings decide this.
- **The database is the shared `node:sqlite` library DB.** Migrations are appended, never edited.

## Approaches

- **A. Built into Cinewall (chosen).** A small web server in the main process uses Node's built-in `http`, so there are no new dependencies. The phone page is served by it and reuses the wall engine, the search ranking, the library queries, the subtitle code and the progress rules. ffmpeg converts on demand while the user watches.
- **B. A separate background program** (a Windows service) reading the same database. It's reachable even when Cinewall is closed, but it means two programs to package and auto-update, two writers on one DB, and duplicated or split library, subtitle and progress code. Tray plus start-with-Windows already makes Cinewall always reachable.
- **C. Bundle an existing media server** (e.g. Jellyfin) and feed it the library. Its conversion is mature, but it adds hundreds of MB and shows its own UI instead of the wall, with its own progress and subtitle offsets. This works against the reason for the feature.

**Video conversion:** on demand while watching, chosen over converting the library in advance, which could double disk use and take hours for each batch of new films.

The user picked A.

## Behaviour (agreed)

### Turning it on (PC)

- **Settings:** a new section, **Stream to your phone**, with an on/off switch. It's off by default.
- **When on, the section shows:**
  - a QR code and the address as text
  - a short "Scan with your iPhone's Camera, then Share → Add to Home Screen"
  - a list of paired devices, each with **Forget**
  - a note about the firewall and Private networks
- **When on, the app also:**
  - keeps running in the **system tray** when its window closes. The tray menu has Open Cinewall, Streaming on/off and Quit.
  - **starts with Windows**, straight to the tray with no window. Turning streaming off removes this.
- **When off,** closing the window quits the app, as today.
- **Updates while in the tray (user's choice):** a downloaded update installs quietly the next time the app is idle in the tray: no window open, nothing playing on the PC, and no phone stream. It then restarts straight back to the tray. With the window open, the usual "Restart now" offer is unchanged.

### Scope

- **One milestone (user's choice).** The server, tray, phone app, all three play modes and subtitles ship together. Nothing reaches `main` until all of it works.

### Pairing

- **A one-time pairing:** scanning the QR code opens the phone page and pairs that phone. After that, the phone opens straight into the library, including from its Home Screen icon.
- **Unpaired requests,** from anyone else on the Wi-Fi, get only a page saying "Pair this phone from Cinewall → Settings on your PC". They get no library data, posters or video.
- **Forgetting** a device on the PC cuts it off immediately.

### Phone home screen (option C of the mockups)

- **The wall:** the endless poster wall fills the screen and is dragged with a finger. Tapping a poster shows its info card; tapping again, or tapping the card, opens the title page.
- **The Resume button:** a floating button near the bottom for the last thing watched, e.g. "Resume The Bear · S2 E4 · 31 min left". One tap starts it in the iPhone player at the saved position. Pressing and holding it, or picking Continue watching from the menu, opens the full Continue watching list, the same items as the PC's search row. When nothing is part-watched, the button is hidden.
- **Corners:** menu (☰) top-left and search (⌕) top-right.
- **Mockup:** `phone-wall-continue.html`, option C, in `.superpowers/brainstorm/` (local, gitignored).

### Title page, show page, search (phone)

- **Content:** the same as on the PC: Play, or Continue watching plus Restart; the season/episode picker for shows; overview, year and runtime. They're laid out for a narrow portrait screen.
- **Search:** the same ranking and query rules as the PC (`search/query`, `rank`).

### Playing

- **The player:** pressing Play opens the iPhone's player, using a `<video>` element that goes fullscreen into the native player. It starts at the saved position, or from 0 for Restart.
- **The audio track:** the one the PC would pick (the stored per-title choice, else the same default rule).
- **Subtitles:**
  - **The default:** the one the PC would pick (`pickSubtitle` plus `preferSynced`), shown by default. `.synced.srt` files come first.
  - **Offsets:** the stored offset, scale or segment transform for each subtitle is baked into the timing sent to the phone.
  - **The rest:** other text subtitles are listed in the iOS subtitle menu.
  - **Image subtitles** (PGS, VobSub) are not offered on the phone.
- **Progress:** the position is saved to the shared `playback_state` while playing, and on pause and close. "Completed" follows the PC's rule.
- **Next episode:** when an episode ends, the phone offers the next one if there is one. It doesn't need an up-next countdown.
- **Sleep:** while the phone is streaming, the PC is kept awake.

## How it gets built (decided)

- **The server** runs in the main process on Node's `http`, listening on all interfaces only while streaming is on. It uses a fixed port by default, stored in settings, so the Home Screen icon's address stays the same.
- **The phone page** is a separate web build served by that server. It reuses `src/shared/` and the pure renderer modules (wall `mapping`, `geometry`, `physics`, `camera`, `engine`; search `query`, `rank`, `rows`). It must not depend on `window.api`.
- **Choosing how each file plays,** from the stored `probe_json`:
  - **Direct:** MP4 or MOV container, H.264 or HEVC video, and AAC, AC-3, E-AC-3 or MP3 audio. Served as the file with byte ranges.
  - **Remux to HLS:** the video codec is H.264 or HEVC in another container, such as MKV. The video is copied, and the audio is copied if it's AAC, AC-3 or E-AC-3, otherwise converted to AAC.
  - **Transcode to HLS:** any other video codec, such as MPEG-4 Part 2, VC-1, VP9 or AV1. The video becomes H.264, using the first encoder that works in this order: `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_mf`, then `libopenh264`. Which encoder works is found once, with a tiny test encode, and cached.
- **Subtitles** go to the phone as WebVTT (in the HLS playlist as subtitle renditions). *Changed after real-iPhone testing (1.3.1):* the first design sent `<track>`s in Direct mode, but iOS then refuses the video (error 4) even with a valid one-cue VTT, so a Direct title with a text subtitle is remuxed to HLS instead. They're made from the app's own parser (`subtitles/parse`, `extract` for embedded text tracks) plus the stored transform. Original files are never touched.
- **Converted output** goes to a temporary folder under the app's cache. It's deleted when playback ends, after a period with no requests, and at startup.
- **Progress** goes through the same code the PC uses (`player/resume.savePosition`), so both sides follow one set of rules.

## Calls made by Claude (to check)

- **Plain HTTP, not HTTPS.** It's a home network, and HTTPS would need a certificate profile on the iPhone. The pairing token keeps others out, but someone sniffing the Wi-Fi could see the traffic.
- **The phone plays one audio track:** the PC's pick. There's no audio switching on the phone.
- **Image subtitles** (PGS, VobSub) don't show on the phone. Burning them in is a separate feature.
- **Pairing codes** expire after 10 minutes and work once. A photo of the QR code taken later grants nothing.
- **Several devices can pair**, such as an iPhone and an iPad. Each one can be forgotten on its own.
- **One phone stream at a time.** Starting a second one stops the first. The PC player is separate: the PC and the phone can both play at once, and they don't stop each other. If both play the same title, the last saved position wins. That's fine for one person.
- **Transcoding quality:** the output is capped at 1080p, and at 720p when only `h264_mf` or `libopenh264` is available, with a bitrate cap. Direct and remux keep the source as it is, including 4K HEVC. If transcoding falls behind real time, the phone shows "This title is too heavy to convert on your PC" instead of stalling forever.
- **Subtitle timing in practice:** today only `offset_s` is ever written (auto sync saves a `.synced.srt` instead), but the WebVTT writer applies `scale` and `segments_json` too, in case they're used later.
- **The name in Settings** is "Stream to your phone".

## Left to the builder

- **How pairing survives Add to Home Screen.** iOS gives Home Screen web apps their own storage, separate from Safari, so a cookie set in Safari may not carry over. Make it work and check it on a real iPhone.
- **How media requests are authorised.** iOS's player may not send cookies with HLS segment requests, so a per-playback token in the URL path is likely needed.
- **The address in the QR code:** the PC's LAN IP, or `<pc-name>.local` if it resolves from an iPhone. If the IP changes, re-scanning the QR code is acceptable.
- **HLS details:**
  - segment length and container (fMP4 for HEVC, which needs the `hvc1` tag)
  - how seeking works without keyframe-accurate playlists in copy mode
  - restarting ffmpeg at a seek
  - HDR passthrough for HEVC
- **Acceptance:** playback starts within about 5 s of pressing Play, a seek anywhere plays again within about 5 s, and remux keeps PC CPU use low.
- **How the phone page reaches the library:** for example a small read-only JSON API that mirrors the needed parts of `API['library']`. It must use an allowlist: no settings, secrets or file system paths.
- **The tray, close-to-tray and start-at-login code** (`Tray`, `app.setLoginItemSettings` with a "start hidden" argument), and what happens if the window is closed while the PC is playing (stop the PC player first).
- **Keeping the PC awake** while streaming (`powerSaveBlocker`) and how long after the last request it lets go.
- **The phone page's look.** Match the app's dark palette (`app.css` variables). Follow `apple-design` for touch: tap targets, momentum on the wall, safe areas around the notch.
- **Tests:**
  - **Unit tests** for the pure parts: the play-mode decision from probe data, encoder order, the WebVTT writer with transforms, token handling, Resume item choice and HLS playlist building.
  - **Integration tests** with the fixture library: requests without pairing are refused; remux and transcode of fixture clips produce HLS that ffprobe accepts.
  - **E2E:** turn streaming on in Settings, then open the phone page in Playwright WebKit with an iPhone viewport: pair, see the wall, open a title, start playback and see progress saved. Real HLS playback can't be tested in WebKit on Windows, so check that the playlist and its segments are fetched.
  - **Manual checks on a real iPhone:**
    - an MKV H.264 film
    - an HEVC film
    - a file that needs transcoding
    - a `.synced.srt`
    - Resume after stopping on the PC
    - pairing from the Home Screen icon
    - a second phone refused
- **Docs:** `docs/PROJECT_PLAN.md` (a new milestone row), `CLAUDE.md` (codebase map: the server and phone page folders, commands, gotchas) and `docs/SHORTCUTS.md` if any key is added. A new project skill for the streaming server is optional.
