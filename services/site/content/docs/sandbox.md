---
title: The command sandbox
description: How commands run for bots and coding sessions on macOS, Windows and Linux, and where your read rules apply.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Bots have two [approval levels](/docs/approvals/). At **Ask if risky**, harmless commands run at once. A reviewer checks the rest and asks you about risky actions. At **Fully automatic**, commands run without asking. Neither level puts a bot’s commands in a sandbox. Commands run as yours would, with the network and signed-in tools such as `git`, `gh` and `ssh`.

## Coding sessions

MOSS Code keeps all five session levels. Each applies to the coding agent’s commands. A [chat](/docs/moss-code/#chats) keeps its sandbox at every level.

| Coding session level | Commands |
| :- | :- |
| **Read only** | In a sandbox, and only commands that read |
| **Ask before every action** | In a sandbox |
| **Ask before risky actions** | No sandbox. Harmless commands run immediately and a reviewer checks the rest. |
| **Ask before risky actions, edits allowed** | The same |
| **Fully automatic** | No sandbox. Commands run without asking. |

The following restrictions apply to sandboxed coding sessions.

## On each system

- **macOS**: the Mac's own sandbox.
- **Linux**: bubblewrap. The `.deb` and `.rpm` install it; with the `.AppImage`, install bubblewrap yourself. Without it, or where the system turns off what it needs (Ubuntu's AppArmor can switch off user namespaces), MOSS refuses each command at these levels instead of running it with no sandbox.
- **Windows** uses a separate restricted account. Commands run in Windows PowerShell unless they name Bash, which requires Git for Windows. Until the restricted account is set up on an environment, MOSS refuses each command at these levels, and the refusal says how to set it up. The other levels don't need it. Setup also adds one entry to the environment's COM launch restrictions that denies those restricted accounts, so a command can't start a program through COM outside its sandbox; removing the sandbox takes that entry out again, and setup stops with the reason, writing no COM value, when the environment has no such value or a group policy sets it (see [Security](/docs/security/)). Where WinFsp is installed (the file system live folders use on Windows), setup also puts a deny for those restricted accounts first in the security settings of WinFsp's driver and of the devices it makes, after recording what was there; it denies only MOSS's restricted accounts, so you and other WinFsp programs keep working as before, removing the sandbox puts back exactly what was there, and setup changes nothing where another program or an administrator has set its own value. Setup also registers a task that puts those denies back if a WinFsp update removes them; while WinFsp would still let the restricted accounts make a volume of their own, MOSS refuses each command and says why. A drive another WinFsp program has already mounted (an rclone or SSHFS-Win drive, say) follows that program's own permissions, not your read rules: the restricted accounts reach whatever it lets them. WinFsp's own installer puts its network provider first in Windows' list, so the network names your environment looks up are offered to it first. Programs of yours that walk into a live folder (Explorer, the search indexer, backup tools) are refused there, so nothing is fetched from the other environment for them. Windows Defender may scan a file a bot opens in a live folder like any other file, and with automatic sample submission on, Windows may send it to Microsoft.

If setup stops at WinFsp with "MOSS's deny is on WinFsp's device class but there is no record of what was there before", run `moss-core sandbox setup` again as an administrator. Setup takes MOSS's own deny out of that value, and when what is left is exactly WinFsp's own, it records that and finishes; `moss-core sandbox remove` then puts WinFsp's own back. When the value holds anything else (another program's entry, an administrator's), setup leaves it as it is and says so. In builds before this change, the way out is by hand: an administrator deletes the value as SYSTEM, for example through a one-time scheduled task that runs `reg delete "HKLM\SYSTEM\CurrentControlSet\Control\Class\{6F9D25FA-6DEE-4A9D-80F5-E98E14F35E54}\Properties" /v Security /f`, and then runs setup again.

## What a command may write

A sandboxed coding session works in its working folder and temporary folder, subject to the restrictions below.

## What a sandboxed command never touches

Whatever folder you give it:

- **The network.** On macOS and Linux, a command reaches no network, and no socket on your environment either: not MOSS's own, not an SSH agent's, not Docker's. On Windows, a network filter keyed to the restricted account blocks its connections, except to your own environment's loopback address (127.0.0.1 and ::1): a command there can reach a program running on this environment, yours included, and nothing else. Programs on your environment, including other bots' commands, can reach it too. No folder or saved rule opens the network to a sandboxed command.
- **MOSS's own settings**: approval levels, saved rules, keys, the device list, plugins and their data.
- **Your secret places**, read or written: `~/.ssh`, `~/.gnupg`, `~/.aws` and other cloud sign-ins, `~/.netrc`, `~/.docker/config.json`, package registries' tokens, `gh`'s sign-in, and coding agents' own sign-in files.
- **Places that would run something later**, outside the sandbox: where your system starts programs at login, shell startup files, folders on your `PATH`, and the `hooks` folder and the `config` of a repository that was already there. Git itself (init, commit, branch) works in a writable folder; what needs the network, such as a push, doesn't.

## Your read rules

Read rules name files and folders that bots and coding sessions may not read. The easy way to make one is **Settings**, **Private files**, **Add**: type a folder or a file, and a folder covers everything in it. You can also write them in your settings file (`Read(...)` entries under `permissions.deny`). They hold at every level, fully automatic included, in MOSS's own file tools: Read, Grep, Glob, Edit and Write, whichever environment the bot is on, and a bot that is refused says your rule did it. **They also hold for its commands where those run in a sandbox. A command with no sandbox can't be held to them.** At the two levels where the safety reviewer reads commands, one that names a place you ruled out always goes to it, and it knows your rules; at **Fully automatic** nothing reads it. The bot is only told that you have read rules, never what they are. Everything you have not ruled out stays open. MOSS tells you in its notices, in plain words, each rule it cannot hold fully and each place where your rules do not reach.

- **Another environment's bot.** The environment that holds the files applies its own person's rules to every request: a bot on another of your environments cannot Read, Grep, Glob or copy a file your rules rule out on this one.
- **Your phone's MOSS folder.** A rule for any folder, such as `Read(**/.env)`, holds there too; one that names a place on an environment, such as `Read(~/Private/**)`, has no meaning on a phone.
- **Using your apps.** Computer use opens apps, never a file. MOSS's built-in browser opens no `file:` address and uploads no file. Computer use doesn't consult your read rules, and they don't cover what an app shows: a bot that may use an app can reach a ruled-out file through the app's own interface, such as typing a `file:` address into another browser's address bar or using the app's Open dialog, and then read the screen. The same goes for a file you already have open. [Which apps a bot may use](/docs/approvals/#using-your-apps) is yours to say.
- **Searching from above.** A bot, or one of its background agents, that searches a folder with Grep or Glob from above a place your rule rules out gets the hits without it.
- **Links.** A symbolic link to a ruled-out place, and a hard link to a ruled-out file made after your rule was written, are the same place. A hard link planted *before* you wrote the rule, into a place you later ruled out, is a second name for the file that the sandbox cannot tie to your rule; a rule naming that file itself catches it for MOSS's own tools, not for a command.
- **A rule changed while a bot runs.** It binds from the bot's next turn; a sandboxed command already running keeps the sandbox it started in.
- **Linux, in the sandbox.** A rule written as a pattern (`**/.env`, `*.pem`) holds for a command only inside the folders that command can write, and a command another of your environments runs here is held to exact paths only; the file tools hold patterns everywhere.
- **Windows.** A bot's own file tools (Read, Grep, Glob, Edit, Write) are held to your rules through MOSS's own check, which refuses the call and drops ruled-out hits from a search. A background agent (an in-process agent or MOSS's coding agent) is refused by MOSS's check when it reads, edits or searches inside a ruled-out place, and MOSS's check drops ruled-out hits from its searches; a tool the agent runtime adds later is held too: any built-in tool is judged by the files its input names. Sandboxed coding commands are held to your rules by Windows' own file permissions, from the command's start: a place a rule names, and a pattern that names a drive or starts at `~/`, are held wherever they point; a pattern with no drive (`**/.env`) holds inside the folders the command can write, not in a folder it can only read. A file a `**` pattern names that appears while a command runs stays readable to that command until it ends, and is held from the next one. A rule you add or remove binds from the next command. A command cannot rename or delete a folder above a place a rule holds, so the place cannot be moved out of the rule's name, and `rm -rf` of a folder with a held file inside it (a `.env` deep in `node_modules`) fails in that session.
- **A coding session you started.** A bot can message it, and it is yours: it follows your read rules as any session you drive does (your settings file is its own), so a read of a ruled-out file it is asked to make is refused. It is not held by MOSS's own check, and neither is a command it runs with no sandbox.
- **Hooks on Windows.** A plugin's hooks run in Git for Windows' bash, the one a bot's Bash uses, as you and outside the sandbox. Without Git for Windows they run in the Windows command prompt instead, and MOSS tells you once in each session that hooks written for a shell may not run. The command hooks in a coding session's settings file do not run on Windows yet.
- **Programs that are not MOSS's own agents.** An agent from a plugin (Codex, OpenCode and others) that runs without a sandbox MOSS can count on is not held to your rules: while you have read rules, MOSS tells you so in a notice when it starts, and the card for a start you make yourself says so too. A bot's start of one follows the level, as [Approval cards and levels](/docs/approvals/#a-bot-starting-a-coding-agent) says. A command you approve to run outside the sandbox is not held either, and its card says so.
- **Plugins.** The programs a plugin starts (hooks, MCP servers, its host) are held to your rules on macOS. On Linux and Windows they are not sandboxed at all, so they are not held, and MOSS tells you so. A plugin you allow there, or a bot that rewrites a plugin it has installed and gets your OK, can read a file you ruled out, and can also write your settings file: only macOS keeps `sdk/settings.json` out of a plugin's hands.
- **A settings file MOSS cannot read.** MOSS keeps the last rules it could read; with none, it tells you at once and at each start, and the bots are told their rules are not being followed.
