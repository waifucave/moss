# conpty

`moss-conpty.exe`, moss-core's terminal helper on Windows (the terminal panel's backend, `packages/core/src/tree/terminals.ts`). Bun has no pseudo-terminal on Windows, so without this helper the panel's shell runs on pipes: no colours or cursor control, no interactive programs, no resize, and Ctrl-C isn't a terminal's. The helper gives the shell a real pseudo-console (ConPTY) and relays its bytes. Rust, the standard library only: the Win32 calls are declared by hand in `src/win.rs`, so there is no dependency.

It changes how the terminal's bytes travel, never who runs the shell or what the shell may touch. The shell is the one the engine names (`userShell`: the person's own PowerShell, unsandboxed, as the person, as on macOS and Linux), with the environment and folder the engine gives it.

## What it does, and all it can do

Started by the engine as `moss-conpty --cols <n> --rows <n> --cwd <absolute folder> -- <absolute program> [arguments…]`, it:

1. creates a pseudo-console of that size (`CreatePseudoConsole`, looked up at run time: a Windows before 10 1809 has none, and the helper refuses with a reason instead of failing to load);
2. creates a job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, whose only handle is the helper's;
3. restores normal Ctrl-C processing for what it starts (the setting is inherited, and a spawner may have started the helper with Ctrl-C ignored) while ignoring Ctrl-C and Ctrl-Break on its own console with a handler of its own; then starts the program, suspended, attached to the pseudo-console (`PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`), in the given folder, with the helper's own environment (the one the engine started it with), no handle inherited, and puts it in the job. The program must be an absolute path: it is never looked up on the PATH or in the current folder;
4. starts itself once more on the same console as `moss-conpty --utf8-console`, in the job, which sets the console's input and output code pages to 65001 (UTF-8) and ends; then lets the shell run;
5. relays: the engine's input bytes to the console as they are (UTF-8; VT sequences and control characters untouched, so Ctrl-C is the 0x03 byte, which the console turns into the shell's Ctrl-C event as a terminal's would), the console's output bytes to the engine as they are, and a resize to `ResizePseudoConsole`;
6. ends: when the shell exits, every process left in the job is ended (a terminal's hang-up), the console is closed after its last output is relayed, and the exit code is reported; when the engine closes the helper's stdin, goes away or sends a frame it never sends, the job's processes are ended and the helper exits. However the helper itself ends, its job handle closes and Windows ends every process of the shell's tree (the shell's children cannot leave the job).

It opens no network connection and no file, reads no environment variable, registry value or file to decide what to start or where, and has no other mode. Its arguments are argv only. Ctrl-Break has no carrier: the engine's terminal API (`terminal.write`, `resize`, `close`) has no Break key, so a Break pressed in the panel arrives only as whatever bytes the panel sends for it.

## The wire

Frames both ways over stdin and stdout, the shape of `native/link`'s: a big-endian u32 length, then that many bytes, the first of which says what follows.

| From | Kind | Payload |
| :- | :- | :- |
| engine | `d` | bytes for the console's input |
| engine | `r` | u16 cols, u16 rows, big-endian, each 1 to 32767 |
| helper | `R` | u32 pid: the shell started |
| helper | `D` | bytes the console wrote |
| helper | `X` | u32 exit code: the shell exited; nothing follows |
| helper | `E` | UTF-8 text: the helper refused to start a shell, and why; nothing follows |

A frame carries at most 1 MiB after its kind. Anything else (a longer frame, an unknown kind, a malformed resize) ends the terminal. The engine's half is `packages/core/src/tree/conpty.ts`.

## How it ships and is found

Beside the engine, in the app's `resources/daemon/` (`moss-conpty.exe`, Windows only), on the link sidecar's road: `scripts/release/build.ts` builds it on Windows with `cargo build --release --locked` (`CONPTY_BUILD` in `scripts/build-packages.ts`) and stages it with the engine; both apps' `electron-builder.yml` pack it; `verifyWin` checks its Authenticode signature on a signed release; `engineSidecars("win32")` (`packages/core/src/bundled-identities.ts`) makes it one of the files an engine copy places beside the engine under the home, as an OPTIONAL one: carried when the bundle has it, skipped when it hasn't (a bundle built before it, a quick install, a dev build), never a reason to refuse a bundle. Only the release build's own checks require it. The engine finds it beside its own executable, links resolved (`bundledConptyBinary`), never from the environment or the PATH. Like `moss-link`, it is built from this source in the release build and carries no separate digest pin.

When the helper is missing, or can't start a shell (no ConPTY, a broken install, no ready frame within 15 s), the terminal runs the shell on pipes as before, the engine's log says so once (`PIPES_NOTE`), and the terminal's output carries `pipes: true` (`terminal_output`) so the panel shows one plain line: "This terminal is running without a console: no colours or full-screen programs." A dev daemon run from source has no helper beside it and uses pipes.

## Build and test

```sh
cargo test --locked --manifest-path native/conpty/Cargo.toml      # the frames and the arguments (any OS)
cargo build --release --locked --manifest-path native/conpty/Cargo.toml   # Windows
cd packages/core && MOSS_CONPTY_BIN=<path to moss-conpty.exe> bun test test/tree/conpty-windows.test.ts
```

CI's `tree` job, on its Windows leg (`.github/workflows/ci.yml`), runs the Rust tests, builds the helper and runs the engine's terminals over it for real, with `MOSS_CONPTY_REQUIRE_BINARY=1`. The `installers` job's Windows leg checks it is beside the engine in both apps. Windows x64 only: no Windows arm64 build ships.
