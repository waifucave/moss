# Sim trial: idb and baguette on GitHub's Mac runners

Settles which of two open-source tools can stream an iOS Simulator's screen and send it touches on today's runtimes.
Nothing here runs on a developer Mac: `run.sh` refuses to start off a GitHub-hosted runner. Results are printed in the
job log as `ROW` lines (no artifacts); read them through the API.

- idb: `meta/fb/idb-companion` (Homebrew) + `fb-idb==1.8.0` (pip), `video-stream` and `ui tap|text`.
- baguette: release `v0.5.9` (macOS arm64 tarball, sha256 checked against the published checksums), `stream`, `tap`, `type`, `heal`.

Matrix: image `macos-26` (Xcode 26.x) and image `xcode-27` (Xcode 27, macOS 27). Per image the newest and the oldest installed iOS runtime.

## What a row says

Start: `step=load_wait` prints the 1-minute load at the start and after the bounded wait (up to 8 min, until load <= 2).
Per tool and runtime (device: an "iPhone 17" if present):

- `step=boot boot_s`: `simctl boot` + `bootstatus -b`.
- `stream_format=…`: a 10 s stream while the screen is kept moving (appearance toggled every second, so a stream that only sends changes has something to send).
  `frames_10s` counts MJPEG JPEG start markers, H.264 (idb, Annex B) slice NAL units, or AVCC (baguette) keyframe+delta chunks; `avg_fps` = frames / window;
  `first_frame_ms` is from the stream command's start to its first frame; `frame_wxh` from the first JPEG (MJPEG, AVCC seed), `n/a` for idb H.264; `bytes_10s` is stdout bytes.
- `step=tap`: the tool's own accessibility tree is asked for the "General" row of Settings, the tool taps its centre, and `simctl io screenshot` hashes
  before and after (status bar clock pinned) say `tap_changed`. `target_src=none` means the lookup failed (then see `step=tap_sweep`, fixed points, which tells a dead input path from a failed lookup).
  Baguette also tries `heal` once if nothing worked (`step=tap_after_heal`).
- `step=text`: the Settings search field is tapped, "hello" typed, hashes compared.
- A failure is `ROW … FAIL reason="…"`.

Limits: taps are in points (screen pixels / 3 for the iPhone 17 class); one device per runtime; fps is a short-window figure on a shared runner without a GPU guarantee.

## Result table

Run 48565325260 (head 13fd4c697), one job per image and runtime. "-" = did not run. Read with care: shared 3-core runners, no GPU, and the moving
page may not have animated in every run (frame counts are very uneven between identical setups), so fps is NOT a reliable figure here.

| runtime | tool | boots | stream | tap (AX target) | text |
|---|---|---|---|---|---|
| iOS 26.5 (Xcode 26.6) | idb 1.8.0 | yes | mjpeg 1 frame/10 s, first 4.7 s, 1206x2622; h264 1 frame, first 3.8 s | changed | changed |
| iOS 26.5 | baguette 0.5.9 | yes | mjpeg default: 0 bytes in 10 s; mjpeg --fps 30 --scale 2: 1 frame (2.2 s); avcc default: 228 KB but 0 frames counted; avcc --fps 30 --scale 2: 5 frames | changed | not changed |
| iOS 26.2 (Xcode 26.6) | idb 1.8.0 | yes | mjpeg 1 frame (4.0 s); h264 1 frame (4.1 s) | AX tap not changed, sweep tap changed | not changed |
| iOS 26.2 | baguette 0.5.9 | yes | mjpeg default 0 bytes; mjpeg 30/scale 2: 1 frame (1.3 s); avcc default 180 frames = 17.8 fps (first 2.9 s, 1206x2622) | changed | changed |
| iOS 27.2 (Xcode 27.1) | idb | boots; the picked device was an "iPhone Duo" and `simctl io screenshot` failed on it | - | - | - |
| iOS 27.2 | baguette | boots | - (same device) | - | - |
| iOS 27.0 (Xcode 27.1) | idb | boot failed | - | - | - |
| iOS 27.0 | baguette 0.5.9 | yes | mjpeg default 0 bytes; mjpeg 30/scale 2: 1 frame (4.7 s); avcc default 0 frames counted (223 KB); avcc 30/scale 2: 58 frames = 11.4 fps | changed | changed |

Device Hub key (`com.apple.coredevice.dtuhidd.active`) was 0 on every device on the Xcode 27 image, so baguette's Device Hub heal was not exercised.
