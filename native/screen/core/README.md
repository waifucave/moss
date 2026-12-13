# core

`moss-screen-core`, the Rust library the Windows and Linux screen helpers share (`native/screen/windows`, `native/screen/linux`, built later). It is the logic of the macOS helper's `ScreenCore` (`native/screen/macos`) with no operating-system call in it, and the Swift tests of `ScreenCore` are its oracle: every test case of `WireTests`, `PacerTests`, `StillsTests`, `ScalingTests`, `AnnexBTests` and `InjectorTests` that does not need macOS is a Rust test with the same numbers. What the macOS helper does with ScreenCaptureKit, VideoToolbox, ImageIO and CGEvent, a Windows or Linux helper does with its own calls and hands the results to this crate.

```sh
cargo test --locked --manifest-path native/screen/core/Cargo.toml
cargo clippy --manifest-path native/screen/core/Cargo.toml --all-targets -- -D warnings
```

CI runs both on ubuntu-24.04, windows-2025 and macos-15 (`screen-core` in `.github/workflows/spike-screen.yml`).

## What it holds

| Module | What |
| :- | :- |
| `wire` | The framed wire (`encode`, `control`, `video`, `WireReader` for bytes in any pieces, the 0 and 16 MiB + 17 limits), the 16-byte stream frame (`StreamFrame`: config, frame, ended, parse), the config and ended JSON. |
| `control` | `parse_op`: every `op` of the control table, with the defaults and ranges of `start` (`StartOp`). |
| `events` | Every `ev` with the README's field names (`Event`), and the stop reasons with the `ended` frame each one sends. |
| `pacer` | `Pacer`: the window, the drop up to a keyframe, lowering to 70%, raising 15%, the 5 s ack timeout, the `stats` numbers (`StreamCounters`). |
| `stills` | `StillsPlan`: when the next JPEG picture goes, with its fps ceiling as a constructor parameter (2 by default), and the tick's decisions (`tick`, `picture_ready`, `picture_failed`). |
| `scaling` | `fit`: the size of a smaller picture (even sides, at least 64, never larger than the display). |
| `annexb` | Annex B and AVCC framing of H.264. |
| `input` | The `input` kinds and their validation (`parse_input`), the `InputBackend` trait a helper implements, and `Injector`, the held buttons and keys and what is let go of when the control stream ends. |
| `keymap` | The protocol's `kVK_*` key codes to Windows virtual-key codes (with the extended bit), to evdev codes and to X11 keycodes; the modifiers; an unknown code is `None`. |
| `pictures` | A cursor as PNG with its hotspot (`cursor_shape`), a picture as JPEG at a quality and a size (`jpeg_encode`), base64. |

## Choices where the Swift is open

- Parsing follows the Swift: numbers are read as doubles and truncated, unknown fields are ignored, a missing or mistyped optional field takes its default, and `start`'s window, `scale`, `quality`, `maxKbps` (50 to 50000, the protocol's) and a `bitrate`'s `kbps` are brought into their range. An unknown `codec` is refused (the Swift took it for h264).
- `input` is stricter than the Swift, which would trap on some values: a coordinate beyond 1,000,000, a wheel beyond 100,000, a key code beyond 65535 and a `text` of 0 or more than 1024 UTF-16 units are refused with a reason, as `packages/protocol/src/screen.ts` has them. `clicks` is brought to 1 to 3.
- A button or key counts as held only when the backend accepted its press, so a key the backend has no mapping for is never "held", and is not released.
- Windows Return and keypad Enter are both `VK_RETURN`; `WinKey.extended` tells them apart, and a helper sets `KEYEVENTF_EXTENDEDKEY` from it. Keys with no counterpart are `None`: Fn, the JIS keys other than the keypad comma (Linux only), keypad equals on Windows. The Help key and Keypad Clear follow what the viewers send: Help is Insert, Clear is NumLock.
- A JPEG's size is the size to encode at: a larger picture is averaged down to it, never scaled up.

## Dependencies

Four direct, all permissively licensed, none with a native build step or a git source (a lockfile is committed, and `cargo tree` in the CI job prints every package with its licence):

- `serde`, `serde_json`: MIT OR Apache-2.0.
- `png` (with its `fdeflate`, `flate2`, `miniz_oxide`, `crc32fast`, `bitflags` and their small helpers): MIT OR Apache-2.0, `miniz_oxide` also Zlib, `adler2` also 0BSD.
- `jpeg-encoder`: MIT OR Apache-2.0.

No GPL or LGPL package is in the tree.
