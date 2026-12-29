---
title: MOSS Code and coding agents
description: MOSS Code runs the coding agents you already use, each in a session of its own, side by side on one canvas. This page covers starting a session, chats, side chats, commands, running a command from an answer, search, the library, routines, the canvas, the cards, and adding an agent.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

## What MOSS Code is

MOSS Code is the app for working with coding agents. A session in it is a conversation with one coding agent, the one you pick, working in one folder. Its window has a sidebar of your sessions, the conversation, the box you type in, and panels beside it: a terminal, the changes the agent made, the session's files, and a browser.

{{picture moss-code-window "A session in MOSS Code. Asked why a page is slow, the agent made it faster: it lists the three files it changed and shows the times in a chart. On a wide screen the sessions stand on the left, by folder, and the changed lines on the right." "A session in MOSS Code."}}

Its window is made of plugins, so it can be restyled and rearranged. You talk to your bots in MOSS. In MOSS Code you see only the coding sessions they start.

You can [design your shard](/docs/shard/) in the first-run guide or Settings. To get a finished file from an agent, ask it to [attach the file to its reply](/docs/reply-files/).

## The agents it runs

MOSS Code comes with a plugin for each of these agents. You install the agent itself the way its makers say, and sign in to it the way it asks; MOSS Code finds it on your environment.

| Agent | What MOSS Code starts |
| :- | :- |
| MOSS's own coding agent | Nothing to install: it is built in. |
| Claude Code | Your `claude`, through a small adapter MOSS downloads once (below) |
| Codex | Your `codex`, through a small adapter MOSS downloads once |
| Gemini CLI | `gemini --acp` |
| Antigravity CLI | `agy acp --disable-telemetry` |
| Cursor | `cursor-agent acp` |
| Copilot | `copilot --acp` |
| Devin | `devin acp`, and `devin acp --cloud` for Devin in the cloud |
| Grok | `grok agent stdio` |
| DeepSeek Harness | `dsh --profile acp` |
| OpenCode | `opencode acp` |
| Qwen | `qwen --acp` |
| Kimi | `kimi acp` |

If an agent isn't installed, MOSS Code says so, in those words: *"opencode isn't installed on this environment."*

**The adapters.** Claude Code and Codex don't speak the protocol MOSS uses to talk to agents (ACP) themselves, so MOSS runs a small adapter for each, from npm. The first time, it asks on a card that names the package, its version, where it comes from and its size, and says plainly that it is code from npm that MOSS will run on your environment. Nothing is downloaded unless you say yes, and every file is checked against a fingerprint the agent's plugin names before anything is unpacked or run.

**Codex on Linux.** Codex runs its own shell in bubblewrap: the first `bwrap` on your PATH, or one of its own if there is none. On Ubuntu 24.04 and later, AppArmor must allow that bubblewrap's user namespaces, or Codex's sandbox fails (`bwrap: loopback: Failed RTM_NEWADDR`). That is Codex's own requirement: MOSS starts Codex as a plain program and doesn't wrap it. Codex's own documentation on its sandbox says how to allow them.

## Starting a session

Press **New session** in the sidebar, write what you want done, and choose under the box:

- **Folder**: a recent one, any other, or one of your GitHub repositories, which MOSS Code clones for you.
- **Runs on**: the environment it works on.
- **Own worktree**, in a folder under git: the session gets a copy and a branch of its own, so your files stay as they are.
- **The agent and its model.** Each choice is already set to what you used last, or to the default.

Send, and the session opens in a tab of its own. **+** on the canvas starts one with the agent, the model and the folder alone.

**While it works,** you can write on. With MOSS's own agent, and others that can take it, your message goes in after the step that is running; with the rest it waits for the end of the turn. A message that waits stands over the box, where you can send it now, edit it or take it back.

[Working with your sessions](/docs/sessions/) says how to name, sort, nest, move and put away the sessions you have.

**Faster modes.** Some providers offer a faster mode of a model, such as *fast* or *ultrafast* for some Anthropic, OpenAI and Codex models. Each mode is a model of its own. In a session on MOSS's own coding agent, the model menu in the message box lists each model once, and for a model with faster modes it adds a **Speed** section: **Standard**, then each mode by its provider's word for it. A Codex mode shows only when your Codex account's own model list offers that tier. A faster mode is never picked for you as a default.

You can also start one from the command line:

```sh
moss code ~/code/web-app --computer Studio --backend opencode -p "Fix the flaky login test"
```

`--computer` is this environment's name in MOSS, the one Settings shows beside its approval level (here, *Studio*); with `MOSS_COMPUTER` set in your shell you can leave it out. The folder must be inside your home folder. `--backend` is the agent's id (`claude-code`, `codex`, `opencode` and so on); `--model` and `--effort` pick the rest.

## Chats

A chat is a conversation with MOSS's own coding agent that needs no folder of yours. The switch at the top of the sidebar goes between **Chats** and **Code**. A chat gets an empty folder of its own, and what you send is put there. It sees no other files of yours unless you add a folder under the box. Commands in a chat have no internet; the web tools do. On Windows a chat can't run commands yet.

