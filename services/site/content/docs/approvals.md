---
title: Approval cards and levels
description: Before a bot does something its level doesn't allow on its own, it asks you on a card. This page says what each level lets a bot do alone, what always asks, and at which levels its commands run in a sandbox.
---

> **Not released yet.** This page describes the rules MOSS is being built to, for the first release.

## A card

When a bot wants to do something its level doesn't let it do on its own, it asks you on a card. A coding agent in MOSS Code asks the same way.

{{picture moss-card "A card in MOSS. Submit the booking form? Juniper wants to click Book on the airline's site. Then what the press does: Press Book, 8:05 nonstop to Lisbon, seat 14A, $312.40. A button, Details, and two answers, Book it and Not now." "A card, as MOSS draws it."}}

A card says who wants to do what, on which environment, and what exactly you're approving. **Details** shows the rest. Its buttons say what they do: *Book it* or *Not now*, *Allow* or *Deny*. Where there are more, they stand under **More options**. Many cards also offer **Always allow**, which keeps that permission for the bot that asked, never for every bot. The card about [using an app](#using-your-apps) is the exception, and says so.

**Only a real press answers a card.** A bot can't answer its own card, and neither can a command it runs. MOSS draws the cards itself, apart from the rest of the window, so a plugin's code in the window can neither read a card's words nor press its buttons. (On Windows and Linux, a plugin's other code runs as you, and the card that installs such a plugin says it could answer cards.) If another of MOSS's windows is covering the button when you press, MOSS doesn't count the press and tells you to move that window aside.

**A card finds you.** It stands in the bot's message box when you're looking at its conversation, one card at a time, and behind the bell at the top of the window when you're looking at another bot. It shows on the island at the top of your screen when you're in another app. Every one of your devices that can answer shows it, and the first answer counts everywhere.

**How long a card waits.** When a bot asks in its conversation to run a command or to use an app, it carries on meanwhile and the card stays until you answer, also when you write to the bot. Once you allow a command, it runs and the bot hears how it ended. With most other cards the bot waits: if you write to it, the step that asked is stopped and its card is withdrawn. A card from a bot's work you didn't start yourself, such as one of its routines, is refused after 10 minutes with no answer. A coding agent's card waits until you answer.

## The levels

The level sets what bots may do on an environment. Open **Settings** → **Approval level** and check the environment’s name. Choosing **Fully automatic** in the app asks for confirmation on the device you’re using, including a paired phone. The level applies to all bots on that environment.

| Level | Reads and searches | Changes files | Runs commands | Deletes | Buys |
| :- | :- | :- | :- | :- | :- |
| Read only | Yes | No | Only ones that just look | No | No |
| Ask before every action | Yes | Asks | Ones that just look, yes. Any other asks | Asks | Asks |
| Ask before risky actions | Yes | In your ordinary folders, yes. Elsewhere, checked | Harmless ones, yes. Any other, checked | Checked | Asks |
| Ask before risky actions, edits allowed | Yes | Yes. A place that keeps keys or runs programs, checked | Harmless ones, yes. Any other, checked | Checked | Asks |
| Fully automatic | Yes | Yes | Yes | Yes | Yes |

**Checked** means MOSS's safety reviewer, a model, reads the action before it runs. What it finds safe goes ahead. What it finds risky, or can't judge in time, comes to you on a card.

**Ask before risky actions** is the default on a new environment. **Read only** is absolute: nothing you saved, and no card, lets anything but a read through.

From **Ask before risky actions** up, a bot's commands run as your own would: in any folder, with the network and with the tools you're signed in to. At **Read only** and **Ask before every action** they stay in [a sandbox](/docs/sandbox/).

## The default level, in detail

At **Ask before risky actions**, ordinary work runs at once, and you're asked only about what is really risky.

**Runs without asking:**

- Reading files and searching.
- Changing files in your own folders: Documents, Downloads, Desktop, or a folder you work in.
- Commands that plainly only look, and the ordinary work of a project: git's reading commands, builds, tests, installs into the project, writing in the folders the bot works in, a local server.
- Searching the web, and reading a page whose address already came up in the conversation, in your own message or as a search result: up to 5 pages from one site, and 20 in all, in one turn.
- Messaging its own side threads and the agents it started, starting MOSS's own coding agent, and stopping an agent it started.

**The safety reviewer reads first, and you're asked about what it finds risky:**

- Any other command.
- Reading or changing a place that keeps keys and sign-ins, or one whose files run by themselves later: shell start files, a repository's hooks, the folders your programs are started from.
- Changing files in other sensitive places, such as the settings files in your home folder, your Library folder on a Mac, and anything outside your home folder.
- Moving and deleting files.
- A plugin's tool, unless it is one of MOSS's own.
- A page at an address the bot made up, or found on a page it read: a page can tell a bot where to go next, and an address can carry what the bot has read.

The reviewer is told what you asked for in your last message, so what you asked for is expected. Files gone for good, keys shown, money and lowered protections still ask.

