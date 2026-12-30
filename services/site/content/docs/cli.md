---
title: The moss command
description: Sign in, choose a model, manage devices and plugins, and check MOSS from your terminal.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

`moss` is the engine's own command line. To have it as a command in your terminal, turn on **Settings**, **Account**, **Use moss in the terminal**, then open a new terminal window. A `.deb` or a `.rpm` of either app brings the command along, and so does MOSS Code through Homebrew. Without it, use the engine inside the app: on macOS, `/Applications/MOSS.app/Contents/Resources/daemon/moss-core`.

Type `moss` alone to talk with your bots in the terminal. It is the same conversation as in MOSS: choose a bot or just start typing, and answer its questions there. When a bot needs your OK, you see what it asks for and answer in MOSS or on your phone. Ctrl+C stops the answer; press it twice to leave.

Run `moss --help` for the command list. Start MOSS before changing sign-ins, models or devices, managing installed plugins or deleting a session, bot or account.

## Sign in and choose a model

Run `moss login` for ChatGPT and open the link it prints. For an API key, run `moss login deepseek` or `moss credentials set deepseek`. Type the key at the hidden prompt or pipe it in on standard input. Never put a key in the command.

| Command | What it does |
| :- | :- |
| `moss credentials list [provider]` | Shows plugin IDs, sign-in indexes, methods and states. |
| `moss login <provider> [index]` | Signs in through the same plugin as Settings. Pick an index if it offers several methods. |
| `moss logout [provider] [index]` | Removes the saved sign-in, including synced copies. Defaults to ChatGPT. |
| `moss credentials remove <provider> [index]` | Same as signing out of that provider. |
| `moss model` | Lists model IDs and the current default. |
| `moss model <provider/model>` | Sets the default if MOSS offers the model and its provider is ready. |
| `moss status` | Shows engine uptime, host state, activity, providers and setup. |
| `moss doctor` | Checks local files even when MOSS is stopped. Adds live status when available. |

Use a provider name like `deepseek`, a child plugin ID like `moss/model-deepseek`, or `plugin:<id>` for a top-level plugin.

## Read and change settings

Start MOSS, then run `moss settings` to list settings by environment. Copy the ID at the start of the row you want. A row marked *[shown only]* is read-only. For a row marked *[asks]*, some choices need confirmation. For example, the terminal asks before switching another environment to **Fully automatic**.

| Command | What it does |
| :- | :- |
| `moss settings list --on Studio` | Lists just the settings on the environment named Studio. |
| `moss settings get <id>` | Shows the value and any help for that setting. |
| `moss settings choices models` | Lists model values and names. |
| `moss settings set <id> <value>` | Changes a setting on this environment. |
| `moss settings set <id>` | For a secret, prompts for the key without displaying it. |

Add `--on Studio` to read or change a setting there. If a row says to make the change on that environment, open a terminal there.

## Devices

Use `moss device list` to see names. Pair with `moss device pair` on one environment and `moss device pair --join` on the other. On the first, type the four words to confirm. The one that joins asks nothing: it shows the words and waits, and Ctrl+C cancels.

| Command | What it does |
| :- | :- |
| `moss device rename <name> <new-name>` | Renames one device. A remote environment must be online. |
| `moss device revoke <name>` | Asks, then removes a device from all of yours. |
| `moss device leave` | Asks, then takes this environment out of your devices. |
| `moss device add-back <name>` | Adds back a device that only this environment had removed. |
| `moss device main` | Shows which environment is the main one. |
| `moss device main set <name>` | Asks, then makes that environment the main one. |
| `moss device folders` | On Windows, lists folders waiting for review after a command from another environment. |
| `moss device folders clear <folder>` | After you check the folder, asks whether to let commands from other environments write there again. This removes the folder from the list and keeps its files. |
| `moss device key reset <program>` | If an app lost its approval key, starts registration of a replacement. Use `moss`, `code` or `host` for MOSS, MOSS Code or the background helper. Follow the prompt in your own terminal. |
| `moss device relay get` | Shows this environment's relay choice. |
| `moss device relay set n0` | Uses the public relays. |
| `moss device relay set off` | Requires a direct connection. |
| `moss device relay set custom <https-url>` | Uses your relay server. |

## Coding sessions

| Command | What it does |
| :- | :- |
| `moss code [folder] --computer <name> --backend <agent>` | Starts a coding session with that agent in that folder. `--computer` is this environment's name in MOSS (or set `MOSS_COMPUTER`); `--model`, `--effort` and `-p "<prompt>"` set the rest. [MOSS Code and coding agents](/docs/moss-code/#starting-a-session) has an example. |

## MOSS as an MCP server

`moss mcp serve` serves MOSS to other apps over MCP, on stdio, so an app such as Claude Desktop, Claude Code, Cursor, Codex or VS Code can ask one of your bots something, hand a coding task to a coding agent, and read back the result. MOSS must be running on this environment: the server asks it for each request and starts nothing itself.

Its tools are `list_bots`, `list_agents`, `ask_bot`, `start_coding_task`, `task_status`, `task_result`, `send_followup` and `cancel_task`. A task that needs a card answered waits until you answer it in MOSS or on your phone: the other app can't answer one, and `task_status` says the task is waiting for you.

