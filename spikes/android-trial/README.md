# Android emulator trial: adb or the emulator's gRPC

Settles how a device-preview panel can show an Android emulator's screen live and send it touches and keys.
Nothing here runs on a developer machine: `run.sh` refuses to start off a GitHub-hosted runner. Results are printed in the
job log as `ROW` lines (no artifacts); read them through the API. The branch stays unmerged, as a spike.

Setup is the one of `android-engine.yml`'s `emulator` job (ubuntu-24.04, its KVM step, `android-emulator-runner` v2.38.0, API 34, x86_64,
google_apis, the same emulator options) plus `-grpc 8554 -grpc-use-token`. No extra download: adb, the emulator and its proto
file come from the runner's SDK; the client is Bun with built-in modules only (`node:http2`, with a hand-written HTTP/2 client over `node:net` as the fallback).

- (a) adb: `exec-out screencap -p` stills, `exec-out screenrecord --output-format=h264 -` stream, `shell input tap|text`.
- (b) the emulator's gRPC (`EmulatorController`): `getScreenshot` and `streamScreenshot` for frames, `sendTouch` and `sendKey` for input; the few messages are hand-encoded, field numbers read from `emulator_controller.proto` on the runner.

## What a row says

- `step=boot`: seconds from the workflow step before the emulator action to the start of the trial (includes the action's own setup and system image) and the guest's uptime.
- `step=stream` / `step=stills_loop`: 10 s while the screen keeps moving (night mode toggled every second). `frames_10s`, `avg_fps`, `first_frame_ms` (from the call's start), `frame_wxh`, `bytes_10s`.
- `step=tap` / `step=text`: the Settings search field is found by uiautomator, tapped through the path, then "hello" typed. A screenshot hash before and after (from the path's own still source; status bar clock pinned with demo mode) gives `changed` and `latency_ms` (from just before the input was sent to the first differing screenshot, so it includes one screenshot call).
- `step=token_probe` / `token_summary`: the same call with no token, a wrong one, and the one from the emulator's discovery file.
- `step=load`: the 1/5/15-minute load average at the start, between and at the end.
- A failure is `ROW … FAIL reason="…"`.

## Result table

(filled in from the run)
