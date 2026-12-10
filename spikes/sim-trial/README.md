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

(filled in after the runs)
