---
title: Approval cards and levels
description: Before a bot does something its level doesn't allow on its own, it asks you on a card. This page says what each level lets a bot do alone, what always asks, and how the sandbox around its commands works.
---

> **Not released yet.** This page describes the rules MOSS is being built to, for the first release.

## A card

When a bot wants to do something its level doesn't let it do on its own, it stops and asks you on a card. A coding agent in MOSS Code asks the same way.

{{picture moss-card "A card in MOSS: Juniper wants to click Book on example-air.test. Under it: Submit the booking form? and the environment's name, Studio. Then what the press does: Press Book, 8:05 nonstop to Lisbon, seat 14A, $312.40. A link, Show everything this approves, and two buttons, Not now and Book it." "A card, as MOSS draws it."}}

A card says who wants to do what, on which environment, and what exactly you're approving. **Show everything this approves** opens the full details. Its buttons say what they do: *Book it* or *Not now*, *Allow* or *Deny*. Many cards also offer **Always allow**, which keeps that permission for the bot that asked, never for every bot. The card about [using an app](#using-your-apps) is the exception, and says so.

**Only a real press answers a card.** A bot can't answer its own card, and neither can a command it runs. MOSS draws the cards itself, apart from the rest of the window, so a plugin's code in the window can neither read a card's words nor press its buttons. (On Windows and Linux, a plugin's other code runs as you, and the card that installs such a plugin says it could answer cards.) If another window is covering the button when you press, MOSS doesn't count the press and tells you to bring MOSS to the front.

**A card finds you.** It stands in the bot's message box when you're looking at its conversation, one card at a time, and behind the bell at the top right when you're looking at another bot. It shows on the island at the top of your screen when you're in another app. Every one of your devices that can answer shows it, and the first answer counts everywhere.

**A card doesn't wait for ever.** If you write to the bot while a card is waiting, the step that asked is stopped and its card is withdrawn. A card from work you didn't start yourself, such as a routine, is refused after 10 minutes with no answer.

## The levels

The level sets what bots may do on an environment. Open **Settings** → **Approval level** and check the environment’s name. Choosing **Fully automatic** in the app asks for confirmation on the device you’re using, including a paired phone. The level applies to all bots on that environment.

