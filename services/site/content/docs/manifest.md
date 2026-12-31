---
title: The manifest
description: The fields of moss.json, the file at the top of every plugin's folder, and what a plugin can contribute.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Every plugin is a folder with a `moss.json` at its top. It is JSON; comments and trailing commas are accepted. `moss plugin validate <folder>` checks it, and says what the plugin's OK card will say ([Write your first plugin](/docs/first-plugin/)).

A path in the manifest is relative to the plugin's folder and must stay inside it, links included. Text that people read, such as `name`, is a string, or an object with an `en` string and others by language.

## The top level

| Field | What it is |
| :- | :- |
| `manifest` | Required. Always `1`. |
| `id` | Required at the top of a plugin, and the same as its folder's name. A plugin inside another one leaves it out. |
| `name` | Required. The plugin's name. |
| `version` | Its version, as semver. `0.0.0` when left out, and needed to publish it to an index. Plugins inside it take it too. |
| `description`, `icon` | One line about it, and its picture: SVG, PNG or WebP, at most 256 KiB. |
| `author`, `license`, `homepage` | Who made it (`name`, and an optional `url`), its licence, and its web page. |
| `namespace` | The start of its tools' names. Lowercase letters and digits, with single hyphens between them, up to 40. Its `id` when left out; `moss` is MOSS's own. |
| `engines` | `{ "moss": "^1.0.0" }`: the plugin-API versions it works with. Required when the plugin has code. |
| `platforms` | Where its code runs: `darwin-arm64`, `windows-x64`, `linux-x64` and `linux-arm64`. All of them when left out. |
| `adult` | `true` keeps the whole plugin off until you confirm you are 18 or older. |
| `enabledByDefault` | For a plugin inside another one: `false` leaves it off until you turn it on. |
| `scope` | Which sessions get its MCP servers, skills, agents and hooks: `bots`, `agents` (coding agents) or `both`, the default. |
| `place` | On which device its local tools run when a bot or session works on another one: `attached`, the default, there; `home`, on the bot's or session's own device, for a plugin that keeps an identity, a memory or an account. |
| `onlyBackends` | Only these coding agents get it, such as `["claude-code"]`. |
| `host` | The plugin's code that runs in the background (below). |
| `client` | The plugin's parts of the window: `entry`, one JavaScript module of React components, or TypeScript that MOSS builds; `css`, its stylesheets; `isolated`, for a part that needs threaded WebAssembly. |
| `helper` | macOS only: a native app MOSS starts and watches over, which holds the system permissions the plugin's programs need (below). |
| `botCode` | Folders of a runtime that runs code the bot writes, such as a JavaScript REPL (below). |
| `capabilities` | What it may do through the plugin API, such as `conversation.read`, `notify` or `network:<host>`. Its OK card names them. |
| `settings` | Its settings (below). |
| `guide` | What you do before it works, at most 16 steps: each a `text` and, where there is one, the `url` of the page it is done on. Its page shows them as a numbered list. |
| `auth` | Sign-ins for its own service. |
| `addons` | It runs add-ons of its own, in a format it chooses: `description` says what they are. |
| `downloads` | Big files its pages need (a web build, a WebAssembly engine), by name, at most 8 for each system: each an https `url`, the archive's `sha256` and exact `size` (at most 256 MiB), `unpack` (`zip`, `tar.gz` or `none`), an optional `root` folder inside it, a `title` and the `platform` or platforms it is for (all when left out). MOSS fetches one only when the plugin first asks (`downloads.fetch`), checks its size and hash before unpacking anything, and serves its files to the plugin's own pages; the host half can read one of them, such as its `index.html` (`downloads.read`). The OK card names each one, and a change to one asks again. Top level only. |
| `contributes` | What it adds to MOSS (below). |
| `generated` | Written by MOSS when it [wraps](/docs/wrapping/) something into a plugin: what it came from, who made it and when. A hint only: the OK card shows MOSS's own record. |
| `$schema` | An editor's hint, the address of the manifest's JSON Schema. MOSS ignores it. |

Two more fields, `availability` and `built`, belong to MOSS's own plugins only. Any other plugin that carries them is refused.

## host

