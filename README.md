<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-on-dark.svg">
    <img alt="MOSS" src="assets/brand/lockup-on-light.svg" width="250">
  </picture>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue.svg"></a>
</p>

MOSS is two desktop apps on one engine. **MOSS** is where you talk to your own bots, which keep working for you
in the background. **MOSS Code** is where you run coding agents, side by side, and where plugins can reshape the window.

Both run on macOS, Windows and Linux, on your own model accounts. Pair your computers and a bot can work on any of
them: another computer's folder shows up in its commands as a real folder. Phone apps for iPhone and Android are
being built.

> **Not released yet.** The first public release is still being built. There is nothing to download today, and
> nothing on this page is a promise of a date. When it is out, it will be on the
> [Releases page](https://github.com/waifucave/moss/releases) and on [moss.waifucave.com](https://moss.waifucave.com),
> which also has the user docs.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="services/site/public/pictures/moss-window-dark.png">
    <img src="services/site/public/pictures/moss-window-light.png" width="100%" alt="The MOSS window with sample bots: the list of bots on the left with their faces and what each is doing, and a conversation with Juniper about a flight, ending with a card asking for an OK to book.">
  </picture>
</p>

## What you can do with it

### Bots, in MOSS

A bot is someone you talk to. Each has a face made from its name, one long conversation, a memory folder of notes it
keeps for itself, and routines. MOSS starts you with one bot, also called MOSS; you make the rest.

- **Ask in your own words.** A bot reads and changes files, runs commands in a sandbox, searches the web and reads
  pages, uses a browser of its own in the background, messages your other bots, and hands coding work to a coding agent.
- **Memory** is plain files: an index, `MEMORY.md`, and the notes it links to, in the bot's folder under
  `~/.moss/bots/`. You can read every file in the bot's settings.
- **Routines** run a bot with saved instructions on a schedule, or when a service calls the routine's webhook. Ask for
  one ("every weekday at 9, sort my Downloads folder") and the bot writes it. Each routine is a Markdown file in
  `~/.moss/routines/` that you can edit.
- **Voice**, with a voice plugin and your own key for it: the bot speaks its replies and listens while you hold the
  talk button.

Closing a window stops nothing. The engine keeps bots and routines running, and a bot that needs you still reaches you.

### Coding agents, in MOSS Code

Each session is one coding agent you pick, working in one folder. The start page is a canvas of all your sessions.
MOSS Code ships a plugin for each of these agents; you install the agent itself the way its makers say, and MOSS
Code finds it:

MOSS's own coding agent (built in), Claude Code, Codex, Gemini CLI, Antigravity CLI, Cursor, Copilot, Devin, Grok,
DeepSeek Harness, OpenCode, Qwen and Kimi.

Claude Code and Codex are started through a small ACP adapter that MOSS downloads from npm once, after you OK a card
that names the package. Any other agent that speaks ACP can be added with a plugin. Sessions can message each other,
and a bot in MOSS can start a session and follow it.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="services/site/public/pictures/moss-code-canvas-dark.png">
    <img src="services/site/public/pictures/moss-code-canvas-light.png" width="100%" alt="MOSS Code's canvas with sample sessions, each a block with its agent, title and what it is doing, and the bot MOSS joined by a line to the session it started.">
  </picture>
</p>

### Your own model

MOSS doesn't come with a model. Sign in to a subscription you already have, paste an API key, or use a model running
on your own computer (Ollama, LM Studio, llama.cpp, vLLM and others). Over 200 model-provider plugins ship with it,
OpenAI, Anthropic, Google, OpenRouter, xAI, DeepSeek and Mistral among them. Claude subscriptions can't be used in
MOSS; an Anthropic Console sign-in, billed to your API account, can.

### Plugins

Almost everything outside the engine is a plugin: model providers, tools, voices, coding agents, routine triggers,
MCP servers, and most of MOSS Code's window. A plugin is a folder with a `moss.json`. You can add one from a folder,
from npm, from a link, or from a plugin index, in either app or with `moss plugin install`. MCP servers, skill
folders, agent files and Claude Code plugins are wrapped as plugins for you (`moss plugin wrap`). Nothing a plugin
brings runs until you OK a card that says what it may do. In MOSS, plugins add tools, models and voices but don't
change its window; in MOSS Code they can restyle and rearrange it.

### Approvals and the sandbox

You set an approval level for each computer, from **Read only** to **Fully automatic**. The default, **Ask before
risky actions**, lets a bot work on its own inside its sandbox and your ordinary folders, sends unclear actions to a
safety reviewer (a model), and asks you on a card before deleting files, buying anything, or anything the reviewer
isn't sure of. Shell commands run in the system's sandbox (Seatbelt on macOS, bubblewrap on Linux, a separate
restricted account on Windows), which keeps them off the network. Two exceptions, as the docs state them: on Linux
each session gets a private loopback of its own for local ports, and on Windows a command can reach this computer's
own loopback address. A command runs outside the sandbox only when you say yes to a card for that command. Coding agents keep their own sandboxes, and their permission requests go through the same level and cards.
This is not a guarantee: plugins are trusted code, and on Windows and Linux a plugin's code runs as you, which its
install card says. [Approval cards and levels](https://moss.waifucave.com/docs/approvals/) has the details.

### Your computers, linked

Pair two computers with a code, then check that the same four words show on both screens. The link between them is
direct and encrypted end to end; when a direct path can't be made, a relay carries the encrypted traffic. No account
is needed.

Once paired, a bot sees `home/<Computer>/` for each of your computers. Its file tools run on the computer that holds
the files, `cd home/Studio/web-app && git status` runs on Studio, and a `cp -r` between computers sends the files
directly. A bot's commands also see the other computer's folder as a real mounted folder (a live folder): on macOS,
on Linux when installed from the `.deb` or `.rpm`, and on Windows through
[WinFsp](https://github.com/winfsp/winfsp). Each computer judges every change to its files by its own approval level.
[Working across computers](services/site/content/docs/computers.md) has the details.

### Phones

MOSS and MOSS Code for iPhone and Android are being built (`apps/ios`, `apps/android`). They are not out, and the
desktop release doesn't wait for them.

## Status

- The first public release is not out. There is no version number to quote yet. The releases already on the
  Releases page are the earlier Mac app's (below), not MOSS.
- **Windows:** the installers are not code-signed at first, so Windows may warn that it doesn't know the publisher.
- **macOS:** the release builds are signed with a Developer ID and notarized by Apple.
- **Linux:** the packages themselves are unsigned; the apt and dnf repositories' metadata is signed. The repositories'
  address is not final.
- **Homebrew and winget:** the release scripts make the casks and manifests, but they are not published yet.
- **Not in the first release:** controlling your screen (clicking and typing in your apps), taking over a bot's
  screen (you can watch it, not drive it), and bots together in one conversation.
- MOSS is for people 13 and older.

MOSS is not new code. It grows from Winter, a Mac assistant, and some code from that app is still in this repository
(the Swift packages under `apple/`), which MOSS's apps don't ship.

## Install (from the first release)

These steps are for when the first release exists. Each app has its own installer. Install MOSS, MOSS Code, or both:
each carries the engine and runs on its own, and with both installed they share one engine and one home folder,
`~/.moss`.

| System | Needs | Files |
| :- | :- | :- |
| macOS | macOS 27 or later, Apple silicon | `MOSS-<version>.dmg`, `MOSS-Code-<version>.dmg` |
| Windows | Windows 11, x64 | `MOSS-Setup-<version>.exe`, `MOSS-Code-Setup-<version>.exe` |
| Linux | Ubuntu 26.04 LTS or current Fedora, x64 or arm64 | `.deb`, `.rpm`, or `.AppImage` for each app |

**macOS.** Open the `.dmg`, drag the app into Applications, and open it.

**Windows.** Run the installer and open the app from the Start menu. Windows may warn that it doesn't know the
publisher (see Status).

**Linux.** On Ubuntu install the `.deb`, on Fedora the `.rpm`. They are the ones to prefer: they also install the
security profile the sandbox needs on Ubuntu, and only they give a bot the live folders of your other computers. The
`.AppImage` runs anywhere else and needs FUSE. The `.deb` and `.rpm` will also come from MOSS's own apt and dnf
repositories; [packaging/linux/README.md](packaging/linux/README.md) has the setup lines, and their address is not
final.

Both apps update themselves from this repository's releases. The engine, `moss-core`, starts at login (a launch agent
on macOS, a scheduled task on Windows, a `systemd --user` service on Linux). Each release also has the engine alone,
`moss-core-<version>-<system>`, for a computer with no app, such as a server. On first open, a setup guide asks you
to add a model provider and pick a default model. The [install page](https://moss.waifucave.com/docs/install/) has
more.

## Build from source

You need [Bun](https://bun.sh) at the version in `.bun-version` (`scripts/pinned-bun` fetches and checks it beside any
other Bun you have), and a GitHub token with `read:packages`: the agent runtime's `@waifucave` packages come from
GitHub Packages, which needs a token even to read.

```sh
git clone https://github.com/waifucave/moss.git
cd moss
NODE_AUTH_TOKEN=$(gh auth token) scripts/pinned-bun install   # gh's token needs read:packages: `gh auth refresh -s read:packages` once
```

Run an engine from the checkout on a throwaway home and a throwaway Keychain service, never on your real `~/.moss`:

```sh
cd packages/cli
MOSS_HOME="$(mktemp -d)" MOSS_PROFILE=dev MOSS_KEYCHAIN_SERVICE=com.waifucave.moss.core.scratch ../../scripts/pinned-bun src/main.ts daemon run
```

The apps build from their folders: `bun run build` in `apps/moss` (MOSS) or `apps/desktop` (MOSS Code), and
`bun run dist` packages one, unpublished. `bun run dev:daemon` and `bun run dev:app` run a signed dev engine and
"MOSS Code Dev" on `~/.moss-dev`; on macOS they need MOSS's team certificate.

Tests and checks, with the pinned Bun first on your `PATH`:

```sh
export PATH="$(scripts/pinned-bun --dir):$PATH"
pnpm test                      # every workspace, one after another
cd packages/core && bun test   # one package
bun test path/to/file.test.ts  # one file
bun run typecheck              # every package
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the rest: the dev and distribution split, which you must read before running
anything, the phone apps' builds, the Rust helpers, and the rules for tests.

## How it is put together

- **The engine**, `moss-core` (`packages/core`, with its command line in `packages/cli`), is a Bun process that starts at
  login, one per home. It holds the bots, sessions, plugins, settings and links, and keeps every session as an
  append-only event log. The apps, the `moss` command and the phones are clients of it over JSON-RPC on a local socket
  (a named pipe on Windows). The contract is `packages/protocol`.
- **The apps** are Electron and TypeScript: `apps/moss` is MOSS, with a fixed window, and `apps/desktop` is MOSS Code,
  whose window is made of plugin parts. Each carries a windowless background host for the island and other parts
  drawn outside a window.
- **Plugins** live in `plugins/`: `plugins/moss` is everything MOSS ships, as child plugins (the model providers, the
  coding agents, the window's parts). The plugin SDK is `packages/plugin-sdk`. Plugin code runs in plugin-host
  processes apart from the engine, a worker per plugin.
- **Native helpers** live in `native/`, each with its own README: the sandboxes, `moss-link` (the link between
  devices, on iroh), `moss-mount` (live folders), the Windows terminal helper, and the phones' shared core. See
  [native/README.md](native/README.md).
- **The agent runtime**, the turn loop the bots and MOSS's own coding agent run on, comes from
  [`waifucave/clover-sdk`](https://github.com/waifucave/clover-sdk) as `@waifucave/clover-agent-sdk` and its
  sibling packages.
- **Services** in `services/`: the pairing and account services, the webhook forwarder, the relay, and the website
  (`services/site`, the source of moss.waifucave.com and its docs).

More: [the spec](docs/moss-spec.md) (section 3 is the architecture), [the plan](docs/moss-plan.md),
[the repo layout](docs/moss-layout.md), [the secrets file on Windows and Linux](docs/secrets-file.md), and
[how a release is made](docs/release-by-hand.md).

## Contributing

Issues and pull requests are welcome. Open an [issue](https://github.com/waifucave/moss/issues) or start a
[discussion](https://github.com/waifucave/moss/discussions) before anything large. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before your first build, and the [code of conduct](CODE_OF_CONDUCT.md).

**Security:** please don't open a public issue. Report privately through
[GitHub's advisory form](https://github.com/waifucave/moss/security/advisories/new); [SECURITY.md](SECURITY.md) says
what is in scope.

## Licence

MOSS is open source under the [Apache License 2.0](LICENSE): both apps, the engine and the command line.

## Third-party software

- **WinFsp.** On Windows, MOSS carries WinFsp's own installer, unchanged, and installs it for the live folders of your
  other computers. WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos. Its source and licence:
  [github.com/winfsp/winfsp](https://github.com/winfsp/winfsp).
- **go-nfs**, Apache-2.0, a patched copy in [native/mount/macos/third_party](native/mount/macos/third_party/README.md)
  for the macOS live folders, with its licence and the changes listed.
- **sandbox-runtime's Windows launcher**, Apache-2.0, vendored in [vendor/srt-win](vendor/srt-win/README.md).
- The mount helper's Rust crates and their licences are listed in [native/mount/CRATES.md](native/mount/CRATES.md);
  every other dependency is in the lockfiles.
