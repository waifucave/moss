---
title: The moss command
description: The commands of `moss`, MOSS's command line, that you can run today: start a coding session, serve MOSS to other apps over MCP, manage plugins, delete things, and look after the engine.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

`moss` is the engine's own command line. With MOSS Code installed through Homebrew, or either app from a `.deb` or `.rpm`, it is a command in your terminal. Otherwise it is the engine inside the app: on macOS, `/Applications/MOSS.app/Contents/Resources/daemon/moss-core`.

The plugin and delete commands ask the running engine, as you, and never start MOSS themselves: when it isn't running, they say *MOSS isn't running on this computer: start it, then try again*.

## Coding sessions

| Command | What it does |
| :- | :- |
| `moss code [folder] --computer <name> --backend <agent>` | Starts a coding session with that agent in that folder. `--computer` is this computer's name in MOSS (or set `MOSS_COMPUTER`); `--model`, `--effort` and `-p "<prompt>"` set the rest. [MOSS Code and coding agents](/docs/moss-code/#starting-a-session) has an example. |

## MOSS as an MCP server

`moss mcp serve` serves MOSS to other apps over MCP, on stdio, so an app such as Claude Desktop, Claude Code, Cursor, Codex or VS Code can ask one of your bots something, hand a coding task to a coding agent, and read back the result. MOSS must be running on this computer: the server asks it for each request and starts nothing itself.

Its tools are `list_bots`, `list_agents`, `ask_bot`, `start_coding_task`, `task_status`, `task_result`, `send_followup` and `cancel_task`. A task that needs a card answered waits until you answer it in MOSS or on your phone: the other app can't answer one, and `task_status` says the task is waiting for you.

Add it to an app with its own settings. Where `moss` isn't a command in your terminal, put the engine's full path in its place; `moss mcp serve --help` prints these lines with the right command filled in.

| App | Where | What to add |
| :- | :- | :- |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `"mcpServers": { "moss": { "command": "moss", "args": ["mcp", "serve"] } }` |
| Claude Code | its command line | `claude mcp add --transport stdio moss -- moss mcp serve` |
| Cursor | `~/.cursor/mcp.json` | the same `"mcpServers"` entry as Claude Desktop's |
| Codex | `~/.codex/config.toml` | a `[mcp_servers.moss]` table with `command = "moss"` and `args = ["mcp", "serve"]` |
| VS Code | its `mcp.json` | `"servers": { "moss": { "type": "stdio", "command": "moss", "args": ["mcp", "serve"] } }` (older versions read `"mcpServers"`) |

## Plugins

| Command | What it does |
| :- | :- |
| `moss plugin list` | Your plugins, each with its version and state |
| `moss plugin info <id>` | One plugin: where it came from, what it may do, its tools and settings |
| `moss plugin install <folder, id or npm:name>` | Installs one; it waits for your OK on its card in the app |
| `moss plugin wrap <kind> <file, folder or address>` | Wraps an MCP server, a skill, an agent file or a Claude Code plugin ([more](/docs/wrapping/)) |
| `moss plugin enable <id>`, `moss plugin disable <id>` | Turns one on or off |
| `moss plugin restart <id>` | Restarts one |
| `moss plugin remove <id>` | Removes one, after asking y/N; `--delete-data` deletes its data too |
| `moss plugin update [<id>]` | Checks for updates and applies them, to all or the one named |
| `moss plugin pin <id>`, `moss plugin unpin <id>` | Holds one at its version, or lets it update |
| `moss plugin index list`, `moss plugin index add <url>`, `moss plugin index remove <url>` | The plugin indexes you search |
| `moss plugin logs <id>` | A plugin's log, newest last; `-n` sets how many lines |
| `moss plugin dev <folder>` | Adds a development folder, which reloads on every change; `dev list`, `dev renew` and `dev remove` too |
| `moss plugin new <template> <folder>` | Writes a plugin from a template: `tool`, `theme`, `ui`, `model`, `trigger` or `point` |
| `moss plugin validate <folder>` | Checks a plugin folder without running it, and says what its card will say |

`new` and `validate` work without the engine running. [Write your first plugin](/docs/first-plugin/) goes through them.

## Tasks

`moss task` hands a piece of work to a bot or a coding agent from your terminal or a script, and reads back how it went. MOSS must be running.

| Command | What it does |
| :- | :- |
| `moss task start --bot <name or id> "<text>"` | Sends the text to the bot's conversation. `--file <path in the folder tree>`, as often as you like, attaches files. |
| `moss task start --agent <agent> --folder <path> "<prompt>"` | Starts a coding agent in that folder. `--computer`, `--model` and `--effort` set the rest. |
| `moss task status <id>` | Says whether the task is running, waiting for you, done, failed or cancelled, without waiting |
| `moss task result <id>` | The reply of a finished task |
| `moss task wait <id>` | Waits for it to finish, 600 seconds unless `--timeout <seconds>` says otherwise |
| `moss task cancel <id>` | Stops what the task is doing now |

Each one takes `--json`, for one JSON object on standard output. Given `-` as its text, `start` reads it from standard input. `moss task` never answers a card: a task waiting on one waits until you answer it in MOSS or on your phone. It exits with 0 when the task is done (for `start`, when it started; for `status`, while it is still going), 1 when it failed, was refused or was cancelled, and 2 when `wait` ran out of time or `result` found it unfinished.

## Deleting

Each says what goes and what stays, and deletes nothing until you type the word it asks for.

| Command | What it does |
| :- | :- |
| `moss session delete <session>` | Deletes a coding session, or a bot's conversation, on this computer, after you type DELETE |
| `moss bot delete <bot>` | Deletes a bot for good, on this computer, after you type DELETE. Archiving it in the app keeps it instead. |
| `moss account delete` | Deletes your account at WaifuCave, after you type DELETE ([what goes](/docs/privacy/#paired-devices)) |
| `moss erase` | Erases everything MOSS keeps on this computer, after you type ERASE. Quit both apps first. ([Removing MOSS](/docs/uninstall/#2-erase-what-moss-keeps-on-this-computer)) |

## The engine

| Command | What it does |
| :- | :- |
| `moss autostart status` | Whether the engine starts at login |
| `moss autostart disable` | Stops it starting at login; it keeps running until you quit MOSS |
| `moss autostart enable` | Starts it at login again |
| `moss autostart remove` | Stops the engine and removes its login start, as in [Removing MOSS](/docs/uninstall/) |
| `moss engine reset` | For an app that can never connect: takes the engine's own copy out of `~/.moss`, so the next app start installs its own. Quit MOSS first. It touches no conversation, setting, key or plugin. |
| `moss --version` | The engine's version |
