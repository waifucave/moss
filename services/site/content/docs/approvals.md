---
title: Approval cards and levels
description: Choose when a bot asks you to approve an action, see what a card covers and set a separate level for a coding session.
---

> **Not released yet.** This page describes the rules MOSS is being built to, for the first release.

## A card

When a bot wants to do something its level doesn't let it do on its own, it asks you on a card. A coding agent in MOSS Code asks the same way.

{{picture moss-card "A card in MOSS. Submit the booking form? Juniper wants to click Book on the airline's site. Then what the press does: Press Book, 8:05 nonstop to Lisbon, seat 14A, $312.40. A button, Details, and two answers, Book it and Not now." "A card, as MOSS draws it."}}

A card says who wants to do what, on which environment, and what exactly you're approving. **Details** shows the rest. Its buttons say what they do: *Book it* or *Not now*, *Allow* or *Deny*. Where there are more, they stand under **More options**. Many cards also offer **Always allow**, which keeps that permission for the bot that asked, never for every bot. The card about [using an app](#using-your-apps) is the exception, and says so.

**Only a real press answers a card.** A bot can't answer its own card, and neither can a command it runs. MOSS draws the cards itself, apart from the rest of the window, so a plugin's code in the window can neither read a card's words nor press its buttons. (On Windows and Linux, a plugin's other code runs as you, and the card that installs such a plugin says it could answer cards.) If another of MOSS's windows is covering the button when you press, MOSS doesn't count the press and tells you to move that window aside.

**A card finds you.** It stands in the bot's message box when you're looking at its conversation, one card at a time, and behind the bell at the top of the window when you're looking at another bot. When you're in another app, a notification says that it waits. Every one of your devices that can answer shows it, and the first answer counts everywhere.

**How long a card waits.** When a bot asks in its conversation to run a command or to use an app, it carries on meanwhile and the card stays until you answer, also when you write to the bot. Once you allow a command, it runs and the bot hears how it ended. With most other cards the bot waits: if you write to it, the step that asked is stopped and its card is withdrawn. A card from a bot's work you didn't start yourself, such as one of its routines, is refused after 10 minutes with no answer; only the cards about a locked Mac and a question of macOS stay. A coding agent's card waits until you answer.

## The levels

The level sets what bots may do on an environment. Open **Settings** → **Approval level** and check the environment’s name. Choosing **Fully automatic** in the app asks for confirmation on the device you’re using, including a paired phone. The level applies to all bots on that environment.

| Bot level | What happens when a bot runs a command |
| :- | :- |
| Ask if risky (default) | Harmless commands run immediately. A reviewer checks the rest. You get a card if an action looks risky or the reviewer cannot judge it. |
| Fully automatic | Commands run without asking you. |

