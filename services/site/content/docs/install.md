---
title: Install
description: MOSS isn't released yet. Here is what the first release will hold for each system, how installing will work, and what to do until then.
---

> **Not released yet.** There is nothing to download today. The first release brings both apps, MOSS and MOSS Code, to macOS, Windows and Linux at the same time, from MOSS’s [releases on GitHub](https://github.com/waifucave/moss/releases). This page is ready for that day.

MOSS is for people 13 and older.

## What you will download

Each app has its own installer for each system. Install MOSS, MOSS Code, or both: each one carries the engine and runs on its own, and with both installed they share one engine and one home folder.

{{release-files}}

`<version>` is the release's version number. The `.yml` files and the macOS `.zip` on the release page are for the apps' own updater; you don't need them.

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

At first the installer isn't code-signed, so Windows may warn that it doesn't know the publisher.

**Git for Windows is optional.** On Windows, coding agents' commands, and an agent's commands on a Windows environment it is attached to, run in Windows PowerShell; one that names bash runs in Git for Windows' bash. A bot's **Bash** on Windows is Git for Windows' bash too, and MOSS doesn't install it: install it from its makers' site, git-scm.com, for that. Without it, a command that asks for bash is refused with *Git for Windows' bash isn't installed*; a bot's **PowerShell** still works, and so does everything else. A plugin's hooks then run in the Windows command prompt instead, and MOSS tells you that hooks written for a shell may not run. If you install it later, quit MOSS and open it again so its engine finds it. [The command sandbox](/docs/sandbox/) has more.

## Linux

MOSS supports Ubuntu 26.04 LTS and current Fedora, on x64 and arm64.

- On Ubuntu, install the `.deb`.
- On Fedora, install the `.rpm`.
- Anywhere else, the `.AppImage` runs as it is.

The `.deb` and `.rpm` are the ones to prefer: they also install the security profile that the app's sandbox needs on Ubuntu, which an AppImage can't. Only they give a bot the [folders of your other environments](/docs/computers/) in its commands. On Wayland, the island that shows cards at the top of the screen is an ordinary window, since Wayland doesn't let a window stay on top.

On Ubuntu 24.04 and later, which limit what programs may do in a user namespace, the `.deb` and `.rpm` also install two more AppArmor profiles, removed with the last MOSS package: `moss-bwrap` lets the bots' sandbox (`bwrap`) set itself up while everything it starts runs without special privileges (remove it with `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap`), and `moss-browser` lets only the bots' headless browser under `~/.moss/browser/run/` keep Chromium's own sandbox on and limits nothing else (remove it with `sudo apparmor_parser -R /etc/apparmor.d/moss-browser && sudo rm /etc/apparmor.d/moss-browser`).

An AppImage needs FUSE. On a system without it, start the AppImage with `--appimage-extract-and-run`: MOSS itself works, but its background helper, the part that shows the island, can't start. MOSS tries a few times, stops, and tells you once that the island couldn't start; a bot's cards then show in the window while it is in front.

## Updates

Both apps update themselves, on every system. They check MOSS’s releases on GitHub when they start and every 4 hours, download a new version on their own, and install it when MOSS has nothing running. There is no switch to turn this off.

## The engine

Whichever app you install first also installs the engine, `moss-core`, and starts it every time you log in: as a launch agent on macOS, a scheduled task on Windows, and a `systemd --user` service on Linux. It keeps your bots running while every window is closed.

Removing one app leaves the other working.

## When you first open MOSS

If you already use MOSS on another environment, choose **Already have MOSS somewhere else? Pair it here**. You can also pair from any of the three steps.

Otherwise choose **I’m new**. [The setup guide](/docs/setup/) helps you choose a provider, a model and a look. In MOSS, name your [first bot](/docs/first-bot/) and start chatting. In MOSS Code, design [your shard](/docs/shard/) and open Home.

## Until the release: from source

If you're a developer, you can run MOSS from its repository today. You need Bun, at the version the repository pins, and a GitHub token that can read packages, since some of MOSS's own packages are published on GitHub Packages. The repository's [CONTRIBUTING.md](https://github.com/waifucave/moss/blob/main/CONTRIBUTING.md) has the steps.
