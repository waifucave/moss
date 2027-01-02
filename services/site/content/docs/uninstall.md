---
title: Removing MOSS
description: Remove one or both apps while keeping your bots and sessions, or choose to erase local data separately.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

MOSS and MOSS Code share one engine and one home folder, `~/.moss`. **Removing either or both apps keeps your bots and sessions.** To remove one, save your work and [remove just that app](#3-remove-the-apps). Reopen the other app if the installer stopped the engine. To remove both and keep your data, [stop login start](#removing-the-apps-without-erasing) first, then remove the apps. Reinstalling picks up the same home.

Account deletion and **Erase everything** are separate, irreversible choices. Skip both if you want to keep your data. To delete the account and erase local data as well, follow the steps below in order.

## 1. Delete your account, if you have one

You don't need an account to use MOSS. If you signed in to one at WaifuCave, delete it first, while MOSS still runs: **Delete account** in Settings, or `moss account delete` in a terminal. [What leaves your environment](/docs/privacy/#paired-devices) says what goes with it.

## 2. Erase what MOSS keeps on this environment

**Erase everything** in Settings deletes every conversation, bot, memory, setting, plugin, routine and log MOSS keeps on this environment, MOSS's saved keys and sign-ins, and starting MOSS at login. This includes the library here, chat folders (`~/.moss-chats`) and files sent to coding sessions (`~/.moss-received`). Save anything you want to keep elsewhere first. Once you confirm on the card, both apps quit and the engine erases the data. You can't undo this.

With both apps quit and the engine stopped (`moss autostart stop`), `moss erase` in a terminal does the same, after you type ERASE.

It leaves:

- the MOSS and MOSS Code apps themselves (step 3);
- the apps' own folders: their browser cookies and the key that signs your approvals;
- your own folders, including any `.moss` folder inside them;
- files your bots or agents wrote outside MOSS's folder, except for the chat and received files listed above;
- data held by your AI providers and plugins' services, and your WaifuCave account if you skipped step 1.

The next time MOSS starts on this environment, it says **MOSS is starting fresh on this environment.** If something couldn't be erased, it says **MOSS couldn't erase everything.** and which kinds are still there, and you can try again.

## 3. Remove the apps

- **macOS**: drag MOSS and MOSS Code from Applications to the Trash. With Homebrew, `brew uninstall --cask moss` and `brew uninstall --cask moss-code` do it instead, and `--zap` also removes each app's caches, preferences and logs.
- **Windows**: remove each app from **Settings**, **Apps**. If you set up the protected area for bots' commands, removing the last of the two apps [takes that away too](#windows-the-protected-area-for-bots-commands), and Windows asks for your permission once.
- **Linux**: remove the `moss` and `moss-code` packages with your package manager, or delete the `.AppImage`.

Dragging an app to the Trash leaves its caches, preferences and logs. These are the ones Homebrew's `--zap` removes, which you can delete yourself:

| | MOSS | MOSS Code |
| :- | :- | :- |
| Caches | `~/Library/Caches/com.waifucave.moss`, `com.waifucave.moss.ShipIt` and `@waifucavemoss-moss-updater` | `~/Library/Caches/com.waifucave.moss.code`, `com.waifucave.moss.code.ShipIt` and `@waifucavemoss-desktop-updater` |
| Preferences | `~/Library/Preferences/com.waifucave.moss.plist` | `~/Library/Preferences/com.waifucave.moss.code.plist` |
| Logs | `~/Library/Logs/MOSS` | `~/Library/Logs/MOSS Code` |

On Windows each uninstaller also takes away the copy of the setup file kept for updates. Small folders with the apps' own data stay: `MOSS` in `%LOCALAPPDATA%`, and `MOSS` and `MOSS Host` in `%APPDATA%`. You can delete them yourself once both apps are gone.

### Windows: the protected area for bots' commands

Setting up **Bash for bots** makes a few things in Windows itself: five local accounts whose names begin with `moss-sb-` with their profiles and network filters, the scheduled tasks **MOSS Sandbox Reset** and **MOSS Sandbox Reap**, and a folder `MOSS Sandbox` in both `C:\Program Files` and `C:\ProgramData`. While one of the two apps is installed, all of it stays and keeps working. Removing the last one takes it away, after Windows asks for your permission. This can take a few minutes. Your bots, sessions and settings in `~/.moss` stay.

If you answer No, or something can't be removed, the uninstaller says what is still there. To remove it later, press **Windows+R**, enter this and answer **Yes**:

```sh
"%USERPROFILE%\.moss\bin\daemon\moss-core.exe" sandbox uninstall
```

If `~/.moss` is no longer there, install MOSS again, remove it, and answer **Yes**.

MOSS uses only what its own setup left in `C:\ProgramData\MOSS Sandbox`. If that folder's owner was changed, the uninstaller says so and removes nothing. If you changed it yourself, give the folder back in a terminal opened as administrator, then remove the protected area as above:

```sh
takeown /a /r /skipsl /f "C:\ProgramData\MOSS Sandbox"
```

A silent uninstall shows no message; while `~/.moss` is there, it writes the same to `%USERPROFILE%\.moss\logs\installer-hooks.log`. Another Windows user's setup isn't touched. If an earlier version of MOSS made the setup, folders named `sandbox-runtime` in `C:\ProgramData` and `%LOCALAPPDATA%` can stay, because another program may use them; the log names them. **WinFsp**, if you had it installed for live folders, is a program of its own: remove it from **Settings**, **Apps**.

## Removing the apps without erasing

The engine runs from its own copy in `~/.moss`, so it stays there after you remove the last app. At the next login it looks for an app, and with none installed it removes its login start and stops. To remove login start at once, quit both apps and run this first, which also stops the engine:

```sh
moss autostart remove
```

It prints `autostart removed (dist); the daemon:` and what happened to the running engine. Where `moss` isn't a command in your terminal, run the engine's own copy, which works even after the apps are gone:

- **macOS and Linux**: `~/.moss/bin/daemon/moss-core autostart remove`
- **Windows**: `%USERPROFILE%\.moss\bin\daemon\moss-core.exe autostart remove`

On macOS, the login start it removes is `~/Library/LaunchAgents/com.waifucave.moss.core.plist`. The uninstallers remove it only in some cases:

- Each app's Homebrew cask removes it only when the other app isn't installed, and `--zap` follows the same rule.
- On Windows, removing the last of the two apps removes the scheduled tasks.
- On Linux, removing a package leaves the user service until the next login. Deleting an AppImage can also leave helper files under `$XDG_DATA_HOME/moss/bin` (usually `~/.local/share/moss/bin`) and a MOSS Screen desktop entry.

Your data stays in `~/.moss` until you erase it or delete that folder yourself. On macOS your keys aren't in that folder: they are Keychain items of the service `com.waifucave.moss.core`, which you can remove in Keychain Access by searching for that name. On Windows and Linux your keys are in `~/.moss/secrets.enc` and go with the folder. The key that unlocks that file is beside it, or in Credential Manager or the Secret Service under the name `com.waifucave.moss.core.key`.
