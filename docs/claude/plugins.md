# Plugins and their host

*Read this before you touch the registry, the plugin host, a manifest, a capability, a point, or a bundled plugin.*

A plugin host can put a short problem in the bell with `api.bell?.({ key, text })`. Keep the same key until the matter is settled, then call `api.bell?.({ key })`. The words can change in place. Dismissal holds until settlement, including after a restart. Each plugin can have eight open matters, with forty in total. These reach the person's notification panel only. For reporting costs, see [Usage](usage.md).

A plugin is a folder with a `moss.json`. It can hold other plugins in its own `plugins/` folder (its children). It brings any of: tools (MCP servers), models, voices, themes, parts of MOSS Code's window, coding agents, commands, skills, settings. Nothing has to be built or installed by hand: the engine finds the folder, says on a card what it adds, and runs it after the person's OK. MOSS's own window is built in, so MOSS takes only tools, models, voices and on-screen parts from plugins.

How to *write* one is in [the SDK's docs](../../packages/plugin-sdk/docs) and in the skills of [the plugin builder](../../plugins/moss/plugins/plugin-builder). This page is about the machinery.

## Where things are

| Part | Where |
|---|---|
| The manifest's shape: types, JSON Schema and checks from one source | `packages/plugin-sdk/src/manifest/schema.ts` |
| What a plugin may add to, ask for and call | `packages/plugin-sdk/src/catalogs/`: `points.ts`, `spots.ts`, `capabilities.ts`, `api-calls.ts`, `hooks.ts`, `tokens.ts` |
| Generated from those | `packages/plugin-sdk/generated/`, by `bun run generate` in `packages/plugin-sdk` |
| The registry: folders, OKs, switches, updates | `packages/core/src/registry/` |
| The host: processes, workers, the plugin API | `packages/core/src/plugin-host/`; the API's handlers in its `api/` |
| MOSS's own plugins | `plugins/moss/plugins/<child>` and the other folders under `plugins/` |

## How it runs

1. **Found.** `registry/folders.ts` watches the plugins folder and reads a plugin once its folder has been still for two seconds. Nothing of it runs to be read.
2. **OK'd.** `registry/ok-cards.ts` raises one card with what the plugin adds and reaches. It never expires, and only the person's "no" refuses it. The OK is for those exact files: `registry/changes.ts` decides whether a later change applies at once (a theme, a text) or asks again (code, a new capability, a new site). The person's other computers count the same OK for identical files (`registry/synced-list.ts`).
3. **Started.** Code runs outside the engine, on a plain Bun: one process for the bundled `moss` tree, one shared by all other plugins, one of its own for a plugin that asks for it. Each plugin has its own worker. A crash restarts it with growing delays; the third in ten minutes stops it until the person starts it again (`plugin-host/core-host.ts`).
4. **Served.** Every call a plugin makes goes through one router (`plugin-host/api/router.ts`). A call that isn't in the catalog doesn't exist, and one whose capability the OK didn't give is refused. The network goes through a proxy that lets through only the sites on the OK (`plugin-host/net-proxy.ts`).
5. **Kept to itself.** On macOS a plugin's process can't read the MOSS home, other plugins, or the Keychain (`registry/plugin-fence.ts`).

A **point** is a place other plugins can add to. The engine owns some; a plugin may declare its own. A point with `oneAtATime` has one active entry, which the person picks in Settings (`registry/active-one.ts`).

**Bundled plugins** come with the app, already OK'd. Each file is checked against the digests compiled into the engine (`registry/bundled-stage.ts`), so a file changed on disk does not run.

**Development folders** (`moss plugin dev <folder>`) reload on every change without a card, exist on this computer only, and switch off after 24 hours.

## Where a plugin's servers run

For makers: [where-it-runs.md](../../packages/plugin-sdk/docs/where-it-runs.md). A made-up plugin runs the whole of it in `plugin-host/tests/letters-plugin-host.test.ts`. No plugin is named in the engine for any of this.

- **Two places.** A server on a device follows the session's attachment (`attached`, the default), or is used only from the session's own device (`home`). `computers/plugin-place.ts` is the one place that decides: the person's choice (`plugin.setPlace`, synced), then the server's `place`, then the plugin's, then `KNOWN_HOME`, then `attached`. Keep `KNOWN_HOME` short, each entry with its source and the day it was read.
- **At home, a server is not listed to other devices and not served to them** (`PluginMcp.listing`, `McpRouter.serveHere`). The router runs its call on the session's device whatever the call names, and `ranElsewhereLine` (`tree/route.ts`) says so in the answer while the session is attached elsewhere.
- **`process: "session"`** gives each session its own process (`PluginMcp`'s `#own`, `StdioMcpLauncher.openMcp(…, session)`), at most `SESSION_PROCESSES_MAX`; `sessionEnded` ends it. Its session's id is in `MOSS_SESSION` and, as for every server, in each call's `_meta["moss/session"]`.
- **`outside.write`** (`host.outside` and a stdio server's `outside`) opens exactly the folders it names, in the fence of that process alone. The validator refuses shared folders, `registry/outside-homes.ts` the MOSS homes; a change asks again (`registry/changes.ts`). On Linux and Windows a plugin's process has no fence, so there the list only informs.
- **A message in** is `conversation.send`, which goes the way every delivery goes (`DurableSessionHost.deliver`, as `moss ping` does): `from: "plugin"` with its `sender`, once per `id`. It reaches the bots and sessions of its own environment: no environment takes a plugin's message from another. One that doesn't have the plugin is refused, a note too (and `session.post`, a page's call for both): `sessions/plugin-serves.ts` is the one rule for that (turned off for the session, scope, `onlyBackends`), and the contacts and `sessions.names` ask it too.
- **`sessions.names`** is a capability of its own for which sessions there are and when each begins and ends (`api.sessions.names`, `watchNames`); `sessions.read` reads what is said. It names what runs here now (`runsNowHere`: a bot's conversation only where the bots run), the bot of its conversation and side threads, and `usedAt`, the view's `updatedAt`. A scope change is a `plugin` change of the registry, so a watch hears it.
- **A server is told the person's home** (`HOME`, `USERPROFILE` on Windows) as the host half is, in the sandbox too (`guardedMcpServer`); what it may open there stays the fence's.
- **`session.contacts`** adds rows to `ListAgents` and `ListSessions` and takes `SendMessage` for `<plugin id>:<address>` (`sessions/plugin-contacts.ts`). The plugin's answers are read field by field. The approvals judge such a message as a call of that plugin's tool, never as one between sessions (`messageKnown` in `approvals/bot-check.ts`).

## What to watch for

- **Nothing in the engine may know a plugin by its id.** If a plugin needs something, add a capability or a point that any plugin could use.
- **A new capability** needs its line in `capabilities.ts`: what it lets a plugin do, and the words of the OK card. Set `warns` when it is risky. The card is the gate, so the words must say the risk plainly.
- **A new API call** needs its line in `api-calls.ts`, and in `api-lives.ts` for where the thing it is about lives.
- After a change in `packages/plugin-sdk/src`, run its `generate` and commit the result: a test compares them.
- **Every plugin's text a person can see** goes through its `locales/`.
- A bundled plugin's `description` in `moss.json` is shown to people. Write it for them.
- A model plugin's `catalog.json` is generated from the SDK's catalog (`packages/core/src/runtime-sdk/model-plugins/generate.ts`). Don't edit it by hand.
- A list a person picks a model for pictures, voices, listening or talking from comes from its plugin's host half in the order it is shown in: by family, newest first, one model's providers together (`@waifucave/moss-plugin-sdk/model-families` over the plugin's own `family-models.json`, which the same `generate.ts` writes). The apps have no order of their own.
- `moss plugin validate <folder>` says what a folder is and adds, without running it.
- The older kind of plugin (Claude Code's format) is separate: `moss plugin claude …`, `packages/core/src/plugins/`.

## Marks on a plugin's own tools

A `host` server's tool may ask five things of the engine through MCP `_meta` (`runtime-sdk/turn-loop/plugin-extras.ts`). A connector's or a command's server gets none of them. Such a tool runs on the session's own environment, also while the session is attached elsewhere: its marks, its card and its cost are kept there alone. So it has no `saveTo` and no `place`, and its server isn't `perComputer`.

- A handed file (`resource_link`) marked `moss/output` goes to the calling session's outputs folder, under a name the engine picks; nothing is written over. A picture also reaches the model, made small. It is never lost: moved there (which takes no room), and where that fails it waits in the plugin's temporary folder as `held~<session>~<name>`, which the clearing at start leaves, until it can be put there (`computers/held-files.ts`).
- `moss/spend` `{ provider, model, usd? }` is written to the ledger the Usage page reads (`moss.db`), per session and bot, as the plugin's estimate; no `usd`, unknown. Make the request `moss/spend` with the call's `requestId` before the money is asked for, and ask for none without its answer: the ledger then has it as an estimate, which neither a crash nor a stop loses, until the result's `moss/spend` says the sum; `{ "none": true }` there takes it out. An answer that comes just after a stop is still taken: its files are kept and shown in the conversation.
- A listed tool's `moss/costs: true` says a call spends the person's money. It is judged as a purchase: a card below fully automatic (an "always" holds), none at fully automatic for what the person asked for, and refused in a turn a bot began by itself, and in one that a message from outside began (`conversation.send` with a `sender`) in which the person said nothing, at every level, in a coding session too (`spendsNothing`, `bots/unasked.ts`). The card always has the price, from the card line's `moss/price` `{ usd }`, or says that it isn't known, and waits up to a minute for it.
- A listed tool's `moss/cardLine` names an unlisted tool of the same server that says in one sentence what a call would do. It stands on the card beside the engine's words. Its `moss/fixed` comes back with the call, its `moss/sendsTo` says who files go to. An error marked `moss/refused` says why the call can't be made: it is told, with no card.
- A listed tool's `moss/inputFiles` names input fields holding the session's pictures. The engine reads them as the session does (`sessions/input-pictures.ts`) and hands copies in the plugin's temporary folder for that call. A bot names library ids. With the call and with the ask for its card's sentence, `moss/inputSizes` says how large each is shown; what the call can't have is refused before any card.

MOSS Pictures (`plugins/moss/plugins/pictures`) uses all five and declares `moss.image.providers`, which a model plugin fills with the SDK's `imagePluginHandlers`.
