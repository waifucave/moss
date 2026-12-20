---
title: Working across environments
description: One folder tree across your paired environments, where each file tool and command runs, moving folders between environments, the main environment, and running MOSS on an environment with no app.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Once your environments are [paired](/docs/pairing/), a bot works on all of them as one folder tree. Nothing is copied to every environment: each file stays on the environment that holds it, and MOSS asks that environment for it when a bot needs it.

## One folder tree

A bot sees `home/<Environment>/` for each of your environments that runs MOSS: `home/Studio/` is your home folder on the environment called Studio, and `home/Laptop/` the one on Laptop.

- **Reading and changing files** works on any path in the tree. Each call runs on the environment that holds the files, and a search runs there too and sends back only what it found.
- **A bot is attached to one environment.** It starts attached to the environment it runs on. Its commands and file tools act on the environment it is attached to; `attach_environment` moves it to another (an offline environment can't be attached), and `list_environments` shows your environments and which one it is attached to. A command's own text moves nothing: `cd home/Studio/web-app && git status` runs on the attached environment, so to run git on Studio the bot attaches to Studio first. On a Windows environment an attached command runs in Windows PowerShell, and the agent is told so when it attaches; a command that names bash runs in Git Bash where Git for Windows is installed there. A path in a call means the attached environment's, whether it is written `/…`, `~`, `C:\…` or relative: the bot's `Read /etc/hosts` and `cat /etc/hosts` are the same file, the attached environment's. This environment's own files stay reachable as `home/<This environment>/…`, and what MOSS itself names to the bot here (its scratch folder, its memory, a long tool output it saved, what you sent it, a plugin's skills) still opens here. A file tool on another environment reaches that environment's home folder (`home/<Environment>/…`); a shell command there reaches the rest of its disk. If a read misses on the attached environment but the same path is on this one, the bot is told so and where. A bot can also name an environment for one call, which leaves the attachment as it was, and a coding agent a bot starts begins on the environment the bot is attached to.
- **Moving or copying files between environments** is `transfer_files`, which sends the files straight from one environment to the other. The copy is made in full before anything is removed, so a move cut off half-way leaves the original where it was, and nothing that is already there is overwritten.
- **An environment that is off** answers *environment offline* at once, so nothing waits on it. A bot attached to an environment that goes off stays attached to it: its calls say the environment is off, and none of them runs on another environment.
- **Attached is kept.** The environment a bot is attached to survives a restart of MOSS and a move of the bot to another environment. If that environment is no longer paired, the bot starts on the environment it runs on and is told so.
- **The browser follows the attachment.** The Browser tool takes no environment: a new tab opens on the environment the bot is attached to. A tab stays where it was opened, so after the bot attaches elsewhere its calls on that tab still go there, and the answer says where the tab is.
- **Environment use follows the attachment too.** A bot attached to Studio that uses computer use acts on Studio's screen, through Studio's own helper, under Studio's approval level, cards and rules; the tool is the same one it had before it attached. Where the attached environment can't do it (it has no helper, it isn't a Mac, it is a phone, or it is off), the bot gets one line saying so and nothing runs.
- **A plugin answers from where it is installed.** A plugin installed on the environment the bot runs on keeps answering from that environment, whichever one the bot is attached to, and a copy of it on the attached environment is never offered as well. A bot's tools are loaded once and stay the same when it attaches elsewhere.
- **A tool only another environment has.** If Studio has a plugin this environment doesn't, its tools are not added to the bot's tools. Once the bot has attached to Studio, the tool search finds them, with their description and input, and the bot runs one with `run_tool`, naming the tool, the environment and the tool's own arguments. MOSS checks the arguments against the tool's input first and names a wrong field; a tool installed here is called directly instead. Attaching to Studio tells the bot in one line how many tools Studio has that this environment doesn't. `run_tool` is offered only when you have another environment that runs MOSS.
- **A phone is an environment too.** A paired iPhone with MOSS open and connected is listed by `list_environments` as kind `phone`, online; with MOSS closed it is offline and can't be attached. A bot attached to a phone has its browser only: new tabs open on the phone, and its commands, file tools and `transfer_files` each answer one line saying so, until it attaches back to an environment.

### By folder (Beta 1)

New MOSS sessions start attached. *By folder (Beta 1)* is the way MOSS worked before attaching: a command runs on the environment that holds its folder, `cd home/Studio/web-app && git status` runs git on Studio, and a plain `mv` or `cp -r` between two environments' folders sends the files straight from one environment to the other. A session keeps the way it started with, so the sessions you had before attaching existed stay by folder. The coding agents MOSS Code runs for you other than its own (Claude Code, Codex) work the way they did until their attach tools arrive.

## Other environments' folders in a bot's commands (Linux)

When the environment that runs your bots is a Linux environment, `home/<Environment>/` is also a real folder in each of a bot's commands there: `ls home/Studio/web-app`, a script, or a build tool reading or writing under `home/Studio/` work on Studio's files directly, through the network, while the command runs on this environment. Each change is judged by Studio as any other: a command that writes there names the folder it writes (`echo hi > home/Studio/notes/today.md`), and Studio asks you on a card, or not, by its approval level. When Studio is off, the folder is empty and the bot is told Studio is offline; it fills again when Studio is back. This needs MOSS installed from its deb or rpm package: an AppImage can't have it, and MOSS tells you so once you pair another environment. On Windows, the same folder appears through WinFsp: [On Windows: WinFsp](#on-windows-winfsp), below.

## Other environments' folders in a bot's commands (Mac)

When the environment that runs your bots is a Mac, `home/<Environment>/` is a real folder in a bot's commands there too: `ls home/Studio/web-app`, a script, or a build tool reading under `home/Studio/` work on Studio's files directly, through the network, while the command runs on this Mac. The folder appears at the bot's first command and goes away when its conversation ends. Nothing needs installing beyond MOSS itself, and after an update restarting MOSS is enough; the Mac itself doesn't need a restart.

A command on this Mac writes through the folder only into the folders it names (`echo hi > home/Studio/notes/today.md` names `home/Studio/notes`), and Studio judges each such write as it would any other: it asks you on a card, or not, by its approval level. Anywhere else under `home/Studio/` the command can read but not change files. A bot attached to Studio (or, by folder, a command that starts with `cd home/Studio/…`) isn't limited this way, because its commands run on Studio itself. The folder stays readable whichever environment a bot is attached to. When Studio is off, the bot is told once that Studio is offline, and the folder is back at its next command once Studio is on again.

The first time a bot's command reads the folder, macOS may ask whether MOSS can use files on a network volume; it may show MOSS as moss-core. If you said no, or a bot reports `Operation not permitted` under `home/<Environment>/`, open System Settings, then Privacy & Security, then Files & Folders, and turn on Network Volumes for MOSS (or moss-core).

An environment's name is unique whatever its case, and uses only letters, digits and hyphens.

### On Windows: WinFsp

On Windows, the other environments' folders in a bot's `home\` appear through WinFsp, the Windows File System Proxy. MOSS carries WinFsp's own installer, unchanged, and installs it when it sets up the sandbox, with Windows' permission prompt; a WinFsp of the same or a newer version that is already there is left as it is. Without WinFsp everything else works, and a bot is told what to install.

On Windows, git and some build tools can't yet work inside another environment's folder from your own programs; run them there instead (MOSS does that for bots and agents).

WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos. Its source and licence: [github.com/winfsp/winfsp](https://github.com/winfsp/winfsp).

## When two environments can't connect directly

Your environments connect to each other directly whenever they can. Some can't, for example behind strict routers or on some mobile networks. Then MOSS links them through n0's public relays, unless you chose another [relay](/docs/relays/). Everything stays end-to-end encrypted. The relay sees which of your devices are online, their IP addresses and how much they send, never what they say.

A link through those relays is slow. It carries only about 90 KB a second, so a 1 MiB file takes about 11 seconds; a direct link moved 75 MB a second or more in MOSS's own tests (measured on 2026-12-10). On a relayed link, live folders, large files and screenshots are slow. The Devices tab says *Through a relay* beside an environment linked that way.

## Whose rules apply

Every action is judged by the [approval level](/docs/approvals/) of the environment it touches, and the environment that holds the files applies its own fence to every request, whoever asks. A move between two environments is judged by both, and one card covers it. A tool that runs on another environment (computer use while attached there, or a tool run with `run_tool`) is judged there too: that environment's level and cards apply, a tool set to **Always block** on that environment is refused there, and one set to **Always allow** there runs with no card.

## The main environment

One environment runs your bots' conversations: the **main environment**. MOSS picks it for you: an always-on environment, a server first, then a desktop. You can choose another in Settings, under **Paired devices**, with **Make main**; that asks you on a card first.

The other devices show everything live, and lend the bots their files and commands. When the main environment is off or can't be reached, another of your environments that runs MOSS takes over. When the main comes back, it takes each bot back between turns, never in the middle of one. A phone never runs your bots.

Your bots run on one environment at a time. When you press **Make main** while a bot is busy on another environment, MOSS keeps your choice and moves your bots as soon as that environment lets them go. If both environments start at the same moment, the one you set up first keeps your bots. If the main environment can reach neither your other environments nor the MOSS service that says which environment runs them, your bots pause, and MOSS tells you why. They start again as soon as it reaches either.

## An environment with no app

MOSS's engine can run on its own, on an environment where you don't use either app, such as a server. Each release has the engine for each system, `moss-core-<version>-<system>`. Download it to that environment, then run it once:

```sh
./moss-core-1.111.1-linux-x64 server install
```

It copies itself to `~/.moss/bin/daemon/moss-core`, with the plugins it ships, starts at login (on Linux, with lingering on, so it runs with no one logged in), and from then on updates itself. To take it away again:

```sh
~/.moss/bin/daemon/moss-core server uninstall
```

That stops it, removes its login start and the files the install put in place, and leaves the rest of `~/.moss`. To pair an environment that has only the engine, run `moss device pair` in its terminal: it prints a code and a line to paste on the other device (`moss device pair --join …`, or join from the app), then shows four words. Check them on the other device and type them to confirm; a wrong word cancels the pairing. `moss device list` shows your devices and `moss device revoke <name>` removes one. While one of your apps or phones is connected to that environment, a pairing or a removal made in its terminal also asks you on a card there; with none connected, MOSS shows you on a card the next time one connects. MOSS's bots can't pair a device; a command you approve to run outside the sandbox runs as you, and so could. That later card catches a device paired and then left alone; code running as you could also erase MOSS's note of it, so your list of paired devices is what to trust.
