# Testing

*Read this before you write or run a test, a `verify:*` check, or anything that reads the engine's log.*

## The engine's log

Every engine writes what it prints to `<MOSS_HOME>/logs/daemon.log` (`packages/core/src/daemon-log-file.ts`: 8 MiB, one older file kept as `daemon.log.1`). `moss doctor` prints the path. Search it before you try to reproduce anything.

## Running tests

- **A test never touches the person's own things**: not an installed app, not its home, not the login Keychain, and it opens no window. The preloads give it a temporary home and a throwaway Keychain service.
- **Run the tests of what you changed while you work.** `pnpm test` (every workspace, serially); `cd packages/core && bun test`; `bun test path/to/file.test.ts` (substring); `bun test -t "name"`.
- **The pinned Bun**: CI runs `.bun-version`'s Bun. `scripts/pinned-bun <args>` runs that one beside any other on the machine (fetched on first use into the user cache, `~/Library/Caches/moss-bun/<version>/bun`, its zip checked against the release's SHA-256), with its folder first on PATH; `scripts/heavy` puts it first on PATH for every job. A run on another Bun prints one warning line from the preloads (`packages/core/test/bun-pin-warning.ts`); `build:daemon`, `dev:daemon` and the release refuse to run on one.
- **Built-binary e2e** (`packages/core/test/e2e/moss-{chat,code,dispatch}-e2e.test.ts` and others, `legacy-claude-agent-adoption-e2e.test.ts`) use `test/helpers/winter-binary.ts`'s `describeWithWinterBinary`: `MOSS_RUNTIME_EXECUTABLE="$PWD/dist/winter"` (`bun run build:winter`, from a sibling `../clover-sdk` or `$MOSS_SDK_CHECKOUT`) names the binary; unset → the version-matched npm platform package if installed, else SKIP; a missing path → warn and skip; `MOSS_RUNTIME_REQUIRE_BINARY=1` (CI) makes either a failure.
- **Linux skip audit**: CI's Linux core shards (`scripts/platform-tests.ts --config packages/core/test/platform-ci.json`) fail a file whose tests skip, or that runs none, unless it marks its macOS tests (`darwinTest`/`darwinDescribe`, or `*.darwin.test.ts`) or is in `linuxSkips` with a reason. Every new `skip`/`skipIf` needs one of the two, or it drops the whole merge-queue batch; run the command with `--not-darwin` locally to check.
- **Login-shell PATH**: every daemon boot merges the user's login-shell PATH into its own (`packages/core/src/login-shell-path.ts`); `MOSS_LOGIN_SHELL_PATH=off` (or `0`/`false`) skips it. The core and cli `test/preload.ts` set it — no test runs your real shell.
- **Keychain**: the same preloads set `MOSS_KEYCHAIN_SERVICE=com.waifucave.moss.core.test-isolated` (honoured only for a non-default home, `profile.ts`'s `keychainService()`).

## Per-process temp root

`packages/core/test/per-process-tmp.ts` is the FIRST import of every package's preload (core/cli `preload.ts`; protocol/plugin-sdk via `bunfig.toml`): one `<real tmpdir>/moss-test-XXXXXX` per test process, `$TMPDIR` pointed at it, the tree removed by a detached watcher once the process is gone, whatever the end (SIGKILL included). Never in-process: `bun test` exits natively (`process.on("exit")` never fires) and an `afterAll` rm blocks ~6 s into bun's 5 s hook timeout.

- A child gets the root only when the spawn passes `env: {...process.env}` — `Bun.spawn`/`Bun.spawnSync` with NO `env` hand the child the STARTING environment (measured on 1.3.14 and 1.4.4; 1.3.14's sync `child_process` calls did too, 1.4.4's re-read it); a bare spawn that leaks is a bug.
- `confstr`/macOS `mktemp` still answer the real per-user temp dir BY DESIGN (`agent/sandbox.ts` depends on it).
- Never leave temp dirs outside the root. Swift: `addTeardownBlock` or `defer`. SwiftPM itself leaves `TemporaryDirectory.*` + `.lock` files in `$TMPDIR` on every `swift build/test/package` — for a bulk Swift run point `TMPDIR` at a scratch dir you delete.

## A hand-started experiment daemon

A temp `MOSS_HOME`, no `MOSS_PROFILE`, a random `MOSS_KEYCHAIN_SERVICE=com.waifucave.moss.core.test-<random>` (`auth/secret-store.ts`); better, in-process: `startDaemon({ home, secrets: new FileSecretStore(...) })`.

## CI on a branch

The whole check runs on GitHub. On your own computer, run only the tests of what you are working on.

```sh
scripts/ci/lane start       # push this branch and start its own run
scripts/ci/lane start --at-once  # same own checks, selected systems start together
scripts/ci/lane short       # one progress report for that run
scripts/ci/lane wait        # wait for it: each job, its time, and what the run covered
scripts/ci/lane failures    # the failing steps and the error lines of their logs
scripts/ci/lane result      # the result from the commit's checks alone
scripts/ci/lane rerun       # only the failed jobs, once
```

`scripts/ci/lane --help` lists every option.

**What a run covers.** `scripts/ci-changes.ts` works it out from what you changed since the branch left `lane-int/moss`, the branch everything is joined on.

| Run | What it holds |
|---|---|
| Own (the default) | Names and layout, types, lockfiles and generated files always. The tests of what you touched, on Linux; on macOS and Windows only where a changed file names that system. Builds, packages and acceptance units only for their own sources |
| `--scoped` | Every area you touched with all its checks, and the acceptance units the change reaches |
| `--all` | Every job except the parked ones: the old Chrome extension's native host and Cowork's launcher, which run when their own sources change |
| A push to `lane-int/moss` | The quick checks only. Its scope line says `TIP CHECKS ONLY, NOT A FULL RUN` |
| Full | Everything, on every system: on `lane-int/moss` throughout the day (`.github/workflows/nightly-lane-int.yml`), and in main's merge queue unless such a run has tested the very same content (below) |

- **A green own run is not a full run.** It says what it covered. Repeat that when you report it.
- Read the finished run and both gates. `lane gate` leaves out most Windows jobs. The overall `gate` counts them too. `lane wait` returns success only when the run and both gates succeeded.
- `scripts/ci/plan.ts --base <rev>` says beforehand how many checks and Macs a change starts.
- A path that no area knows, CI's own definition, the toolchain and a lockfile start much more.
- By default an own run starts no Mac until its quick Linux jobs are green. When only a Mac can answer: `scripts/ci/lane start --only macos --units packages/core/<...>.darwin.test.ts`, or `--only acceptance --units <unit>`.
- `--at-once` lets the selected Macs start beside Linux and Windows. It keeps the same jobs and adds one Linux runner to report progress. The `changes` summary lists the short and long checks. A short check has a median time under 15 minutes by job and matrix leg. Unmeasured jobs stay short. Jobs waiting for a built package count as long. Queue time can make either part take longer.
- `lane short` and `lane wait` name failures as they appear. “Short part green, long part still running” is partial progress. `lane short` exits 3 while incomplete, 1 on a failure and 0 only for the successful finished run. Wait for the long checks before joining changes to device links, the sandbox, engine startup, the plugin host, permission cards or conversation storage and sync.
- An own run also leaves some jobs to the merge queue and the all-day run, each said with its reason in its scope line (`scripts/ci-changes.ts`, above `QUIET_UNITS`):
  - the two standard-user suites on Windows, when of the sandbox's sources only the approval checks changed, or only CI's own files or a lockfile did (then the fence's guard too), unless what runs the suites changed;
  - the acceptance units `media`, `creative`, `acp` and `surface-copy-host`, when only files every unit shares changed;
  - the Windows fence's arm64 job, when no Windows source changed;
  - every Windows job for a changed `*.linux.test.ts` or `*.darwin.test.ts`, when nothing else in the change calls for Windows (no Windows job runs such a file).

  `--areas windows` and `--units <unit>` bring them back. A rule whose job goes red in the all-day run for a branch's own fault is taken out again.
- A push ends the branch's older own runs and quick iPhone runs, in progress or not. A full iPhone run, a picture run or a Windows run goes on until a newer run of its workflow starts. What was started with `--keep` (`-f keep=true`) goes on whatever comes.
- A job that fails twice is a fault to find, not one to run again. `lane rerun` refuses a second time.

**When you change which tests run** (`scripts/ci-changes.ts`): an area lists what its tests *read*, not only where its code is. `scripts/ci/test-reads.test.ts` finds a path that a test names but that doesn't start its job. The core's tests are two areas: `core` also starts the macOS jobs, which run only the `*.darwin.test.ts` files and tests marked with the darwin helper (`scripts/platform-tests.ts`); `corelinux` is what only the Linux jobs read. Tests hold `release.md` and `settings-and-migrations.md` here to the code; a change to either, or to `usage.md`, starts the core's Linux tests.

## Landing on main

Main doesn't test the same content twice. The rule and its reasons are in `scripts/ci/proven.ts`; `changes` in `ci.yml` asks it and `gate` holds it.

- A landing is left untested when a full run of `lane-int/moss` has tested exactly its content: every job of the queue green on the first attempt, less than a day ago, and none of them red in another test of that content. (A job stopped by its own time limit is red too, though GitHub calls it cancelled.) The gate then names that run. So land the very commit that has a green full run.
- Everything runs when there is no such run, when the landing changes `ci.yml` or a script that decides which tests run, and whenever the question has no answer. The `changes` job says which it was.
- One such landing in ten is tested in full all the same. Its content chooses it, so a second try is chosen like the first.
- When one of those is red, nothing is left out any more. Find out what it was, then add the run's number with a sentence to `scripts/ci/repeats-looked-at.json`. It counts once it is on main.
- The check of a pull request into main tests nothing itself when its content is a commit of `lane-int/moss`. The queue does that.
- In the queue and on a pull request a job that should have run and was skipped is red.
- The pull request's check of the iPhone apps is no gate, and takes 15 Macs. It is left to the all-day set's run of the very same commit, ended or still going (`scripts/ci/set-has.ts`). Its summary names that run, and it is red when that run is. When the set has none, or it was stopped, the check runs on the pull request.

## Acceptance units

An acceptance unit starts a real app, without a window, on a fake model and drives it as a person would. The units are in `scripts/acceptance/shards.ts`, and each is a job of its own.

- A new unit is added to `ON_GITHUB` in `scripts/ci/acceptance-units.ts`, or to `NOT_ON_GITHUB` with its reason. A test fails when it is in neither.
- `scripts/ci/acceptance-scope.ts` says which change starts which unit: a unit's own step file starts that unit; the engine, the app, the SDK, the bundled plugins and the shared harness start all.
- A unit that fails runs once more in a fresh home, and the report says so. Both attempts are kept with the job.
- Waits are longer on a runner (`MOSS_ACCEPT_TIME_SCALE`). A row that measures speed counts only on a real Mac (`scripts/acceptance/measured.ts`).
- Card buttons are drawn by the engine and refuse a press they can't be sure was seen. The harness presses once more, as a person would; a covered button is never pressed again. `MOSS_SEALED_UI_ON_CI=1` runs the real presses of `apps/desktop/test/sealed-ui.test.ts`.
- `release` needs an app signed with the release's certificate, so it runs on a Mac that has it ([release.md](release.md)).

## The phone apps

They have workflows of their own; `lane start` starts none of them.

```sh
gh workflow run ios.yml -R waifucave/moss --ref <branch> -f quick=true -f only_tests="<Target/Class ...>"
gh workflow run android.yml -R waifucave/moss --ref <branch>
```

A quick iPhone run does the package tests, both apps' builds, the Release-build check, and the UI test classes you name (`MOSSUITests/<Class>`, `MOSSCodeUITests/<Class>`). `repeat=10` runs each of them ten times without a second attempt, to catch a failure that comes and goes. `pictures=true` draws the screens. Every UI job prints the crash reports of our own apps into its log, under `APP CRASH` (`apps/ios/Scripts/app-crashes.py`). The full run gives every UI test of both apps to 22 runners side by side (`apps/ios/Scripts/ui-parts.py`); a new test is dealt out by itself, and counts as 30 s until `ui-parts.py times` is run on the logs of a few whole runs.

## MOSS Code from source, and driving it

`scripts/pinned-bun scripts/preview/run.ts` starts MOSS Code from source in ONE window on a throwaway home (temp `MOSS_HOME`, temp user home, throwaway test keychain, fake model, fake agents) with sample sessions; `--once` does not watch, `--stop` ends it by its recorded pid, `--headless --shot <png> [--appearance light|dark]` draws one picture offscreen. It refuses to run under CI or a test run, never touches `~/.moss`, the login keychain or an installed app, and only exists in the app's `--preview` build (`__MOSS_PREVIEW_BUILD__`, compiled out of every other build; `scripts/test-build.ts` `PREVIEW_ONLY_APP_STRINGS` is the release-artifact gate). Rules and tests: `scripts/preview/lib.ts`, `lib.test.ts`.

`run.ts --control [--headless]` also opens a control door, and `scripts/pinned-bun scripts/preview/ctl.ts <command>` drives the running preview as a person at the window would (`shot`, `text`, `click`, `type`, `key`, `scroll`, `hover`, `drag`, `go`, `wait`, `theme`, `size`, `call`, `events`, `sessions`, `seed`, `logs`; `--help` lists them, `--json` gives the raw answer, a failure is one plain line and exit 1). The door is the preview build's only: the app serves a Unix socket in the run's own 0700 folder (mode 0600, a token only the preview command holds, one peer), forwards DevTools commands to its own window page (no remote-debugging port, no screen recording, no macOS permission, so a picture has no vibrancy behind the window) and runs four app actions; the preview command serves `ctl.ts` on a second socket in the same folder with its own token, kept in the run's record (a 0600 file in a 0700 folder). Without `--control` no door is opened. Engine calls go as the person's app to the preview's own engine only. `scripts/preview/control-lib.test.ts` holds the parsing, the token rule and the door's refusals.

`ctl.ts cards` lists the pending cards (id, session, title, where drawn); `ctl.ts approve <card-id>|--session <id> [--deny]` answers ONE named card through the app's own engine connection (never a sweep; in a `--real-agents` run it prints the agent and counts in `spent`). That is how a headless run passes a card: a real press (`ctl click "=Approve"`) on a sealed button reads "not-visible" in a headless window, which has no compositing for the button's visibility check. In the preview the window counts as in front whenever it exists, so a card stays drawn in the conversation or the window's strip. `ctl front` brings a visible preview's window forward.

`ctl.ts` also has `eval <js> [--frame <part of an address>]`, `frames` (the attached documents; the window's content is a `moss-plugin://` frame beside the `moss-core://app/` page) and `spent`. The canvas's "+" is the button `.cv-plus` (label "New session"; the sidebar has another by that name, which a text target finds first).

`run.ts --control --real-agents [--headless]` (preview only; it needs `--control`) runs the person's REAL Claude Code, Codex, OpenCode and Antigravity on their own logins. MOSS's home, user data, keychain service and socket stay throwaway; only those four agent processes get the real `HOME` and a PATH of their own program folders plus `/usr/bin:/bin:/usr/sbin:/sbin` (`real-lib.ts`, `realAgentEnv`); no other name of the person's environment reaches them, and MOSS's coding agent stays on the fake provider. Each real program runs behind `real-guard.ts`, which keeps a hard budget: at most 2 sessions per agent (a slot is taken at the first `session/new` or first prompt of a launch, not at launch), 12 non-probe launches per agent (only a launch whose whole argument list is `--version` is a probe), 3 turns per session, a per-turn limit of 180 s (cancel, then end), and a prompt of one line of text of at most 300 characters, a "Message from ..." frame line included (`session/prompt` is answered with an error otherwise). A line that is not one JSON-RPC object (a batch, a bare value) is refused and never reaches the agent. `ctl.ts spent` shows launches, sessions and turns apart. In this mode `ctl seed` approves only cards of sessions the seeding itself started, and is refused outright once a real session exists. `ctl.ts spent` and the end of the run print turns and sessions per agent; the end also compares names and times (never contents) of `~/.moss` and `~/Library/LaunchAgents` taken before and after, to show the engine wrote nothing there. The `message` seed scene is refused (it would use the real Claude Code and Codex). Per agent: start a session in a temp folder from the "+" panel (or `call`), `type`/`key Enter` "Reply with the single word OK." and `wait` for the turn to end, read the models, change the model once, send one message from a second session, `shot` the canvas and the session's tab, then `run.ts --stop`.

## Compiled-artifact gates

Each builds a real binary; none runs under `bun test`: `verify:workflow` (sandboxed workflow worker on `dist/moss-core`), `verify:automation-worker` (the older computer use's sandboxed worker; CI's `verify` job runs it beside `verify:workflow`, `verify:runtime-state` and `verify:runtimes` — the worker loads the whole graph, so a module throwing at load breaks every call of it), `verify:runtime-state`, `verify:fd-receiver` (the Cowork receiver thread, and the plugins' own Bun: no plugin-run probe in the release-shaped build, and in a probe build a plugin host runs on `moss-plugin-bun`, never moss-core, guarded, its outside import refused), `verify:runtimes` (the Release bundle's embedded runtimes), `verify:embedded` (one EMBEDDED chat turn, a Worker from `compile:core`'s 2nd entrypoint — `compile:core` is a `packages/cli` script), `verify:computer-helper` (the helper's `dist/dev` signature + a test build's handshake on a temp home), `verify:headless-helper` ([headless](../archive/old-app/headless.md)), `verify:sealed-core` (the dist `moss-core`, sealed by `scripts/seal-bun-doors.ts` — `DYLD_*` names on macOS under the asserted hardened runtime, NUL-led on Linux, Windows deliberately unsealed — run with every door Bun has: BUN_BE_BUN, BUN_OPTIONS' preloads, BUN_INSPECT, BUN_CONFIG_VERBOSE_FETCH, NODE_PATH, `=…` entries through a raw execve, the working folder's files, argv, DYLD, the TLS trust variables a release refuses (alone, empty, and duplicated with the refused entry first and last), a planted HOME on macOS (refused: HOME chooses the keychains, `startup-guard.ts`), `__fetch-probe`'s refusals (only loopback or one Apple URL, a 32-hex key), and a sweep of every BUN_*/NODE_* name in the binary; each must leave the core itself (`--version`), run no payload, open no debugger and show no request key; every run has no HOME and a temp MOSS_HOME; a door that could not run is an ERROR and fails the gate; the macOS seal needs SIP on (the gate prints `csrutil status` and proves dyld strips `DYLD_*` from the hardened copy; without that its DYLD doors, and an OS-store check plain Bun fails the same way, are UNPROVABLE, which passes with a notice only on a GitHub-hosted runner, whose macOS images run with SIP off); CI's machine job runs it on all four targets, and the proof on a SIP-on Mac is `bun run verify:sealed-core:proof` there (`--require-proof`: any UNPROVABLE fails, whatever the environment says), one command, no keychain or launchd; `release/publish.ts --create-draft` runs it on the signed app's core and makes no draft without it).

## Swift

`swift test` in `apple/ComputerUse/WinterComputerUse` (helper shell), `apple/ComputerUse/WinterCUCore` (engine; `WinterCUPresentation` beside it), `apple/ComputerUse/WinterBrowserHost`. These are the older computer use, which MOSS doesn't ship ([computer-use](./computer-use.md)). The phone apps' tests are in [phones.md](./phones.md), the mount helper's in `native/mount`.

## Idle wakeups

`bun run check:idle-wakeups` boots an isolated daemon, fails over 50 interrupt wakeups/s; `--pid N` measures a running one read-only. It reads the process's own counters (`proc_pid_rusage`) and prints `top`'s IDLEW (package-idle wakeups) beside them: on macOS 26 under load IDLEW read 0 for every process, a 5 ms timer included (2026-11-05), so it no longer gates. Measured then: an idle daemon wakes about once a second on Bun 1.4.4 and ten times on 1.3.14. (`top`'s IDLEW is the SINCE-LAUNCH count unless `-c d`.)