| Field | What it is |
| :- | :- |
| `entry` | The file that starts it. |
| `runtime` | `bun`, the default and the only one: it runs as a worker in MOSS's plugin host, `node:` modules and npm packages included. `node` is refused. |
| `process` | `"own"` runs it in a process of its own, for one that keeps a secret from other plugins. |
| `programs` | `true`, with `process: "own"`: it may start programs, inside its own sandbox. The OK card says so. |
| `outside` | With `process: "own"`: programs (`programs`) it runs outside its sandbox, with your own access, folders of yours it reads (`read`) or also changes (`write`), and programs it keeps running, as servers its panel shows (`servers`) or to talk to through their input and output (`spawns`), at most 4 servers and 4 spawns. The OK card names each one, and a change to any list asks again. |
| `start` | Where it starts at once: `each` environment, the `main` one or the `chosen` ones. Otherwise only when it is needed. |
| `declares` | Points it offers other plugins. |

## helper

A helper is a macOS app in the plugin's folder. MOSS starts it through Launch Services, so macOS treats it as an app of its own and grants permissions such as Accessibility and Screen Recording to it, never to the plugin's other processes.

| Field | What it is |
| :- | :- |
| `bin` | The `.app`, under `darwin-arm64`. A key for Linux or Windows is refused: there a plugin's own processes start their programs themselves. |
| `permissions` | What it asks macOS for: `accessibility`, `screen-recording`, `input-monitoring`, `microphone`, `camera`, `calendars`, `reminders`, `contacts`, `automation`, `full-disk-access`. |
| `ipc` | `socket`, the default. `stdio` is refused, since an app Launch Services starts has no pipe to MOSS. |
| `clients` | Other plugins, by id, that may use this helper too, so a permission is granted once. |
| `identifier` | The app's bundle identifier, under `darwin-arm64`, such as `com.example.tool.helper`. When MOSS ships the plugin inside its app, it signs the helper as one app under this identifier and checks that the app's `Info.plist` names it too. |
| `of` | In place of the rest, in a plugin that uses another plugin's helper: that plugin's id. It gets the helper only while that plugin lists it in `clients`. |

A helper belongs to a top-level plugin, or to a plugin inside MOSS's own. MOSS starts it with `--socket <path> --data <folder>`. It listens on the socket, keeps what it writes in the folder, writes its process id to `helper.pid` beside the socket as soon as it is listening, and exits when sent SIGTERM. MOSS waits for that file 60 seconds at the helper's first start and 10 seconds at later ones; a helper that hasn't written it by then counts as not started, and the plugin's log says so. It shouldn't use the App Sandbox, which would keep it out of those folders.

It runs while a process that may use it runs: a `stdio` server of the plugin, or of a plugin it lists, or a host half that runs in a process of its own (`host.process: "own"`). A host half starts it when the half starts. A `stdio` server starts it at the server's first tool call: MOSS lists the server's tools without it, so neither the helper nor the permission prompts macOS shows for it appear until a bot first uses the plugin, and a server that reaches its helper while it starts finds nothing listening. A `stdio` server names the socket and folder as `${helperSocket}` and `${helperData}` in its `args` and `env`, where `${helperName}` is the name System Settings lists the helper's app under; a host half gets them as `MOSS_HELPER_SOCKET` and `MOSS_HELPER_DATA`. A host half that shares a process with other plugins never gets it. When the last of those processes ends, MOSS stops the helper. One that exits on its own is started again, and after 4 exits in a minute MOSS gives up on it until every process using it has stopped and one starts again, the plugin is turned off and on, or MOSS restarts.

The OK card names the app, each permission it asks for and the plugins it lets use it. A change to `helper`, or to any file in the app, asks for the OK again. macOS ties a permission to the app's signature, so a helper signed ad hoc, or with a development certificate, loses its permissions each time it is rebuilt.

## botCode

A plugin that runs code the bot writes, such as a REPL that runs the bot's JavaScript, names the folders of that runtime in `botCode`, such as `["runtime"]`. Each is a folder inside the plugin's own, never the plugin's folder itself or a plugin inside it. When MOSS ships one of its own plugins, it checks every script it copies for what it loads; in these folders alone it lets through what such a runtime must do: load a module whose name is computed, call `createRequire()` and start a Worker from a file. Every other check still holds there. A folder must be committed files, or the output of a download pinned by its SHA-256.

The OK card says "Runs code the bot writes", and an update that adds `botCode` asks for the OK again.

## settings

Each setting is a key, with:

