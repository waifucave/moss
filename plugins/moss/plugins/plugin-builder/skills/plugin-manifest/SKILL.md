---
name: plugin-manifest
description: MOSS's plugin manifest, moss.json, field by field - every top-level field, every contributes key with its entry fields, settings, sign-ins, child plugins and your own points. Read it while writing or fixing a moss.json.
---

# `moss.json`, field by field

The manifest is JSON (comments and trailing commas are allowed). Every object is strict: a field not listed here is
an error, so check spelling against this page and the check tool's findings. Paths are relative to the plugin folder,
written with `/`, and must stay inside it. `Text` (a name, a description, a title) is a string, or translations
`{ "en": "…", "ja": "…" }` with `en` required.

## Top level

| field | needed | what it is |
| :- | :- | :- |
| `$schema` | no | An editor's hint; ignored. |
| `manifest` | yes | Always `1`. |
| `id` | yes (top level) | Lowercase letters, digits and single hyphens, starting with a letter; equal to the folder's name. A child leaves it out. |
| `name` | yes | `Text`: what people see. |
| `version` | no | Semver, default `0.0.0`. A child inherits it. |
| `description` | no | `Text`: one or two sentences; the OK card shows it. |
| `icon` | no | Path to an svg, png or webp, at most 256 KiB. |
| `author` | no | `{ "name": "…", "url": "https://…" }`. |
| `license`, `homepage` | no | A license id; a link opened in the user's browser (not a network host). |
| `namespace` | no | The prefix of its tools' names; default the id; `moss` is reserved. Top level only. |
| `engines` | when there is code | `{ "moss": "^1.0.0" }`: the plugin-API range it was written for. |
| `platforms` | no | Where its code runs: some of `darwin-arm64`, `windows-x64`, `linux-x64`, `linux-arm64`; default all. |
| `adult` | no | `true` keeps the whole tree off until the user confirms they are 18+. |
| `enabledByDefault` | no | Children only (default `true`): `false` ships it off until the user turns it on. |
| `scope` | no | Who gets its tools, skills, agents and hooks: `bots` (bots and the agents they start), `agents` (every agent, no bot), `both` (default), or `own-bot` (in a plugin with a bot: inside the bot, only that bot, its side threads and the agents it starts). The default for its parts; each tool server, skill, agent definition, hook and command may say its own. |
| `place` | no | From where its tools on a device are used: `attached` (default), the device the session is attached to; or `home`, the session's or bot's own device, for a plugin that keeps an identity, a memory or an account. A server may say its own. The person can change it. |
| `onlyBackends` | no | Only these agent backends receive it, e.g. `["claude-code"]`. Rarely needed. |
| `host` | for host code | `{ "entry": "host/index.ts", "runtime": "bun" }`; see below. |
| `client` | for components | `{ "entry": "client/index.ts", "css": ["client/style.css"], "isolated": true }`: `isolated` (default false) makes its pages cross-origin isolated, for `SharedArrayBuffer`; see plugin-ui. |
| `helper` | no | A macOS app that the plugin supplies or shares with another plugin. See below. |
| `botCode` | no | Folders of the plugin's own, e.g. `["runtime"]`, holding a runtime that runs code the bot writes (a REPL). In them alone, the script check of a plugin built for shipping lets through `import()` of a computed name, `createRequire()` and a Worker started from a path; every other check holds. Each must be committed files or a pinned fetch's output. The OK card says "Runs code the bot writes". |
| `capabilities` | no | Strings from plugin-catalog ("Capabilities"); each is a line on the OK card. |
| `settings` | no | The plugin's settings, by key; see below. |
| `guide` | no | What the person does before it works, at most 16 steps: each a `text` and, where there is one, the `url` of the page it is done on. Its page shows them as a numbered list. |
| `auth` | no | Sign-ins for the plugin's own service; see below. |
| `addons` | no | `{ "description": "…" }`: the plugin runs add-ons of its own, in a format it chooses (a video editor's effects). The OK card says so. |
| `downloads` | no | Archives MOSS fetches for it when it first asks, pinned by URL, SHA-256 and size, served to its own pages; see below. Top level only. |
| `contributes` | almost always | What it adds; see below. |
| `availability`, `built`, `generated` | never | MOSS writes these for its own plugins; a plugin of yours carrying one is refused. |

### `helper`

A top-level plugin can include a macOS app bundle in its own folder. For example, set `helper` to
`{"bin":{"darwin-arm64":"helper/Notes.app"}}`. Only macOS uses this field. The default `ipc` is `socket`.
The helper's socket is available to the plugin's stdio servers and to a host running with `process: "own"`.

To share a helper, list the other plugins' IDs in the owner's `clients` array. The client sets only `of` in
its `helper` object, for example `{"of":"notes"}`. The owner declares the app and its permissions.

### `host`

- `entry`: the module (TypeScript is fine). `runtime`: `bun`, the only one (a worker in the shared plugin host, the
  default); the check refuses `node`: use `process: "own"` for a process of its own.
- `process: "own"`: a process of its own under Bun too. Needed for `secrets.get` (plugin-host).
- `programs: true` (with `process: "own"`, in a top-level plugin, or a child of MOSS's own plugins): the host half may run programs on the environment,
  such as ffmpeg, within its own folders and the files the user picks (plugin-host, "Programs"). The OK card says so.
- `outside: { programs, read }` (with `process: "own"`, in a top-level plugin only): programs of the user's its host half
  runs outside the sandbox with the user's own access (`api.outside.run`), and folders of the user's it reads (plugin-host,
  "Outside the sandbox"). The OK card names each with a warning; a change to either list asks again. Naming a program
  means none of its tools skips the card (`readOnly`, `contained`, `webSearch`, `webFetch` don't hold).
- `start`: `each`, `main` or `chosen`: start at once on those environments; without it the host half starts when
  something needs it (a tool call, a component's `host.call`). `chosen` is the environment the plugin is added on, and
  `main` moves with the main environment. The OK card says it runs in the background, and where.
- `declares`: points the host half serves (a data point other plugins fill, read with `points.*`), as below.

### `downloads`

Big files a plugin's pages need but that don't belong in its folder (a web build, a wasm engine of 100 MB), by name:

```json
"downloads": {
  "editor": {
    "url": "https://github.com/acme/editor/releases/download/v1.4.0/editor-web.zip",
    "sha256": "<64 lowercase hex digits: the archive's SHA-256>",
    "size": 14336000,
    "unpack": "zip",
    "root": "dist",
    "title": "the editor"
  }
}
```

- The name: a lowercase letter, then up to 31 lowercase letters, digits and `-`. At most 8 downloads. A child plugin
  can't carry them (the check refuses `downloads_child`): put them on the top-level plugin. The one exception is a child
  of MOSS's own plugins, which may carry its own.
- `url`: https only, with no user name, password or `#fragment`. Redirects are followed (a GitHub release redirects to
  another host).
- `sha256`: the archive's SHA-256, lowercase hex. `size`: its exact size in bytes, at most 256 MiB. A download whose
  bytes or hash differ is refused and nothing is unpacked.
- `unpack`: `zip`, `tar.gz`, or `none` (one file, kept under its URL's last path segment, which must be a plain file
  name). An archive may hold at most 20,000 entries and unpack to at most 1 GiB; links, devices, absolute paths and `..`
  are refused.
- `root` (not with `none`): a folder inside the archive whose contents are served; the rest is left out.
- `title`: `Text` for the OK card; the name when absent.
- `platform` (optional): `"darwin-arm64"`, `"windows-x64"`, `"linux-x64"` or `"linux-arm64"`, or a list of them, for a
  build that differs by environment (a program per platform). Absent: every platform. At most 8 downloads on any one
  platform (one with no `platform` counts for each). On another platform the calls answer that it is not for this
  environment, and the OK card there doesn't name it; `api.downloads.list()` gives the names for this environment.
- Files keep the modes their archive records (a zip made on Unix, a tar.gz), so a program keeps its execute bit;
  setuid, setgid and sticky are dropped.

Nothing is fetched at install. The plugin calls `api.downloads.fetch("editor")` (plugin-catalog lists the calls) when
it first needs it, and its pages load the files from the `base` it resolves with, `/_x/<plugin id>/editor/`, on their
own origin: scripts, styles, JSON, images, fonts, audio, video and wasm, never HTML. `api.downloads.status("editor")`
says `absent`, `fetching` (with `got` of `size` bytes), `ready` (with `base`) or `failed` (with `error`); poll it for
a progress bar. A page's `fetch` waits as long as the download takes, past a single call's time limit: it resolves when
the download is ready and rejects only when it failed.

Your pages can't load the archive's `index.html` (`/_x/` never serves HTML). When a web build names its hashed scripts
only there, the host half reads it: `api.downloads.read("editor", "index.html", { encoding: "utf8" })` answers the text
(without `encoding`, the bytes) of one file of a ready download, any kind, at most 4 MiB, inside its folder only; then
tell the page which scripts to load. It is a host half's call only, and is refused with why until the download is
ready. A page loads a module of the download with `api.downloads.import` (in its own realm, or with `{ frame }` in a child
frame of its own; plugin-ui, "Code and assets from a download").

The OK card names each download: "It downloads "the editor" (about 14 MB) from github.com when it first needs it,
checked against the hash in its manifest." Adding a download or changing any field of one asks for the OK again. A
plugin MOSS ships has no OK card, so it asks the person itself before fetching: call `downloads.fetch` from the
person's press, e.g. a "Get the editor (14 MB from github.com)" button.

### `settings`

`"settings": { "<key>": { "type": "…", "title": "…" } }`. A key is a letter, then letters, digits, `_`, `.`, `-`.

- `type`: `string`, `number`, `boolean`, `enum` (with `options`: strings or `{ "value", "title" }`), `color`, or
  `secret` (kept in the keychain, never in a file; read only from a process of its own).
- `title` (required), `description`, `default`, `min`, `max`.
- `choices`, for a `string` whose choices aren't fixed: a handler in the host half's `ui` table, asked each time somebody chooses. It
  answers `[{ value, title, detail?, help?, off?, needsKey?, now? }]`: `off` says why one can't be chosen now, `needsKey` names the
  plugin whose key it waits for, and `now` marks what holds while nothing is chosen. MOSS shows the choices in your order. One that is a model may
  add `family: { id, name }`, `maker`, `model` (its own id, the same at every provider) and `providerName`.
- `scope`: `account` (default, synced), `device` (this environment only), `bot` (one value per bot, synced), `bot-device` (one value per bot on each environment, never synced).
- `about: "look"` (scope `bot`): a value about how the bot looks; MOSS shows it on the bot's look page, beside its face. `about: "portrait"` (a `hidden` string of scope `bot`): the bot's picture, shown in a circle wherever the bot is small. It `dependsOn` the setting it is a picture of, and holds that setting's value, a line break, and a square WebP or PNG as a `data:` URL of at most 16,384 characters.
- `dependsOn: "<key>"` (a bot's value): shown, and counted, only while that other setting of the bot differs from its default.
- `userOnly: true` (a `boolean` of scope `device` or `bot-device`, off by default): only the person can switch it on, in MOSS on that environment, or in the plugin's own page right after their press there. With `dependsOn`, their first pick of that setting there switches it on, and that setting back at its default switches it off.
- `page`: only for the plugins that come with MOSS, the page of Settings a setting stands on (`appearance`, `models` or `notifications`). Leave it out: yours are on your plugin's own page.
- `about`, `dependsOn`, `userOnly`, `bot-device`, `when.anySetting`, `place`, a server's `process` and `outside`, `host.outside.write`, `session.contacts` and the capability `sessions.names` came with version 1.1.0 of the plugin API: a plugin that uses one says `"engines": { "moss": "^1.1.0" }`. An older MOSS refuses it.
- `hidden: true`: the plugin's own state (a place it remembers, a last choice): the plugin reads and writes it with
  `api.settings.get/set` as any setting, and Settings never lists it. Not for a `secret`.
- `required: true`: the plugin waits until the user sets it. Avoid it unless the plugin can't work at all without it.

MOSS draws the settings form itself. Code reads a value with `api.settings.get("<key>")` and hears changes with
`api.settings.watch`, in the host half and in a component alike; a `bot` field names its bot,
`api.settings.get("<key>", { bot })` and `api.settings.set("<key>", value, { bot })`, from either half. A changed `default`
asks the OK again (plugin-cards).

### `auth`

A list, one entry per sign-in; `secret` names where the key or token is kept:

- `{ "method": "api-key", "secret": "apiKey", "help": "Where to get a key" }`
- `{ "method": "oauth-pkce", "authorizeUrl": "https://…", "tokenUrl": "https://…", "clientId": "…", "scopes": [], "secret": "token" }`
- `{ "method": "custom", "handler": "signIn" }`: an export of the host half runs the sign-in.

Each may add `"placement": { "header": "authorization", "scheme": "Bearer" }` (or `{ "header": "x-api-key" }`,
`api-key`, `x-goog-api-key`): where `api.net.fetch` puts the key. Your code never handles the key: the fetch adds it.
`method: "core"` is MOSS's own plugins' only.

### Interpolation

In a `stdio` server's `command`, `args` and `env`, an `http` server's `url` and `headers`, and a hook's `command` and
`args`, a value may hold `${plugin}` (the plugin's folder), `${data}` (its data folder), `${setting:k}`,
`${secret:k}` (only in `env` and `headers`) and `${secretFile:k}` (a 0600 file holding it; in a stdio server's `env`
and `args`). A `network:` capability's host and a model's `endpoint.baseUrl` may name a setting, never a secret.
Nothing else in a manifest is an expression.

## `contributes`

Each key below is one of the core's points. A key with a dot (`alpha.scenes`) is another plugin's data point; a UI
spot is never a key here, it goes in `ui`. plugin-catalog lists every point and spot.

- **`bot`** (one): `name`, `instructions` (a Markdown file), and optionally `model: { default: "<qualified id>",
  effort }`, `theme` (one of this
  plugin's theme ids), `layout` (a layout file for its tab), `greeting`
  (Markdown), `memory` (a folder of starter memories). `avatar` is retired: it is ignored with a warning, since MOSS has no
  avatar of its own; a bot's figure is an entry in the avatar plugin's point `moss.character.packs`.
- **`models`** (list): `provider` (an entry id), `name`, `terms`, `catalog` (a path to rows, or the rows), `auth`
  (sign-ins, may be `[]`), and either `endpoint: { protocol: "openai-chat" | "openai-responses" |
  "anthropic-messages", baseUrl }` (no code) or `adapter` (a host export).
- **`mcpServers`** (by name: letters, digits, `_`, `-`): `type` `host` (the host half's `mcp.<name>` export) or
  `stdio` (`command`, `args`, `env`) or `http` (a remote server: `url`, `headers`; `oauth` names an app for the sign-in and is for MOSS's own plugins only). `tools`: per tool `preload` or `on-demand`, `"*"` the
  default (on-demand when unsaid). `preloadWith` (MOSS's own plugins only): one of the plugin's `bot` settings; a bot for which it differs from its default has these tools from the start. `readOnly` / `contained` / `webSearch` / `webFetch`: tools the approvals judge as
  their list says (plugin-cards); `browserTools`: tools that take a browser's verbs (`input.verb`) and drive the
  calling bot's own tab through `api.browser` (the plugin holds `browser`), judged by the verb (plugin-cards); `needs`: `{ "<tool>": "<capability>" }`, a tool offered only while the plugin holds
  that capability. `picture: true` (a `host` server only): its tools publish a live picture of their work for the
  session of the tool call they serve (`api.pictures.publish`, not served yet), and its card says "It shows a live
  picture of what it is doing." `instructions`
  (a Markdown file, about 4 KB at most), `perComputer`, `scope` (its own, over the plugin's: `own-bot` keeps the
  server's tools inside the plugin's bot), `place` (its own, over the plugin's), `when: { os }`. A `stdio` server also has
  `process: "session"` (a process for each session, its id in `MOSS_SESSION`) and `outside: { "write": ["~/.letters"] }` (folders of
  the user's it reads and writes, as `host.outside.write`: plugin-host). Every call says which session it is for in
  `_meta["moss/session"]`, the same id after a restart. A session sees a tool as `mcp__<server>__<tool>`.
- **`skills`** (list): a path or glob (`skills/*/SKILL.md`), or `{ "path": "<glob>", "scope": "own-bot" }` for skills
  inside the plugin's bot. Each file starts with `---` frontmatter holding `name` and `description`; the description is
  what a bot searches, so say when to use it.
- **`agents`** (list): a Markdown file path, or `{ id, name, backend, model, effort, instructions, computer, root,
  plugins: { only, except }, scope }` (`scope: "own-bot"`: a definition only the plugin's bot may start).
- **`hooks`** (list): `{ id, on: [<events>], tools: ["Bash", "mcp__*"], handler | command + args, timeoutMs,
  scope: "bots" | "agents" | "both" | "own-bot", observe: true }`. Events and what each may return: plugin-catalog.
  `own-bot` limits it to the sessions of this tree's own bots (and the OK card says so). `observe` only hears: its
  answer is ignored and it holds nothing up (a `message.out` observer hears each stored reply; replies keep streaming).
- **`commands`** (list): `{ name, description, args (JSON Schema), handler, runsOn, scope }`: the user runs them from
  the composer. `scope: "own-bot"` keeps a command inside the plugin's bot: the user may always run it, and of the bots
  only that one. `key` is a default shortcut (building-plugins, "Limits today"). `hold: true` (with `key`, no
  `args`, and not an arrow, Home, End, Backspace, Delete, Enter or Tab) asks for the key's release too: the handler runs
  with `{ key: "down" }` when the chord goes down (its repeats are no new press), once with `{ key: "up" }` when its key or
  one of its modifiers comes up, and with `{ key: "cancel" }` when the hold ended with no release (drop what it started);
  pass them on to your parts with `ui.send`. It runs only from its key (the palette and the CLI are refused). With
  `user.send`, that release lets your parts in the window send once, as after a held click.
- **`triggers`** (list): `{ type, title, fields (JSON Schema), handler }`: a new kind of routine trigger.
- **Voices are MOSS Voice's own points, not core ones.** A voice provider fills `"moss.voice.providers": [{ id,
  name, speak?, listen?, live?, ready?, about? }]`: its `speak` handler answers `{ text, voice, model?, format }` with the
  audio as bytes (`points.stream`), its `listen` answers `{ audio, format, language? }` (one recording, 16 kHz PCM) with
  `{ text }` or a plain `{ note }`, its `live` does the same while the user still speaks, and its `ready` answers
  `{ ready, why?, needs?, languages? }`: whether the user set it up (a key saved); `needs: "key"` when all it waits for is
  the key, so that Settings takes it on the spot. plugin-examples has a whole listener
  (`ex-listener`). In MOSS Code a listener is used once the user picks it in Settings, Voice. A plugin that
  brings a bot gives that bot a default voice with `"moss.voice.defaults": [{ provider, voice, model? }]`; the user's
  choice in the bot's Voice section wins, and a default speaks only with a provider that is set up. To be the voice the
  bots speak and listen with, fill `"moss.voice.modes": [{ id, name, reply?, hear? }]`: one at a time (`oneAtATime`,
  titled "Voice"), the user's pick in Settings › Plugins, else MOSS Voice. While yours is the one, `reply` is handed
  each reply to speak your own way (play it in a background part of your own, taking `device/speech`; plugin-host,
  "Turns"), and `hear` is handed push-to-talk's recording, `{ bot, audio, format }`, and answers `{ text }`.
- **`turns`** (list): `{ name, doc }`: one of the plugin's own one-at-a-time turns (`<plugin id>/<name>`) that other
  plugins may take too (plugin-host, "Turns"). Its own turns need no entry; another plugin's take of one it doesn't list
  is refused.
- **`computerProviders`**, **`computer`**, **`agentBackends`**, **`relays`**, **`notifiers`**, **`companions`**:
  MOSS's own services use these; a bot building a plugin for a user rarely needs them. Their fields are in the SDK's
  schema (`ServiceSchema`: `{ id, name, handler, runsOn }`).
- **`figures`**: MOSS's own avatar plugin uses it to show a bot's character on the person's phones; one of another plugin is
  taken but not drawn yet. To bring a character, make an avatar pack instead (`moss.character.packs`).
- **`themes`** (list): `{ id, file }`, a theme file (plugin-examples has one; tokens in plugin-catalog).
- **`locales`** (list): `{ lang, file }`: a JSON file of the plugin's strings in that language, read with `t`. In a
  plugin with a bot, `"app": true` lets a table translate other plugins' keys too (it is then beside the bot).
- **`ui`** (list): the plugin's UI; next section.

Every entry above may also carry `declares` (below).

### `ui` entries

`{ "spot": "<spot>", "id": "<entry id>", "component": "<client export>" }` plus:

- exactly one of `component` (a client export), `web` (`{ url | entry, partition }`: a web page in a frame of its
  own), `style` (a theme-format file restyling what fills that spot) or `hide: true` (hides that spot, or with
  `target: "<plugin-id>#<entry-id>"` one entry of a list spot);
- `id`: needed when the plugin fills one spot twice; `key`: the key in a keyed spot (`main`, `panel`, `composer.action`);
  `order`: position in a list spot (default 500);
- `when`: `{ bot, surface, os, setting: { "<key>": <value> }, session }`: show only there or then;
- `app: true` (in a plugin with a bot only): the entry is beside the bot, not in its tab. Without it a bot's entry
  fills only what Bots offers on its own tab (the session tab's parts, the `browser` and `agent` panels, and panels of
  its own); with it, the entry follows the app's rules, the OK card says so, and the user gets one switch
  for every such part;
- a `panel` entry whose `key` is not a stock panel's (`session`, `terminal`, `diff`, `files`, `browser`, `agent`)
  adds a right-side panel of the plugin's own with a button of its own: `title` is required (the button's name),
  `icon` is optional, the key is `[a-z][a-z0-9-]*` up to 32 characters, and `when.session` (`bot`, `agent`,
  `coding`) names the tabs it is on (plugin-ui, "A panel of your own on the right"). A stock key replaces that panel;
- an `app.background` entry (a `component`, nothing else) keeps a part running in a hidden window while the app is open
  and the plugin runs: at most two per plugin, each with its own `id`, no `when.bot`, and `"app": true` in a plugin
  with a bot (plugin-ui, "A part that keeps running in the background"). It may play sound with no press only with the
  `audio` capability;
- the spot's own fields: plugin-catalog lists them (`title` and `icon` for `sidebar.app`, `opens` naming a `main`
  key, `title` for `settings.section`…);
- `window` (for an `app.surface` entry: `{ type: "overlay" | "window", alwaysOnTop, transparent,
  placement, front, cards, summon, focus, moves, with }`). `alwaysOnTop` needs the `overlay` capability; `front: "steps-aside"` leaves the screen while
  MOSS's window is in front; `cards` does nothing any more (a waiting card shows in MOSS's own windows, `surface_cards_unused`).
  A container that holds a sealed card (the surface's card shell, its stack, its panel) must not move, scale, fade or filter it, nor transition those, on hover, focus or press while the user can press: a sealed button is read afresh at the press, and one read while its container moves says "not visible", so the press is refused (give a hover cue that only paints, such as a rim or a shadow); `summon: ["tap"]` is the four-finger tap. `focus: "never"`: it never takes the keyboard. `moves: true`: the person moves it (the part asks with `useSurface()({ move: true })` on the press), and its place and size are kept for each display; it stays off another app's full screen (on Linux where `xprop` is there) and out of pictures of the screen (macOS and Windows) unless it asks for them, and isn't opened on Wayland. `with: "apps"`: it shows only while MOSS or MOSS Code runs. A surface's `when.anySetting: ["<key>"]` opens it only while one of these switches is on. `toggles` (an own surface's id) or `command` (an own command) on an
  `app.tray` entry add a line to the menu-bar menu, with the `tray` capability. The pill's send is `useUserSend` with `user.send`: text the part chooses goes to any bot, session or `pill.target` as the user on any real click or key press in its window, and the OK card says so. A send comes inside the press (within a second, in the frame's own activation) or, for hold-to-talk, once within 30 s after a press the app saw held and released in the frame it happened in (no activation needed then; one press covers one send; a new press anywhere in the window, a reload, focus a page moved, or a page's own events give none).
- a part that does what MOSS's own Settings, Plugins page, bot editor does: `useCore().call(method, params)`
  reaches the app's door for parts, where each call needs a capability (no plugin's id passes it): `app.settings` (MOSS's
  look, language, the one-at-a-time pickers), `plugins.read` / `plugins.manage` (the Plugins page: list, install, remove,
  switch on and off, sign in, any plugin's settings), `bots.edit` (a bot's settings, model and keys), `tools.permissions` (the Tools tab), `account.read` (the account's name and email),
  `commands.run` (a composer's slash menu); `conversation.read` reads the archive and a session's panels. Every change there is
  the user's own press in the part (a click or key the app saw land in the part's own document: a real pointerdown there, which
  your script cannot make, or the part focused at the key down), and each capability warns on the OK card.

### Your own points and spots (`declares`)

On a `ui` entry with a `component` (a UI spot that component draws) or under `host.declares` / any entry (a data
point): `"declares": { "<your-id>.<name>": { "shape": "single" | "list" | "keyed", … } }` with

- `props` (a JSON Schema; `{}` for nothing): makes it a **UI spot**; the component draws its entries with `Spot`;
- `fields` (a JSON Schema): what each entry carries (a data point's entries are its fields);
- `doc`: one sentence for the plugins that fill it; `needs`: capabilities a filler must hold; `context`: the keys it
  offers to `when`; `private: true`: only your own tree may fill it; `deprecated`: a note that it is going;
- `label` (for example `{ "en": "Map", "ja": "地図" }`) names what each plugin filling this point brings on the Plugins page, falling back to `title` when omitted.
- `oneAtATime: true` with a `title` (a list or keyed data point, not a UI spot): only one filler is used at a time. MOSS keeps which one is
  active: the user's pick in Settings (one picker per such point with two or more fillers, titled by your `title`),
  else the first bundled filler, else the first installed; when it stops, the next takes over and the user is told.
  Read it with `api.points.active(point)` and hear it change with `api.points.onActive(point, listener)` (your tree and
  the fillers may); no plugin call or setting changes it;
- `fills: { ok, warns? }`: the line your fillers' OK cards show, in your words and named as yours (`Fills <your name>'s
  (<your id>) "<title>": <ok>.`), plain text up to 300 characters: say what a filler is given or what it makes happen
  (`warns`: shown as a caution). A filler whose card gains it asks the user again, and so do your fillers when you
  change it; changing it is also your own update's trigger, so your OK comes first;
- rarely: `gates` (props that reach only a filler holding a capability, by dotted path) and `keep` (keys that can't be
  hidden).

Other plugins fill a UI spot with a `ui` entry (`"spot": "<your-id>.<name>"`) and a data point with a top-level
`contributes` key (`"<your-id>.<name>": [ … ]`). plugin-examples shows both.

## Children

A plugin may hold child plugins one level down, at `plugins/<folder>/moss.json`. A child has no `id` (it is
`<parent-id>/<folder>`), no `namespace`, `version` or `adult` of its own, and may set `enabledByDefault: false`. One OK
covers the whole tree, and a child that fails is off alone. A child with code (a `host` or a `client`) needs its own
`engines` (`{ "moss": "^1.0.0" }`): it doesn't take its parent's, and without it the child is invalid. Use a child for an optional part
the user may turn off on its own. A child is one way to bring something beside a bot; the other is the same plugin's
entry marked `"app": true` (building-plugins, "What a plugin brings"): every such part comes under one switch, while
each child has its own. A child that holds no bot of its own follows the app's rules, whatever its parent holds.
