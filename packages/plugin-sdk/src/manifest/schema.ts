// `moss.json`, format 1 (spec §5.9): the one source for the manifest's TypeScript types (`types.ts`), its JSON Schema
// (`generated/moss.schema.json`) and its validation (`validate.ts`). Every shape below follows §5.9's reference; the
// details §5.9 leaves open are noted where they are chosen.
import { z } from "zod";
import { LookColor, Os, Platform, PluginPlace, RunsOn, Scope, SemverVersion, SessionKind, TopPluginId, COMPUTER_NAME_RE, utf16 } from "@waifucave/moss-protocol";
import { AUTH_SCHEME_RE } from "../api/keyed-fetch";
import { DATA_FILE_CAPS, DATA_FILE_TYPES } from "../catalogs/data-files";
import { TURN_LOCAL_NAME } from "../catalogs/turns";
import { OUTSIDE_SERVER_NAME_RE, OUTSIDE_SERVERS_MAX, OUTSIDE_SPAWNS_MAX } from "./servers";
import {
  ComponentName, EntryId, HandlerName, JsonSchema, KEY_CHORD_RE, COMMAND_NAME_RE, LangTag, NAMESPACE_RE, Path, PathGlob,
  LinkUrl, PointName, Program, SecretName, SettingKey, Text, TOOL_NAME_RE, Url,
} from "./fields";

// -------------------------------------------------------------------------------------------------
// Points a plugin declares (§5.4)
// -------------------------------------------------------------------------------------------------

export const PointDeclSchema = z.strictObject({
  shape: z.enum(["single", "list", "keyed"]),
  /** What an entry carries, as a JSON Schema; its formats are §5.4's. */
  fields: JsonSchema.optional(),
  /** What a UI spot hands each component; `{}` for nothing. A declaration with `props` is a UI spot. */
  props: JsonSchema.optional(),
  /** Capabilities an entry's plugin must have for the data its props carry (§5.5). */
  needs: z.array(utf16(300, 1)).max(32).optional(),
  /** A spot's props that reach only a plugin holding a capability, by dotted path (the catalog's `menu.message`). */
  gates: z.record(utf16(256, 1), utf16(300, 1)).optional(),
  /** Keys that can't be hidden (§5.5). */
  keep: z.array(utf16(256, 1)).max(64).optional(),
  /** The keys the spot offers to `when`, such as "bot". */
  context: z.array(utf16(64, 1)).max(16).optional(),
  /** Open only to the declaring plugin's own tree. */
  private: z.boolean().optional(),
  deprecated: Text.optional(),
  doc: Text.optional(),
  /** One filler at a time (§5.4 "One at a time"): the platform keeps which entry is active, the user's choice in
   *  Settings or the default (the first bundled filler, else the first installed); `points.active` reads it. */
  oneAtATime: z.boolean().optional(),
  /** The point's own title: Settings' picker for a one-at-a-time point is titled by it ("Voice", "Stage"), and a
   *  `fills` line names the point by it. */
  title: Text.optional(),
  /** A short label on each contributor's row when its point title is not the name of the contribution. */
  label: Text.optional(),
  /** The line its fillers' OK cards show (`fillsOkLines`): what a plugin that fills this point is given or does, in the
   *  declarer's words, shown as plain text and attributed to the declarer. `warns`: shown as a caution. A point declared
   *  without it carries no point messages: `points.send` and `points.onMessage` on it are refused, since no OK card told
   *  the person what goes between the plugins. */
  fills: z.strictObject({ ok: utf16(300, 1), warns: z.boolean().optional() }).optional(),
  /** Files that come with each entry (`catalogs/data-files.ts`): by the name of a top-level `path` field of `fields`, the
   *  kinds of inert data file that sit beside the file it names, in its folder and below, which the app then serves to
   *  every layer as the kind's one fixed media type (a model's binaries, a word list's JSON, a sound bank's audio). */
  files: z.record(utf16(64, 1), z.strictObject({
    kinds: z.array(z.strictObject({
      ext: z.array(utf16(32, 2).regex(/^\.[a-z0-9]+(\.[a-z0-9]+)*$/)).min(1).max(16),
      type: z.enum(DATA_FILE_TYPES),
      maxBytes: z.number().int().min(1).max(Math.max(...Object.values(DATA_FILE_CAPS))).optional(),
    }).superRefine((k, ctx) => {
      if (k.maxBytes !== undefined && k.maxBytes > DATA_FILE_CAPS[k.type]) ctx.addIssue({ code: "custom", path: ["maxBytes"], message: `a ${k.type} file may be at most ${DATA_FILE_CAPS[k.type]} bytes` });
    })).min(1).max(16),
  })).optional(),
});

export const DeclaresSchema = z.record(PointName, PointDeclSchema);
const declares = { declares: DeclaresSchema.optional() };

// -------------------------------------------------------------------------------------------------
// Sign-ins and settings
// -------------------------------------------------------------------------------------------------

/** Where the keyed fetch puts this entry's key (`api/keyed-fetch.ts`): `authorization` with a scheme (`Bearer` when
 *  none is named), `x-api-key`, `api-key`, `x-goog-api-key` or `xi-api-key`. Left out: `Authorization: Bearer`. */
export const KeyPlacementSchema = z.discriminatedUnion("header", [
  z.strictObject({ header: z.literal("authorization"), scheme: z.string().regex(AUTH_SCHEME_RE).optional() }),
  z.strictObject({ header: z.enum(["x-api-key", "api-key", "x-goog-api-key", "xi-api-key"]) }),
]);

/** The sign-in flows the core runs itself (`method: "core"`). */
export const CORE_SIGN_IN_FLOWS = ["anthropic-console", "anthropic-console-oauth", "xai-device", "moss-account"] as const;

/** A sign-in for the plugin's own service (§5.1 "Sign-ins"). `secret` names where the core keeps the key or token. */
export const AuthSchema = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("api-key"), secret: SecretName, help: utf16(2000).optional(), placement: KeyPlacementSchema.optional() }),
  z.strictObject({
    method: z.literal("oauth-pkce"),
    authorizeUrl: Url, tokenUrl: Url, clientId: utf16(512, 1),
    scopes: z.array(utf16(512, 1)).max(64).optional(),
    secret: SecretName,
    placement: KeyPlacementSchema.optional(),
  }),
  z.strictObject({ method: z.literal("custom"), handler: HandlerName, placement: KeyPlacementSchema.optional() }),
  /** A sign-in the core runs by a flow of its own (lane A's ask), for the bundled `moss` tree only: the Console's
   *  sign-ins through their official brokers, xAI's device flow, and a service reached with the person's MOSS account,
   *  which they turn on (`moss-account`). */
  z.strictObject({ method: z.literal("core"), flow: z.enum(CORE_SIGN_IN_FLOWS), help: utf16(2000).optional(), placement: KeyPlacementSchema.optional() }),
]);