| Field | What it is |
| :- | :- |
| `type` | `string`, `number`, `boolean`, `enum`, `color` or `secret`. A secret goes to MOSS's secret store only. |
| `title`, `description` | What Settings shows. |
| `default`, `options`, `min`, `max` | Its first value, an `enum`'s choices, and a number's bounds. |
| `choices` | For a `string` whose choices aren't fixed: the function of your host file's `ui` table that names them, asked each time someone opens the list. Without all there is on it, it adds an entry `{ "more": true }`: people can then type a value that isn't listed. |
| `scope` | `account`, the default, the same on all your environments; `device`, for this environment only; `bot`, one value per bot; or `bot-device`, one value per bot on each environment. |
| `required` | The plugin waits until it has a value. |
| `hidden` | The plugin's own state, never listed in Settings. Not for a secret. |
| `about` | For a bot's setting: `look` shows it on the bot's look page. `portrait` makes a hidden one the bot's picture, which lists show in a circle in place of its face. |
| `dependsOn` | Another of the bot's settings, by key: this one is shown, and counts, only while that one differs from its default. |
| `page` | Only for the plugins that come with MOSS: the page of Settings it stands on (`appearance`, `models` or `notifications`). Yours are on your plugin's own page. |
| `userOnly` | `true` on a `boolean` of one environment: only you can switch it on, in MOSS or in the plugin's own page. No bot, no tool and no other device can. |

`about`, `dependsOn`, `userOnly`, `bot-device`, `place`, an MCP server's `process` and `outside`, and `write` under `outside` need `"engines": { "moss": "^1.1.0" }`; an older MOSS refuses a plugin that uses them.

## contributes

| Field | What it adds |
| :- | :- |
| `models` | Model providers and their models ([A model provider as a plugin](/docs/model-plugin/)). |
| `mcpServers` | MCP servers, by name: their tools join the sessions in its `scope`. One may have its own `place`; a local one also `process` (`"session"`: a process for each session) and `outside` (`write`: folders of yours it changes). |
| `skills` | Folders holding a `SKILL.md`; patterns such as `skills/*` are allowed. |
| `agents` | Agents a session can hand work to: a file, or an entry with its `backend`, `model`, `effort`, `instructions` and the `computer` and `root` folder it works in. |
| `agentBackends` | Coding agents for MOSS Code ([An agent MOSS doesn't ship](/docs/agent-plugin/)). |
| `hooks` | Code that runs on `tool.before`, `tool.after`, `message.in`, `message.out`, `turn.start`, `turn.end`, `compact.before` or `compact.after`. |
| `commands` | Commands people run, each with a `name`, a `description`, a `handler` and, if you like, a `key` to press. |
| `triggers` | New ways for a [routine](/docs/routines/) to start: a `type`, a `title`, the `fields` it asks for and a `handler`. |
| `turns` | Turns of its own another plugin may take. |
| `computerProviders` | A provider of cloud environments, with its sign-ins and a `handler`. Cloud environments are not in this release yet. |
| `computer` | One cloud environment: its `provider`, `name`, `size`, `region` and, if you like, `image`. Not in this release yet. |
| `relays`, `notifiers`, `companions` | Services, each with an `id` and a `handler`. |
| `figures` | Bots' characters on the person's phones. Each entry has an `id`, a `page` (one module that draws the character and holds all it needs) and a `handler` that says which character a bot has; `plugin` names the part of the plugin whose handler it is. Only a plugin that comes with MOSS can draw there. |
| `themes` | Themes, each an `id` and a theme `file` ([Themes and window parts](/docs/window-parts/)). |
| `locales` | Translations, each a language (`lang`) and a `file`. |
| `ui` | Parts of the window ([Themes and window parts](/docs/window-parts/)). |

`"session.contacts"` adds others a session can write to: rows in its list of agents and sessions, and the messages sent to them. [Where a plugin runs, and for whom](https://github.com/waifucave/moss/blob/main/packages/plugin-sdk/docs/where-it-runs.md) has these with examples.

Every entry but a skill or a turn may also carry `declares`, the points it offers other plugins. And a key with a dot in it, such as `"webhook.ingress"`, fills a point another plugin offers.

Each entry's own fields are in the manifest's JSON Schema, [`moss.schema.json`](https://github.com/waifucave/moss/blob/main/packages/plugin-sdk/generated/moss.schema.json).
