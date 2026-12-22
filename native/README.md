# native

MOSS's per-OS helpers (plan §7), one area per folder. Each area is built by its own tool and has its own `README.md` saying what it is, how to build and test it on each OS, and what it may touch (`docs/moss-layout.md`).

| Area | What | Lane |
| :- | :- | :- |
| `sandbox/` | the OS sandboxes the daemon runs tools in | C |
| `input/` | the desktop app's native input helpers | E |
| `mounts/` | the folder tree's mounts | J |
| `link-sidecar/` | the link's transport, if Bun can't load iroh | H |
| `link/` | `moss-link`, the link sidecar the core ships with (iroh, spike S1's choice) | H |
| `conpty/` | `moss-conpty`, the terminal's pseudo-console helper on Windows (ConPTY), shipped beside the core | CT |
| `win-launch/` | `moss-win-launch`, the Windows logon task's window-less launcher: starts the engine with no console window, in a job that ends with it | L1 |
| `mount/` | `moss-mount`, the cross-computer mount helper: another computer's folder inside a bot's command (Linux FUSE launcher, macOS NFS loopback) | FS |
| `phone-core/` | the phone apps' shared core: keys, pairing, the link and its RPC, card answers (Swift and Kotlin bindings) | PC |
| `screen/` | `moss-screen`, the built-in remote-control host (capture, encode, input; macOS first) | L9 |

Each area arrives with its lane; until then its folder may be missing or hold only its README.