At both levels a bot’s commands run as yours would, without a sandbox. They can use the network and the tools you’re signed in to. MOSS’s own tools respect **Always block** and your [read rules](/docs/sandbox/#your-read-rules) at both levels.

If a previous level is no longer available, the bot uses **Ask if risky**. Settings shows a note until you change the level. Only you can approve a switch to **Fully automatic**.

## The default level, in detail

At **Ask if risky**, ordinary work runs at once, and you're asked only about what is really risky.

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

An app that can run commands, such as a terminal, says so on its card. MOSS's own windows, and the system's own windows for passwords, are never used by a bot. For a question of macOS's own you get a card, as below.

When a bot works on another of your environments, the question comes up where its conversation is and names the environment. The answer is kept on the environment that has the app.

**Settings** → **OpenSky** lists the apps you answered for, each with **Always allow**, **Ask** and **Refuse**. A change there counts at once.

**A locked Mac.** When a bot or an agent needs an app on a Mac that is locked, you get a card: "Unlock Delta?", **Unlock once**, **Always allow** or **Not now**. **Unlock once** asks for that Mac's password every time and keeps nothing. **Always allow** asks for it the first time; then the password stays on that Mac alone, and MOSS unlocks it without a card whenever that bot needs it, its routines too. It counts only for the bot, or the coding session, whose card it was. If the password has changed since, the card is back and says so. MOSS checks the password first, types it only at that Mac's own lock screen, and locks the Mac again when the bot is done, unless you have started using it. A routine asks in the bot's conversation: one card, which stays until you answer, also when the routine is over. No bot, agent or plugin sees it. **Settings** → **OpenSky** lists who **May unlock this Mac**, each with **Remove**, and has **Delete** for the password. Removing the last one deletes the password too. This is new and hasn't been shown end to end yet.

**A question of macOS.** Sometimes macOS itself asks something before a bot can go on: "“claude” is an app downloaded from the Internet. Are you sure you want to open it?", or whether an app may use the camera. The bot can then ask you. The card says which answer it wants and why, and apart from that what macOS asks, with macOS's own buttons. Tap one, and MOSS presses exactly that button, once. If the question has changed or is gone by then, nothing is pressed and a card says so. A routine asks too, in the bot's conversation: one card, without **Always allow**, which stays when the routine is over. **Not now** leaves it. **Always allow** lets that one bot answer such questions itself, its routines too: MOSS can then open programs and give them access to your Mac without asking you. You still choose the answer to the question in front of you. **Settings** → **OpenSky** lists who **May answer macOS**, each with **Remove**. Coding sessions never get this. Questions with a password or Touch ID, and MOSS's own permissions, stay yours at the Mac. So do a few that macOS lets no program answer, such as screen recording or full disk access, which you switch on in System Settings; the card then says to press it at the Mac. Windows and Linux stay as they are. This is new, and hasn't been shown with a bot yet.

**Seeing apps while your Mac is locked.** macOS lets an app be looked at behind the lock, and its menus be used, but nothing in its windows be clicked or typed in. So bots and agents can still look at the apps you allowed while your Mac is locked; for the rest you get the card above. **Settings** → **OpenSky** → **See apps while this Mac is locked** turns it off. This is new too, and hasn't been shown with a bot yet.

## The sandbox around commands

A bot runs commands without a sandbox at either level. Coding sessions have their own [sandbox rules](/docs/sandbox/).

## A bot starting a coding agent

**MOSS's own coding agent** starts with no card, at every level. Starting it does nothing by itself: each thing the agent then does asks at the bot's level, as the bot's own actions do.

**Any other coding agent**, such as Claude Code, Codex, Cursor, Grok or one a plugin adds, is a program of its own, so a bot's start of one follows the level:

- At **Fully automatic**, it starts with no card.
- At **Ask if risky**, one card, such as *Start Claude Code?*, names the agent and has the whole task as the agent will get it, under **Details** where it doesn't stand open. **Always allow** on it keeps the answer for that bot and that agent: that bot's later starts of that agent raise no card.

A bot starts one of these agents only in a turn your own message started, never from a routine, another bot's message or an agent's report. Where a card would show, a task longer than its card can show whole (60,000 characters) is refused, and the bot is told to shorten it.

The first time Claude Code or Codex needs the adapter MOSS downloads for it from npm, the card that asks to download it still shows, at every level.

## Coding agents in MOSS Code

Each coding agent runs as its own program, with its own sign-in. When an agent asks permission for something, the request goes through the same level: answered on its own where the level allows, read by the safety reviewer where it checks, otherwise shown to you as a card. MOSS Code keeps all five session levels. Its own coding agent uses a sandbox at **Read only** and **Ask before every action**.

In MOSS Code, open **Settings** → **Approval level** → **New coding sessions start at** to choose any of the five levels. The first value is the environment’s original choice. Changing it leaves existing sessions and bots alone. Use **Permission mode** or `/permissions` to change one session.

A bot working on another environment uses the stricter bot level. An older MOSS still applies its own saved level until you update it.

An agent that has no sandbox on an environment starts there, when you start it yourself, only after you OK it, on a card that says what that means. A bot's start of it follows the level instead, as above.
