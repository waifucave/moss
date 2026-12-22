# moss-win-launch

The Windows logon task's launcher (`resources/daemon/moss-win-launch.exe`). `moss-core.exe` is a console program, so a task that
runs it directly draws a black console window at every login. This program is a GUI-subsystem executable (no console, no window,
no output) that starts the program it is given with `CREATE_NO_WINDOW`, in a job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
(ending the launcher, as Task Scheduler's end does, ends the program and everything it started), waits for it and exits with its code.

    moss-win-launch.exe <program> [arguments...]

The program is named explicitly, not found beside the launcher, so the task can also run `cmd.exe ...` for its fallback form. The
arguments after the program reach it as written (its command line is the launcher's own with the launcher's name removed), so a
quoted argument keeps the quotes `cmd.exe /c "..."` needs. The program token (only it) has its `%NAME%` variables expanded, as CreateProcessW expands none; the arguments are never expanded here. A start failure exits 1 with nothing printed.

Linked with the C runtime in (`+crt-static`, `scripts/build-packages.ts`'s `linkBuildEnv`), no dependencies, built by `scripts/release/build.ts`.
`cargo test --locked --manifest-path native/win-launch/Cargo.toml` runs on any system (the command-line logic is portable).