| Level | Reads and searches | Changes files | Runs commands, opens pages | Deletes, buys |
| :- | :- | :- | :- | :- |
| Read only | Yes | No | No | No |
| Ask before every action | Yes | Asks | Asks | Asks |
| Ask before risky actions | Yes | In your ordinary folders, yes. Elsewhere, checked | Inside the sandbox, yes. Otherwise, checked | Asks |
| Ask before risky actions, edits allowed | Yes | Yes in the folders its commands may write (your home's ordinary folders and its own). A card elsewhere | Inside the sandbox, yes. Otherwise, checked | Asks |
| Fully automatic | Yes | Yes | Yes | Yes |

**Checked** means MOSS's safety reviewer, a model, looks at the action first. If it is sure the action is safe, the bot goes ahead; if it isn't sure, you get a card.

**Ask before risky actions** is the default on a new environment. **Read only** is absolute: nothing you saved, and no card, lets anything but a read through.

## The default level, in detail

At **Ask before risky actions**, a bot works on its own for whatever its sandbox already holds in, and asks when it wants to go further, or to do something that isn't easily undone.

**Runs without asking:**

- Reading files and searching.
- Changing files in your own folders: Documents, Downloads, Desktop, or a folder you work in.
- Searching the web, and reading a page whose address already came up in the conversation, in your own message or as a search result: up to 5 pages from one site, and 20 in all, in one turn.
- Commands, inside the sandbox.
- Messaging its own side threads and the agents it started, starting MOSS's own coding agent, and stopping an agent it started.

**Goes to the safety reviewer, and asks you if it isn't sure:**

- Changing files in sensitive places: the settings files and folders in your home folder whose names start with a dot, your Library folder on a Mac, the data and preferences of your apps, anything inside an app, and anything outside your home folder.
- Moving files.
- A plugin's tool, unless it is one of MOSS's own.
- A page at an address the bot made up, or found on a page it read: a page can tell a bot where to go next, and an address can carry what the bot has read.

**Always asks:**

- Deleting files.
- Buying anything.

**Always a card, with no reviewer and no *Always allow*:**

- Changing the hooks or the settings of a repository that was already there (its `.git/hooks` and `.git/config`), which run later, outside any sandbox. This is about a bot's shell commands: at fully automatic git works freely there, and below it ordinary git (commit, branch, a new repository) needs no card. The bot's file tools (Write and Edit) are unchanged: they still never write inside a `.git`.
- Changing a folder on your `PATH`, where a program runs the next time you type its name.

**At every level, fully automatic included,** a bot that wants to raise a level, set a tool to always run, loosen a read rule, add or remove a plugin or a device, or delete something of MOSS's asks you on a card. The first bot, and others you allow, can change ordinary settings when you ask ([Change settings in conversation](/docs/settings/)).

## Using your apps

The first time a bot or a coding agent wants to use one of your apps, a small card asks: *"Allow Juniper to use Notebook?"* The same card asks before it uses your mouse and keyboard, and before it uses your own browser. It shows at every level, fully automatic included, until you choose **Always allow**. At **Read only** a bot can look at an app and do nothing in it.

- **Always allow** counts for all bots and agents on that environment.
- Under **More options**: **Allow once**, for this turn; **Allow this session**, until a coding session ends; and **Refuse**, for all of them, until you change it. A bot's conversation has no end, so its card says **Allow until MOSS restarts** instead.

An app that can run commands, such as a terminal, says so on its card. MOSS's own windows, and the system's own windows for passwords and permissions, are never used by a bot.

When a bot works on another of your environments, the question comes up where its conversation is and names the environment. The answer is kept on the environment that has the app.

**Settings** → **OpenSky** lists the apps you answered for, each with **Always allow**, **Ask** and **Refuse**. A change there counts at once.

**A locked Mac.** When a bot or an agent needs an app on a Mac that is locked, you get a card: "Unlock Delta?", **Unlock** or **Not now**, every time. The first time it asks for that Mac's password. Leave the switch on and the password stays on that Mac alone, so the next card needs only **Unlock**; turn it off and it is used once. MOSS checks the password first, types it only at that Mac's own lock screen, and locks the Mac again when the bot is done, unless you have started using it. No bot, agent or plugin sees it. **Settings** → **OpenSky** has **Delete** for it. This is new and hasn't been shown end to end yet.

**Seeing apps while your Mac is locked.** macOS lets an app be looked at behind the lock, and its menus be used, but nothing in its windows be clicked or typed in. So bots and agents can still look at the apps you allowed while your Mac is locked; for the rest you get the card above. **Settings** → **OpenSky** → **See apps while this Mac is locked** turns it off. This is new too, and hasn't been shown with a bot yet.

## The sandbox around commands

Every command a bot runs goes through a sandbox: the Mac's own sandbox on macOS, bubblewrap on Linux, and a separate, restricted account on Windows.

At the default level, a command can write only to the bot's own folders and the temporary folder, and can't reach the network. At **Ask before risky actions, edits allowed** it can also write to the ordinary folders of your home (Documents, Downloads, your working folders, not `~/Library`, a dot-folder or the files at the top of the home), and the bot's file changes follow the same folders: a card for anywhere else. At **Fully automatic** it can write to your whole home.

**When a command needs more,** the bot asks for it on a card: *"Juniper wants write access to Website for shell commands."* **Always allow** keeps that folder for that bot. A sensitive folder is never given to commands, and in the first release neither is the network.

**Running one command outside the sandbox** always raises a card that shows the whole command and says plainly that it runs as you, with the network and everything your account can reach. There is no *Always allow* for it, and at **Read only** it is refused.

**Some places are fenced off from bots at every level,** inside the sandbox or out: MOSS's settings and levels, its keys, its plugins folder, and the places your system starts programs from when you log in. A bot that wants one of them changed asks you.

## A bot starting a coding agent

**MOSS's own coding agent** starts with no card, at every level. Starting it does nothing by itself: each thing the agent then does asks at the bot's level, as the bot's own actions do.

**Any other coding agent**, such as Claude Code, Codex, Cursor, Grok or one a plugin adds, runs outside MOSS's sandbox, so a bot's start of one follows the level:

- At **Fully automatic**, it starts with no card.
- At the levels between, one card, *Start an agent*, names the agent and shows the whole task as the agent will get it. **Always allow** on it keeps the answer for that bot and that agent: that bot's later starts of that agent raise no card.
- At **Read only**, it is refused.

A bot starts one of these agents only in a turn your own message started, never from a routine, another bot's message or an agent's report. Where a card would show, a task longer than its card can show whole (60,000 characters) is refused, and the bot is told to shorten it.

The first time Claude Code or Codex needs the adapter MOSS downloads for it from npm, the card that asks to download it still shows, at every level.

## Coding agents in MOSS Code

Each coding agent runs as its own program, with its own sign-in and its own sandbox, which MOSS starts with its fenced places denied. When an agent asks permission for something, the request goes through the same level: answered on its own where the level allows, otherwise shown to you as a card. A model never answers them.

A session goes by its environment's level until you give it one of its own: choose **Permission mode** in its menu, or type `/permissions` in its message box. It counts for that session alone.

An agent that has no sandbox on an environment starts there, when you start it yourself, only after you OK it, on a card that says what that means. A bot's start of it follows the level instead, as above.
