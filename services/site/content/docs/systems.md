---
title: Systems
description: MOSS runs on macOS, Windows and Linux. This page says what each one needs, and where MOSS works differently on each.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

## What each needs

| System | Version | Chips |
| :- | :- | :- |
| macOS | 26 or later | Apple silicon |
| Windows | 11 | x64 |
| Linux | Ubuntu 26.04 LTS, current Fedora | x64 and arm64 |

[Install](/docs/install/) says which file to download for each.

## Where they differ

| | macOS | Windows | Linux |
| :- | :- | :- | :- |
| **Installer** | a `.dmg`, signed and notarized by Apple | an installer that isn't code-signed at first, so Windows may warn that it doesn't know the publisher | a `.deb` or `.rpm`, or an `.AppImage` anywhere else |
| **The engine at login** | a launch agent | a scheduled task | a `systemd --user` service |
| **The [sandbox around commands](/docs/sandbox/)**, at the levels that have one | the Mac's own sandbox | a separate, restricted account | bubblewrap; the `.deb` and `.rpm` also install the security profile it needs on Ubuntu, which an AppImage can't |
| **Your keys** | the Keychain, readable only by MOSS's engine | an encrypted file whose key Credential Manager keeps | an encrypted file whose key the Secret Service keeps, or `systemd-creds`, or, with neither, a key file only you can read |
| **A plugin's code** | fenced from MOSS's keys and from the engine's door | runs as you; its card says it could read MOSS's logins and approve its own cards | runs as you; its card says it could read MOSS's logins and approve its own cards |
| **The message pill** | at the bottom of the screen, when you call it | at the bottom of the screen, when you call it | at the bottom of the screen, when you call it; on Wayland, an ordinary window, since Wayland doesn't let a window stay on top |

Both apps support pairing on all three systems. The OpenSky computer use plugin works on all three:

- **On a Mac** with Apple silicon, it needs Accessibility and Screen Recording permission. You give them to MOSS Screen once, for this and for watching the screen.
- **On Windows** it needs nothing more.
- **On Linux** it needs `python3-gi`, `gir1.2-atspi-2.0`, `gir1.2-gtk-3.0`, `xdotool` and `xclip` (Fedora: `python3-gobject`, `at-spi2-core`, `gtk3`, `xdotool`, `xclip`). Installing MOSS's `.deb` or `.rpm` usually brings them along; with the `.AppImage` you install them yourself. In a Wayland session, the usual one on Ubuntu and Fedora, a bot reads apps and uses their own buttons and text fields; it can't use the mouse and keyboard or take pictures of the screen. This isn't tested yet in GNOME's or KDE's own Wayland session.

[Watching a screen from another device](/docs/computers/) doesn't work on Linux with an arm64 chip yet.

Where something is missing, the bot is told in one line, and its browser tabs keep working.
