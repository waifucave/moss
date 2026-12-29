<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-on-dark.svg">
    <img alt="MOSS" src="assets/brand/lockup-on-light.svg" width="200">
  </picture>
</p>

**MOSS** is an app for talking with bots that do things for you. **MOSS Code** is an app for working with coding agents. Both work across all your devices: a bot or a session on one can be used from the others, and can work on them too. They run on macOS, Windows and Linux, and on iPhone and Android. Use one or both: on each environment they share one engine, which keeps working when you close the window.

> **In development.** There is no public release yet. The first one will bring both desktop apps; the phone apps are still being built. The [installation guide](services/site/content/docs/install.md) has the system requirements, and [CONTRIBUTING.md](CONTRIBUTING.md) says how to build from source.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/moss-dark.webp">
    <img alt="MOSS on a Mac. On the left, your bots. The first one, called MOSS, helps with a trip: it compares three trains in a table and sends back the trip plan as a file." src="assets/readme/moss-light.webp" width="100%">
  </picture>
</p>

## What you can do in MOSS

- **Talk to a bot.** Each bot has [one conversation](services/site/content/docs/conversation.md) that goes on, its own instructions, and a [memory](services/site/content/docs/memory.md) it keeps.
- **Give it work.** A bot reads and changes files, runs commands, [reads web pages](services/site/content/docs/web-fetch.md) and hands coding work to an agent.
- **Let it keep an eye on things.** A [routine](services/site/content/docs/routines.md) runs on a schedule, when a web page changes or when a service calls it. Ask for one in your own words.
- **Let it use your apps.** With the built-in OpenSky, a bot works in the [apps and browsers](services/site/content/docs/approvals.md#using-your-apps) on your environment. It asks for each app, until you choose to always allow it.
- **Speak instead of typing.** Set up a [voice](services/site/content/docs/voice.md), hold the microphone button, and hear the reply.

You decide [how much a bot may do](services/site/content/docs/approvals.md) before it has to ask you. It starts at **Ask before risky actions**: harmless work runs at once, a model looks at the rest first, and what it finds risky waits for your answer on a card.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/card-dark.webp">
    <img alt="A card in the conversation. Use Calendar? MOSS wants to use this app on Studio. The button says Always allow, and More options stands beside it." src="assets/readme/card-light.webp" width="380">
  </picture>
</p>

## What you can do in MOSS Code

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/code-dark.webp">
    <img alt="MOSS Code on a Mac. On the left, sessions by folder, some of them on another environment. In the middle, an agent has made a slow page faster and shows the times in a chart. On the right, the lines it changed." src="assets/readme/code-light.webp" width="100%">
  </picture>
</p>

- **Run a coding agent in a folder.** Use [MOSS's own agent](services/site/content/docs/moss-code.md#the-agents-it-runs), or Claude Code, Codex, OpenCode and others that you have installed.
- **Just chat.** A [chat](services/site/content/docs/moss-code.md#chats) needs no folder. A [side chat](services/site/content/docs/moss-code.md#side-chats) lets you ask something while the session's agent works on.
- **Hand out a bigger job.** In a [project](services/site/content/docs/projects.md), one main agent gives the work to several sessions. A [coding routine](services/site/content/docs/moss-code.md#routines) starts a session on a schedule.
- **Look at the work.** Beside the conversation you have what changed, the files, a terminal, a browser and [editors for documents, sheets and slides](services/site/content/docs/office.md).
- **Find things again.** One [search window](services/site/content/docs/moss-code.md#search) covers sessions, what was said in them, files and settings.
- **Use commands or your voice.** Type `/` for [commands](services/site/content/docs/moss-code.md#commands), dictate a message, or switch on [talking with a session](services/site/content/docs/voice.md#talking-with-a-session).

## Get started

1. Follow [First build](CONTRIBUTING.md#first-build), then run `bun run dev:moss` to open the bots app as **MOSS Dev**. It starts the development engine if needed and keeps its data separate from your installed apps. See [Running MOSS in development](CONTRIBUTING.md#running-moss-in-development) for macOS signing and MOSS Code.
2. [Add a model provider](services/site/content/docs/setup.md) with your own sign-in or API key. MOSS also has a small local model, which it downloads once after the first start. Where your environment can run it, it answers when no provider is set up, and offers to step in when there is no internet.
3. In MOSS Code, [start a session](services/site/content/docs/moss-code.md#starting-a-session). In MOSS, [make your first bot](services/site/content/docs/first-bot.md) and tell it what you need.

You can also do much of this from a terminal with [the `moss` command](services/site/content/docs/cli.md).

## Your devices

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-bot-dark.webp">
    <img alt="MOSS on an iPhone: the same conversation as on the Mac, with the table of trains and the trip plan." src="assets/readme/phone-bot-light.webp" width="32%">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-session-dark.webp">
    <img alt="MOSS Code on an iPhone: the same session as on the Mac, with its chart." src="assets/readme/phone-session-light.webp" width="32%">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/phone-library-dark.webp">
    <img alt="The library on an iPhone: documents, pictures, a sheet and a video from bots and sessions." src="assets/readme/phone-library-light.webp" width="32%">
  </picture>
</p>

Each desktop, laptop or server running MOSS is an *environment*. Your environments and phones are one group: [pair a new device](services/site/content/docs/pairing.md) with any of them, compare four words, and it belongs to all. You need no account. A device you remove is out everywhere.

- A bot can [work on any of your environments](services/site/content/docs/computers.md), and coding sessions show on all of them. A session of MOSS's own agent, Claude Code, Codex or OpenCode can [move to another one](services/site/content/docs/sessions.md#move-a-session-to-another-environment), with its folder and its conversation. One main environment runs the bots; if it goes off, another takes over.
- Files sent in a conversation are kept in a [library](services/site/content/docs/reply-files.md#the-library) on the main environment, so your other devices can open them too.
- On [iPhone and Android](services/site/content/docs/phones.md), the work still runs on your environments. Keep one awake and connected. You can also watch an environment's screen from the phone, and control it.

Your conversations, bots and settings stay on your own devices. What you write, and what a bot reads to answer you, goes to the model provider you chose. [What leaves your environment](services/site/content/docs/privacy.md) lists every connection MOSS makes.

## For developers

| Source | What it contains |
| --- | --- |
| [apps/moss](apps/moss) and [apps/desktop](apps/desktop) | MOSS and MOSS Code for desktop |
| [apps/ios](apps/ios) and [apps/android](apps/android) | Both phone apps on each platform |
| [packages/core](packages/core) | The engine, sessions, tools, memory and routines |
| [packages/protocol](packages/protocol) | RPC methods and session events |
| [packages/cli](packages/cli) | The `moss` command and terminal UI |
| [plugins/moss/plugins](plugins/moss/plugins) | Built-in plugins |

Issues and pull requests are welcome. Open an issue first for anything big, send security reports
through [SECURITY.md](SECURITY.md) rather than a public issue, and bring ideas and questions to
[Discussions](https://github.com/waifucave/moss/discussions).

## License

[Apache License 2.0](LICENSE). © 2026 MOSS.
