# CLAUDE.md

What a coding agent needs before its first change here. The detail is in the topic files under `docs/claude/` (index below): read the one for the area you are about to touch. The hard rules at the end always apply.

## What this is

**MOSS** is an app for talking with bots that do things for a person. **MOSS Code** is an app for working with coding agents. Both run on macOS, Windows and Linux, and as native apps on iPhone and Android. They share one engine, `moss-core`, a TypeScript daemon on Bun that keeps running when every window is closed.

- **The engine is the single source of truth.** It keeps the home (`~/.moss`: bots, sessions, plugins, settings), runs every bot, session, agent and tool, hosts the plugins and decides what needs a permission card. The apps, the CLI and the phones are views of its events.
- **Clients speak JSON-RPC 2.0 over NDJSON** on a Unix socket (`<MOSS_HOME>/run/core.sock`; a named pipe on Windows). Each says its role (`app`, `cli`, `remote` for a phone, `peer` for another computer, and others), and every method lists the roles that may call it.
- **A model's turns run inside the engine**, one Bun Worker per session, on the agent SDK (`@waifucave/clover-agent-sdk`; the version is pinned in `packages/core/package.json`). Other coding agents (Claude Code, Codex, OpenCode and more) are separate programs the engine talks to over ACP.
- **A person's computers and phones are one group.** Each computer that runs MOSS is an *environment*. One of them, the main one, runs the bots; sessions and files on any of them can be used from the others.
- **Almost everything around the engine is a plugin:** MOSS Code's window, models, voices, computer use, coding agents. A bot is not a plugin; it is the engine's own data.

**Where the product's decisions stand:** [docs/moss-spec.md](docs/moss-spec.md). Where the code has moved on since, the spec says so at that place, and the code is what holds.

## The parts

| Folder | What it is |
|---|---|
| `packages/core` | The engine, `moss-core`. `daemon.ts` and `daemon-parts.ts` put it together |
| `packages/protocol` | Every method and event between the engine and its clients, as zod schemas, and what is generated from them |
| `packages/cli` | The `moss` command and its terminal interface; also the engine binary's entry |
| `packages/plugin-sdk` | What a plugin builds against: the manifest, the catalogs, the UI types |
| `packages/app-release`, `packages/update-feed` | How the apps install, start and update the engine; the update feed's signature |
| `packages/test-harness` | Temporary homes, throwaway secret stores, several engines in one test |
| `apps/moss`, `apps/desktop` | MOSS and MOSS Code for desktop (Electron) |
| `apps/ios`, `apps/android` | Both phone apps on each system, native, over `native/phone-core` (Rust) |
| `plugins/moss/plugins` | The bundled plugins: MOSS Code's window parts, models, agents, OpenSky |
| `plugins/*` | The other plugins in this repo: Office, Creative, Media, Scene, Usage and more |
| `native` | Helpers for each system: the link between devices, mounts, sandbox, screen, terminal |
| `services` | The Cloudflare Workers (pairing, accounts, relay, push, webhooks, web companion) and the website |
| `extensions/winter-for-chrome` | OpenSky for Chrome, in a folder with its old name |
| `apple` | Swift code from the app before MOSS (its computer use, and Cowork, which is paused). MOSS's apps don't ship it |
| `scripts`, `packaging`, `infra` | Repo tools and CI, the installers, live infrastructure |

The conventions (package names, workspaces, what each folder must hold) are in [docs/moss-layout.md](docs/moss-layout.md); a test checks them.

## Names that look wrong and are not

The code was called Winter, and then Clover, before it was MOSS. Some old names stay on purpose: the SDK's packages (`@waifucave/clover-*`) and its repository (`clover-sdk`), the `winter` binary and `build:winter`, `extensions/winter-for-chrome`, what is under `apple/`, and strings already on the wire or on disk (`clover/link/1`, for example). Don't rename them in passing: `scripts/rename/` lists each with its reason, and `packages/core/test/rename/` fails on any other. The old names a person may have on disk (a `.clover/` folder in a project, a `CLOVER.md`, a `clover.json`) are read second, through `packages/core/src/old-names.ts` alone.

## Commands

```sh
scripts/pinned-bun <args>            # the Bun in .bun-version, beside any other Bun; use it wherever `bun` stands below
NODE_AUTH_TOKEN=$(gh auth token) bun install   # the @waifucave packages need a token that can read packages

cd packages/core && bun test path/to/file.test.ts   # one file (any part of its path); -t "name" for one test
bun test scripts                     # from the root: the repo scripts' tests, the layout's among them
pnpm test                            # every workspace, one after another: long, normally CI's
bun run typecheck                    # everything; typecheck:core, :protocol, :cli, :plugin-sdk, :scripts for one
pnpm protocol:generate               # after any change in packages/protocol/src; commit what it writes

bun run dev:daemon                   # builds and runs the dev engine on ~/.moss-dev; --dry-run prints the plan
bun run dev:app                      # builds and opens MOSS Code Dev on the same home; --dry-run prints the plan
bun run build:daemon                 # the engine: dist/daemon/<target>/
bun run build:app                    # MOSS Code, unsigned and unpacked; build:moss for MOSS
bun run verify:workflow              # one of the verify:* checks, which build and run a real compiled engine
```

