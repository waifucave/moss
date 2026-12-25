# native

MOSS's per-OS helpers, one area per folder. Each area is built by its own tool and has its own `README.md` saying what it is, how to build and test it on each OS, and what it may touch (`docs/moss-layout.md`).

| Area | What |
| :- | :- |
| `link/` | `moss-link`, the link between devices: a program of its own beside the engine (iroh) |
| `mount/` | `moss-mount`: another computer's folder inside a bot's command (FUSE on Linux, NFS over loopback on macOS) |
| `screen/` | `moss-screen`, watching and driving a computer's screen: capture, encoding and input, on macOS, Windows and Linux |
| `phone-core/` | the phone apps' shared core: keys, pairing, the link and its calls, card answers (Swift and Kotlin bindings) |
| `input/` | MOSS Code's native add-ons, such as the screen's geometry on macOS |
| `conpty/` | `moss-conpty`, the terminal's pseudo-console on Windows, shipped beside the engine |
| `win-launch/` | `moss-win-launch`, which starts the engine at sign-in on Windows with no console window, in a job that ends with it |
| `sandbox/` | probes from choosing the Windows sandbox; the launcher MOSS uses is `vendor/srt-win` |
| `link-sidecar/` | the prototype `link/` came from, with its benchmarks; not shipped |
