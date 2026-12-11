# StreamTrim

English | [中文](README.md)

StreamTrim lets you pick one or more segments from a long video — it resolves the source
URL, downloads only the needed segments, decrypts, and merges them in one pass.
Just drag on the timeline and take the parts you want.

## Three steps

Once a video is detected on the current page, a download button appears in the top-right
corner of the player. Click it to open the downloader.

Drag on the timeline to select the segments you want (up to 32).

Save them per-range, or merged into a single video.

## Highlights

**Auto detection.** StreamTrim detects the video source once it plays. If multiple quality
levels exist, you can pick the one you want.

**Range selection.** Free start and end per segment, each segment shown in its own color.

**Concurrent download.** 1 to 16 threads — balance speed against resource use yourself.

**Full control.** Pause, stop, or resume a download; errors pinpoint the segment and cause,
with one-click sanitized diagnostics.

**Privacy.** Parsing, decryption, and merging all happen in your browser. No data collection,
no uploads, no third-party servers.

**Cross-browser.** Firefox, Chrome, and Edge.

## Privacy

All data is processed locally in your browser.

| Permission | Use |
|---|---|
| webRequest + `<all_urls>` | Read-only monitoring of m3u8 URLs; nothing is blocked or modified |
| tabs | Page title as the file name |
| scripting | Show the download button after a video is detected |
| downloads | Save the MP4 |
| storage | Store settings locally |

## Legal use & security boundaries

Please only save content you are allowed to keep — openly licensed courses, CC works, your
own recordings, and so on.
Encryption: only AES-128 standard HLS segment encryption (as defined by the playlist) is
supported, decrypted in-browser; commercial DRM (Widevine / FairPlay / PlayReady) is not
supported and will not be bypassed.
Third-party licenses: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

## Install

| Browser | Package | How |
|---|---|---|
| Firefox | [AMO listing](https://addons.mozilla.org/firefox/addon/streamtrim/) | One click |
| Firefox (local) | `dist/m3u8-time-cutter-<version>.xpi` | about:debugging |
| Chrome / Edge | `dist/m3u8-time-cutter-chromium-<version>.zip` | Unzip, then "Load unpacked" |

Firefox uses an event page, Chromium a service worker; the build script handles the
difference, one source tree.
Build: `bash build.sh` (artifacts are versioned and live in `dist/`).

## Technical notes

background.js sniffs m3u8 via webRequest (observation only), tells master playlists apart
from variant playlists, and groups entries by video.
m3u8.js maps time ranges to segments, downloads concurrently, and decrypts AES-128 via
WebCrypto.
TS→MP4 goes through mux.js first, falling back to the bundled ffmpeg.wasm to normalize
timestamps; multi-range merges normalize each segment, then concat.
No persistent content scripts — every request derives from the video you are watching.

## Screenshot credits

The video frames in the store screenshots come from the Blender Foundation's open movie
*Big Buck Bunny* (© Blender Foundation, www.blender.org, CC-BY 3.0),
served via the official mux.dev HLS test stream; other frames are locally generated test
cards.
Used under CC-BY 3.0 with attribution: https://creativecommons.org/licenses/by/3.0/
