---
title: The command sandbox
description: What a bot's shell commands can and can't touch on macOS, Windows and Linux, at each approval level, and how a bot asks for a folder.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Every shell command a bot runs goes through a sandbox. It decides which folders a command may write and what it may read, and keeps it off the network at every level. A command runs outside the sandbox only when you say yes to a card for that one command ([Approvals](/docs/approvals/#the-sandbox-around-commands)).

## On each system

- **macOS**: the Mac's own sandbox.
- **Linux**: bubblewrap. The `.deb` and `.rpm` install it; with the `.AppImage`, install bubblewrap yourself. Without it, or where the system turns off what it needs (Ubuntu's AppArmor can switch off user namespaces), MOSS refuses each command instead of running it unsandboxed.
- **Windows**: a bot's **Bash** is Git for Windows' bash, with its usual tools, and its **PowerShell** is Windows PowerShell. Both run as a separate, restricted account that MOSS sets up, held to the same rules as on the other systems. Bash needs Git for Windows installed. Until the restricted account is set up on a computer, MOSS refuses each command, and the refusal says how to set it up. Setup also adds one entry to the computer's COM launch restrictions that denies those restricted accounts, so a command can't start a program through COM outside its sandbox; removing the sandbox takes that entry out again, and setup stops with the reason, writing no COM value, when the computer has no such value or a group policy sets it (see [Security](/docs/security/)). Where WinFsp is installed (the file system live folders use on Windows), setup also puts a deny for those restricted accounts first in the security settings of WinFsp's driver and of the devices it makes, after recording what was there; it denies only MOSS's restricted accounts, so you and other WinFsp programs keep working as before, removing the sandbox puts back exactly what was there, and setup changes nothing where another program or an administrator has set its own value. Setup also registers a task that puts those denies back if a WinFsp update removes them; while WinFsp would still let the restricted accounts make a volume of their own, MOSS refuses each command and says why. A drive another WinFsp program has already mounted (an rclone or SSHFS-Win drive, say) follows that program's own permissions, not your read rules: the restricted accounts reach whatever it lets them. WinFsp's own installer puts its network provider first in Windows' list, so the network names your computer looks up are offered to it first. Programs of yours that walk into a live folder (Explorer, the search indexer, backup tools) are refused there, so nothing is fetched from the other computer for them. Windows Defender may scan a file a bot opens in a live folder like any other file, and with automatic sample submission on, Windows may send it to Microsoft.

MOSS's own coding agent in MOSS Code runs its commands the same way, on Windows too.

If setup stops at WinFsp with "MOSS's deny is on WinFsp's device class but there is no record of what was there before", run `moss-core sandbox setup` again as an administrator. Setup takes MOSS's own deny out of that value, and when what is left is exactly WinFsp's own, it records that and finishes; `moss-core sandbox remove` then puts WinFsp's own back. When the value holds anything else (another program's entry, an administrator's), setup leaves it as it is and says so. In builds before this change, the way out is by hand: an administrator deletes the value as SYSTEM, for example through a one-time scheduled task that runs `reg delete "HKLM\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties" /v Security /f`, and then runs setup again.

## What a command may write

What a command may write depends on the computer's [approval level](/docs/approvals/):

| Level | Shell commands write to |
| :- | :- |
| **Ask** and **Ask before risky actions** (the default) | the bot's own folders, the session's folder and the temp folder |
| **Accept edits** | those, and the folders at the top of your home, such as Documents, Downloads and your projects' folders; never `~/Library`, a dot-folder or the files at the top of your home |
| **Fully automatic** | your whole home |

At the default level, that's why a bot's commands run without asking: what they can change is already held in.

## What a command never touches

At every level, and whatever folder you give it:

- **The network.** On macOS and Linux, a command reaches no network, and no socket on your computer either: not MOSS's own, not an SSH agent's, not Docker's. On Windows, a network filter keyed to the restricted account blocks its connections, except to your own computer's loopback address (127.0.0.1 and ::1): a command there can reach a program running on this computer, yours included, and nothing else. On Windows a program a bot starts is a program on this computer like any other: your own programs, and other bots' commands, can reach it too (on macOS and Linux a command has no socket on the computer at all). Windows' network filters can't tell one account's connection from another's at a program that listens on this computer, so there is no separate rule for it. No level, folder or saved rule opens the network to a command: a bot reaches the web through its web tools, and only a command you approve on a card to run outside the sandbox has the network.
- **MOSS's own settings**: approval levels, saved rules, keys, the device list, plugins and their data. A bot changes those only through MOSS, which asks you on a card.
- **Your secret places**, read or written: `~/.ssh`, `~/.gnupg`, `~/.aws` and other cloud sign-ins, `~/.netrc`, `~/.docker/config.json`, package registries' tokens, `gh`'s sign-in, and coding agents' own sign-in files.
- **Places that would run something later**, outside the sandbox: where your system starts programs at login, shell startup files, folders on your `PATH`, and a repository's `.git/hooks`.

## Your read rules

Read rules you have written in your settings (`Read(...)` entries under `permissions.deny`) protect your files from every bot, whichever computer the bot is on: on its file tools and its commands, and a bot that is refused says your rule did it. The bot is only told that you have read rules, never what they are. Everything you have not ruled out stays open. MOSS tells you in its notices, in plain words, each rule it cannot hold fully and each place where your rules do not reach.

- **Another computer's bot.** The computer that holds the files applies its own person's rules to every request: a bot on another of your computers cannot Read, Grep, Glob or copy a file your rules rule out on this one.
- **Computer use.** MOSS refuses what a bot tells Computer use to open: a ruled-out file or `file:` URL given to `apps.open`, a Finder reveal or open-with, a Safari `file:` URL, a file handed to an app command, and a file uploaded into a page. It does not stop a bot that has an app bound from reaching a ruled-out file through the app's own interface: typing a `file:` address into a browser's address bar, using an app's Open dialog, or sending the bound app a raw AppleScript command, and then reading the screen. That is a limit of Computer use, not something your read rules cover. It also cannot cover a file you already have open on screen.
- **Searching from above.** A bot, or one of its background agents, that searches a folder with Grep or Glob from above a place your rule rules out gets the hits without it.
- **Links.** A symbolic link to a ruled-out place, and a hard link to a ruled-out file made after your rule was written, are the same place. A hard link planted *before* you wrote the rule, into a place you later ruled out, is a second name for the file that the sandbox cannot tie to your rule; a rule naming that file itself catches it for MOSS's own tools, not for a command.
- **A rule changed while a bot runs.** It binds from the bot's next turn; a command already running keeps the sandbox it started in.
- **Linux.** A rule written as a pattern (`**/.env`, `*.pem`) holds for a command only inside the folders that command can write, and a command another of your computers runs here is held to exact paths only; the file tools hold patterns everywhere.
- **Windows.** A bot's own file tools (Read, Grep, Glob, Edit, Write) are held to your rules through MOSS's own check, which refuses the call and drops ruled-out hits from a search. A background agent (an in-process agent or MOSS's coding agent) is refused by MOSS's check when it reads, edits or searches inside a ruled-out place, and MOSS's check drops ruled-out hits from its searches; a tool the agent runtime adds later is held too: any built-in tool is judged by the files its input names. A bot's commands, its child agents' commands, a routine's and a command another of your computers runs on this one are held to your rules by Windows' own file permissions, from the command's start: a place a rule names, and a pattern that names a drive or starts at `~/`, are held wherever they point; a pattern with no drive (`**/.env`) holds inside the folders the command can write, not in a folder it can only read. A file a `**` pattern names that appears while a command runs stays readable to that command until it ends, and is held from the next one. A rule you add or remove binds from the next command. A command cannot rename or delete a folder above a place a rule holds, so the place cannot be moved out of the rule's name, and `rm -rf` of a folder with a held file inside it (a `.env` deep in `node_modules`) fails in that session.
- **A folder you let a bot write in.** MOSS never gives a bot write access to a folder a rule names, one inside it, or one that holds a place a rule names exactly. A folder that only holds files a pattern rule names (a `.env` under `**/.env`) is given, and the rule keeps holding inside it: the bot's commands and file tools cannot read those files there, nor copy, rename or link them to a name no rule names.
- **A coding session you started.** A bot can message it, and it is yours: it follows your read rules as any session you drive does (your settings file is its own), so a read of a ruled-out file it is asked to make is refused. It is not held by MOSS's own check, and an outside-the-sandbox command you approve on its card is yours to judge.
- **Hooks on Windows.** A plugin's hooks run in Git for Windows' bash, the one a bot's Bash uses, as you and outside the sandbox. Without Git for Windows they run in the Windows command prompt instead, and MOSS tells you once in each session that hooks written for a shell may not run. The command hooks in a coding session's settings file do not run on Windows yet.
- **Programs that are not MOSS's own sandboxed agents.** An agent from a plugin (Codex, OpenCode and others) that runs without a sandbox MOSS can count on is not held to your rules: while you have read rules, MOSS tells you so in a notice when it starts, and the card for a start you make yourself says so too. A bot's start of one follows the level, as [Approval cards and levels](/docs/approvals/#a-bot-starting-a-coding-agent) says. A command you approve to run outside the sandbox is not held either, and its card says so.
- **Plugins.** The programs a plugin starts (hooks, MCP servers, its host) are held to your rules on macOS. On Linux and Windows they are not sandboxed at all, so they are not held, and MOSS tells you so. A plugin you allow there, or a bot that rewrites a plugin it has installed and gets your OK, can read a file you ruled out, and can also write your settings file: only macOS keeps `sdk/settings.json` out of a plugin's hands.
- **A settings file MOSS cannot read.** MOSS keeps the last rules it could read; with none, it tells you at once and at each start, and the bots are told their rules are not being followed.

## Asking for a folder

When a command needs to write somewhere its level doesn't let it, the bot asks with its **RequestAccess** tool. You get a card, *Give shell commands write access*, naming the bot, the folder and the computer. Say yes, and the bot runs the command again at once, under the wider sandbox. **Always allow** keeps that folder for that bot only.

Some places are never given to shell commands, and the bot is told so without a card: a dot-folder, `~/Library`, a `.git` folder, a folder on your `PATH`, anything outside your home, and MOSS's own folder. The bot's file tools can still reach those, and ask you first.

Network access can't be given to shell commands yet: the bot is told to use its web tools.