/** The pages of Settings a bundled plugin's setting may stand on (`page`). */
export const SETTING_PAGES = ["appearance", "models", "notifications"] as const;

export const SettingSchema = z.strictObject({
  type: z.enum(["string", "number", "boolean", "enum", "color", "secret"]),
  title: Text,
  description: Text.optional(),
  default: z.unknown().optional(),
  options: z.array(z.union([utf16(256, 1), z.strictObject({ value: utf16(256, 1), title: Text })])).max(256).optional(),
  /** A `string` field's choices, when they aren't fixed: a handler of the host half's `ui` table, asked each time somebody opens the list
   *  (with `{ bot }` for a bot's own field, else with nothing). One that fails leaves the field to be typed. It answers `[{ value, title, detail?, help?, off?, needsKey?, now?, family?, maker?, model?, providerName? }]`: a few words beside the title, a sentence about
   *  it, why it can't be chosen now, the plugin whose key is all it waits for, what holds while nothing is chosen, and, for a model, which one it is and whose. An entry `{ more: true }` says that this isn't
   *  all there is: a value that isn't on the list may be typed then (`SettingChoiceAnswer`). An entry `{ reset: true }` offers a return to the default. A MOSS from before it shows the list alone. */
  choices: HandlerName.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** Default `account`; `device` values don't sync; `bot` is one value per bot; `bot-device` is one value per bot on each environment, and
   *  doesn't sync. */
  scope: z.enum(["account", "device", "bot", "bot-device"]).optional(),
  /** The plugin waits until the value is set. */
  required: z.boolean().optional(),
  /** The plugin's own state: readable and writable through `settings.get/set` as any setting, never listed in Settings. Not for a `secret`. */
  hidden: z.boolean().optional(),
  /** `look`: a value of a bot's about how it looks. MOSS shows it on the bot's look page, beside its face, not among the bot's settings.
   *  `portrait`: a hidden `bot` string that holds the bot's picture, which every list and small place then shows for the bot, in a circle, in
   *  place of its drawn face. It `dependsOn` the setting it is a picture of, and holds that setting's value, a line break,
   *  and a square WebP or PNG as a `data:` URL: once that setting has another value, the picture isn't the bot's any more. "" for none. */
  about: z.enum(["look", "portrait"]).optional(),
  /** For a bot's value: another of this plugin's bot settings. This one is shown, and counts, only while that one differs from its default. */
  dependsOn: SettingKey.optional(),
  /** Only the person can switch this `boolean` on, in MOSS on that environment: no bot, no tool and no other device can. The plugin's own page can, right
   *  after their press in it. Its scope is `device` or `bot-device`, and its default isn't true. One that `dependsOn` another setting goes on by itself
   *  when the person picks that one there for the first time, and off when that one goes back to its default. */
  userOnly: z.boolean().optional(),
  /** The page of Settings it stands on, in both apps and on the phones, in place of its plugin's own. For the plugins MOSS ships only, and not for a
   *  bot's value. */
  page: z.enum(SETTING_PAGES).optional(),
});

// -------------------------------------------------------------------------------------------------
// The daemon's core points (§5.3)
// -------------------------------------------------------------------------------------------------

export const BotSchema = z.strictObject({
  name: Text,
  /** Markdown that becomes `<bot-instructions>` (§6.1). */
  instructions: Path,
  /** A qualified catalog id; with no key for it, the user's default model. */
  model: z.strictObject({ default: utf16(200, 1), effort: utf16(32, 1).optional() }).optional(),
  /** Retired (spec revision 19, G7): a bot has no figure of its own; a figure is an avatar pack. Read only to say so. */
  avatar: z.unknown().optional(),
  /** A theme id from this plugin, and a layout file; both apply in its tab. */
  theme: EntryId.optional(),
  layout: Path.optional(),
  greeting: Path.optional(),
  /** Starter memories, copied once into the bot's memory folder. */
  memory: Path.optional(),
  /** Retired: a bot's voice is no longer set here (the validator warns, and nothing reads it). A plugin gives its bot
   *  a default voice on MOSS Voice's point `moss.voice.defaults`. Accepted so an older bot still loads. */
  voice: z.unknown().optional(),
  ...declares,
});

export const ModelSchema = z.strictObject({
  provider: EntryId,
  name: Text,
  /** The provider's terms, shown before sign-in (§5.7): a URL or a short text. */
  terms: utf16(4096, 1).optional(),
  /** Rows follow the SDK's catalog row schema (`clover-sdk`, lane A). */
  catalog: z.union([Path, z.array(z.record(z.string(), z.unknown())).max(10_000)]),
  auth: z.array(AuthSchema).max(16),
  /** Data, no code: a compatible endpoint. */
  endpoint: z.strictObject({ protocol: z.enum(["openai-chat", "openai-responses", "anthropic-messages"]), baseUrl: Url }).optional(),
  /** A handler in host code, instead of an endpoint. */
  adapter: HandlerName.optional(),
  ...declares,
});

/** A part's scope (§5.1): `bots`, `agents`, `both`, or `own-bot`: inside the bot its plugin holds, for that bot alone (its
 *  conversation, side threads and the agents it starts; the owner's rule of November 14, §5.5). */
export const PartScope = z.union([Scope, z.literal("own-bot")]);

/** Folders of the person's outside the plugin's own data folder that a `stdio` server (or, in `host.outside`, the host half) reads and
 *  writes: `~/…` or an absolute path. The OK card names each; a change asks again. */
export const OutsideWrite = z.array(utf16(1024, 1)).min(1).max(8);