The phone apps: `xcodebuild test -scheme MossPhoneKit` in `apps/ios/Packages/MossPhoneKit`, and Gradle in `apps/android` ([phones.md](docs/claude/phones.md)). The engine's tests run with `packages/core/test/preload.ts`, which gives them a temporary home.

**CI.** While you work, run the tests of what you touched; the rest is CI's. For the branch you are on:

```sh
scripts/ci/lane own-tests            # which test files read or sit beside what you changed (--run runs them here)
scripts/ci/lane start                # pushes the branch and starts CI on it, for what the change needs
scripts/ci/lane wait                 # waits for the run and prints each job's result
scripts/ci/lane failures             # the failing steps and their error lines
```

**An engine from the checkout** runs only on a throwaway home and a throwaway keychain:

```sh
H="$(mktemp -d)"
security create-keychain -p moss-throwaway-test-keychain "$H/test.keychain-db"      # macOS only
cd packages/cli && MOSS_HOME="$H" MOSS_PROFILE=dev MOSS_KEYCHAIN_SERVICE=com.waifucave.moss.core.scratch \
  MOSS_TEST_KEYCHAIN="$H/test.keychain-db" bun src/main.ts daemon run
```

An engine writes its log to `<MOSS_HOME>/logs/daemon.log`: read it before you try to reproduce anything.

## Two profiles

| | Installed | Development |
|---|---|---|
| Home | `~/.moss` | `~/.moss-dev` |
| MOSS / MOSS Code | `com.waifucave.moss` / `com.waifucave.moss.code` | the same with `.dev` |
| Engine: Keychain service and login item | `com.waifucave.moss.core` | `com.waifucave.moss.core.dev` |

- `MOSS_HOME` and `MOSS_PROFILE` are independent: the profile changes the identity, never the home. Set both.
- A plain `moss` is the installed command and may start the installed engine. In development use `bun run dev:daemon <command>`.
- After any change under `packages/`, restart the dev engine. Reopening an app alone changes nothing in it.
- On macOS, never run `~/.moss-dev` under plain `bun`: its Keychain items trust only the signed dev engine.

## Where to read more

| Read | Before you touch |
|---|---|
| [architecture.md](docs/claude/architecture.md) | More than one package, how the engine starts, the dev engine and its signing |
| [bots-and-routines.md](docs/claude/bots-and-routines.md) | A bot, its memory, its conversation, side threads, routines |
| [runtime-and-sessions.md](docs/claude/runtime-and-sessions.md) | Starting or resuming a session, the embedded runtime, model switches, the event log |
| [dispatch-and-messaging.md](docs/claude/dispatch-and-messaging.md) | Messages that arrive during a turn, agents that start or message others |
| [tool-surface.md](docs/claude/tool-surface.md) | What a model can call, hooks, the sandbox and the file fence, skills |
| [permission-cards.md](docs/claude/permission-cards.md) | Approval levels, a card, who may answer it, saved rules |
| [plugins.md](docs/claude/plugins.md) | The registry, the plugin host, a manifest, a capability, a bundled plugin |
| [devices-and-environments.md](docs/claude/devices-and-environments.md) | Pairing, links, the main environment, work and files on another computer |
| [phones.md](docs/claude/phones.md) | `apps/ios`, `apps/android`, `native/phone-core`, anything a phone sees or calls |
| [protocol-and-remote.md](docs/claude/protocol-and-remote.md) | A method, an event or one of its fields |
| [providers-and-credentials.md](docs/claude/providers-and-credentials.md) | Keys, sign-ins, the secret store, model providers |
| [internal-jobs.md](docs/claude/internal-jobs.md) | Titles, the command reviewer, memory upkeep, the session cleaner |
| [settings-and-migrations.md](docs/claude/settings-and-migrations.md) | A setting, a stored format, the database schema |
| [runtime-home.md](docs/claude/runtime-home.md) | `<home>/sdk`, run folders, where MCP servers and settings are read from |
| [mcp.md](docs/claude/mcp.md) | MCP servers, connectors and their sign-ins |
| [images.md](docs/claude/images.md) | Pictures in a message |
| [computer-use.md](docs/claude/computer-use.md) | OpenSky, app access, the older computer-use code |
| [usage.md](docs/claude/usage.md) | Usage, cost and plan limits |
| [testing.md](docs/claude/testing.md) | A test, a `verify:*` check, CI's scope |
| [release.md](docs/claude/release.md) | A version, release notes, the release scripts |
| [cowork.md](docs/claude/cowork.md) | Cowork. It is paused: no session can be created in it |