You can change an earlier message where it stands, and the chat goes on from there. The version before stays: arrows at the message go between them.

## Private chats

On the new chat page, turn on **Private** below the message box before sending. The chat stays out of the sidebar and search. Closing its tab or quitting MOSS Code deletes the chat and its files. Save anything you need in your own folder first. If the engine restarts, it clears any private chats left open.

Your model provider still receives what you send. **Usage** counts private chats together. [On a phone](/docs/phones/#private-chats), a lost connection can also end the chat.

## Side chats

Ask something beside a session while its agent works on. It is for a quick question that shouldn't disturb the work, such as *“What does this function do?”* A side chat knows the conversation so far and only reads the folder. Nothing in it reaches the session unless you choose **Send to the main conversation** under an answer. Open one from the side panel's **+**, with **Ask about this in a side chat** beside an answer, or type `/btw` and your question. **Earlier side chats** brings back the ones you had. It works with MOSS's own agent and with others that can copy their conversation; for the rest, MOSS Code says that it can't.

## Commands

Type `/` in the message box for the commands of MOSS, the session's agent and your plugins, and for the agent's skills. Type on to narrow the list. Some that help often:

- `/plan` has the agent look around and write a plan first, and change nothing until you press **Start** on it.
- `/model` changes the model, and `/permissions` what the agent may do without asking.
- `/compact` sums up the conversation to make room, and `/context` says how full it is.
- `/rewind` takes the files back to how they were before one of your messages, in a folder under git.
- `/fork` goes on from here in a session of its own.
- `/help` lists the keys of the box.

A command a session can't use is left out of the menu, or says why.

## Run a command from an answer

Sometimes it's you who should run a command, for example because it asks for your password. The agent then writes it in a block of its own, and beside **Copy** stands **Run in the terminal**, a small triangle. Nothing runs until you press it.

One press runs exactly the line you see, in a terminal of the session, on the environment and in the folder it works in. What it prints shows under the block. If it asks you something, **Type in terminal** takes you there. The agent can read what came out, so you don't have to paste it.

Only a command on a single line has the button.

## Search

**⌘K**, or **Ctrl+K** on Windows and Linux, opens one search window over your sessions and what was said in them, your projects, files, routines and settings, and what the window can do. What was said on an environment that is off may be missing; the window says so.

## The library

**Library** in the sidebar lists what your agents made and showed you, and the files you and your bots sent, from all your environments. [Files and pictures in replies](/docs/reply-files/#the-library) says how long they stay.

On the desktop, use **Make something new** to start a [Whiteboard or Data page](/docs/panels/#whiteboard-and-data-page) alongside the other editors.

## Routines

**Routines** in the sidebar is for coding work that comes back, such as *“Update the packages, run the tests, and say what broke.”* Choose **New routine**, say what it should do, and pick a folder, an agent and a time: every hour, every day, on weekdays, every week, or a schedule of your own. Every run starts a new session with your words and is told how the last run went. When a run needs an answer it waits for you, and no other run starts meanwhile.

The page lists each routine with its runs. **Run now** starts one at once, and **Pause** stops its schedule. Deleting a routine keeps the sessions of its runs. An agent can make, change or delete one when you ask for it; its session's approval level decides whether you see a card first. A bot's [routines](/docs/routines/) are its own, in MOSS.

## Tabs and windows

Each session you open gets a tab in the bar at the top of the window, after the start page's tab. Closing a tab closes only the tab: the session stays in the sidebar. **Ctrl+Tab** and **Ctrl+Shift+Tab** move between the tabs.

A session can also have a window of its own, with the same conversation, message box and panels, and the session's name as the window's title. There are three ways to open one:

- Drag its tab out of the bar and let go outside the window. The new window opens where you let go.
- Shift-click its tab, or its row in the sidebar.
- Right-click its tab and choose **Open in its own window**, or its row in the sidebar and choose **Open in**, then **A window of its own**.

A session is in one place at a time. While it has a window of its own, it has no tab in the main window, and its row in the sidebar has a small window mark. Clicking the row brings its window to the front.

To bring it back, drag the window's tab onto the main window's tab bar, or choose **Move back to the main window** from that tab's menu. Closing the window doesn't add a tab back; the session stays in the sidebar.

When MOSS Code opens again, these windows open where they were. A window whose screen is no longer connected opens on your main screen. A session you deleted doesn't come back. This works the same on macOS, Windows and Linux. On Linux under Wayland, a tab you drag back onto the main window stays where it is: use the menu instead.

## Pinned answers

Under an answer, the pin keeps it: the session's overview lists its pinned answers, and a click there takes you back to one, however far up it is. A session holds up to 50. The pins are the same on all your environments.

## Suggested messages

After an answer, up to three short messages you might write next stand over the box. Click one to put it into the box; nothing is sent until you send it. The light model that also names your sessions writes them, once for each answer you look at, from your last message and the end of the answer. Without such a model there are none. Turn them off in Settings, **Models**, **Suggested messages**.

## How much a conversation shows

Each session shows as much of the agent's work as you like. Choose **Transcript** in the session's menu, or press **Ctrl+O** to go to the next view:

- **Short**: for each of your messages one line for all the work, then the answer. Click the line to see that work.
- **Standard**: each group of steps is a line you can open.
- **Every step**: all steps are open.

A [chat](#chats) has **Short** and **Every step**. The session keeps your choice.

## What changed

Under the steps that changed files stands a box with those files. **View changes** opens the changes panel at what these steps changed, as each edit was made. Switch it to **Session** for everything the session has changed so far. MOSS keeps the lines of an edit with the session, up to 64 KB an edit and 20 MB a session; past that the oldest go first, and the panel says so. Lines of a file that your read rules keep closed are not kept.

The session's overview lists its pull requests: those of its own branch, and those its agent made elsewhere with `gh pr create`, marked **Linked by** and the agent's name. Press that mark to take one off the list; the pull request itself stays as it is.

The folder's menu under the box has **Add folder**, which gives the session one more folder, and, on MOSS's own agent, **Change folder**: the session goes on in the folder you choose, with its conversation, from its next message on. It works while the session rests, and leaves the old folder as it is. The pull requests of its own branch start over with the new folder.

**Outputs**, in the side panel's **+**, holds the files the session made and showed you.

## The canvas

MOSS Code's start page is a canvas of all your sessions, each one a block with its agent, its title, its model and one line saying what it's doing.

{{picture moss-code-canvas "MOSS Code's start page: every session a block with its title, its model and what it is doing. The running ones are lit, and the bot MOSS is joined by a line to the session it started. On a wide screen one more waits on a background job and one needs an answer." "Sample sessions on MOSS's own coding agent, and the bot that started one of them."}}

- A block that is running is lit; one that is waiting on its own background work shows that it's waiting.
- A helper an agent started (a subagent) hangs from its block by a line.
- When a bot in MOSS starts a coding session, the bot has a block of its own, joined to each session it started. Pressing it offers **Open in MOSS**.
- When one session sends another a message, the line between them lights up.

Click a block to write to that session without leaving the canvas, or open it in its tab. The first tab at the top, **Start page**, brings the canvas back. [The canvas](/docs/canvas/) has more.

## The cards

Each agent runs as its own program, with its own sign-in; MOSS doesn't wrap it in a sandbox of its own. It puts the agent in the permission mode of its own that fits the session's [level](/docs/approvals/#the-levels), and every permission the agent asks for goes through that level: answered at once where the level allows, read by MOSS's safety reviewer where it checks, otherwise shown to you as a card, the same cards MOSS shows for its bots.

MOSS's own agent works as a bot does: from **Ask before risky actions** up its commands run as your own would, below that in [a sandbox](/docs/sandbox/). Another agent that has no sandbox on an environment, or one whose sandbox MOSS hasn't checked there, starts only after you OK it, on a card that says what that means.

## Sessions that talk to each other

Every session can message other sessions and list the ones it may reach. A session you started can message any other session. A session a bot started can message that bot, and any other session. No session can message another bot until that bot has written to it first.

So an agent can hand a question to another agent, and a bot can follow the work it handed out. A conversation between sessions with you out of it stops after a few rounds; your next message starts it over.

## With MOSS installed too

A bot in MOSS can hand a coding job to an agent. The job shows in the bot's conversation as it goes, and with MOSS Code installed it carries a link that opens it as a session, which you can watch, write to, interrupt and stop.

## Adding an agent MOSS doesn't ship

Any agent that speaks ACP can be added with a plugin: a folder with a `moss.json` that names the program to start. This is OpenCode's, as MOSS ships it:

```json
{
  "manifest": 1,
  "name": "OpenCode",
  "description": "OpenCode for your coding sessions, and for work your bots hand on.",
  "engines": { "moss": "^1.0.0" },
  "contributes": {
    "agentBackends": [
      {
        "id": "opencode",
        "name": "OpenCode",
        "protocol": "acp",
        "command": "opencode",
        "args": ["acp"],
        "quirks": "quirks.json",
        "icon": "opencode.svg"
      }
    ]
  }
}
```

- `command` and `args` are what MOSS starts, found on your environment's `PATH`.
- `icon` is the agent's mark, a PNG or SVG file in the plugin's folder, and `color` its colour. Without one, MOSS Code draws the agent's first letter.
- `quirks` names a file of what MOSS knows about how the agent behaves. An agent without one isn't offered. [An agent MOSS doesn't ship](/docs/agent-plugin/) goes through it.

Put the folder in your plugins folder, `~/.moss/plugins/`, named as the plugin's id, or add it from the Plugins page. MOSS asks for your OK on a card before it loads it. [Write your first plugin](/docs/first-plugin/) has more on plugins.