export const McpServerSchema = z.strictObject({
  /** `host` is the plugin's own code, served as an MCP server. */
  type: z.enum(["host", "stdio", "http"]),
  command: Program.optional(),
  /** An argument may be long (a pasted config's inline script or JSON): 16,384 characters, as a secret is. */
  args: z.array(utf16(16_384)).max(256).optional(),
  env: z.record(utf16(256, 1), utf16(8192)).optional(),
  url: Url.optional(),
  headers: z.record(utf16(256, 1), utf16(8192)).optional(),
  /** `http` only: a server that lets only registered apps sign in. The app's id (the person's own, as a rule: `${setting:…}`), its secret where it
   *  has one (`${secret:…}` alone), what the sign-in asks for, and the one sign-in service both may be sent to. MOSS's own plugins alone: no OK card
   *  says it. */
  oauth: z.strictObject({ clientId: utf16(512, 1), clientSecret: utf16(128, 1).regex(/^\$\{secret:[A-Za-z0-9_.-]+\}$/).optional(), scopes: z.array(utf16(300, 1)).min(1).max(32).optional(), issuer: Url,
    /** Where the maker takes one fixed way back alone: the port of it on this computer. */ callbackPort: z.number().int().min(1024).max(65535).optional(),
    /** That way back named `localhost` (with `callbackPort`), for a maker that takes no other; else it is `127.0.0.1`. */ callbackHost: z.literal("localhost").optional() }).optional(),
  /** Per tool, `preload` or `on-demand`; `"*"` sets the default for the rest (§6.7). */
  tools: z.record(utf16(64, 1), z.enum(["preload", "on-demand"])).optional(),
  /** One of the plugin's own settings of scope `bot` or `bot-device`: a bot for which it differs from its default has this server's tools from the start,
   *  whatever `tools` says for the rest (a character's own movements, for the bot that has one). MOSS's own plugins alone, as `preload` is. */
  preloadWith: utf16(128, 1).optional(),
  /** The tools of this server that only read (lane C's ask): named on the OK card, and only as that card shows them, a
   *  call to one runs without an approval card at the default level. Never a hint a server gives at run time; a change
   *  to the list asks for the OK again. */
  readOnly: z.array(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/)).max(256).optional(),
  /** The tools of this server whose only effect is the plugin's own display (a figure's expression, a scene,
   *  a pinned card): named on the OK card, and only as that card shows them, a call to one counts as a contained call
   *  (effect `other`), which runs without a card at the default level, asks at "ask" and is refused at read-only. They
   *  hold only where the tree can't reach the network and holds no capability beyond reading MOSS's own state
   *  (`containedToolsHold`). Never a tool also listed in `readOnly`; a change to the list asks for the OK again. */
  contained: z.array(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/)).max(256).optional(),
  /** The tools of this server that search the web (R1: what the core once knew only of its own web plugin): named on the
   *  OK card with a warning, a call to one is judged as a web search (effect `search`: at the default level it runs
   *  without a card). The plugin must hold a `network:` capability. Never a tool on another of these lists; a change to
   *  the list asks for the OK again. */
  webSearch: z.array(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/)).max(16).optional(),
  /** The tools of this server that read a web page at `input.url`: named on the OK card with a warning, a call to one is
   *  judged as a page fetch (a page whose address the session already saw runs without a card, within the turn's
   *  budget; any other asks, and "Always allow" holds for its site). The plugin must hold `network:public`. Never a tool
   *  on another of these lists; a change to the list asks for the OK again. */
  webFetch: z.array(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/)).max(16).optional(),
  /** The tools of this server that drive the calling bot's own tab of the MOSS Browser with the Browser tool's verbs
   *  (`input.verb`; F5: what the core once knew only of its own Browser tool's plugin): named on the OK card with a
   *  warning, a call to one is judged as the Browser tool's (looking verbs run without a card; click, type, key and
   *  select ask for the site, "Always allow" kept per bot and site). The plugin must hold `browser`. Never a tool on
   *  another of these lists; a change to the list asks for the OK again. */
  browserTools: z.array(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/)).max(16).optional(),
  /** A tool offered only while its plugin holds a capability (`{ "WebFetch": "network:public" }`): one that could only
   *  refuse without it isn't listed. Each capability must be one the plugin declares. */
  needs: z.record(utf16(64, 1).regex(/^[A-Za-z0-9_.-]+$/), utf16(512, 1)).optional(),
  /** `host` only (spec revision 19, §3.6, G5, item 115): this server's tools publish a live picture of their work for the
   *  session of the tool call they serve (the plugin API's `pictures.publish`); the OK card says it "shows a live picture
   *  of what it is doing". Adding it in an update asks again. */
  picture: z.literal(true).optional(),
  /** Extra text for the MCP block, capped at about 4 KB (§6.1). */
  instructions: Path.optional(),
  /** `host` only: bound to its computer, so a local server (§9.1). */
  perComputer: z.boolean().optional(),
  /** From where it is used while a session is attached to another environment. `attached` (the default): the copy on the environment in use. `home`: always the copy
   *  on the environment the session or bot lives on, for a tool that holds an identity or a memory; no session of another environment reaches it, and a session whose
   *  home doesn't have the plugin doesn't have its tools. Left out, the plugin's own `place`. The person's choice in its settings wins over both. */
  place: PluginPlace.optional(),
  /** `stdio` only: a process of its own for each session that calls it, for a server that holds one session's state. It gets the session's id in
   *  `MOSS_SESSION`; every call carries it too, whatever this says (`_meta["moss/session"]`). Left out, one process serves all sessions. */
  process: z.literal("session").optional(),
  /** `stdio` only: the folders outside the plugin's data folder it reads and writes (`OutsideWrite`). */
  outside: z.strictObject({ write: OutsideWrite }).optional(),
  /** `own-bot`: the bot this plugin holds only (inside the bot); else beside it, every bot and coding agent the scope says. */
  scope: PartScope.optional(),
  when: z.strictObject({ os: z.array(Os).min(1).max(3).optional() }).optional(),
  ...declares,
});

export const AgentDefSchema = z.strictObject({
  id: EntryId,
  name: Text,
  backend: utf16(128, 1),
  model: utf16(200, 1).optional(),
  effort: utf16(32, 1).optional(),
  instructions: Path.optional(),
  computer: utf16(63, 1).optional(),
  root: utf16(4096, 1).optional(),
  plugins: z.strictObject({ only: z.array(utf16(81, 1)).max(256).optional(), except: z.array(utf16(81, 1)).max(256).optional() }).optional(),
  /** `own-bot`: an agent definition inside the bot, for that bot alone; else the plugin's scope. */
  scope: PartScope.optional(),
  ...declares,
});