**Always asks** at this level: buying anything, and a tool of a [connected service](/docs/connectors/) that you left on **Ask**.

**At every level, fully automatic included,** a bot that wants to raise a level, change what a tool may do, loosen a read rule, add or remove a plugin or a device, or delete something of MOSS's asks you on a card. Of your bots, only the first one, MOSS, can change ordinary settings, when you ask. A coding agent can too, but raises no level ([Change settings in conversation](/docs/settings/)).

**What you ruled out stays out.** A tool on **Always block** is refused at every level, and MOSS's own file tools keep to [your read rules](/docs/sandbox/#your-read-rules) at every level.

## Using your apps

The first time a bot or a coding agent wants to use one of your apps, a small card asks: *"Use Notebook? Juniper wants to use this app on Studio."* The same card asks before it uses your mouse and keyboard, and before it uses your own browser. It shows at every level, fully automatic included, until you choose **Always allow**. At **Read only** a bot can look at an app and do nothing in it.

- **Always allow** counts for all bots and agents on that environment.
- Under **More options**: **Allow once**, for this turn; **Allow this session**, until a coding session ends; and **Deny**, for all of them, until you change it. A bot's conversation has no end, so its card says **Allow until MOSS restarts** instead.

An app that can run commands, such as a terminal, says so on its card. MOSS's own windows, and the system's own windows for passwords and permissions, are never used by a bot.

When a bot works on another of your environments, the question comes up where its conversation is and names the environment. The answer is kept on the environment that has the app.

**Settings** → **OpenSky** lists the apps you answered for, each with **Always allow**, **Ask** and **Refuse**. A change there counts at once.

**A locked Mac.** When a bot or an agent needs an app on a Mac that is locked, you get a card: "Unlock Delta?", **Unlock** or **Not now**, every time. The first time it asks for that Mac's password. Leave the switch on and the password stays on that Mac alone, so the next card needs only **Unlock**; turn it off and it is used once. MOSS checks the password first, types it only at that Mac's own lock screen, and locks the Mac again when the bot is done, unless you have started using it. No bot, agent or plugin sees it. **Settings** → **OpenSky** has **Delete** for it. This is new and hasn't been shown end to end yet.

**Seeing apps while your Mac is locked.** macOS lets an app be looked at behind the lock, and its menus be used, but nothing in its windows be clicked or typed in. So bots and agents can still look at the apps you allowed while your Mac is locked; for the rest you get the card above. **Settings** → **OpenSky** → **See apps while this Mac is locked** turns it off. This is new too, and hasn't been shown with a bot yet.

## The sandbox around commands

At **Read only** and **Ask before every action**, a bot's commands run in a sandbox: the Mac's own on macOS, bubblewrap on Linux, and a separate, restricted account on Windows. In it a command can write only to the bot's own folders and the temporary folder, and can't reach the network. [Chats](/docs/moss-code/#chats) in MOSS Code keep their sandbox at every level.

**When a command needs more,** the bot asks for the folder on a card: *"Change a folder? Juniper wants its commands to write in your Website folder."* **Always allow** keeps that folder for that bot. The network is never given.

**Running one command outside the sandbox** raises a card that shows the whole command and says plainly that it runs as you, with the network and everything your account can reach. There is no *Always allow* for it, and at **Read only** it is refused.

At the other three levels there is no sandbox and nothing of this is asked. What a bot does alone then depends on the level, as above. [The command sandbox](/docs/sandbox/) has the rest.

## A bot starting a coding agent

**MOSS's own coding agent** starts with no card, at every level. Starting it does nothing by itself: each thing the agent then does asks at the bot's level, as the bot's own actions do.

**Any other coding agent**, such as Claude Code, Codex, Cursor, Grok or one a plugin adds, is a program of its own, so a bot's start of one follows the level:

- At **Fully automatic**, it starts with no card.
- At the levels between, one card, such as *Start Claude Code?*, names the agent and has the whole task as the agent will get it, under **Details** where it doesn't stand open. **Always allow** on it keeps the answer for that bot and that agent: that bot's later starts of that agent raise no card.
- At **Read only**, it is refused.

A bot starts one of these agents only in a turn your own message started, never from a routine, another bot's message or an agent's report. Where a card would show, a task longer than its card can show whole (60,000 characters) is refused, and the bot is told to shorten it.

The first time Claude Code or Codex needs the adapter MOSS downloads for it from npm, the card that asks to download it still shows, at every level.

## Coding agents in MOSS Code

Each coding agent runs as its own program, with its own sign-in. When an agent asks permission for something, the request goes through the same level: answered on its own where the level allows, read by the safety reviewer where it checks, otherwise shown to you as a card. MOSS's own coding agent works as a bot does: with no sandbox from **Ask before risky actions** up, in one below.

A session goes by its environment's level until you give it one of its own: choose **Permission mode** in its menu, or type `/permissions` in its message box. It counts for that session alone.

An agent that has no sandbox on an environment starts there, when you start it yourself, only after you OK it, on a card that says what that means. A bot's start of it follows the level instead, as above.
