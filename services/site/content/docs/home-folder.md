---
title: The home folder
description: Where MOSS keeps your data, which folders to back up and how to protect the copy.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Both apps share a home folder called `~/.moss` (on Windows, `.moss` in your user folder).

## What's in it

| Folder or file | What it holds |
| :- | :- |
| `bots/` | Each bot's record, its instructions, its memory (`memory/`) and what the coding agents it started did (`agents/`) |
| `transcripts/` | Each bot's conversation and its side threads, such as routine runs, and MOSS Code's sessions and chats |
| `sessions/` | Sessions you start in a terminal with the options `-p`, `--auto` or `--plan`, and older ones |
| `sdk/` | What MOSS's own agent uses: its settings, skills and plugins, and its notes on each folder |
| `library/` | On the main environment, the files sent in your conversations |
| `routines/` | Each bot's routine files, in a folder per bot |
| `scratch/` | Bots' working files on this environment, a folder per bot |
| `archive/` | Archived bots, whole |
| `plugins/` | Installed plugins, a folder each |
| `settings.json` | Your settings |
| `logs/` | MOSS's logs: the engine's `daemon.log`, and a log per plugin |

There are a few more folders MOSS uses for itself, such as `run/` and `runtimes/`. A folder you work in can have its own settings in `.moss/settings.json`.

## Where your keys are

On macOS, the Keychain holds your keys and sign-ins. On Windows and Linux, MOSS keeps them in `~/.moss/secrets.enc`. Windows Credential Manager holds the key to this file. Linux uses the Secret Service or `systemd-creds` where available. If neither is available, MOSS can keep the key in `~/.moss/secrets.key` and warns you.

## Backing it up

Back up `~/.moss` for bots, conversations, routines, sessions and settings. For chat folders and files sent to coding sessions, include `~/.moss-chats` and `~/.moss-received` beside it. Back up your own working folders separately.

Keep the backup private. On Linux it can contain both the encrypted sign-ins and the key to open them. On another environment you may need to sign in again.