export const AgentBackendSchema = z.strictObject({
  id: EntryId,
  name: Text,
  protocol: z.enum(["acp", "cloud"]),
  command: Program.optional(),
  args: z.array(utf16(4096)).max(256).optional(),
  handler: HandlerName.optional(),
  /** A JSON file in the folder with the backend's quirks (`AgentQuirks`, lane K), so each backend's row lives in its
   *  own plugin (K's ask). */
  quirks: Path.optional(),
  /** Its look (spec revision 20, §9.5): its brand colour and, for a gradient, a second, `#rrggbb`. */
  color: LookColor.optional(),
  color2: LookColor.optional(),
  /** Its mark: a PNG or SVG file in the plugin's own folder (the owner's ruling of 2026-11-21: each agent's plugin ships
   *  its mark; removing one is this line and its file). Checked with the plugin's other files: inside its folder, no
   *  symlink out, at most `ICON_FILE_MAX_BYTES`, its bytes' type, an SVG only when inert; a refused or missing icon is no
   *  icon (the SDK's fallback mark), never a failed plugin. */
  icon: Path.optional(),
  /** Its mark for the dark theme: a second file read exactly as `icon` is (the same checks; a bad one is no `iconDark`, the
   *  entry keeps its `icon`). Without it `icon` is drawn on both themes. */
  iconDark: Path.optional(),
  ...declares,
});

/** The bare specifiers a client entry may import, which each layer's import map provides (lane E): React 19 and the UI
 *  API. Anything else must be bundled into the entry. A client always runs on the layer's copy of these, even when the
 *  plugin ships its own react in its node_modules: the build leaves them as imports and the map serves them, so a
 *  plugin's react is never bundled into its client (it can't bring another React version to a layer). A file only the
 *  plugin's client entries reach may import these without shipping them; a file a host, hook, server or command also
 *  reaches must ship what it imports. */
export const CLIENT_BARE_IMPORTS = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client", "@waifucave/moss-plugin-sdk/ui"] as const;
/** The reason a plugin marked `availability: { status: "not-yet" }` shows, as the registry gives it (state `off`). */
export { NOT_AVAILABLE_YET } from "@waifucave/moss-protocol";
/** The React major the layers provide. */
export const CLIENT_REACT_MAJOR = 19;

export const HOOK_EVENT_NAMES = ["tool.before", "tool.after", "message.in", "message.out", "turn.start", "turn.end", "compact.before", "compact.after"] as const;

export const HookSchema = z.strictObject({
  id: EntryId,
  on: z.array(z.enum(HOOK_EVENT_NAMES)).min(1).max(HOOK_EVENT_NAMES.length),
  /** Exact tool names, or patterns with `*`. */
  tools: z.array(utf16(256, 1)).max(256).optional(),
  handler: HandlerName.optional(),
  /** Speaks Claude Code's hook protocol (§5.3). */
  command: Program.optional(),
  args: z.array(utf16(4096)).max(256).optional(),
  timeoutMs: z.number().int().min(1).max(600_000).optional(),
  /** `own-bot`: only the sessions of the bots this plugin's tree contributes (their conversations, side threads and
   *  the agents they start), enforced by the host before a hook is called; the OK card says so. */
  scope: PartScope.optional(),
  /** Only hears its events: what it answers is ignored, and it holds nothing up. A `message.out` observer is told each
   *  bot's reply once it is stored (with the bot and the session), so the replies keep streaming as they would with no
   *  hook (a hook that may rewrite a reply holds it until it ran). The OK says it sees and never says it changes. */
  observe: z.boolean().optional(),
  ...declares,
});

export const CommandSchema = z.strictObject({
  name: z.string().regex(COMMAND_NAME_RE),
  description: Text,
  args: JsonSchema.optional(),
  handler: HandlerName,
  key: utf16(64).regex(KEY_CHORD_RE).optional(),
  /** With `key`: the key binding asks for the key's release as well as its press (§5.4). The handler runs with
   *  `{ key: "down" }` when the chord goes down (a held key's repeats are no new press), once with `{ key: "up" }` when its
   *  key or one of its modifiers comes up, and with `{ key: "cancel" }` for a hold that ended with no release (`HoldPhase`).
   *  It runs only from its key, so it declares no `args`; its key is never a text-editing one (`TEXT_EDITING_KEYS`). */
  hold: z.boolean().optional(),
  runsOn: RunsOn.optional(),
  /** `own-bot`: a command inside the bot: the user runs it, and of the bots only the one its plugin holds. */
  scope: PartScope.optional(),
  ...declares,
});

export const TriggerSchema = z.strictObject({
  type: EntryId,
  title: Text,
  fields: JsonSchema.optional(),
  handler: HandlerName,
  ...declares,
});

/** One of a plugin's own turns that another plugin may take (§5.4 "Turns"): `<plugin id>/<name>`. */
export const TurnEntrySchema = z.strictObject({
  name: utf16(64, 1).regex(TURN_LOCAL_NAME),
  doc: Text,
});

export const ComputerProviderSchema = z.strictObject({
  id: EntryId,
  name: Text,
  auth: z.array(AuthSchema).max(16),
  handler: HandlerName,
  ...declares,
});

/** A cloud computer (§9.2): the folder names its provider, size and region; deleting a VM always asks. */
export const ComputerSchema = z.strictObject({
  provider: EntryId,
  name: utf16(63, 1).regex(COMPUTER_NAME_RE),
  size: utf16(128, 1),
  region: utf16(128, 1),
  image: utf16(512, 1).optional(),
  makeMain: z.enum(["ask", "no"]).optional(),
  onRemove: z.enum(["ask", "keep"]).optional(),
  ...declares,
});

export const ServiceSchema = z.strictObject({
  id: EntryId,
  name: Text.optional(),
  handler: HandlerName,
  runsOn: RunsOn.optional(),
  ...declares,
});

/** A `figures` entry: a bot's character on the person's phones. `page` is one module of the plugin's that draws it (built as a page of its own, with
 *  everything it needs inside); `handler` answers `{ bot }` with which character that bot has: `{ point, plugin, entry, field, name, about? }`, an entry of
 *  a point this plugin's own tree declares and the field of it that names the character's file, or null for none. The files are the ones that point lets
 *  an entry bring (its `files`). `about` (at most 16 KB) reaches the page as it is. */