Each native helper, service and larger plugin has a README of its own. Finished plans and research are in [docs/archive](docs/archive/README.md): history, not instructions.

## Hard rules

### Installed apps, older ones too

- **Never start, stop, restart, replace, write to or clean up an installed MOSS or MOSS Code**, its engine, `~/.moss` or its Keychain items. It is somebody's daily app. A locally built release app has the same identity: build it, never open it.
- **The same holds for the apps that came before, which may still be in use on the same Mac: Clover, Winter and the one before Winter.** Never start, stop, write to or clean up:
  - the apps (`Clover.app`, `Winter.app`, `Norma.app`) and their `Dev` versions, their engines and login items;
  - their homes (`~/.clover`, `~/.winter`, `~/.norma`, and each with `-dev`) and app data folders;
  - their Keychain items (`com.waifucave.clover.core`, `com.winter.core`, `com.norma.core`, and each with `.dev`).
- A plain `winter` or `clover` command starts the installed app: don't run one. `packages/core/src/other-installs.ts` names all of these, and every guard refuses them through it.
- One exception, and it is the product's, never yours: at the first start of a fresh `~/.moss`, a person may press "Bring my data over", and the engine copies the Clover home (`packages/core/src/migration/old-home/`). It only reads the old one.
- `winter/maintenance` and the tag `winter-before-clover` hold the old Mac app. Never move the tag. Installed Winter apps still read their update feed from `releases/winter/`: leave it as it is.

### Tests, secrets and identity

- **Tests use only temporary homes and a throwaway keychain service**, never `~/.moss*`, the older homes above, `~/.claude*` or the real Keychain. `packages/core/test/preload.ts` sets this up; a test that starts an engine passes its own `MOSS_HOME`.
- **Secrets live in the system's secret store.** On macOS that is the Keychain; on Windows and Linux, one encrypted file whose key is in Credential Manager or the Secret Service ([docs/secrets-file.md](docs/secrets-file.md)). Never in plain text on disk, in a fixture, a log line or an error message.
- **Never run the live suites from an agent:** `e2e:cu-live` takes over the screen, `e2e:browser` drives real browsers. `dev:app` opens a window on the person's screen.
- Codex is told `originator: "moss"` (`packages/core/src/runtime-sdk/brand.ts`), a deliberate terms-of-service decision. Never change it to a first-party value.

### Product rules

- **No setting needs a restart.** Settings are read live ([settings-and-migrations.md](docs/claude/settings-and-migrations.md)).
- **Nothing specific to one plugin goes into the engine.** What a plugin needs becomes a general capability or point.
- **What a phone or another computer may call or hear is on a list, never let through by default.** Raw model reasoning (`reasoning_item`) never reaches a phone.
- **Colours and type come from the theme's tokens** (`packages/plugin-sdk/src/catalogs/tokens.ts`), never raw values.

### Versions and releases

- `VERSION` is the only version anyone edits, and only through `bun run version:bump` (or `:feature`, `:major`, `:to`).
- Nobody releases from an agent. The steps are in [docs/release-by-hand.md](docs/release-by-hand.md). `scripts/release.ts`, `tap:publish`, `dev:helper` and `dev:headless` belong to the old app and refuse to run (`scripts/held-scripts.ts`).

### Scope of security work

- **The boundary that must hold:** a device that is not the person's cannot get in through the link between their devices (pairing, keys, the direct connection). Security work there is in scope.
- Inside the person's own devices (their sessions, their bots, the sandbox's accounts, a mounted folder of their other computer), keep the protections that exist and add none. Don't chase timing gaps, leftover processes, swapped links or what another session of the same person could do. Close such a finding in one line.
- Bots and agents work as the person does where the level lets them: from ask if risky up with no sandbox and no folder closed (`packages/core/src/fence/open-level.ts` is the one place that says where). Fully automatic asks nobody; at ask if risky and accept edits a harmless command runs at once (`approvals/harmless-command.ts`), the reviewer reads the rest, and only what it finds really risky, or can't judge, shows a card. At ask and read only the sandbox, the cards and the key files' protection hold. A person's "Always block" and read rules hold at every level. Where a protection and function conflict, function wins.
- Never write, or ask another agent to write, a test, probe or measurement whose purpose is to get around, outrun or break one of the product's own protections, and never disguise what a test prints. Tests are ordinary rows: "X is refused", "Y works".
- If a model safeguard stops an agent or a reply, don't reword and resend, and don't do the stopped piece yourself. Drop it, say so in one line, and carry on with the rest.