Add it to an app with its own settings. Where `moss` isn't a command in your terminal, put the engine's full path in its place; `moss mcp serve --help` prints these lines with the right command filled in.

| App | Where | What to add |
| :- | :- | :- |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `"mcpServers": { "moss": { "command": "moss", "args": ["mcp", "serve"] } }` |
| Claude Code | its command line | `claude mcp add --transport stdio moss -- moss mcp serve` |
| Cursor | `~/.cursor/mcp.json` | the same `"mcpServers"` entry as Claude Desktop's |
| Codex | `~/.codex/config.toml` | a `[mcp_servers.moss]` table with `command = "moss"` and `args = ["mcp", "serve"]` |
| VS Code | its `mcp.json` | `"servers": { "moss": { "type": "stdio", "command": "moss", "args": ["mcp", "serve"] } }` (older versions read `"mcpServers"`) |

## Tasks

`moss task` hands a piece of work to a bot or a coding agent from your terminal or a script, and reads back how it went. MOSS must be running on this environment. It is the same work `moss mcp serve` gives other apps.

| Command | What it does |
| :- | :- |
| `moss task start --bot <name or id> "<text>"` | Sends the text to the bot's conversation. `--file <path in the folder tree>`, as often as you like, attaches files. |
| `moss task start --agent <agent> --folder <path> "<prompt>"` | Starts a coding session in that folder. You can set `--environment`, `--model`, `--effort` and `--level`. |
| `moss task edit <id> "<new instructions>"` | Sends a follow-up to the same conversation. Use the new task ID to read its reply. The previous ID still refers to the original task. |
| `moss task edit <id> --level <level>` | Changes a coding session's level and tells you when it applies. You can include new instructions in the same command. |
| `moss task status <id>` | Says whether the task is running, waiting for you, done, failed or cancelled, without waiting |
| `moss task result <id>` | The reply of a finished task |
| `moss task wait <id>` | Waits for it to finish, 600 seconds unless `--timeout <seconds>` says otherwise |
| `moss task cancel <id>` | Stops what the task is doing now |

Use `--agent moss-code` (or `--agent moss`) for MOSS Code's built-in agent. An unknown name lists the agents you can start. `moss send new "describe this folder"` starts the same agent in the current folder and prints the task ID. It uses this environment unless you set `MOSS_COMPUTER`.

`moss task wait` follows changes on one connection. If the wait times out, the task keeps running.

An agent task runs on this environment when it is your only one. With several, name one with `--environment <name>` (also `--computer <name>`) or give the folder as `home/<Name>/…`. Without either, the command lists their names.

Use `moss settings get computer.level` for bots and `moss settings get coding.startLevel` for new coding sessions. For example, `moss settings set coding.startLevel read-only` changes the starting level without changing existing sessions or bots.

Choose `read-only`, `ask`, `ask-risky`, `accept-edits` or `automatic` with `--level`. Fully automatic needs your confirmation in the session's level control in MOSS. If you request it with `start`, the task starts at its existing level. With `edit`, the command leaves the level alone and sends nothing. A bot uses its main environment and that environment's level.

Each command takes `--json` and then prints one JSON object. Both `start` and `edit` read from standard input when you give `-` as the text. A task waiting for a card waits until you answer it in MOSS or on your phone.

It exits with 0 when the task is done, and 1 when it failed, was refused or was cancelled. It exits with 2 when `wait` ran out of time or `result` found the task unfinished. `start` exits 0 once the task has started. `status` exits 0 while the task is still going, and `cancel` exits 0 whether or not it was.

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

## Deleting

Each says what goes and what stays, and deletes nothing until you type the word it asks for.

| Command | What it does |
| :- | :- |
| `moss session delete <session>` | Deletes a coding session, or a bot's conversation, on this environment, after you type DELETE |
| `moss bot delete <bot>` | Deletes a bot for good, on this environment, after you type DELETE. Archiving it in the app keeps it instead. |
| `moss account delete` | Deletes your account at WaifuCave, after you type DELETE ([what goes](/docs/privacy/#paired-devices)) |
| `moss erase` | Erases everything MOSS keeps on this environment, after you type ERASE. Quit both apps and run `moss autostart stop` first. ([Removing MOSS](/docs/uninstall/#2-erase-what-moss-keeps-on-this-environment)) |

## The engine

| Command | What it does |
| :- | :- |
| `moss autostart status` | Whether the engine starts at login |
| `moss autostart disable` | Stops it starting at login. What runs now keeps running while MOSS's background helper does; `moss autostart stop` stops it |
| `moss autostart enable` | Starts it at login again |
| `moss autostart remove` | Stops the engine and removes its login start, as in [Removing MOSS](/docs/uninstall/) |
| `moss engine reset` | For an app that can never connect: takes the engine's own copy out of `~/.moss`, so the next app start installs its own. Quit both apps and run `moss autostart stop` first. It touches no conversation, setting, key or plugin. |
| `moss --version` | The engine's version |