export const FigureSchema = z.strictObject({
  id: EntryId,
  page: Path,
  /** The part of this plugin (its folder under `plugins/`) whose host has the handler; without it, this plugin's own. */
  plugin: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  handler: HandlerName,
  ...declares,
});

/** A `relays` entry (§8.3): a service, and whether its handler keeps sync mail (`putMail`, `takeMail`, `ackMail`): only
 *  a relay that says so is the memory mailbox, and only those count when MOSS asks how many mail relays are on. */
export const RelaySchema = z.strictObject({
  id: EntryId,
  name: Text.optional(),
  handler: HandlerName,
  runsOn: RunsOn.optional(),
  mail: z.boolean().optional(),
  ...declares,
});

// -------------------------------------------------------------------------------------------------
// The app's core points (§5.3, §5.5)
// -------------------------------------------------------------------------------------------------

export const ThemeEntrySchema = z.strictObject({ id: EntryId, file: Path, ...declares });
/** `app`: in a plugin with a bot, a table that translates other plugins' keys too, a part beside the bot (§5.5). */
export const LocaleEntrySchema = z.strictObject({ lang: LangTag, file: Path, app: z.boolean().optional(), ...declares });

/** A `skills` item: a glob, or one with its own scope (`own-bot`: inside the bot, for that bot alone). */
export const SkillEntrySchema = z.union([PathGlob, z.strictObject({ path: PathGlob, scope: PartScope.optional() })]);

/** A `ui` entry. It has exactly one of `component`, `web`, `style` or `hide` (§5.9); other fields are the spot's own
 *  (title, icon, opens…), which the spot catalog checks. */
