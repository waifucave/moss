# Architecture

*Read this before you touch more than one package, how the engine starts, or the dev engine and its signing.*

## The processes

| Process | What it is | Code |
|---|---|---|
| **The engine**, `moss-core` | One per home. Runs everything, keeps running when the windows are closed, starts at login. One compiled Bun binary, which is also the `moss` command | `packages/core`, entry `packages/cli/src/main.ts` |
| **MOSS** and **MOSS Code** | Two Electron apps. Each carries a copy of the engine and works alone; with both installed they share the one engine | `apps/moss`, `apps/desktop` |
| **The background host** | MOSS Code's own program without a window. Draws what is outside a window: the island, the pill, on-screen parts. The engine starts it | `packages/core/src/host`, `apps/desktop/src/main` |
| **Plugin processes** | Plain Bun, one worker per plugin | [plugins.md](plugins.md) |
| **Native helpers** | The link, mounts, the sandbox, the screen, the terminal: small programs the engine starts when it needs them | `native/`, each with a README |
| **Coding agents** | Other makers' programs, over ACP. MOSS's own coding agent runs inside the engine | `packages/core/src/agents` |

The apps, the background host, the CLI and the phones are clients. None keeps state of its own that matters: they show what the engine says.

## Inside the engine

`daemon.ts` starts it: the lock, the stores, the secret store, the plugins, the server. `daemon-parts.ts` then starts what runs over the links between devices: the bots, the agents, the other environments, the browser. The server listens before all parts are up, and a call for a part still starting says so.

**Two protocols live side by side.** Most of the engine speaks MOSS's own: the methods in `packages/protocol/src/<area>.ts`, served by `ipc/moss.ts`, used by both apps, the phones, the plugins and most of the CLI. The older one (`packages/protocol/src/methods.ts`, `events.ts`, served by `ipc/server.ts`) came with the code. The CLI's terminal interface and `moss -p` still use it, with its own kinds of session (`code`, `dispatch`, `chat`). New work goes into the first. Several topic files here are about the second, and say so.

| Folder in `packages/core/src` | What it holds |
|---|---|
| `bots`, `routines`, `sessions` | [bots-and-routines.md](bots-and-routines.md) |
| `runtime-sdk/turn-loop` | The turns of a bot and its side threads |
| `agents`, `projects`, `code-routines` | Coding sessions and what MOSS Code does with them |
| `approvals`, `surfaces` | [permission-cards.md](permission-cards.md) |
| `plugin-host`, `registry` | [plugins.md](plugins.md) |
| `links`, `devices`, `lease`, `computers`, `tree`, `mount`, `sync` | [devices-and-environments.md](devices-and-environments.md) |
| `fence` | What a command or a tool may read and write, on each system |
| `browser`, `screen` | The built-in browser and remote control of the screen |
| `contracts` | The interfaces between the parts, each with a fake and a suite both must pass |
| `platform`, `update`, `host` | Peers and pipes on each system, updates, the background host |
| `runtime-sdk` (the rest), `projector`, `capabilities`, `agent`, `workflows` | The older kinds of session: [runtime-and-sessions.md](runtime-and-sessions.md), [tool-surface.md](tool-surface.md) |

**Never hold the engine's main thread.** Everything runs on it. A synchronous file or process call that can wait on a disk, a mounted folder or another program stops every bot and window. `packages/core/test/main-thread/` keeps a list of the synchronous calls there are and fails on a new one.

**Scripts a model writes** (workflows) run in the engine's own binary, started again as a worker inside the system's sandbox. The worker refuses to run outside it. `bun run verify:workflow` proves that on a compiled engine; keep it green.

## Starting, stopping, updating

- `moss-core supervise` runs the engine and restarts it after a crash. The login item (launchd, a scheduled task, a systemd user unit) runs that: `packages/core/src/platform/login`.
- One engine per home, held by a lock the system releases when the process ends (`lock.ts`).
- An app that is newer than the engine brings its own and waits until nothing is running. One that is older updates itself before it connects (`packages/app-release`, `update/release-door.ts`).
- A server's engine updates itself (`packages/cli/src/self-update.ts`).

## The dev engine

`bun run dev:daemon` compiles the engine to `dist/dev/moss-core` and runs it on `~/.moss-dev`. `--no-build` reuses the last one; any other arguments run through the binary (`bun run dev:daemon doctor`); `--dry-run` prints the plan. The header of `scripts/dev-daemon.ts` explains all of it.

On macOS the binary is signed with the team's certificate, because a Keychain item trusts the program that made it:

- **The transition** runs once per Mac: `bun run dev:daemon --transition`, with the dev apps and engine stopped. It hands the items an earlier plain-Bun engine made to the signed one. Interrupted, it can run again.
- **After it, every process on `~/.moss-dev` must be that signed binary.** Plain `bun` is asked for each item.
- `keychainService()` (`profile.ts`) takes `MOSS_KEYCHAIN_SERVICE` only for a home that is not a profile's own. That is how tests stay off the real Keychain.

`bun run dev:moss` opens MOSS Dev, the bots app. It starts the dev engine if needed and stops only the one it started when the app exits. `bun run dev:app` opens MOSS Code Dev and needs a running dev engine. On macOS each uses its own signed copy of Electron.

Both refuse `~/.moss` and the homes of the older apps by their real paths (`other-installs.ts`).

## The Swift code under `apple/`

`apple/ComputerUse` (the older computer-use helper and its browser host) and `apple/Cowork` stand on their own and are not shipped. `apple/Winter` is only the Xcode project of those helpers. The older Mac app itself is on the branch `winter/maintenance`.
