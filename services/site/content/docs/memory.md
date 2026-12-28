---
title: Memory
description: Each bot keeps notes for itself in a memory folder of its own, as ordinary files. This page says where they are, how a bot uses them, how to read them, and what MOSS's coding agent notes of your projects.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

## A bot's memory

Each bot keeps notes for itself in a memory folder of its own. At its top is an index, `MEMORY.md`, which the bot keeps up to date and which links to its other memory files. A bot remembers what you tell it to, and what it decides is worth keeping: your preferences, the people it works with and the work you share, how a job went last time.

MOSS includes the first 200 lines of `MEMORY.md`, up to 25,000 bytes, in the bot’s instructions. The bot can read the rest from the file. There is no special memory tool. The bot reads and writes its memory files with the same file tools it uses for anything else, and its instructions tell it where they are.

## Where it is

A bot's memory is in `~/.moss/bots/` on the environment that runs the bot, in the bot's own folder, under `memory/`. Beside it, `agents/` holds what the coding agents the bot started did. A bot also has a scratch folder for working files, `~/.moss/scratch/` and its bot ID, kept on each environment and separate from memory. Renaming a bot doesn’t rename its folder.

## Reading it

Open the bot's settings and its **Memory** tab: every file the bot keeps, with its size and when it last changed. Press one to read it. This view is read only. To change what a bot remembers, tell it: *"Forget the old address,"* or *"Remember that I'm away the first week of March."*

## MOSS Code's memory

In MOSS Code, MOSS's own coding agent notes what is worth knowing of a project and reads it in its next session there. Other agents, such as Claude Code and Codex, keep their own memory in their own way.

Open **Settings**, **Coding agent**:

- **Memory** turns this on or off.
- **Projects** lists the folders your coding sessions work in, each with its instruction file and the agent's notes. Open one to read or change it.
- **Instructions for every project** is what the agent should always know, in your own words. A project's own file counts more.

Chats and bots' agents don't use these notes.

## Archived bots

Archiving a bot keeps its memory with it, and bringing the bot back brings its memory back too. [Archiving a bot](/docs/archiving/) has the rest.