export const UiSchema = z.object({
  spot: PointName,
  /** Defaults to the spot; required if the plugin fills one spot twice. */
  id: EntryId.optional(),
  key: utf16(256, 1).optional(),
  /** Position in a list spot; default 500, then plugin id. */
  order: z.number().int().min(0).max(1_000_000).optional(),
  when: z.object({
    bot: z.union([utf16(81, 1), z.array(utf16(81, 1)).min(1).max(256)]).optional(),
    surface: z.union([utf16(128, 1), z.array(utf16(128, 1)).min(1).max(64)]).optional(),
    os: z.array(Os).min(1).max(3).optional(),
    setting: z.record(SettingKey, z.unknown()).optional(),
    /** On `app.surface`: it is opened only while at least one of these `boolean` settings is on; a bot's counts when it is on for any bot. */
    anySetting: z.array(SettingKey).min(1).max(8).optional(),
    /** The kinds of session the entry shows for, where its spot offers `session` (a code-only panel: `"coding"`). */
    session: z.union([SessionKind, z.array(SessionKind).min(1).max(4)]).optional(),
  }).catchall(z.unknown()).optional(),
  component: ComponentName.optional(),
  /** The partition is prefixed with the plugin's id. */
  web: z.strictObject({ url: Url.optional(), entry: Path.optional(), partition: utf16(128, 1).regex(/^[A-Za-z0-9_-]+$/) }).optional(),
  /** A theme-format file; restyles what fills this spot or key (§5.5). */
  style: Path.optional(),
  hide: z.boolean().optional(),
  /** On `bot.tab` only: a layout patch for the bots `when.bot` names (`LayoutContributionSchema`), made on their tab
   *  after the bot's own layout and before the user's. Any plugin may add one; the user can switch it off. */
  layout: Path.optional(),
  /** With `hide` in a list spot: the one entry it hides, `<plugin-id>#<entry-id>` (or `<plugin-id>`: every entry that
   *  plugin has there). A list spot's `hide` with no `target` hides nothing. */
  target: utf16(300, 2).regex(/^[a-z][a-z0-9/-]*(#[a-z0-9][a-z0-9._-]*)?$/).optional(),
  window: z.strictObject({
    type: z.enum(["overlay", "window"]),
    alwaysOnTop: z.boolean().optional(),
    transparent: z.boolean().optional(),
    placement: z.partialRecord(Os, utf16(256, 1)).optional(),
    /** How the surface stands when the main window is in front: `stays` (the default) or `steps-aside` (it leaves the
     *  screen and comes back when another app is in front). */
    front: z.enum(["stays", "steps-aside"]).optional(),
    /** Accepted, and does nothing any more: a card that waits shows in the windows of MOSS and MOSS Code, never in a surface of its own. */
    cards: z.boolean().optional(),
    /** How the user summons it: `tap` (a four-finger tap on the trackpad, when the add-on is there). */
    summon: z.array(z.enum(["tap"])).max(1).optional(),
    /** `never`: the surface never takes the keyboard, whatever is clicked on it. */
    focus: z.enum(["never"]).optional(),
    /** The person moves it: it stands where they left it, with a place and a size kept for each display. `placement` is where it stands
     *  before that. It stays off another app's full screen and out of pictures of the screen unless it asks (`SurfaceRequest`). Not
     *  opened on Wayland, where no window may place itself or let clicks through. */
    moves: z.boolean().optional(),
    /** `apps`: it shows only while MOSS or MOSS Code runs, with their windows closed too, and goes when the person quits them. */
    with: z.enum(["apps"]).optional(),
  }).optional(),
  /** On an `app.tray` entry: the own surface (an `app.surface` entry id of this plugin) the menu item hides and shows. */
  toggles: EntryId.optional(),
  /** On an `app.tray` entry: a command of this plugin's (the core's `command.list`) the menu item runs. */
  command: utf16(128, 1).optional(),
  /** In a plugin with a bot: a part beside the bot, which follows the app's rules (any spot an ordinary plugin fills,
   *  `when.bot` any bots) and has its own switch, rather than one of the bot's tab (§5.5, the owner's rule of November
   *  14). Without it, a bot's plugin fills only what Bots offers, on its own tab. */
  app: z.boolean().optional(),
  ...declares,
}).catchall(z.unknown());

// -------------------------------------------------------------------------------------------------
// contributes
// -------------------------------------------------------------------------------------------------

/** The core points, by their `contributes` key, and each one's shape there. */
export const CORE_CONTRIBUTION_SCHEMAS = {
  /** Retired by spec revision 19 (§5.3 "There is no `bot` point", item 101): bots become engine data; lane BT moves each
   *  plugin's bot into a record once (protocol bots.ts), and the entry goes after the move. */
  bot: BotSchema,
  models: z.array(ModelSchema).max(64),
  mcpServers: z.record(utf16(64, 1).regex(/^[A-Za-z0-9_-]+$/), McpServerSchema),
  skills: z.array(SkillEntrySchema).max(1000),
  agents: z.array(z.union([Path, AgentDefSchema])).max(256),
  agentBackends: z.array(AgentBackendSchema).max(32),
  hooks: z.array(HookSchema).max(256),
  commands: z.array(CommandSchema).max(512),
  triggers: z.array(TriggerSchema).max(64),
  turns: z.array(TurnEntrySchema).max(64),
  computerProviders: z.array(ComputerProviderSchema).max(16),
  computer: ComputerSchema,
  relays: z.array(RelaySchema).max(16),
  notifiers: z.array(ServiceSchema).max(16),
  companions: z.array(ServiceSchema).max(16),
  figures: z.array(FigureSchema).max(4),
  themes: z.array(ThemeEntrySchema).max(256),
  locales: z.array(LocaleEntrySchema).max(512),
  ui: z.array(UiSchema).max(1000),
} as const;
export type CoreContributionKey = keyof typeof CORE_CONTRIBUTION_SCHEMAS;
export const CORE_CONTRIBUTION_KEYS = Object.keys(CORE_CONTRIBUTION_SCHEMAS) as CoreContributionKey[];

/** A value for a point another plugin declares (`"webhook.ingress": …`): one entry or a list of entries, each an
 *  object; it is checked against the point's schema when the point appears (§5.4). */
export const PluginPointValueSchema = z.union([z.record(z.string(), z.unknown()), z.array(z.record(z.string(), z.unknown())).max(1000)]);

export const ContributionsSchema = z.object({
  bot: CORE_CONTRIBUTION_SCHEMAS.bot.optional(),
  models: CORE_CONTRIBUTION_SCHEMAS.models.optional(),
  mcpServers: CORE_CONTRIBUTION_SCHEMAS.mcpServers.optional(),
  skills: CORE_CONTRIBUTION_SCHEMAS.skills.optional(),
  agents: CORE_CONTRIBUTION_SCHEMAS.agents.optional(),
  agentBackends: CORE_CONTRIBUTION_SCHEMAS.agentBackends.optional(),
  hooks: CORE_CONTRIBUTION_SCHEMAS.hooks.optional(),
  commands: CORE_CONTRIBUTION_SCHEMAS.commands.optional(),
  triggers: CORE_CONTRIBUTION_SCHEMAS.triggers.optional(),
  turns: CORE_CONTRIBUTION_SCHEMAS.turns.optional(),
  computerProviders: CORE_CONTRIBUTION_SCHEMAS.computerProviders.optional(),
  computer: CORE_CONTRIBUTION_SCHEMAS.computer.optional(),
  relays: CORE_CONTRIBUTION_SCHEMAS.relays.optional(),
  notifiers: CORE_CONTRIBUTION_SCHEMAS.notifiers.optional(),
  companions: CORE_CONTRIBUTION_SCHEMAS.companions.optional(),
  figures: CORE_CONTRIBUTION_SCHEMAS.figures.optional(),
  themes: CORE_CONTRIBUTION_SCHEMAS.themes.optional(),
  locales: CORE_CONTRIBUTION_SCHEMAS.locales.optional(),
  ui: CORE_CONTRIBUTION_SCHEMAS.ui.optional(),
}).catchall(PluginPointValueSchema);

// -------------------------------------------------------------------------------------------------
// The manifest
// -------------------------------------------------------------------------------------------------

export const HELPER_PERMISSIONS = ["accessibility", "screen-recording", "input-monitoring", "microphone", "camera",
  "calendars", "reminders", "contacts", "automation", "full-disk-access"] as const;

// -------------------------------------------------------------------------------------------------
// downloads: archives the engine fetches for the plugin when it first asks
// -------------------------------------------------------------------------------------------------

/** A download's name: what `api.downloads.status` and `fetch` take, and the folder under `/_x/<plugin id>/`. */
export const DOWNLOAD_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
/** The most downloads one plugin offers on one platform (an entry with no `platform` counts for every one). */
export const DOWNLOADS_MAX = 8;
/** The most downloads one plugin names in all (8 for each of the four platforms). */
export const DOWNLOADS_TOTAL_MAX = 32;
/** The most one archive may be, in bytes (its `size`). */
export const DOWNLOAD_MAX_BYTES = 256 * 1024 * 1024;
/** How an archive is unpacked: a zip, a gzipped tar, or `none` (one file, kept under its URL's last path segment). */
export const DOWNLOAD_UNPACK = ["zip", "tar.gz", "none"] as const;
export const DOWNLOAD_SHA256_RE = /^[0-9a-f]{64}$/;

/** One archive the engine fetches when the plugin first asks (`api.downloads.fetch`), checked against `sha256` and
 *  `size` before anything is unpacked, kept where no plugin's process can write, and served read-only to the plugin's
 *  own pages at `/_x/<plugin id>/<name>/`. A top-level plugin's only. `validateManifest` checks each field and names
 *  what it refuses. */
export const DownloadSchema = z.strictObject({
  /** An https URL, without a user name, a password or a fragment. Redirects are followed (on https). */
  url: utf16(4096, 1).regex(/^https:\/\/[^\s#]+$/).meta({ description: "An https URL, with no user name, password or fragment." }),
  /** The archive's SHA-256, 64 lowercase hex digits. */
  sha256: z.string().regex(DOWNLOAD_SHA256_RE),
  /** The archive's exact size in bytes, at most 256 MiB. */
  size: z.number().int().min(1).max(DOWNLOAD_MAX_BYTES),
  unpack: z.enum(DOWNLOAD_UNPACK),
  /** A folder inside the archive whose contents are served; the rest is left out. Not with `unpack: "none"`. */
  root: utf16(1024, 1).optional(),
  /** What its OK card line and the plugin's lists call it; the name when absent. */
  title: Text.optional(),
  /** The platforms it is for (`darwin-arm64`, `windows-x64`, `linux-x64`, `linux-arm64`); every one when absent. On
   *  another, the engine says it isn't for this computer, and its OK card doesn't name it. */
  platform: z.union([Platform, z.array(Platform).min(1).max(4)]).optional(),
});

/** Whether a download is for `platform` (every platform when it names none). */
export function downloadIsFor(d: { platform?: unknown }, platform: string): boolean {
  if (d.platform === undefined) return true;
  return Array.isArray(d.platform) ? d.platform.includes(platform) : d.platform === platform;
}
export const DownloadsSchema = z.record(utf16(32, 1).regex(DOWNLOAD_NAME_RE), DownloadSchema);

export const ManifestSchema = z.strictObject({
  /** An editor's hint (the JSON Schema's URL); ignored. */
  $schema: utf16(2048).optional(),
  manifest: z.literal(1),
  /** Required at top level; must equal the folder name. Children omit it. */
  id: TopPluginId.optional(),
  name: Text,
  /** Semver; default "0.0.0"; required to publish to an index; children inherit. */
  version: SemverVersion.optional(),
  description: Text.optional(),
  /** svg, png or webp, at most 256 KiB. */
  icon: Path.optional(),
  author: z.strictObject({ name: utf16(200, 1), url: LinkUrl.optional() }).optional(),
  license: utf16(100, 1).optional(),
  homepage: LinkUrl.optional(),
  /** Tool prefix (top level only); default = id; children share it; "moss" reserved. */
  namespace: utf16(40, 1).regex(NAMESPACE_RE).optional(),
  /** Plugin-API semver range; required when the plugin has code. */
  engines: z.strictObject({ moss: utf16(256, 1) }).optional(),
  /** Code runs only on these; default all. */
  platforms: z.array(Platform).min(1).max(4).optional(),
  /** Whole tree; off until the user confirms they are 18+. */
  adult: z.boolean().optional(),
  /** Children only; default true. */
  enabledByDefault: z.boolean().optional(),
  /** MOSS's own plugins only (the bundled `moss` tree): a plugin this build lists but can't run yet (`not-yet`),
   *  with a short reason key (what it waits for is in the owner's PARKED list). The registry never starts it (no host,
   *  no server, no hooks, no part, no tool, no capability in force) and refuses to switch it; its OK, switch and
   *  settings stay as they were. A plugin outside MOSS's tree carrying it is refused at validation. `note`: what it waits
   *  for, in the person's words (one line, up to 200 characters): the registry shows it as the plugin's reason in place of
   *  the fixed "not available in this build yet". */
  availability: z.strictObject({ status: z.literal("not-yet"), reason: utf16(40, 1).regex(/^[a-z0-9][a-z0-9-]*$/), note: Text.optional() }).optional(),
  /** Default "both"; covers mcpServers, skills, agents, hooks. `own-bot`: a bot plugin's own parts, only the sessions of
   *  the bots its tree contributes and the agents they delegate to (a server or hook may still say otherwise). */
  scope: z.union([Scope, z.literal("own-bot")]).optional(),
  /** From where all its MCP servers are used while a session is attached to another environment (a server's `place`, which wins). */
  place: PluginPlace.optional(),
  /** Only these Agent backends receive it, e.g. ["claude-code"]. */
  onlyBackends: z.array(EntryId).min(1).max(64).optional(),
  host: z.strictObject({
    entry: Path,
    /** bun = a worker in the plugin host; node = its own process. */
    runtime: z.enum(["bun", "node"]).optional(),
    /** A process of its own under Bun too (lane A's ask): for a plugin that signs requests with its secret and keeps
     *  it from other plugins' workers. A Node plugin always has one. */
    process: z.literal("own").optional(),
    /** It runs programs (ffmpeg on a file the user picked, the owner's video-editor test): its process may start any
     *  program and fork, fenced as its `stdio` servers are (its own data folder and temp folder, the files the user
     *  picked for it, its tree's network proxy, nothing more of the user's). Only with `process: "own"`; the OK card
     *  says so. `{ picks: "files" }` is the same with the person's picks left out of its fence: the files the user picks
     *  reach it through `files.*` only, as they reach any host half, and a pick never starts its process again; its
     *  programs work on copies in its own folders. */
    programs: z.union([z.literal(true), z.strictObject({ picks: z.literal("files") })]).optional(),
    /** Programs and folders of the user's outside the plugin sandbox (P5; the owner, 2026-11-15: "Yes, named on the
     *  card"). `programs`: what its host half runs OUTSIDE the sandbox through `api.outside.run`, with the user's own
     *  access (their sign-ins, their Keychain, their files, their network), each a bare name found on the user's PATH or
     *  an absolute path; only these leave the sandbox. `read`: folders of the user's (`~/…` or an absolute path) its
     *  host process reads, read only; `write`: folders it reads and writes. The OK card names every one with a warning; a change to a list asks for the
     *  OK again. A top-level plugin's only, or a child of the app's own trees (which has no card of its own; the build's
     *  copy judges that child alone as running outside). A program may also be a file of one of the plugin's own
     *  downloads, `download:<name>/<path>`: it runs only while the download's hash matched and the file is still the one
     *  checked; or, for the app's own plugins only, a file the build staged for the plugin's tree, `staged:<path>` (from
     *  the tree's top folder): it runs only from the build's verified copy, while every file of its folder still has
     *  the digest staging measured.
     *
     *  `servers`: the long-running programs its host half starts through `api.outside.serve`, each by `name` (at most one
     *  running per name) and its `program` (named as in `programs`). The engine starts each as the person, outside the
     *  sandbox, on a loopback port it picks, and its components may frame the pages it serves on this computer
     *  (`http://127.0.0.1:<port>/`). A server not listed here doesn't start. The OK card says so; a change asks again.
     *
     *  `spawns`: the programs its host half talks to through their standard input and output with `api.outside.spawn`, each
     *  by `name` (as a server's, and unique across `servers` and `spawns`: `outside.stop(name)` covers both) and its
     *  `program` (named as a server's is). The engine starts each as the person, outside the sandbox, keeps it running,
     *  and hands the host half its output and input as byte streams: no port, no token, no network grant. A spawn not
     *  listed here doesn't start. The OK card says so; a change asks again. */
    outside: z.strictObject({
      programs: z.array(utf16(1024, 1)).max(16).optional(),
      read: z.array(utf16(1024, 1)).max(16).optional(),
      write: OutsideWrite.optional(),
      servers: z.array(z.strictObject({ name: utf16(40, 1).regex(OUTSIDE_SERVER_NAME_RE), program: utf16(1024, 1) })).max(OUTSIDE_SERVERS_MAX).optional(),
      spawns: z.array(z.strictObject({ name: utf16(40, 1).regex(OUTSIDE_SERVER_NAME_RE), program: utf16(1024, 1) })).max(OUTSIDE_SPAWNS_MAX).optional(),
    }).optional(),
    /** Starts at once there (§5.2); otherwise only when needed. */
    start: RunsOn.optional(),
    /** Points the host serves (§5.4). */
    declares: DeclaresSchema.optional(),
  }).optional(),
  /** Components (§5.5). In an installed plugin `entry` is one built ES module of JavaScript. Its only bare imports are
   *  `CLIENT_BARE_IMPORTS` (React 19 and the UI API), which each layer provides once through an import map (lane E),
   *  and it imports no CSS. The client gets the layer's React whatever react the plugin ships. `css` lists the stylesheets its components wear, cleaned like a theme's CSS and loaded in
   *  each layer that mounts one of them, before them. An entry in TypeScript or TSX (a development folder, or a
   *  plugin shipped unbuilt) the registry builds into a cached module, with CSS imports moved into `css`, and the
   *  plugin's UI view names that module (`UiPluginView.clientEntry`).
   *
   *  `isolated: true` (default false) makes the plugin's own layer cross-origin isolated (`crossOriginIsolated`), so its
   *  components may use SharedArrayBuffer (multi-threaded ffmpeg.wasm and other threaded WebAssembly). It grants no reach: no
   *  network, no files, nothing for the OK card to say. The app serves every document and script of its schemes with
   *  `Cross-Origin-Embedder-Policy: credentialless` (no-cors cross-origin images and media from a declared host load without
   *  credentials and need no CORP), and sets `allow="cross-origin-isolated"` on the frames of plugins that ask for it, only. Sealed card frames, other plugins' parts in
   *  an isolated layer's spots and its own workers load as in any other layer (every app scheme sends the headers). */
  client: z.strictObject({ entry: Path, css: z.array(Path).max(32).optional(), isolated: z.boolean().optional() }).optional(),
  /** A native program the engine starts and supervises, which holds the OS permissions its plugin's programs need (§5.2):
   *  a macOS app in the plugin's folder (`bin["darwin-arm64"]`, a path ending in `.app`), started through Launch Services
   *  with `--socket <path> --data <folder>` (it writes its pid to `helper.pid` beside its socket) and stopped with
   *  SIGTERM. A top-level plugin's, or a child's of MOSS's own tree. `ipc` is `socket` (the default); `stdio`, and a
   *  `bin` for Linux or Windows, are refused at validation, saying what to use. `clients`: the other plugins its owner
   *  lets use it, by id. A plugin that uses another's helper names only `of`, the owner's id, and is given it while the
   *  owner lists it; one of MOSS's own may add `asks`, the helper's word for the one thing it needs macOS's yes for: the
   *  helper has macOS ask at the person's press on Connect, never by itself. `identifier`: the app's bundle identifier, keyed like `bin`, which a release signs the app under
   *  and checks against its Info.plist. MOSS's own plugins alone may name `part` instead of `bin`: a part built into
   *  MOSS's own app that holds the same permissions already, so the person grants them once; `before` is then where the
   *  plugin's own app was, in its folder, and an old copy still running from there is ended. */
  helper: z.strictObject({
    bin: z.partialRecord(Platform, Path).optional(),
    identifier: z.partialRecord(Platform, utf16(255, 1)).optional(),
    permissions: z.array(z.enum(HELPER_PERMISSIONS)).max(HELPER_PERMISSIONS.length).optional(),
    ipc: z.enum(["socket", "stdio"]).optional(),
    clients: z.array(utf16(200, 1)).max(16).optional(),
    of: utf16(200, 1).optional(),
    asks: utf16(32, 1).optional(),
    part: utf16(32, 1).optional(),
    before: Path.optional(),
  }).optional(),
  /** They gate the plugin API; they are not containment (§5.4). */
  capabilities: z.array(utf16(300, 1)).max(256).optional(),
  settings: z.record(SettingKey, SettingSchema).optional(),
  /** What the person does before it works, one step each (`url`: the page it is done on): a numbered list on its own page. */
  guide: z.array(z.strictObject({ text: Text, url: Url.optional() })).min(1).max(16).optional(),
  /** Sign-ins for the plugin's own service (§5.1). */
  auth: z.array(AuthSchema).max(32).optional(),
  /** Runs add-ons of its own, in a format it chooses (§5.4). */
  addons: z.strictObject({ description: Text }).optional(),
  /** Archives the engine fetches for it when it first asks (`DownloadSchema`), by name; at most 8. Top level only. */
  downloads: DownloadsSchema.optional(),
  /** Folders of the plugin's own that hold a runtime which runs code the bot writes (a REPL, a script engine), at
   *  most 8. A release's import scan lets three loads through in these folders only: `import()` of a computed
   *  specifier, `createRequire()`, and a Worker started from a path or URL; every other check stays. Each folder is
   *  committed files or the output of a pinned, hash-checked fetch the release makes (the release scripts refuse any
   *  other). The OK card and the plugin's Settings page say "Runs code the bot writes"; adding it asks again. */
  botCode: z.array(Path).min(1).max(8).optional(),
  contributes: ContributionsSchema.optional(),
  /** Written by MOSS's release build (`buildPluginForShipping`, core `registry/ship.ts`), never by hand: `host.entry`,
   *  `client.entry` and each program a `stdio` server or agent backend runs with `bun` or `node` name built ES modules
   *  of JavaScript, with their dependencies bundled in and a client's CSS listed in `client.css`. Honoured only in a
   *  bundled tree (`moss`, `alpha`), whose bytes the signed core's manifest pins; any other plugin that says it is
   *  refused (`built_not_bundled`). It spares the registry a rebuild, never a check: the registry scans every client
   *  entry at load, built or not. */
  built: z.literal(true).optional(),
  /** A hint; the OK shows the core's own record (§5.6). */
  generated: z.strictObject({
    from: z.enum(["mcp-config", "mcp-url", "skill-folder", "agent-file", "claude-plugin", "winter"]),
    by: z.enum(["user", "bot", "migration"]),
    at: utf16(64, 1),
  }).optional(),
});

/** The tool names a server's `tools` record may hold. */
export function isToolKey(name: string): boolean {
  return name === "*" || (TOOL_NAME_RE.test(name) && !name.includes("__"));
}
