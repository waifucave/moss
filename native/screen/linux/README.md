# linux

`moss-screen` for Linux on X11: the helper the engine starts for screen viewing. A Rust bin crate (`moss-screen`) on `moss-screen-core` (`../core`) by path: the wire, the pacer, the stills planner, scaling, Annex B, input state and the key maps are the core's; this crate holds what touches the system. Wayland is not in this version (lane LW).

```sh
cargo test --locked --manifest-path native/screen/linux/Cargo.toml
cargo clippy --locked --manifest-path native/screen/linux/Cargo.toml --all-targets -- -D warnings
cargo build --locked --release --manifest-path native/screen/linux/Cargo.toml --bins
```

The helper is built and proven on x86_64 and arm64 Linux. `.github/workflows/spike-screen.yml` runs the job "screen helper" on `ubuntu-24.04` and `ubuntu-24.04-arm`: the tests, clippy, a check of the libopenh264 layouts against the real header, the notices check, and `screen-harness` (this crate's second binary, CI only) driving `moss-screen` as a child with pipes on an Xvfb, printing `[screen] <runner> <row>=<value>` rows.

## Behaviour

- The same wire and lifecycle as the macOS helper (`../macos`): every op and event is the core's type. `ready` carries no `responsible`. `permissions` and `ask` answer true and true (X11 has no grants).
- The session comes from the variables the engine hands it (`DISPLAY`, `XAUTHORITY`, `XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`). A Wayland session (even with XWayland) is refused with "watching a Wayland desktop isn't in this version yet"; no display at all with "no one is signed in to a desktop on this computer". Nothing is captured through XWayland.
- X11 over the protocol with x11rb's pure Rust connection (no libX11, no libxcb link): XRandR for displays (global points, top-left origin), MIT-SHM for the picture (a plain GetImage where the server has none), XDamage to decide when a picture is taken (a still screen costs nothing), XFixes for the cursor (events only, never in the picture), XTEST for input.
- Input is taken only while a watch runs. Keys are the core's evdev code plus 8; Command is Super (sending it as Ctrl is the viewers' job); text is typed by keysym lookup, with a temporary remap of a spare keycode only for a keysym the keyboard has no key for, put back after 300 ms; what is held is let go of on `stop` and on exit.
- Encoders, loaded only if the system already has them and always with dlopen: (1) VA-API H.264 through libva and its driver, (2) the system's libopenh264 (`.so.7`, `.so.8`, `.so.6`, then `.so`), (3) stills from the core's JPEG at half size, up to 10 a second, after an `error` event saying why. Each H.264 rung gives Annex B with SPS and PPS before every keyframe, a keyframe on request, the pacer's bitrate and the config's `codecString` from the SPS. Rung 1 is detection only in this version: when a driver offers H.264 encode the stream goes on to rung 2 and says so.
- The process is the engine's direct child: no socket, no window, no prompt, nothing installed.

## Third-party notices

`THIRD-PARTY-NOTICES.txt` names every crate in the build tree with its licence and notice, and carries the Independent JPEG Group line that `jpeg-encoder` (through `moss-screen-core`) asks for. It ships beside the binary (packaging is the installer lane's). The file is generated on CI by `scripts/release/screen-notices.ts` from `Cargo.lock` and the crates' own licence files; the job "screen notices" prints the generated file in its log and fails if it differs from the committed one.
