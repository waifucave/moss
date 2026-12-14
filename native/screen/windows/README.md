# moss-screen (Windows)

The Windows screen helper, `moss-screen.exe`. It speaks the same wire as the macOS helper, with every op and event taken from `native/screen/core`.

- Capture: DXGI Desktop Duplication (dirty rectangles drive the stills planner); GDI BitBlt when duplication is refused. The cursor is sent as events, never drawn into the picture.
- Encoder: Media Foundation H.264 (a hardware MFT when one is enumerated, else Microsoft's software MFT). With no H.264 MFT the screen goes as stills, and the `ready` event says why in `video.note`.
- On the GDI fallback path the pointer is a plain arrow whenever the system's cursor picture cannot be read.
- Input: SendInput (absolute over the virtual desktop; text as Unicode units). Held keys are released on stop and on exit. A window running as an administrator cannot be controlled; the person is told once per watch with a `notice` event.
- It is the engine's direct child: no service, no elevation, no window, no socket, no prompt. `permissions` and `ask` answer true and true.

## Test-only switches

`--capture=gdi` forces the GDI path and `--no-h264` pretends no H.264 encoder exists. Only the CI harness passes them; the engine never does. The harness also sets `MOSS_SCREEN_DIAG=1`, which makes the helper print counts and timings of its encoder on stderr; the engine never sets it.

## Packaging

Ship `THIRD-PARTY-NOTICES.txt` beside `moss-screen.exe`. It holds the licence notices of every crate in the build and the Independent JPEG Group line. CI checks that every crate in `cargo tree --locked -e normal` is named in it.
