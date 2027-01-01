---
title: Install
description: MOSS isn't released yet. Here is what the first release will hold for each system, how installing will work, and what to do until then.
---

> **Not released yet.** There is nothing to download today. The first release brings both apps, MOSS and MOSS Code, to macOS, Windows and Linux at the same time, from the [releases on GitHub](https://github.com/waifucave/moss/releases). This page is ready for that day.

MOSS is for people 13 and older.

## What you will download

Each app has its own installer for each system. Install MOSS, MOSS Code, or both: each one carries the engine and runs on its own, and with both installed they share one engine and one home folder.

{{release-files}}

Each file is about 1 GB; the download page has the exact sizes. `<version>` is the release's version number. The `.yml` files and the macOS `.zip` on the release page are for the apps' own updater; you don't need them.

## macOS

You need macOS 26 or later on a Mac with Apple silicon.

1. Open the `.dmg`.
2. Drag MOSS (or MOSS Code) into Applications.
3. Open it from Applications.

The apps are signed and notarized by Apple.

## Windows

You need Windows 11 on an x64 PC.

1. Run the installer, `MOSS-Setup-<version>.exe` (or `MOSS-Code-Setup-<version>.exe`).
2. Open MOSS from the Start menu.

At first the installer isn't code-signed, so Windows may warn that it doesn't know the publisher. To install it all the same, choose **More info**, then **Run anyway**.

**Git for Windows is optional.** On Windows, coding agents' commands, and an agent's commands on a Windows environment it is attached to, run in Windows PowerShell; one that names bash runs in Git for Windows' bash. A bot's **Bash** on Windows is Git for Windows' bash too, and MOSS doesn't install it: install it from its makers' site, git-scm.com, for that. Without it, a command that asks for bash is refused with *Git for Windows' bash isn't installed*; a bot's **PowerShell** still works, and so does everything else. A plugin's hooks then run in the Windows command prompt instead, and MOSS tells you that hooks written for a shell may not run. If you install it later, MOSS finds it at the next command, with no restart. [The command sandbox](/docs/sandbox/) has more.

## Linux

MOSS supports Ubuntu 26.04 LTS and current Fedora, on x64 and arm64.

- On Ubuntu, install the `.deb`.
- On Fedora, install the `.rpm`.
- Anywhere else, the `.AppImage` runs as it is.

The `.deb` and `.rpm` are the ones to prefer: they also install the security profile that the app's sandbox needs on Ubuntu, which an AppImage can't. Only they give a bot the [folders of your other environments](/docs/computers/) in its commands.

On Ubuntu 24.04 and later, which limit what programs may do in a user namespace, the `.deb` and `.rpm` also install two more AppArmor profiles, removed with the last MOSS package: `moss-bwrap` lets the bots' [sandbox](/docs/sandbox/) (`bwrap`), at the levels that have one, set itself up while everything it starts runs without special privileges (remove it with `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap`), and `moss-browser` lets only the bots' headless browser under `~/.moss/browser/run/` keep Chromium's own sandbox on and limits nothing else (remove it with `sudo apparmor_parser -R /etc/apparmor.d/moss-browser && sudo rm /etc/apparmor.d/moss-browser`).

An AppImage needs FUSE. On a system without it, start the AppImage with `--appimage-extract-and-run`: MOSS itself works, but its background helper, the part that shows the message pill, can't start. MOSS tries a few times, stops, and tells you once; a bot's cards show in the window as always.

## Updates

On macOS, Windows and Linux AppImage installs, each app checks GitHub at startup and every 4 hours. MOSS installs a downloaded update when work finishes. In MOSS Code, press **Relaunch to update** or leave the environment idle for 30 minutes. Save your edits first. The AppImage keeps its filename, even if it contains an older version number.

**A beta** finds the next beta, and the finished version after it. Someone who installed a finished version isn't offered betas. To stay with finished versions after a beta, put `"updates": { "channel": "stable" }` into `~/.moss/settings.json`; `"beta"` is the way back.

**Deb and RPM packages** update through apt or dnf when the MOSS repository is configured. If you installed a package file directly without a repository, download and install its replacement. Update both apps together if you use both.

The two apps on one environment share an engine. An older app needs to catch up before it can connect. A newer app waits for running work before switching engines. Choose **Keep waiting** to let that work finish. If an update breaks off, restore the network or make room on disk and reopen the app. If the installer itself was interrupted, reinstall the same or a newer release. Leave `~/.moss` in place.

If paired environments are on different versions, a feature may need an update on the other one. Update it before trying to pair again.

**Going back** requires matching copies of both apps you use; earlier ones are on the [releases on GitHub](https://github.com/waifucave/moss/releases). Automatic updates never downgrade, and an earlier copy you installed stays: it doesn't bring the release you went back from in again by itself. That one waits, with a button and the reason, in MOSS's window and in MOSS Code's sidebar, and the next newer release installs as usual. Save your work, quit both apps, stop the engine with `moss autostart stop` and back up the home before changing versions. If the app still reports a newer engine, or the engine doesn't start at all, run `moss engine reset` (or the command the app shows) while the engine is stopped, then install the earlier copies. This removes the installed engine and app records so the next start installs its own copy. It does not convert your data to an older format. Check that the older release can read it first. [Removing MOSS](/docs/uninstall/) explains how to stop login start without losing your data.

A `.deb` or `.rpm` never updates itself: an earlier one stays until you install another, or update it with apt or dnf. On Ubuntu, `sudo apt-mark hold moss moss-code` stops that as well.

## The engine

Whichever app you install first also installs the engine, `moss-core`, and starts it every time you log in: as a launch agent on macOS, a scheduled task on Windows, and a `systemd --user` service on Linux. It keeps your bots running while every window is closed.

Removing one app leaves the other working.

The open-source software in both apps is named with its licences in `THIRD-PARTY-NOTICES.txt`: in `Contents/Resources/licenses` of the app on macOS, in `resources\licenses` where you installed it on Windows, and in `/opt/moss/resources/licenses` or `/opt/moss-code/resources/licenses` on Linux.

## When you first open MOSS

A setup guide walks you through three steps. [Adding a model provider](/docs/setup/) goes through each in more detail.

**1. Add a model provider.** MOSS has a small model of its own, which it downloads once, by itself, some minutes after it first starts. From then on, where your environment can run it, it answers with no account and no internet. The download is 1.2 GB, comes from [MOSS's releases on GitHub](https://github.com/waifucave/moss/releases) and serves both apps. It needs 3 GB of room on the disk, waits while the battery is low or the connection is paid by the amount, and can be paused or removed in Settings, under **Models**. For everything else you need an account or an API key with a model provider, or a model running on your own environment, with Ollama, LM Studio or another local server. Sign in to a subscription you already have, or paste an API key. You can search the list of providers, and add more than one. To go on without a provider, press **Skip for now**, or **Start without one** where the small model is already there.

{{picture moss-setup "Step 1 of 3 of MOSS's setup guide: Choose a provider. Three suggestions, Codex by signing in, Anthropic (added) and OpenCode Go by API key, More providers below them, and Back, Skip for now and Next." "Step 1: add a provider."}}

For Anthropic’s built-in model provider, use an Anthropic API key. A Claude subscription won’t work here.

**2. Pick your default model.** Your bots use this model unless you pick another for one of them in its settings. If you added one provider, its model is already chosen (Claude Opus 5.6 at medium for Anthropic, GPT-6.2 Sol at medium for OpenAI), and you can change it. If you added several, you pick.

{{picture moss-setup-model "Step 2 of 3: Your default model. New conversations use this model: Claude Opus 5.6, medium, from Anthropic, in a menu, with Advanced below it." "Step 2: the default model."}}

**3. Choose a look.** In MOSS, give your first bot a name and a face, then press **Start chatting**: you are in its conversation, and [Your first bot](/docs/first-bot/) goes on from there. In MOSS Code, design [your shard](/docs/shard/) and press **Use this**.

You can skip the guide and come back to it later: **Settings**, **Account**, **Setup guide**. If MOSS already runs on another environment of yours, choose **Already have MOSS somewhere else? Pair it here** instead.

## Until the release: from source

If you're a developer, you can run the engine, the `moss` command and both apps from the repository today. You need Bun, at the version the repository pins, and a GitHub token that can read packages, since some of MOSS's own packages are published on GitHub Packages. On macOS the development apps and engine also need a signing identity on MOSS's team. The repository's [CONTRIBUTING.md](https://github.com/waifucave/moss/blob/main/CONTRIBUTING.md) has the steps.
