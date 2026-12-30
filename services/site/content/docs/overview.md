---
title: What MOSS is
description: Two apps on one engine. MOSS is where you talk to your bots; MOSS Code is where you run coding agents. This page says how they fit together, and what the first release holds.
---

MOSS is a desktop app where you talk to AI bots that do things for you on your computer. Its second app, MOSS Code, runs the coding agents you already use. Both run on macOS, Windows and Linux, on your own model accounts.

The apps and these pages call each computer that runs MOSS an **environment**. Your laptop is one, and so is a server.

> **Not released yet.** Everything on these pages describes the first release, which is still being built. Where something is not finished, the page says so.

## Two apps

**MOSS** is the app for your bots. Its window has your bots' faces in a strip on the left, one conversation in the middle, and a strip on the right you open for a bot's screen, the library, your routines and coding agents. It looks the same for everyone: plugins can give its bots new tools, models and voices, but they don't change its window.

**MOSS Code** is the app for coding. Each session is a coding agent you pick (Claude Code, Codex, OpenCode, MOSS's own and others), and its start page is a canvas of all your sessions side by side. It also has [chats](/docs/moss-code/#chats) that need no folder, and [projects](/docs/projects/) where one agent hands work to others. Its window is made of plugins, so it can be restyled and rearranged.

You can install either one, or both. Each works on its own.

## One engine

Both apps use one engine, `moss-core`. By default it starts in the background when you log in. It keeps bots, conversations, coding sessions, plugins and settings in [the home folder](/docs/home-folder/), `~/.moss`. Your keys are in the Keychain on macOS and in an encrypted file in that folder on Windows and Linux.

Because the engine does the work, closing a window stops nothing. Bots keep working, routines keep running, and when one needs you, its card still reaches you.

Each app carries a copy of the engine. With both installed, they share one.

## Bots

A bot is someone you talk to. Each has:

- **A [face](/docs/faces/)** that shows what the bot is doing. Its name sets the starting look. You can change the shape, colour, eyes, temper and material.
- **One conversation**, which goes on as long as the bot does. Your message interrupts whatever it is doing.
- **A memory**, a folder of notes it keeps for itself.
- **Routines**, jobs it runs on a schedule or when something happens.

Your first bot is called MOSS. Among your bots, only this one can [change settings](/docs/settings/) and [use saved secrets by name](/docs/secrets/).

## What a bot can do, and what it asks first

A bot can read and change files, run commands, search the web and read pages, use a browser of its own in the background, run routines, message your other bots, and hand coding work to a coding agent.

What it does on its own depends on the level you set for each environment. At the default level, ordinary work runs at once, MOSS's safety reviewer reads the rest first, and what it finds risky, such as deleting something for good, asks you on a card. Its commands run as your own would, with [no sandbox](/docs/sandbox/); a stricter level keeps them in one. [Approval cards and levels](/docs/approvals/) has the details.

## Your model, and what leaves your environment

MOSS has a small model of its own, which it downloads once, by itself, some minutes after it first starts. From then on, where your environment can run it, it answers with no account and no internet. For everything else you need an account or an API key with a model provider, or a model running on your own environment. Sign in to a subscription you already have, paste an API key from one of the many providers MOSS knows, or point it at a model server such as Ollama or LM Studio. The [setup guide](/docs/install/#when-you-first-open-moss) asks for one when you first open MOSS.

MOSS keeps your conversations, memory, settings and logs in `~/.moss`, on your environment. What leaves it:

- **Your model provider** gets what you write and what a bot reads to answer you: files, pages, command output, pictures you attach. It goes with your own key or sign-in. A few background jobs use the same provider, such as titles and a safety check before commands.
- **Your voice provider**, once you set a voice up with your own key, gets the replies to speak and what you say while you hold the talk button.
- **Web searches go to Exa**, a search company, and this is on from the start, with no account or key. Exa gets the words searched for and your IP address. To stop it, switch off the *Web search and fetch* plugin in **Settings**, **Plugins**, or with `moss plugin disable moss/web` in a terminal. Pages a bot reads are fetched straight from your environment.
- **Updates** come from MOSS releases on GitHub. Both apps check when they start and every 4 hours and download a new version on their own. It installs when MOSS has nothing running; MOSS Code also waits until you press **Relaunch to update** or leave the environment idle for 30 minutes. This can't be turned off. GitHub sees your IP address and the version you have. Apps installed from a `.deb` or `.rpm` don't check: they update [with your package manager](/docs/install/#updates).
- **Paired devices** find each other through a small WaifuCave service, learn their own network address from Cloudflare's and Google's public STUN servers, use n0's address lookup, and, when they can't connect directly, talk through a relay: n0's public relays, unless you choose your own. What passes between your devices is encrypted end to end; a relay still sees their IP addresses, which are online, and how much they send. While devices are linked they also ask Cloudflare's and Google's public time servers for the time.
- **Webhook routines**, a routine that starts when a service calls its webhook, get that call through a WaifuCave forwarder, which seals it for your environments on arrival and holds it at most 7 days.
- **Downloads you OK on a card** come from where the card says: Claude Code's and Codex's adapters from npm, a plugin from the address you gave it. A plugin can then reach what its card said it may.

MOSS sends no telemetry unless you enable tool counts, failure reports, startup times or model speeds in Settings. Each is off by default. You don't need an account: your devices pair with a code. [What leaves your environment](/docs/privacy/) has each of these in full.

## Plugins

Almost everything outside the engine is a plugin: model providers, tools, voices, coding agents, routine triggers, and the parts of MOSS Code's window. A plugin is a folder of files. Nothing new runs until you say OK on a card that says what it may do. [Write your first plugin](/docs/first-plugin/) shows one from the inside.

## What the first release holds

The first release brings both apps to macOS, Windows and Linux at the same time:

| System | Version | Chips |
| :- | :- | :- |
| macOS | 26 or later | Apple silicon |
| Windows | 11 | x64 |
| Linux | Ubuntu 26.04 LTS, current Fedora | x64 and arm64 |

It includes pairing your environments so a bot can work on any of them.

MOSS is for people 13 and older.

**Not in the first release:**

- **Bots together in one conversation.** Each conversation is you and one bot; bots work together by messaging each other.
- **The [phone apps](/docs/phones/).** MOSS and MOSS Code for iPhone and Android are still being built. Their pages here describe them as they are today.
