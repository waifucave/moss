---
title: The home folder
description: Everything MOSS keeps is in one folder, ~/.moss. This page says what is in it, where your keys are instead, and what to keep in a backup.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

MOSS's engine keeps everything in one folder in your home: `~/.moss` (on Windows, `.moss` in your user folder). Both apps share it.

## What's in it

| Folder or file | What it holds |
| :- | :- |
| `bots/` | Each bot's record, its instructions, its memory (`memory/`) and what the coding agents it started did (`agents/`) |
| `transcripts/` | Each bot's conversation and its side threads, such as routine runs, and MOSS Code's sessions and chats |
| `sessions/` | Sessions you start in a terminal with the options `-p`, `--auto` or `--plan`, and older ones |
| `sdk/` | What MOSS's own agent uses: its settings, skills and plugins, and its notes on each project |
| `library/` | On the main environment, the files sent in your conversations |
| `routines/` | Each bot's routine files, in a folder per bot |
| `scratch/` | Bots' working files on this environment, a folder per bot |
| `archive/` | Archived bots, whole |
| `plugins/` | Installed plugins, a folder each |
| `settings.json` | Your settings |
| `logs/` | MOSS's logs: the engine's `daemon.log`, and a log per plugin |

There are a few more folders MOSS uses for itself, such as `run/` and `runtimes/`. A folder you work in can have its own settings in `.moss/settings.json`.

## Where your keys are

Your keys and sign-ins are not in this folder on macOS: they are in the Keychain, readable only by MOSS's engine. On Windows and Linux they are in an encrypted file in this folder, `secrets.enc`, whose key your system's secret store keeps. [What leaves your environment](/docs/privacy/#what-stays-on-your-environment) says more.

## Backing it up

Your bots, their conversations, memory and routines, your sessions and your settings are ordinary files here, so a copy of `~/.moss` keeps them. A copy doesn't carry your keys: on a new environment you add your providers again.
