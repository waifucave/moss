// MOSS protocol area: plugins (spec §5.1–§5.6, §5.9, §6.8). Owner: lane B (plan §4: the registry B-M1, the plugin
// host and its API B-M2, getting plugins in B-M3).
//
// The registry's view for clients (Settings, the plugin index browser, `moss plugin …`), commands for any client
// (`command.list`, `command.run`, §5.4), and the plugin host's channel to the daemon (§5.2). A plugin's own manifest,
// formats and catalogs are the plugin SDK's (`@waifucave/moss-plugin-sdk`); here a manifest travels as JSON.
import { z } from "zod";
import { utf16 } from "./strings";
import {
  AnyPluginId, BotId, KeyFromView, KeyRenewsOnView, SignInRecordId, Caller, MAX_CHILD_PLUGINS, CardId, ChangeResult, ComputerName, Empty, HostProcess, Ok, PluginPlace, Scope, SemverVersion, Text,
  SessionId, SessionKind, Timestamp, TopPluginId, TreeHash,
} from "./common";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

// -------------------------------------------------------------------------------------------------
// Shapes
// -------------------------------------------------------------------------------------------------

/** What Settings shows for each plugin, with the reason (§5.1 "States"). */
export const PLUGIN_STATES = ["found", "refused", "invalid", "off", "waiting", "running", "stopped"] as const;
export const PluginState = z.enum(PLUGIN_STATES);
/** The reason the registry gives a plugin of MOSS's own that this build can't run yet (its manifest's
 *  `availability: { status: "not-yet" }`): its state is `off`, and it can't be switched. */
export const NOT_AVAILABLE_YET = "not available in this build yet";
export type PluginState = z.infer<typeof PluginState>;

/** Where a plugin's folder came from. `wrapped` is a plugin the core generated around a bare item (§5.1). */
export const PluginSource = z.enum(["bundled", "index", "npm", "local", "wrapped", "dev"]);
export type PluginSource = z.infer<typeof PluginSource>;

/** What the core wrapped into a plugin (§5.1 "wrapped automatically"). */
export const WRAP_KINDS = ["mcp-config", "mcp-url", "skill-folder", "agent-file", "claude-plugin"] as const;
export const WrapKind = z.enum(WRAP_KINDS);
export type WrapKind = z.infer<typeof WrapKind>;

/** Who wrote it, from the core's own record (§5.6); the manifest's `generated.by` is only a hint. */
export const PluginProvenance = z.object({
  by: z.enum(["user-app", "user-terminal", "bot", "migration", "found", "bundled", "plugin"]),
  at: Timestamp,
  bot: BotId.optional(),
  /** `by: "plugin"`: the plugin whose component asked for the install (`plugins.install`); its OK card names it. */
  plugin: AnyPluginId.optional(),
  /** A plugin the core generated around a bare item: what it was, and the parts of it MOSS has no point for yet,
   *  which stay in the folder unused and which the OK names (§5.1). The core's own record, never the manifest's.
   *  `network: "any"`: the owner's ruling for a server the user brought (2026-11-10, §5.3): its local servers and hooks
   *  reach any host, fenced for files as any plugin, until its manifest declares `network:` hosts, when it is held to
   *  them like any other. The OK says so, `plugin.get` shows it, and the fence reads it: one fact.
   *  `reads`: a pasted stdio server's own folders in the user's home (its script's folder, and the `node_modules` and
   *  `package.json` above it up to its project; never a `.git` or an `.env`), opened to its servers READ-ONLY
   *  (the controller's ruling on acceptance step 31's finding B), re-checked by the fence at each start; `unreadable`:
   *  files its config names that can't be opened (the OK says why and how to fix it). */
  wrapped: z.object({
    from: WrapKind, unused: z.array(utf16(200, 1)).max(64).optional(), network: z.literal("any").optional(),
    reads: z.array(utf16(4096, 1)).max(32).optional(), unreadable: z.array(utf16(4096, 1)).max(8).optional(),
  }).optional(),
  /** Installed from a plugin index (§5.1): which one, and the version. Its updates come from that index. */
  index: z.object({ url: z.string().url(), version: SemverVersion }).optional(),
  /** Installed from npm (§5.1): the package and version, unpacked as it is (no install scripts, no dependencies). */
  npm: z.object({ name: utf16(214, 1), version: SemverVersion }).optional(),
  /** Somebody other than the person asked for it, through the person's own door (an agent's `Suggest`, a bot's settings tools): who, by the name
   *  the person knows it by, and why, in its own words. `about`: what the official MCP registry says of it and of who published it.
   *  `asked`: the person told them to. Its OK card and its page say so, never that the person added it. */
  wanted: z.object({ by: utf16(200, 1), why: utf16(300, 1).optional(), about: z.array(utf16(400, 1)).max(4).optional(), asked: z.literal(true).optional() }).optional(),
});
export type PluginProvenance = z.infer<typeof PluginProvenance>;

/** A connector MOSS knows by itself (`plugin.connector.list`): a maker's own MCP server on the web. */
const SmallPng = utf16(65_536, 1).regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const KnownConnector = z.object({
  id: utf16(64, 1), name: utf16(80, 1),
  /** The maker's own address, as `plugin.install` takes it. */
  address: utf16(500).url(),
  /** What it is for, one plain sentence. */
  about: utf16(200, 1),
  /** What the maker asks for once it is added. */
  access: z.enum(["sign-in", "key", "none"]),
  /** What has to be so at the maker's first, one sentence for the person. */
  limit: utf16(200, 1).optional(),
  /** The maker's page the address was read on, and the day it was read. */
  docs: utf16(500).url(), read: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The plugin it is already added as, whatever its state. */
  plugin: AnyPluginId.optional(),
  /** Its maker's logo as MOSS ships it, never one the service sent: a small PNG in base64, at most 64 KiB so. Without one its first letter stands for it. */
  picture: SmallPng.optional(),
});
export type KnownConnector = z.infer<typeof KnownConnector>;

/** Something MOSS reaches by a part of its own tree that is off until the person connects it (`plugin.connector.list`): one of their own apps on this Mac, or a
 *  service that takes only an app of their own (`setUp`). */
export const KnownPart = z.object({
  id: utf16(64, 1), name: utf16(80, 1), about: utf16(200, 1),
  /** What macOS will ask for at the press, one sentence for the person. */
  asks: utf16(500, 1),
  /** The part, as `plugin.install` takes it (`{ from: "part", id }`), and whether it is on. */
  plugin: AnyPluginId, on: z.boolean(),
  /** The person has something to do first: its own page says what (the manifest's `guide`), and it is switched on there. */
  setUp: z.literal(true).optional(),
  /** Its picture, as a `KnownConnector`'s; of one of the person's own apps, the icon that app has on this Mac. */
  picture: SmallPng.optional(),
});
export type KnownPart = z.infer<typeof KnownPart>;

/** Worked out from the manifest, never declared (§5.3). */
export const PluginClass = z.enum(["data", "web", "code"]);
export type PluginClass = z.infer<typeof PluginClass>;

/** One finding of the plugin SDK's validator (`validateManifest`, `moss plugin validate --json`). `refuses` says
 *  what the finding stops: the whole plugin, one contribution (a key of `contributes`), one entry of it, or nothing
 *  (a warning). `path` is a JSON pointer into the file. */
export const ValidationIssue = z.object({
  severity: z.enum(["error", "warning"]),
  refuses: z.enum(["plugin", "contribution", "entry", "none"]),
  code: utf16(64, 1),
  message: utf16(2000),
  file: utf16(1024),
  path: utf16(1024),
});
export type ValidationIssue = z.infer<typeof ValidationIssue>;

export const PluginSummary = z.object({
  id: AnyPluginId,
  /** Set for a child plugin (`<parent>/<folder>`). */
  parent: TopPluginId.optional(),
  name: Text,
  /** The manifest's description, for a list's one line (the Plugins page). */
  description: Text.optional(),
  /** Its manifest's icon, a path inside its folder, for the Plugins page's lists (served by the app as a picture only). */
  icon: utf16(4096).optional(),
  version: utf16(256),
  state: PluginState,
  /** Why it is in that state: "waiting for `pill.target`", "plugin stopped: …". */
  reason: utf16(2000).optional(),
  waitingFor: z.array(utf16(256)).max(64).optional(),
  enabled: z.boolean(),
  source: PluginSource,
  class: PluginClass,
  treeHash: TreeHash.optional(),
  /** Tool prefix: `mcp__<namespace>__<Tool>` (§6.7). Children share their top-level plugin's. */
  namespace: utf16(40),
  /** The manifest's scope (§5.1); `own-bot`: a bot plugin's own parts, its own bot's sessions and their agents only. */
  scope: z.union([Scope, z.literal("own-bot")]),
  /** Where its servers are used from by a session attached to another environment, in effect now: the person's choice (`plugin.setPlace`), else what the plugin
   *  says, else what MOSS knows of the server. Only on a plugin with a server that runs on a device of the person's; the choice means nothing for any other. */
  place: PluginPlace.optional(),
  adult: z.boolean(),
  children: z.array(AnyPluginId).max(MAX_CHILD_PLUGINS),
  /** The small labels for what it brings (Bot, Tools, App page…), from its contributions; a top-level plugin's include its
   *  children's, a child's are its own. The one derivation is the plugin SDK's `contributionLabels`. */
  labels: z.array(utf16(40)).max(40).optional(),
  /** What the person does once, by hand, before it works, for a client that can't read its manifest (a phone's Settings): its steps, the id its
   *  connector has on a card (`access.row`, after `connector:`), and `signIn` where a sign-in follows. That one ends on this environment. */
  setUp: z.object({
    steps: z.array(z.object({ text: Text, url: utf16(4096).url().optional() })).min(1).max(16),
    connector: utf16(64, 1), signIn: z.literal(true).optional(),
  }).optional(),
  /** One of the person's own apps on this Mac: macOS asks here, on this environment, before it works. */
  macAsks: z.literal(true).optional(),
  /** A development folder (§5.6), on this computer only. */
  dev: z.boolean(),
  /** Its removal stopped part-way (the "removing" mark is kept for this install): it is switched off, and removing it again finishes the job. */
  partlyRemoved: z.literal(true).optional(),
  /** A plugin with a bot and parts beside it (§5.5, the owner's rule of November 14): their own switch (`plugin.setEnabled`
   *  with `part: "app"`), and what they are (a `ui` entry's spot, else its point: `sidebar.app`, `mcpServers`, `skills`). */
  parts: z.object({ app: z.object({ enabled: z.boolean(), has: z.array(utf16(256)).max(64), /** The bot's name (its `en` text), for the switch's words. */ bot: utf16(200).optional() }) }).optional(),
});
export type PluginSummary = z.infer<typeof PluginSummary>;

export const PluginDetail = PluginSummary.extend({
  /** The manifest as read (JSON with comments removed); the plugin SDK types it. */
  manifest: z.record(z.string(), z.unknown()),
  provenance: PluginProvenance,
  /** The capabilities the user GRANTED, not the ones the manifest declares (those are `manifest.capabilities`): what
   *  its OK covers, empty before the OK, after a refusal or a block. A client gates on this (lane F's message text). */
  capabilities: z.array(utf16(256)).max(256),
  /** The hosts its components can reach (§5.3). */
  networkHosts: z.array(utf16(256)).max(256),
  helperPermissions: z.array(utf16(64)).max(16),
  issues: z.array(ValidationIssue).max(500),
  /** Its last log lines (`logs/plugins/<id>.log`), shown when it stopped. */
  logTail: z.array(utf16(4000)).max(200),
  /** Computers ticked for `chosen` and for its local servers (§5.2, §9.1), by server name; `*` is its host half. */
  computers: z.record(z.string(), z.array(ComputerName)).optional(),
  /** The computer the OK this computer holds for the plugin came from, when it was carried with the synced plugin list
   *  and not given here ("OK'd on <computer>"); absent for an OK given on this computer. */
  okFrom: ComputerName.optional(),
  pinned: z.boolean(),
});
export type PluginDetail = z.infer<typeof PluginDetail>;

/** Where to install a plugin from (§5.1). Installing only downloads a folder into the plugins directory. */
const IndexSource = z.object({ from: z.literal("index"), id: TopPluginId, version: SemverVersion.optional(), index: z.string().url().optional() });
const NpmSource = z.object({ from: z.literal("npm"), name: utf16(214, 1), version: utf16(256).optional() });

export const InstallSource = z.discriminatedUnion("from", [
  IndexSource,
  NpmSource,
  z.object({ from: z.literal("folder"), path: utf16(4096, 1) }),
  /** A bare item that the core wraps into a plugin (§5.1): a pasted MCP config, an MCP URL, a skill folder, an agent
   *  file or a Claude Code plugin folder. */
  z.object({ from: z.literal("wrap"), kind: WrapKind, value: utf16(1_000_000, 1) }),
  /** A part of MOSS's own tree that is off until the person connects it (`plugin.connector.list`'s `parts`): its card says what macOS will ask. */
  z.object({ from: z.literal("part"), id: AnyPluginId }),
]);
export type InstallSource = z.infer<typeof InstallSource>;

/** A command for the palette (§5.4): a plugin's public function, run as `<namespace>.<name>`. */
export const CommandView = z.object({
  name: utf16(128, 3),
  pluginId: AnyPluginId,
  description: Text,
  /** JSON Schema for its `args`. */
  args: z.record(z.string(), z.unknown()).optional(),
  /** Its default shortcut; a core shortcut or the user's own binding wins (§5.4). */
  key: utf16(64).optional(),
  /** What the core made of `key` here: bound, taken by the app, too bare to bind, or shared with another command. */
  keyState: z.discriminatedUnion("state", [
    z.object({ state: z.literal("bound"), chord: utf16(64) }),
    z.object({ state: z.literal("app"), what: utf16(64) }),
    z.object({ state: z.literal("bare") }),
    z.object({ state: z.literal("clash"), with: z.array(utf16(128)).max(64) }),
  ]).optional(),
  /** Its key binding asks for the key's release too (§5.4 `hold`): run only from its key, with `{ key: "down" | "up" | "cancel" }`. */
  hold: z.literal(true).optional(),
  runsOn: z.enum(["each", "main", "chosen"]).optional(),
});
export type CommandView = z.infer<typeof CommandView>;

/** An extension point, for Settings and for `Glossary` (§6.8): shape, schemas, occupants, waiting entries. */
export const PointView = z.object({
  name: utf16(128, 1),
  shape: z.enum(["single", "list", "keyed"]),
  /** `core` for the core's points (§5.3); otherwise the declaring entry. */
  declaredBy: z.union([z.literal("core"), z.object({ pluginId: AnyPluginId, entry: utf16(256) })]),
  spot: z.boolean(),
  fields: z.record(z.string(), z.unknown()).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  occupants: z.array(z.object({ pluginId: AnyPluginId, entry: utf16(256) })).max(1000),
  waiting: z.array(z.object({ pluginId: AnyPluginId, entry: utf16(256) })).max(1000),
  /** Filling it replaces UI we ship (§6.8). */
  replacesShipped: z.boolean(),
  private: z.boolean(),
  deprecated: Text.optional(),
  doc: Text.optional(),
});
export type PointView = z.infer<typeof PointView>;

/** An entry of a one-at-a-time point by its plugin and entry id (§5.4 "One at a time"). */
export const ActiveFillerRef = z.object({ pluginId: AnyPluginId, entryId: utf16(256, 1) });
/** A one-at-a-time point as Settings' picker shows it: its title, its fillers (the entries of plugins on and running,
 *  in the registry's order), the one active, and the user's choice when they made one (when it isn't the active one,
 *  it isn't running and the default stands in). */
export const OneAtATimeView = z.object({
  point: utf16(128, 1),
  title: Text,
  declaredBy: z.union([z.literal("core"), AnyPluginId]),
  fillers: z.array(z.object({ pluginId: AnyPluginId, entryId: utf16(256, 1), name: utf16(200) })).max(1000),
  active: ActiveFillerRef.optional(),
  chosen: ActiveFillerRef.optional(),
});
export type OneAtATimeView = z.infer<typeof OneAtATimeView>;

/** One of a plugin's settings as Settings shows it (§5.4 "Settings", review S16): the manifest's field and its value.
 *  A `secret` field never carries its value over the wire, only whether one is stored. */
export const PluginSettingView = z.object({
  key: utf16(128, 1),
  type: z.enum(["string", "number", "boolean", "enum", "color", "secret"]),
  title: Text,
  description: Text.optional(),
  scope: z.enum(["account", "device", "bot"]),
  required: z.boolean(),
  /** The plugin's own state: still readable and writable by it, never listed in Settings (the manifest's `hidden`). */
  hidden: z.literal(true).optional(),
  /** An `enum` field's choices, as the manifest lists them: a value, or a value with its title (lane F's ask). */
  options: z.array(z.union([utf16(256, 1), z.object({ value: utf16(256, 1), title: Text })])).max(256).optional(),
  /** A `string` field whose choices the plugin names when asked: `settings.choices` with the list `plugin:<id>.<key>`. */
  choices: z.literal(true).optional(),
  /** A bot's value about how it looks: shown on its look page. */
  about: z.enum(["look"]).optional(),
  /** Another of the bot's settings, which this one depends on, is at its default: this one means nothing now, and isn't shown. */
  idle: z.literal(true).optional(),
  /** Read with no bot named, a bot's `boolean`: it is on for a bot that is there. */
  someBot: z.literal(true).optional(),
  /** A `number` field's bounds, as the manifest sets them. */
  min: z.number().optional(),
  max: z.number().optional(),
  /** The value in effect: the user's, else the manifest's default. Never there for a `secret` field. */
  value: z.unknown().optional(),
  /** The user set it; for a `secret` field, a value is stored. */
  set: z.boolean(),
  /** A changed default waits for the user's OK (§5.6). */
  defaultPending: z.boolean().optional(),
  /** The page of Settings it stands on in place of its plugin's own (the manifest's `page`). */
  page: utf16(32, 1).optional(),
  /** Its value feeds what the plugin runs or reaches (a host, a server's arguments or environment, a hook's): the
   *  user's change to it asks on a sealed card first. */
  asks: z.literal(true).optional(),
});
export type PluginSettingView = z.infer<typeof PluginSettingView>;

/** One of a plugin's sign-ins (§5.1 "Sign-ins"), by its place in the manifest's `auth` list. */
export const PluginAuthView = z.object({
  index: z.number().int().min(0).max(31),
  method: z.enum(["api-key", "oauth-pkce", "custom", "core"]),
  /** The service it is for, where the plugin signs in to several ("Google Calendar"). */
  name: utf16(80, 1).optional(),
  /** The secret it fills. */
  secret: utf16(64).optional(),
  state: z.enum(["signed-out", "signed-in", "expired", "refreshing", "failed"]),
  /** Who is signed in, when the service says (an email, an account name). */
  account: utf16(320).optional(),
  reason: utf16(2000).optional(),
  /** Where the stored key or token was written, when another computer wrote it (key sync). */
  from: KeyFromView.optional(),
  /** For a synced sign-in: which computer renews it, and whether that is this one. */
  renewsOn: KeyRenewsOnView.optional(),
});
export type PluginAuthView = z.infer<typeof PluginAuthView>;

/** What the app's plugin runtime (lane E) needs to mount one plugin's UI: its layer's origin, its client module, its
 *  `ui` entries as the manifest has them, and its themes and string tables. Assets are served by hash (§5.1); URLs
 *  are the app runtime's scheme, which the daemon fills from `assetBase`. */
/** What a layer needs of a plugin (lane E's asks). The registry always sends `source`, `enabledAt`, `capabilities`,
 *  `css` and `networkHosts`; a view without them (an older daemon, a test's fake) means none of each. */
/** Files that come with a plugin's entries on a point that declares them (`files` on a point's declaration, the SDK's
 *  `catalogs/data-files.ts`): a folder of the plugin's (relative to `assetBase`, `""` for its root) whose files of the
 *  listed kinds, that folder and below, the app serves to every layer, each as its kind's one fixed, inert media type
 *  (`json`, `binary`, `image`, `audio`, `text`), with a cap the core already clamped. Only for active entries of a
 *  running declaration. */
export const DataFilesView = z.object({
  folder: utf16(4096),
  kinds: z.array(z.object({
    ext: z.array(utf16(32, 2)).max(16),
    type: z.enum(["json", "binary", "image", "audio", "text"]),
    maxBytes: z.number().int().min(1).max(128 * 1024 * 1024),
  })).max(16),
});
export type DataFilesView = z.infer<typeof DataFilesView>;

export const UiPluginView = z.object({
  pluginId: AnyPluginId,
  /** The manifest's name. */
  name: Text,
  treeHash: TreeHash,
  /** Where it came from (§5.5 rule 5: a bundled entry yields to none). */
  source: PluginSource.optional(),
  /** When it was last enabled, for rule 6's "the most recently enabled wins". */
  enabledAt: Timestamp.optional(),
  /** Its capabilities as the user OK'd them, which the layer's plugin API gates by (lane E's `needs`). */
  capabilities: z.array(utf16(300, 1)).max(256).optional(),
  /** Its stylesheets (`client.css`), cleaned, as asset paths under `assetBase`. */
  css: z.array(utf16(4096, 1)).max(32).optional(),
  /** The hosts its `network:` capabilities declare, for the layer's CSP and `Connection-Allowlist`. */
  networkHosts: z.array(utf16(300, 1)).max(256).optional(),
  /** For a bot's plugin: the bot's name, the theme its tab wears (one of `themes`) and the layout file its tab is
   *  arranged by (a file in its folder). `userLayout` is the user's own layout for the tab (the user layer's `layout`, a
   *  layout file's JSON), which the app makes last, over the bot's and any plugin's patches. */
  bot: z.object({ name: Text, theme: utf16(4096).optional(), layout: utf16(4096).optional(), userLayout: utf16(4096).optional() }).optional(),
  /** The files that come with its entries on points that declare them (`DataFilesView`). */
  dataFiles: z.array(DataFilesView).max(64).optional(),
  /** The layer's origin label: the id with `/` written `--` (§5.5). Everything under `moss` shares `moss`. */
  layer: utf16(128),
  /** Its picture for lists (the Plugins page): the manifest's `icon` (svg, png or webp), a file in its folder, which
   *  the app serves as an image only (`/_t/`). */
  icon: utf16(4096).optional(),
  assetBase: utf16(2048),
  /** The built ES module the layer loads (`CLIENT_BARE_IMPORTS` only as bare imports), under `assetBase`: the
   *  manifest's `client.entry` when it is JavaScript. A TypeScript or TSX one is `clientBuild`. */
  clientEntry: utf16(4096).optional(),
  /** The manifest's `client.isolated`, present only when true: the plugin's layer is cross-origin isolated (SharedArrayBuffer). */
  isolated: z.literal(true).optional(),
  /** Present only when true: the plugin declares servers of its own (`host.outside.servers`), so its layer's frames may
   *  show the pages they serve on this computer's loopback. */
  servesPages: z.literal(true).optional(),
  /** The registry's load-time build of a TypeScript or TSX `client.entry` (core `registry/client-builds.ts`), once it
   *  has landed: the folder it is in (outside the plugin's), the module's name there, and its SHA-256 (hex), which the
   *  app checks before serving the file on the plugin's own layer origin. Absent while it builds. */
  clientBuild: z.object({ base: utf16(4096), file: utf16(64), sha256: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
  /** The archives its manifest names (`downloads`), each with the SHA-256 pinned now and the engine's folder for that
   *  pin (outside the plugin's): the app serves that folder's files at `/_x/<plugin id>/<name>/` on the plugin's own
   *  layer origin once the engine has placed it, and never a folder of another hash. */
  // This computer's only: a plugin offers at most 8 on any one platform (the SDK's DOWNLOADS_MAX).
  downloads: z.array(z.object({ name: utf16(32, 1), sha256: z.string().regex(/^[0-9a-f]{64}$/), folder: utf16(4096, 1) })).max(8).optional(),
  /** A bundled plugin's placed folders (the engine's registry/placed.ts): a folder its build staged from another project
   *  (an editor's web build, a server), relative to `assetBase`, and where the engine's copy of the build keeps it (outside
   *  the staged copy, read-only to every runner). The app serves a file under `folder` from `at`, as it serves `assetBase`'s. */
  placed: z.array(z.object({ folder: utf16(1024, 1), at: utf16(4096, 1) })).max(32).optional(),
  ui: z.array(z.record(z.string(), z.unknown())).max(500),
  themes: z.array(z.object({ id: utf16(128), file: utf16(4096) })).max(100),
  locales: z.array(z.object({ lang: utf16(35), file: utf16(4096) })).max(200),
  /** Bots whose tabs it dresses (`when.bot`, or the user's ticks, §5.5); `all` includes bots added later. */
  bots: z.union([z.literal("all"), z.array(BotId)]),
});
export type UiPluginView = z.infer<typeof UiPluginView>;

/** A development folder (§5.6): reloads on every change without asking, on this computer only, off after 24 hours
 *  unless renewed. */
export const DevFolderView = z.object({
  path: utf16(4096),
  pluginId: AnyPluginId.optional(),
  addedAt: Timestamp,
  expiresAt: Timestamp,
  lastReloadAt: Timestamp.optional(),
});

/** An index the user added (§5.1): a plain list of plugins at an https URL, unsigned (the owner's ruling, 2026-11-13). */
export const IndexView = z.object({
  url: z.string().url(),
  name: utf16(256).optional(),
  /** When its last good copy was taken. */
  lastCheckedAt: Timestamp.optional(),
  /** Why the last fetch failed; its last good copy is still used. */
  error: utf16(300).optional(),
});

export const IndexEntryView = z.object({
  id: TopPluginId,
  index: z.string().url(),
  name: Text.optional(),
  description: Text.optional(),
  versions: z.array(z.object({ version: SemverVersion, hash: TreeHash })).max(1000),
  installed: SemverVersion.optional(),
  adult: z.boolean().optional(),
});

/** `Glossary` (§6.8) as the bridge serves it to an ACP agent (§9.3): searches and loads in one call. */
export const GlossaryItem = z.object({
  name: utf16(256),
  kind: z.enum(["tool", "skill", "agent", "plugin", "point"]),
  description: utf16(4000),
  pluginId: AnyPluginId.optional(),
});
export const GlossaryLoaded = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool"), name: utf16(256), inputSchema: z.record(z.string(), z.unknown()) }),
  z.object({ kind: z.literal("skill"), name: utf16(256), instructions: utf16(200_000) }),
  z.object({ kind: z.literal("agent"), name: utf16(256) }),
  z.object({ kind: z.literal("missing"), name: utf16(256) }),
]);

// -------------------------------------------------------------------------------------------------
// Methods: clients
// -------------------------------------------------------------------------------------------------

const IdParams = z.object({ id: AnyPluginId });

/** A picked file's token (lane G's pickers): `grant:` and a UUID, bound to one plugin, never a path. */
export const GrantToken = z.string().regex(/^grant:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const GrantKind = z.enum(["file", "folder"]);
/** `read`: picked to open. `write`: picked to save (that one file) or as an export folder; reads too. */
export const GrantAccess = z.enum(["read", "write"]);
export const PluginGrantView = z.object({ token: GrantToken, path: utf16(4096, 1), kind: GrantKind, access: GrantAccess, addedAt: Timestamp });
export type PluginGrantView = z.infer<typeof PluginGrantView>;

// -------------------------------------------------------------------------------------------------
// The tool setting (spec revision 19, §6.7, item 103, G10; owner lane TS, shapes pinned by lane SP)
// -------------------------------------------------------------------------------------------------

/** What the user sets for each plugin tool, beside its permission (always block, ask, always allow), in one list
 *  (`tool.permissions`): `off` (no bot or agent sees it), `on-demand` (found and loaded through `Glossary`, or an ACP
 *  agent's own tool search when it has one) or `always` (preloaded). Not the engine's built-in shell and file tools. */
export const TOOL_AVAILABILITIES = ["off", "on-demand", "always"] as const;
export const ToolAvailability = z.enum(TOOL_AVAILABILITIES);
export type ToolAvailability = z.infer<typeof ToolAvailability>;

/** The default with no value stored: what the plugin declares (`tools` in its server's manifest entry): `preload` is
 *  always on, `on-demand` is on demand. */
export function defaultAvailability(declared: "preload" | "on-demand"): ToolAvailability {
  return declared === "preload" ? "always" : "on-demand";
}

export const ToolSettingsChangedEvent = coreEvent("tool_settings_changed", {
  server: utf16(256, 1),
  /** One tool, or absent for several or every tool the plugin lists now. */
  tool: utf16(256, 1).optional(),
  permission: z.enum(["allow", "ask", "deny"]).optional(),
  availability: ToolAvailability.optional(),
});

export const PLUGINS_METHODS = {
  pluginList: defineMethod({
    name: "plugin.list", owner: "B", roles: ["app", "cli", "remote"],
    params: z.object({ /** Another environment's own; without it, this one's. */ computer: ComputerName.optional() }),
    /** `adultConfirmed`: the user already confirmed they are 18 or older (§5.7), so Settings needn't ask again before an
     *  adult plugin is switched on (lane F's ask). The registry always sends it; absent reads as not confirmed. */
    /** `computer`: the environment that answered, where one was asked for by name. An older MOSS leaves it out: what it lists is its own. */
    result: z.object({ plugins: z.array(PluginSummary), adultConfirmed: z.boolean().optional(), computer: ComputerName.optional() }),
    doc: "Every plugin and child plugin on this computer, with its state and reason, and whether the user confirmed they are 18 or older.",
  }),
  pluginGet: defineMethod({
    name: "plugin.get", owner: "B", roles: ["app", "cli", "remote"],
    params: IdParams.extend({ logTail: z.literal(true).optional() }), result: z.object({ plugin: PluginDetail }),
    doc: "One plugin: its manifest, provenance, capabilities, hosts, findings and last log lines.",
  }),
  pluginSetEnabled: defineMethod({
    /** Switching a `found` plugin on is a sensitive change (§5.5; F-M2's review, S2): it raises the plugin's sealed OK
     *  card (`{ applied: false, card }`) and never loads it directly, from any caller. Switching on a plugin the user
     *  OK'd and only switched off applies at once. Refused for a refused or invalid plugin, and for switching
     *  the bundled `moss` plugin off (it would turn off Settings itself). */
    name: "plugin.setEnabled", owner: "B", roles: ["app", "cli", "remote", "layer"], userOnly: true, change: "core",
    chat: { action: "plugin.setEnabled" },
    params: z.object({
      id: AnyPluginId, enabled: z.boolean(),
      /** For a plugin that dresses parts of bots' tabs: which bots, replacing its `when.bot` (§5.5). */
      bots: z.union([z.literal("all"), z.array(BotId)]).optional(),
      /** `app`: only the plugin's parts beside its bot (§5.5), keeping the bot; the plugin's own switch is untouched.
       *  Refused for a plugin with no such parts. */
      part: z.literal("app").optional(),
      /** The environment whose switch it is; without it, this one's. The others hear of it as of any switch. */
      computer: ComputerName.optional(),
    }),
    /** A paired phone's Settings has the plugin's own switch and nothing else of this call. */
    roleParams: { remote: z.strictObject({ id: AnyPluginId, enabled: z.boolean(), computer: ComputerName.optional() }) },
    result: ChangeResult,
    doc: "Switches a plugin or child on or off, or with `part: \"app\"` only its parts beside its bot; switching a parent off switches its children off (§5.1); a found plugin's switch is its OK card.",
  }),
  pluginSetScope: defineMethod({
    name: "plugin.setScope", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: AnyPluginId, scope: Scope.nullable() }), result: ChangeResult,
    doc: "The user's override of a plugin's scope; null goes back to the manifest's (§5.1).",
  }),
  pluginSetPlace: defineMethod({
    name: "plugin.setPlace", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: AnyPluginId, place: PluginPlace.nullable() }), result: ChangeResult,
    doc: "The user's choice of where a plugin's servers are used from while a session is attached elsewhere: `attached`, the environment in use; `home`, the one the session or bot lives on; null goes back to the plugin's own.",
  }),
  pluginSetComputers: defineMethod({
    name: "plugin.setComputers", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.noControl,
    params: z.object({
      id: AnyPluginId,
      /** A local server's name, or `*` for the host half's `chosen` computers. */
      target: utf16(128, 1),
      computers: z.array(ComputerName).max(256),
    }),
    result: ChangeResult,
    doc: "Ticks the computers a local server or a `chosen` host half runs on; Mirror ticks every computer (§9.1).",
  }),
  pluginSetOptedOut: defineMethod({
    name: "plugin.setOptedOut", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, change: "core",
    chat: NOT_A_SETTING.noControl,
    params: z.object({ id: AnyPluginId, computer: ComputerName, out: z.boolean() }),
    result: ChangeResult,
    doc: "Leaves a plugin off one computer (or brings it back); the synced list carries it (§8.5).",
  }),
  pluginRestart: defineMethod({
    name: "plugin.restart", owner: "B", roles: ["app", "cli"], userOnly: true,
    chat: { action: "plugin.restart" },
    params: IdParams, result: Ok,
    doc: "Restarts a plugin that stopped after crashes (§5.1).",
  }),
  pluginLogs: defineMethod({
    name: "plugin.logs", owner: "B", roles: ["app", "cli", "layer"], capability: "logs.read",
    params: z.object({ id: AnyPluginId, lines: z.number().int().min(1).max(5000).optional(), /** Another environment's own; without it, this one's. */ computer: ComputerName.optional() }),
    result: z.object({ lines: z.array(utf16(4000)) }),
    doc: "A plugin's log (`logs/plugins/<id>.log`), newest last.",
  }),
  pluginSettingsGet: defineMethod({
    name: "plugin.settings.get", owner: "B", roles: ["app", "cli", "remote"],
    roleParams: { remote: z.strictObject({ id: AnyPluginId }) },
    params: z.object({ id: AnyPluginId, bot: BotId.optional() }),
    result: z.object({ settings: z.array(PluginSettingView).max(256) }),
    doc: "A plugin's settings with their values (a bot's, for `bot` settings); secret fields say only whether they are set.",
  }),
  pluginSettingsSet: defineMethod({
    name: "plugin.settings.set", owner: "B", roles: ["app", "cli", "remote", "layer"], userOnly: true, change: "core",
    chat: { action: "plugin.field" },
    params: z.object({
      id: AnyPluginId, key: utf16(128, 1),
      /** Null goes back to the default. A `secret` field's value goes into the credential store and never comes back. */
      value: z.unknown().nullable(),
      bot: BotId.optional(),
      /** Never a `secret` field (the app sets it for its Plugins page: a key is entered only in the app's own key
       *  dialog). */
      noSecret: z.literal(true).optional(),
      /** The person's own hand in a window of MOSS on this environment (main sets it): a setting only they switch on takes it, and what goes on with
       *  a value they pick goes on. Never from a tool. */
      byHand: z.literal(true).optional(),
    }),
    /** From a paired phone: a plain field alone (a key goes through the settings list's own entry), never a bot's here. */
    roleParams: { remote: z.strictObject({ id: AnyPluginId, key: utf16(128, 1), value: z.unknown().nullable(), noSecret: z.literal(true) }) },
    result: ChangeResult,
    doc: "Sets one of a plugin's settings as the user; bots can't (§9.1), and from a layer it is a sealed card (§5.5). A plugin's own page changes its own plain settings with no card through `plugin.layer.call`'s `settings.set` instead (§5.4).",
  }),
  pluginGrantAdd: defineMethod({
    name: "plugin.grant.add", owner: "A", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ pluginId: AnyPluginId, token: GrantToken, path: utf16(4096, 1), kind: GrantKind, access: GrantAccess }),
    result: z.object({ grant: PluginGrantView }),
    doc: "The app's main process registers a file or folder the user picked in a plugin's page (lane G's pickers), before the page gets its token: that plugin alone then reaches exactly it (§5.4). Refused, with a sentence to show, for the whole disk or home folder, MOSS's own folder, a secret place, a fenced place, or a folder holding one.",
  }),
  pluginGrantRemove: defineMethod({
    name: "plugin.grant.remove", owner: "A", roles: ["app", "remote"], userOnly: true,
    chat: { action: "plugin.grant.remove" },
    params: z.object({ pluginId: AnyPluginId, token: GrantToken }),
    result: z.object({ removed: z.boolean() }),
    doc: "The user removes a picked file or folder from a plugin (its page in Settings): the plugin no longer reaches it.",
  }),
  pluginGrantList: defineMethod({
    name: "plugin.grant.list", owner: "A", roles: ["app", "remote"],
    params: z.object({ pluginId: AnyPluginId }),
    result: z.object({ grants: z.array(PluginGrantView).max(256) }),
    doc: "The files and folders the user picked for a plugin, for its page in Settings. Kept until the user removes them or the plugin.",
  }),
  toolPermissions: defineMethod({
    name: "tool.permissions", owner: "A", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: Empty,
    result: z.object({
      plugins: z.array(z.object({
        pluginId: AnyPluginId,
        /** The plugin's own name, for the group heading; a plugin with several servers says the server's. */
        name: utf16(200),
        /** The server's key as a bot sees it in a tool's name (`mcp__<server>__<tool>`). */
        server: utf16(256, 1),
        /** A connector (a service on the web, a server the person brought, one of their own apps): its read-only tools start at Always allow, the
         *  rest at Ask, and Ask is a card at every level below fully automatic. Absent: a plugin's own tools, where the level decides Ask. */
        connector: z.boolean().optional(),
        /** A connector whose server says of none of its tools whether it only reads: all of them start at Ask, and its page says why. */
        unmarked: z.boolean().optional(),
        tools: z.array(z.object({
          /** The tool's own name (`Export`), never `mcp__<server>__Export`. */
          name: utf16(256, 1),
          title: utf16(200).optional(),
          /** This computer's value for every bot: what the person set, else its start value (`ask`, or for a connector's read-only tool `allow`). */
          permission: z.enum(["allow", "ask", "deny"]),
          /** The server marks it as changing nothing (`readOnlyHint: true`): which of the two groups it stands in. Absent from an engine that
           *  doesn't say it, which takes no `tools` in `tool.setPermission` either. */
          readOnly: z.boolean().optional(),
          /** A tool that was not listed when the user last set a value for this plugin, or when a connector first listed its tools here. */
          isNew: z.boolean().optional(),
          /** The tool setting (§6.7, lane TS): this computer's value, and what the manifest declares, which gives the
           *  default. Absent from an engine that doesn't serve the setting yet. */
          availability: ToolAvailability.optional(),
          declared: z.enum(["preload", "on-demand"]).optional(),
          /** What a card's "Always allow" saved for one bot, on which computers: taken back one bot at a time. No bot: the person's own coding
           *  sessions, all of them. */
          cardRules: z.array(z.object({ bot: BotId.optional(), computers: z.array(ComputerName).max(64) })).max(256),
        })).max(1024),
      })).max(512),
      /** The connectors here that list no tools (off, not signed in, not reached yet): their own page says their tools show once they are connected. */
      unconnected: z.array(z.object({ pluginId: AnyPluginId, name: utf16(200) })).max(512).optional(),
    }),
    doc: "Settings' Tools tab and a connector's own page: every installed plugin that gives bots tools, each with its tools (whether it only reads, this computer's value: Always allow, Ask, Always block) and the card rules saved for single bots. The user's own view: a plugin, a bot or an agent never reads it.",
  }),
  toolSetPermission: defineMethod({
    name: "tool.setPermission", owner: "A", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "tool.setPermission" },
    params: z.object({
      server: utf16(256, 1),
      /** One tool, or absent for every tool the plugin lists now (a tool added later starts by the rule). */
      tool: utf16(256, 1).optional(),
      /** Several at once, one of the two groups say. Only to an engine whose rows say `readOnly`: an older one doesn't know the field. */
      tools: z.array(utf16(256, 1)).min(1).max(1024).optional(),
      permission: z.enum(["allow", "ask", "deny"]),
    }),
    result: Ok,
    doc: "Always allow (no card, whatever the call is given), Ask (what the approval level decides; for a connector a card at every level below fully automatic) or Always block (refused, with no card, and the bot is told the user blocked it in Settings), for every bot on this computer. Takes effect on the next call. Only the user sets it.",
  }),
  toolSetAvailability: defineMethod({
    name: "tool.setAvailability", owner: "TS", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "tool.setAvailability" },
    params: z.object({
      server: utf16(256, 1),
      /** One tool, or absent for every tool the plugin lists now (a tool added later starts at its declared default). */
      tool: utf16(256, 1).optional(),
      availability: ToolAvailability,
    }),
    result: Ok,
    doc: "Off, on demand (behind Glossary, or an ACP agent's own tool search) or always on, for every bot and agent on this computer; the next turn uses it. Only the user sets it.",
  }),
  toolTakeBackRule: defineMethod({
    name: "tool.takeBackRule", owner: "A", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "tool.takeBackRule" },
    params: z.object({ server: utf16(256, 1), tool: utf16(256, 1), /** Absent: the rule of the person's own coding sessions. */ bot: BotId.optional() }),
    result: z.object({ removed: z.number().int().nonnegative() }),
    doc: "Takes back what a card's \"Always allow\" saved for one bot's use of one tool.",
  }),
  pluginAuthList: defineMethod({
    name: "plugin.auth.list", owner: "A", roles: ["app", "cli", "remote"],
    params: IdParams.extend({ /** As that environment has them; without it, this one. */ computer: ComputerName.optional() }), result: z.object({
      auth: z.array(PluginAuthView).max(32),
      /** A plugin that serves a local server (2026-11-24): whether it answers now, and how many models it lists. */
      local: z.object({ running: z.boolean(), models: z.number().int().nonnegative().max(100_000) }).optional(),
    }),
    doc: "A plugin's sign-ins and their state, and for a local server whether it is running, for Settings and the welcome guide (§3.3, §5.1).",
  }),
  pluginAuthSignIn: defineMethod({
    name: "plugin.auth.signIn", owner: "A", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "plugin.auth.signIn" },
    params: z.object({
      id: AnyPluginId, index: z.number().int().min(0).max(31),
      /** An `api-key` entry's key, which goes into the credential store and never comes back. */
      key: utf16(8192, 1).optional(),
    }),
    /** A key or an explicit browser sign-in. The environment still owns the callback. */
    roleParams: { remote: z.union([
      z.strictObject({ id: AnyPluginId, index: z.number().int().min(0).max(31), key: utf16(8192, 1) }),
      z.strictObject({ id: AnyPluginId, index: z.number().int().min(0).max(31), browser: z.literal(true) }),
    ]) },
    result: z.object({ state: PluginAuthView.shape.state, authorizeUrl: z.string().url().optional() }),
    doc: "Signs in with one `auth` entry: a key is stored; `oauth-pkce` returns the URL to open and the core finishes on the redirect; `custom` runs its handler on the refresher (§8.5).",
  }),
  pluginAuthSignOut: defineMethod({
    name: "plugin.auth.signOut", owner: "A", roles: ["app", "cli", "remote"], userOnly: true,
    roleParams: { remote: z.strictObject({ id: AnyPluginId, index: z.number().int().min(0).max(31), card: z.literal(true) }) },
    chat: { action: "plugin.auth.signOut" },
    params: z.object({
      id: AnyPluginId, index: z.number().int().min(0).max(31),
      /** Ask first, on a sealed card (the app sets it for its Plugins page). */
      card: z.literal(true).optional(),
    }),
    result: z.union([Ok, z.object({ applied: z.literal(false), card: CardId })]),
    doc: "Signs out of one `auth` entry and deletes its secret everywhere. With `card`, only after the user's yes on a sealed card.",
  }),
  signinsRenewHere: defineMethod({
    /** The person's "Renew here instead" on a sign-in row whose renewing computer is off (`renewsOn.waiting: "off"`):
     *  the app or CLI of the person alone, never a bot's session, a plugin's layer or another computer. */
    name: "signins.renewHere", owner: "A", roles: ["app", "cli"], userOnly: true,
    chat: { action: "signins.renewHere" },
    params: z.object({ id: SignInRecordId }),
    result: z.object({ state: z.enum(["renewed", "sign-in", "failed"]) }),
    doc: "Renews one synced sign-in on this computer, which renews it from then on, when the computer that renewed it is off. `sign-in`: its token is dead; sign in again. `failed`: nothing changed.",
  }),
  pluginConnectorList: defineMethod({
    name: "plugin.connector.list", owner: "B", roles: ["app", "cli", "remote"],
    params: Empty, result: z.object({ connectors: z.array(KnownConnector).max(200), parts: z.array(KnownPart).max(32).optional() }),
    doc: "The connectors MOSS knows by itself, the makers' own MCP servers on the web, in the order they are shown. Reading it connects nothing: one is added with `plugin.install`, `{ from: \"wrap\", kind: \"mcp-url\", value: address }`. `parts`: MOSS's own parts that are off until connected: the person's own apps on this Mac, with `{ from: \"part\", id: plugin }`, and what is set up on its own page (`setUp`).",
  }),
  pluginInstall: defineMethod({
    /** Whoever installs and from wherever (the app's plugin index, the CLI, a bot, a paste), the plugin lands `found`
     *  and the core raises its sealed OK card at once (`card`, §5.1; F-M2's review, S1): what runs, the capabilities,
     *  the hosts, the Windows and Linux warning and a checkbox per child. Its code runs only after the user's yes on
     *  that card; no install is its OK. */
    name: "plugin.install", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, capability: "plugins.install",
    chat: { action: "plugin.install" },
    params: z.object({
      source: InstallSource,
      /** "Connect" on a connector of `plugin.connector.list`: once the person said yes, its maker's sign-in opens in their browser by itself. */
      connect: z.literal(true).optional(),
    }),
    /** A layer installs from an index or npm only, never a folder on disk or a wrapped item (#179's review, check 2). */
    roleParams: {
      layer: z.object({ source: z.discriminatedUnion("from", [IndexSource, NpmSource]) }),
      remote: z.strictObject({ source: z.discriminatedUnion("from", [
        IndexSource, NpmSource, z.strictObject({ from: z.literal("part"), id: AnyPluginId }),
        z.strictObject({ from: z.literal("wrap"), kind: z.literal("mcp-url"), value: utf16(8192, 1) }),
      ]) }),
    },
    /** `more`: the other plugins one wrapped MCP config made (one per server), each with its own OK card. */
    result: z.object({
      id: AnyPluginId, state: PluginState, treeHash: TreeHash.optional(), card: CardId.optional(),
      more: z.array(z.object({ id: TopPluginId, state: PluginState, treeHash: TreeHash.optional(), card: CardId.optional() })).max(31).optional(),
    }),
    doc: "Downloads or wraps a plugin into the plugins folder, where it is found: its OK is a sealed card, whoever installed it.",
  }),
  pluginRemove: defineMethod({
    name: "plugin.remove", owner: "B", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "plugin.remove" },
    params: z.object({
      id: TopPluginId,
      /** Ask first, on a sealed card (the app sets it for a part of its own tree: a part's page shows plugin text, so a
       *  click there never deletes keys by itself). Only the yes removes. */
      card: z.literal(true).optional(),
      /** Delete its data folder too (and copies set aside by earlier removals), instead of setting it aside. */
      deleteData: z.literal(true).optional(),
    }),
    /** From a paired phone it always asks on the card, as Settings does at the environment. */
    roleParams: { remote: z.strictObject({ id: TopPluginId, card: z.literal(true) }) },
    result: z.union([Ok, z.object({ applied: z.literal(false), card: CardId })]),
    doc: "Removes a top-level plugin everywhere; its keys and settings on this computer are deleted, its data set aside, or deleted with `deleteData` (§5.1). With `card`, only after the user's yes on a sealed card, which says which.",
  }),
  pluginReview: defineMethod({
    name: "plugin.review", owner: "B", roles: ["app", "cli"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({
      card: CardId,
      /** Only say where a review would go (`idle` and the model, or the review already there), starting nothing. */
      peek: z.literal(true).optional(),
    }),
    result: z.object({
      /** `idle` (a peek, nothing asked yet), `running` (ask again for its report), `done`, `failed` (asking again starts
       *  it over), `unavailable` (no model can run a review; `why` says what to set) or `changed` (the plugin's files
       *  changed since the card was made: the card doesn't approve what a review would read). */
      state: z.enum(["idle", "running", "done", "failed", "unavailable", "changed"]),
      pluginId: AnyPluginId,
      /** The model a review sends the plugin's files to (the `reviewer.model` role's), by its tag. */
      model: utf16(200).optional(),
      /** Plain text, MOSS's own last line saying it is a model's reading of the plugin's files. */
      report: utf16(6000).optional(),
      why: utf16(400).optional(),
    }),
    doc: "Reviews the plugin a waiting OK card or update card is about (the owner's ruling, 2026-11-13): an internal job (the `reviewer.model` role) reads its tree and writes a short report for the user's side of the card. Advice only: it never answers, pre-selects or delays the card. One review per card and tree; asking again gives its state or report.",
  }),
  pluginUpdate: defineMethod({
    name: "plugin.update", owner: "B", roles: ["app", "cli", "remote"], userOnly: true,
    roleParams: { remote: z.union([
      z.strictObject({ list: z.literal(true), id: TopPluginId.optional() }),
      z.strictObject({ id: TopPluginId, card: z.literal(true) }),
    ]) },
    chat: { action: "plugin.update" },
    params: z.object({
      id: TopPluginId.optional(),
      /** Only list what is newer (each `offered`, with why), applying nothing. */
      list: z.literal(true).optional(),
      /** Ask first, on a sealed card, before an update runs on the OK given before (the app sets it for its Plugins page;
       *  one that asks for its OK again shows that card instead). */
      card: z.literal(true).optional(),
    }),
    result: z.object({
      updated: z.array(z.object({ id: TopPluginId, from: z.string(), to: z.string() })),
      /** Newer versions not applied, and why: every one without an id (offered, applied on the user's click), a pinned
       *  plugin's named one. */
      offered: z.array(z.object({ id: TopPluginId, from: z.string(), to: z.string(), why: utf16(400) })).max(1024).optional(),
      /** Newer versions that couldn't be put in place, and why; the version installed stays. */
      failed: z.array(z.object({ id: TopPluginId, from: z.string(), to: z.string(), why: utf16(400) })).max(1024).optional(),
    }),
    doc: "Checks the indexes now and lists the newer versions of plugins that aren't pinned, forward only, applying none (§5.1; the owner's ruling, 2026-11-13: nothing updates on its own). With an id, the user's click on that plugin's update applies it; one that adds to its OK card asks for the OK again.",
  }),
  pluginPin: defineMethod({
    name: "plugin.pin", owner: "B", roles: ["app", "cli", "layer", "remote"], userOnly: true, change: "core",
    chat: { action: "plugin.pin" },
    params: z.object({ id: TopPluginId, pinned: z.boolean() }), result: ChangeResult,
    doc: "Pins an index or npm plugin to its version on this computer (never synced): it isn't offered updates. Unpinned, it is offered them again.",
  }),
  pluginRenameFolder: defineMethod({
    name: "plugin.renameFolder", owner: "B", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ folder: utf16(255, 1) }), result: z.object({ id: TopPluginId }),
    doc: "The one-click rename of a folder whose name isn't its manifest's id (§5.1).",
  }),
  pluginConfirmAdult: defineMethod({
    name: "plugin.confirmAdult", owner: "B", roles: ["app", "cli"], userOnly: true,
    chat: { action: "plugin.confirmAdult" },
    params: z.object({
      /** Ask on a sealed card first (the app sets it for every part's call, F2: one press in a plugin's frame never
       *  declares the user's age). */
      card: z.literal(true).optional(),
    }),
    result: z.union([Ok, z.object({ applied: z.literal(false), card: CardId })]),
    doc: "The user confirms they are 18 or older, so adult plugins may be switched on (§5.7). With `card`, only their yes on a sealed card confirms it.",
  }),
  pluginDevList: defineMethod({
    name: "plugin.dev.list", owner: "B", roles: ["app", "cli"],
    params: Empty, result: z.object({ folders: z.array(DevFolderView) }),
    doc: "This computer's development folders (§5.6).",
  }),
  pluginDevAdd: defineMethod({
    name: "plugin.dev.add", owner: "B", roles: ["app", "cli"], userOnly: true, change: "sensitive",
    chat: { hand: "devFolder" },
    params: z.object({ path: utf16(4096, 1) }), result: ChangeResult,
    doc: "Adds a development folder: a sealed card unless the user adds it in their own terminal (§5.6).",
  }),
  pluginDevRemove: defineMethod({
    name: "plugin.dev.remove", owner: "B", roles: ["app", "cli"], userOnly: true,
    chat: { action: "plugin.dev.remove" },
    params: z.object({ path: utf16(4096, 1) }), result: Ok,
    doc: "Removes a development folder.",
  }),
  pluginDevRenew: defineMethod({
    name: "plugin.dev.renew", owner: "B", roles: ["app", "cli"], userOnly: true,
    chat: { action: "plugin.dev.renew" },
    params: z.object({
      path: utf16(4096, 1),
      /** Ask first, on a sealed card (the app sets it for its Plugins page): another 24 hours of code that reloads. */
      card: z.literal(true).optional(),
    }),
    result: z.union([z.object({ expiresAt: Timestamp }), z.object({ applied: z.literal(false), card: CardId })]),
    doc: "Keeps a development folder on for another 24 hours (§5.6). With `card`, only after the user's yes on a sealed card.",
  }),
  pluginIndexList: defineMethod({
    name: "plugin.index.list", owner: "B", roles: ["app", "cli", "remote"],
    params: Empty, result: z.object({ indexes: z.array(IndexView) }),
    doc: "The indexes the user added, in the order added.",
  }),
  pluginIndexAdd: defineMethod({
    name: "plugin.index.add", owner: "B", roles: ["app", "cli", "remote"], userOnly: true, change: "core",
    chat: { action: "plugin.index.add" },
    params: z.object({ url: z.string().url() }), result: ChangeResult,
    doc: "Adds an index by its HTTPS URL (§5.1). A paired phone waits for the person's approval of the address before it is saved or fetched. The local app and terminal add it directly. Each plugin install has its own approval.",
  }),
  pluginIndexRemove: defineMethod({
    name: "plugin.index.remove", owner: "B", roles: ["app", "cli", "remote"], userOnly: true,
    roleParams: { remote: z.strictObject({ url: z.string().url(), card: z.literal(true) }) },
    chat: { action: "plugin.index.remove" },
    params: z.object({
      url: z.string().url(),
      /** Ask first, on a sealed card, when a plugin installed from it is still here (the app sets it for its Plugins page). */
      card: z.literal(true).optional(),
    }),
    result: z.union([Ok, z.object({ applied: z.literal(false), card: CardId })]),
    doc: "Removes an index the user added. Plugins installed from it stay, and get no more updates from it.",
  }),
  pluginIndexSearch: defineMethod({
    name: "plugin.index.search", owner: "B", roles: ["app", "cli", "remote"],
    params: z.object({ query: utf16(256).optional(), limit: z.number().int().min(1).max(200).optional() }),
    result: z.object({ entries: z.array(IndexEntryView) }),
    doc: "Searches the indexes, for the plugin index browser.",
  }),
  pluginIconSource: defineMethod({
    name: "plugin.iconSource", owner: "B", roles: ["app"],
    params: IdParams,
    result: z.object({ folder: utf16(4096).optional(), icon: utf16(4096).optional() }),
    doc: "Where the manifest icon of a top plugin, or of a part of MOSS's own, is: its folder and the icon's path inside it (nothing when it has none), for the app's main process alone to read and check as a picture (the Plugins page's lists).",
  }),
  pluginUi: defineMethod({
    name: "plugin.ui", owner: "B", roles: ["app"],
    params: Empty, result: z.object({ plugins: z.array(UiPluginView) }),
    doc: "Every running plugin's UI, for the app's plugin runtime to mount in layers (§5.5).",
  }),
  pluginShown: defineMethod({
    name: "plugin.shown", owner: "B", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.window,
    params: z.object({
      /** The plugins whose panels stand open in the window. */
      open: z.array(AnyPluginId).max(64).optional(),
      /** The plugins in the list of panels the person has opened. */
      listed: z.array(AnyPluginId).max(256).optional(),
      /** The plugin whose panel the person has just opened. */
      opened: AnyPluginId.optional(),
    }),
    result: Ok,
    doc: "What the window shows of plugins: while MOSS starts, those still waiting come up in that order, the open panels' first and then the list's, and next time the ones opened last before others like them. Starts nothing by itself.",
  }),
  pluginLayerApi: defineMethod({
    name: "plugin.layer.api", owner: "B", roles: ["app"],
    params: z.object({
      /** The plugin of the mount the app bound the calling component to, never anything the component said. */
      pluginId: AnyPluginId,
      /** A plugin API call a component may make (the SDK's `API_CALLS`, `where` "ui" or "both"). */
      call: utf16(128, 1),
      /** The method's parameters in order, typed by the SDK's `ApiCallSignatures` (`layerApiCall` builds them):
       *  `host.call` takes the handler's name, its args and options. A listener can't be one. */
      args: z.array(z.unknown()).max(64),
      /** The session the component shows, for calls scoped to it. (No `bot`: nothing scopes a layer call to a bot yet,
       *  so the core takes none rather than ignore one, #333's review.) */
      session: SessionId.optional(),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "A plugin component's plugin API call, which the app makes for it: as the user, through the core's capability gate.",
  }),
  pluginLayerCall: defineMethod({
    name: "plugin.layer.call", owner: "D", roles: ["layer"],
    params: z.object({
      /** What a plugin's UI layer reaches of its own plugin over its own connection (the plugin is the connection's,
       *  never a parameter): `host.call`, its host half's handler; `storage.synced.get` and `.keys`, its synced store,
       *  read only (a layer writes its store through its host half, which checks what it is given); `settings.get`, its
       *  own settings' values, a `secret` field only as `{ set }`; `settings.set`, a change to one of its own plain
       *  settings with no card (§5.4: never a secret, a bot value or a setting written into what it runs or reaches);
       *  `points.entries`, the entries of a point its own tree declares (§5.4: the declarer reads them), as its host
       *  half reads them. The settings and points calls only while the plugin is on and running.
       *  `confirm` and `confirmCard`: a question to the user on the app's own sealed card naming the plugin (§5.4);
       *  `plugins.install`: an install through the user's door, behind its OK card (capability `plugins.install`). */
      //
      // Any other member the plugin SDK's catalog gives components (`COMPONENT_CALLS`: `where` "ui" or "both", not
      // `notYet`) goes through the same capability gate, fence and limits as its host half's call, as the plugin from
      // the `ui` side; a member that takes a listener is `plugin.layer.watch`'s. The core refuses any other name (the
      // protocol can't read the SDK's catalog: the core holds the list to it, and a test holds the core to the catalog).
      /** The person's own press in the plugin's page (main sets it): a `settings.set` that turns on a setting only they switch on takes it. */
      byHand: z.literal(true).optional(),
      call: utf16(128, 1),
      /** The call's parameters in order: `host.call` takes the handler's name, its args and options (`timeoutMs`);
       *  `storage.synced.get` the key; `settings.get` a key, or nothing for every key; `settings.set` the key and the
       *  value (`null` for the default). Bytes cross as `{ $bytes: base64 }`. At most 64 KiB serialized (an
       *  `audio.play` clip or a `files.write`, 1,500,000: under the app's own cap on a layer's call). */
      args: z.array(z.unknown()).max(8),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "A plugin component's plugin API call on its own layer connection: its host half's handler, its synced store and settings, or any member the catalog gives components, through the core's capability gate as the plugin, never as the user.",
  }),
  pluginLayerWatch: defineMethod({
    name: "plugin.layer.watch", owner: "A", roles: ["layer"],
    params: z.object({
      /** A member that takes a listener the catalog gives components (`files.watch`, `logs.follow`, `usage.watch`,
       *  `conversation.follow` …): the core calls it as the plugin from the `ui` side, with its own
       *  listener in the listener's place, after the same capability and fence checks as a host half's. */
      call: utf16(128, 1),
      /** The member's parameters in order, the listener's place `null`. */
      args: z.array(z.unknown()).max(8),
    }),
    result: z.object({ watch: utf16(64, 1) }),
    doc: "A plugin component's watch: each value comes back as `plugin_api_event` to this layer connection alone, until `plugin.layer.unwatch`, the connection closes, or the plugin stops, is turned off or removed, or loses the capability (`ended`).",
  }),
  pluginLayerUnwatch: defineMethod({
    name: "plugin.layer.unwatch", owner: "A", roles: ["layer"],
    params: z.object({ watch: utf16(64, 1) }),
    result: z.object({}),
    doc: "Ends one of this layer connection's own watches (`plugin.layer.watch`); an unknown or another connection's id is a no-op.",
  }),
  pointList: defineMethod({
    name: "point.list", owner: "B", roles: ["app", "cli"],
    params: Empty, result: z.object({ points: z.array(PointView) }),
    doc: "Every extension point, the core's and those plugins declare, with occupants and waiting entries.",
  }),
  pointActiveList: defineMethod({
    name: "point.active.list", owner: "B", roles: ["app", "cli", "remote"], userOnly: true,
    chat: "reads",
    params: Empty, result: z.object({ points: z.array(OneAtATimeView).max(256) }),
    doc: "Every point that takes one filler at a time (§5.4 \"One at a time\"), with its fillers, the active one and the user's choice: Settings draws a picker for each with two or more fillers, titled by the point's own title. The user's own view.",
  }),
  pointActiveSet: defineMethod({
    name: "point.active.set", owner: "B", roles: ["app", "cli", "remote"], userOnly: true,
    chat: { action: "point.active.set" },
    params: z.object({ point: utf16(128, 1), entry: ActiveFillerRef }),
    result: Ok,
    doc: "The user picks which filler of a one-at-a-time point is active (Settings' picker): one of its fillers running now. Kept with the registry's records; when it stops, the default stands in until it runs again. Only the user sets it: no plugin's call or setting does.",
  }),
  commandList: defineMethod({
    name: "command.list", owner: "B", roles: ["app", "cli", "remote"],
    params: Empty, result: z.object({ commands: z.array(CommandView) }),
    doc: "Every plugin command, for the palette (§5.4).",
  }),
  commandRun: defineMethod({
    name: "command.run", owner: "B", roles: ["app", "cli", "remote", "layer"],
    /** A plugin caller needs `call:<the target's top-level id>`, which its OK lists (§5.4). */
    capability: "call:*",
    /** `held`: a held key binding's down, release or cancel (§5.4 `hold`), the app's own alone (main sends it from the key). */
    /** `bot`, with `held`: whose conversation it was held in (MOSS's window). What the handler does with the hold is for that bot alone. */
    params: z.object({ name: utf16(128, 3), args: z.unknown().optional(), held: z.enum(["down", "up", "cancel"]).optional(), bot: BotId.optional() }),
    result: z.object({ result: z.unknown() }),
    doc: "Runs `<namespace>.<name>` at once, with no model turn; the handler is told who called (§5.4).",
  }),
  glossaryQuery: defineMethod({
    name: "glossary.query", owner: "B", roles: ["bridge"],
    params: z.object({
      query: z.union([utf16(1000), z.array(utf16(1000)).max(16)]).optional(),
      load: z.union([utf16(256), z.array(utf16(256)).max(64)]).optional(),
    }),
    result: z.object({ results: z.array(GlossaryItem), loaded: z.array(GlossaryLoaded) }),
    doc: "`Glossary` for an ACP agent through its bridge (§6.8, §9.3); bots call the tool in-process.",
  }),

  // -----------------------------------------------------------------------------------------------
  // The plugin host's channel (§5.2). One connection per plugin-host process, over the pipe the daemon started it
  // with and bound by its token to that process (`HostProcess`): the bundled `moss` tree's, the shared one every
  // other plugin's host halves share, and a Node or native plugin's own (the owner's answer to S4). The plugin host
  // speaks only this channel (review S3): a host half's plugin-API calls all go through `pluginHost.api`, whose
  // `pluginId` the host stamps from its own worker table (the worker that sent the call, never a value a worker
  // gives). The daemon refuses a call naming a plugin it didn't start in that connection's process
  // (`MOSS_ERR.PROCESS_REFUSED`: a third-party worker presenting a `moss/*` id), checks it against the plugin
  // SDK's `API_CALLS`, the one gate, then acts as that plugin: the fence's `as`, a `plugin_message`'s `from`, a hold's
  // owner. A watch's values come back as `pluginHost.deliver`;
  // streams go by `pluginHost.chunk` (to the daemon) and `pluginHost.feed` (to a call's handler). Lane B fills in the
  // details at B-M2.
  // -----------------------------------------------------------------------------------------------

  pluginHostStart: defineMethod({
    name: "pluginHost.start", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({
      pluginId: AnyPluginId, folder: utf16(4096), entry: utf16(4096),
      runtime: z.enum(["bun", "node"]), dataFolder: utf16(4096),
      /** The process the host half runs in, which the core decides from the install record, never the plugin (S4). */
      process: HostProcess,
    }),
    result: Ok,
    doc: "Starts a plugin's host half: a worker in a shared process, or a process of its own.",
  }),
  pluginHostStop: defineMethod({
    name: "pluginHost.stop", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ pluginId: AnyPluginId, reason: utf16(500), graceMs: z.number().int().min(0).max(60_000) }),
    result: Ok,
    doc: "Stops a host half; calls in flight get the grace period, then are recorded as interrupted (§5.1).",
  }),
  pluginHostInvoke: defineMethod({
    name: "pluginHost.invoke", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({
      callId: utf16(128, 1), pluginId: AnyPluginId,
      /** An export of `host.entry` (a handler, adapter, custom sign-in, …). */
      handler: utf16(256, 1),
      /** For an export that is an object of handlers (a service): the one to run. */
      method: utf16(128, 1).optional(),
      args: z.unknown(), caller: Caller,
      timeoutMs: z.number().int().min(1).max(600_000),
      /** The handler returns an async iterable (a model adapter's output, a voice's audio, review S16): each value
       *  comes back as `pluginHost.chunk`, in order, and this call's result is the iterable's return value. */
      stream: z.boolean().optional(),
      /** The handler also takes a stream (a voice's microphone audio): its pieces follow as `pluginHost.feed`. */
      input: z.boolean().optional(),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "Calls a handler in the plugin's worker, telling it who called (§5.4).",
  }),
  pluginHostCancel: defineMethod({
    name: "pluginHost.cancel", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ callId: utf16(128, 1) }), result: Ok,
    doc: "Cancels an invocation (an interrupt, a timeout, a stop).",
  }),
  pluginHostFeed: defineMethod({
    name: "pluginHost.feed", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({
      callId: utf16(128, 1),
      /** From 0, one more each time; the host hands the pieces to the handler in this order. */
      seq: z.number().int().min(0),
      value: z.unknown().optional(),
      /** The last piece: the handler's input iterable ends. */
      end: z.boolean().optional(),
    }),
    result: Ok,
    doc: "The next piece of a streamed call's input, for the handler's input iterable.",
  }),
  pluginHostDeliver: defineMethod({
    name: "pluginHost.deliver", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ pluginId: AnyPluginId, subscription: utf16(128, 1), value: z.unknown() }),
    result: Ok,
    doc: "A value for one of a host half's watches (`points.watch`, `approvals.watch`, …); the host hands it only to that plugin's worker.",
  }),
  pluginHostApi: defineMethod({
    name: "pluginHost.api", owner: "B", roles: ["plugin-host"],
    params: z.object({
      /** Stamped by the plugin host from its worker table: the worker that made the call (review S3). */
      pluginId: AnyPluginId,
      /** The host's id for this call, which `pluginHost.chunk` names when an argument is a stream. */
      callId: utf16(128, 1),
      /** A plugin-API function by name (`points.entries`, `net.fetch`, …). The plugin SDK's catalog says which
       *  capability each one needs and where it exists; without them the call doesn't exist for that plugin (§5.4). */
      call: utf16(128, 1),
      /** The arguments, structured-clone data. A listener is replaced by a subscription the daemon answers through
       *  `pluginHost.deliver`; a streamed argument (`audio.play`'s audio) by the pieces that follow it. */
      args: z.unknown(),
      /** An argument is a stream, whose pieces follow as `pluginHost.chunk` with this `callId`. */
      stream: z.boolean().optional(),
      timeoutMs: z.number().int().min(1).max(600_000).optional(),
      /** The open call it was made while serving (R7): the `callId` of a `pluginHost.invoke`, or the id the daemon put
       *  on an MCP request (`_meta["moss/invocation"]`, which the host takes off before the plugin sees it). Stamped
       *  by the host from the handler's own context, never from the plugin. The daemon binds the caller from its own
       *  record of that call, so the call acts as that call's session, and refuses an id that isn't an open call to
       *  this plugin. Absent: the call acts as the plugin. */
      invocation: utf16(128, 1).optional(),
    }),
    result: z.object({ result: z.unknown() }),
    doc: "A plugin's host half calls the plugin API (§5.4). A watch's result is `{ subscription }`.",
  }),
  pluginHostChunk: defineMethod({
    name: "pluginHost.chunk", owner: "B", roles: ["plugin-host"],
    params: z.object({
      /** A streamed `pluginHost.invoke`'s id, or a `pluginHost.api` call's with a streamed argument. */
      callId: utf16(128, 1),
      seq: z.number().int().min(0),
      value: z.unknown().optional(),
      end: z.boolean().optional(),
    }),
    result: Ok,
    doc: "The next piece of a stream: a streamed handler's output, or a streamed argument of an API call.",
  }),
  // A plugin's `net.fetch` (§5.4 "The keyed fetch") across the plugin host: the request's head goes as
  // `pluginHost.fetch`, which answers the response's head; the bodies go in pieces within credit windows, each way.
  // The daemon enforces every limit (packages/core/src/plugin-host/fetch-wire.ts `FETCH_LIMITS`).
  pluginHostFetch: defineMethod({
    name: "pluginHost.fetch", owner: "B", roles: ["plugin-host"],
    params: z.object({
      /** Stamped by the plugin host from its worker table (review S3). */
      pluginId: AnyPluginId,
      /** The worker's id for this fetch, which the body messages name. One the daemon has open is refused. */
      fetchId: utf16(128, 1),
      url: utf16(16_384, 1),
      method: utf16(32, 1),
      /** Name and value pairs (at most 256, 64 KiB together). */
      headers: z.array(z.tuple([utf16(16_384), utf16(65_536)])).max(256),
      /** A body given whole (at most 16 MiB). */
      body: z.instanceof(Uint8Array).optional(),
      /** The body is a stream: its pieces follow as `pluginHost.fetchSend`, within `pluginHost.fetchSendCredit`. */
      upload: z.boolean().optional(),
      /** The keyed fetch's options (`auth`, `idleTimeoutMs`). */
      options: z.record(z.string(), z.unknown()).optional(),
      /** As `pluginHost.api`'s: the open call it was made while serving, stamped by the host. */
      invocation: utf16(128, 1).optional(),
    }),
    result: z.object({
      status: z.number().int().min(200).max(599),
      statusText: utf16(512),
      headers: z.array(z.tuple([utf16(16_384), utf16(65_536)])),
      /** A body follows as `pluginHost.fetchBody`. */
      body: z.boolean(),
    }),
    doc: "A plugin's net.fetch: the request's head; answers the response's head (§5.4).",
  }),
  pluginHostFetchSend: defineMethod({
    name: "pluginHost.fetchSend", owner: "B", roles: ["plugin-host"],
    params: z.object({
      pluginId: AnyPluginId, fetchId: utf16(128, 1),
      /** From 0, one more each piece. */
      seq: z.number().int().min(0),
      /** At most 64 KiB, within the credit the daemon gave. */
      bytes: z.instanceof(Uint8Array).optional(),
      end: z.boolean().optional(),
    }),
    result: Ok,
    doc: "The next piece of a fetch's streamed request body, or its end.",
  }),
  pluginHostFetchSendCredit: defineMethod({
    name: "pluginHost.fetchSendCredit", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ fetchId: utf16(128, 1), bytes: z.number().int().min(1) }),
    result: Ok,
    doc: "More of a fetch's streamed request body the daemon takes.",
  }),
  pluginHostFetchBody: defineMethod({
    name: "pluginHost.fetchBody", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({
      fetchId: utf16(128, 1),
      seq: z.number().int().min(0),
      bytes: z.instanceof(Uint8Array).optional(),
      /** The body ended. */
      end: z.boolean().optional(),
      /** The fetch failed (its code, its message, the keyed fetch's code in `detail.fetch`). */
      error: z.object({ code: utf16(64), message: utf16(2000), detail: z.record(z.string(), z.unknown()).optional() }).optional(),
    }),
    result: Ok,
    doc: "The next piece of a fetch's response body, its end, or its failure: the last message of a fetch.",
  }),
  pluginHostFetchCredit: defineMethod({
    name: "pluginHost.fetchCredit", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, fetchId: utf16(128, 1), bytes: z.number().int().min(1) }),
    result: Ok,
    doc: "More of a fetch's response body the worker takes.",
  }),
  pluginHostFetchCancel: defineMethod({
    name: "pluginHost.fetchCancel", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, fetchId: utf16(128, 1) }),
    result: Ok,
    doc: "The plugin let go of a fetch (an abort, a cancelled body): the daemon aborts it upstream.",
  }),
  // A plugin's `net.socket` (§5.4 "The keyed socket") across the plugin host. The core opens it, holds its limits and its
  // key; its messages go one by one within a window each way (packages/core/src/plugin-host/socket-wire.ts).
  pluginHostSocketOpen: defineMethod({
    name: "pluginHost.socketOpen", owner: "B", roles: ["plugin-host"],
    params: z.object({
      /** Stamped by the plugin host from its worker table (review S3). */
      pluginId: AnyPluginId,
      /** The worker's id for this socket, which its other messages name. One the daemon has open is refused. */
      socketId: utf16(128, 1),
      url: utf16(16_384, 1),
      headers: z.array(z.tuple([utf16(16_384), utf16(65_536)])).max(256),
      protocols: z.array(utf16(64, 1)).max(16),
      /** The keyed socket's options (`auth`, `idleTimeoutMs`, `bytes`). */
      options: z.object({ auth: z.union([utf16(256), z.literal(false)]).optional(), idleTimeoutMs: z.number().optional(), bytes: z.boolean().optional() }).optional(),
      invocation: utf16(128, 1).optional(),
    }),
    /** The sub-protocol the server agreed to ("" for none): nothing else of its answer. For a plugin that brings models, how
     *  long a message may be and how much all its sockets may hold at once; absent, the limits of every other plugin. */
    result: z.object({ protocol: utf16(256), messageBytes: z.number().int().min(1).optional(), heldBytes: z.number().int().min(1).optional() }),
    doc: "A plugin's net.socket: opens a WebSocket to a host its OK names (§5.4).",
  }),
  pluginHostSocketSend: defineMethod({
    name: "pluginHost.socketSend", owner: "B", roles: ["plugin-host"],
    /** One whole message, a text or bytes, of at most 1 MiB (16 MiB from a plugin that brings models). `utf8`: a long text,
     *  as its UTF-8, which goes to the server as a text. */
    params: z.object({ pluginId: AnyPluginId, socketId: utf16(128, 1), text: z.string().optional(), bytes: z.instanceof(Uint8Array).optional(), utf8: z.instanceof(Uint8Array).optional() }),
    result: Ok,
    doc: "A plugin's message to the server, within the window.",
  }),
  pluginHostSocketSent: defineMethod({
    name: "pluginHost.socketSent", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ socketId: utf16(128, 1), bytes: z.number().int().min(1) }),
    result: Ok,
    doc: "That much of what the plugin sent is on its way to the server: the window has room for it again.",
  }),
  pluginHostSocketMessage: defineMethod({
    name: "pluginHost.socketMessage", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({ socketId: utf16(128, 1), text: z.string().optional(), bytes: z.instanceof(Uint8Array).optional() }),
    result: Ok,
    doc: "The server's next message, a text or bytes, within the window.",
  }),
  pluginHostSocketRead: defineMethod({
    name: "pluginHost.socketRead", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, socketId: utf16(128, 1), bytes: z.number().int().min(1) }),
    result: Ok,
    doc: "The plugin took that much of what the server sent: the window has room for it again.",
  }),
  pluginHostSocketClose: defineMethod({
    name: "pluginHost.socketClose", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, socketId: utf16(128, 1), code: z.number().int().min(1000).max(4999).optional(), reason: utf16(123).optional() }),
    result: Ok,
    doc: "The plugin closes its socket, or lets go of one still opening.",
  }),
  pluginHostSocketClosed: defineMethod({
    name: "pluginHost.socketClosed", owner: "B", roles: ["plugin-host"], direction: "from-daemon",
    params: z.object({
      socketId: utf16(128, 1),
      code: z.number().int(),
      reason: utf16(2000),
      /** It was open as long as a socket may be, and nothing is wrong: another can be opened. */
      time: z.literal(true).optional(),
      /** It didn't close cleanly (the keyed socket's code in `detail.fetch`). */
      error: z.object({ code: utf16(64), message: utf16(2000), detail: z.record(z.string(), z.unknown()).optional() }).optional(),
    }),
    result: Ok,
    doc: "The socket ended: its last message.",
  }),
  pluginHostUnwatch: defineMethod({
    name: "pluginHost.unwatch", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, subscription: utf16(128, 1) }), result: Ok,
    doc: "Ends one of a host half's watches; a worker's watches also end when it stops.",
  }),
  pluginHostState: defineMethod({
    name: "pluginHost.state", owner: "B", roles: ["plugin-host"],
    params: z.object({
      pluginId: AnyPluginId,
      state: z.enum(["starting", "running", "crashed", "stopped", "heartbeat-missed"]),
      reason: utf16(2000).optional(),
    }),
    result: Ok,
    doc: "The plugin host reports a worker's state; the registry applies the crash rules (§5.1).",
  }),
  pluginHostLog: defineMethod({
    name: "pluginHost.log", owner: "B", roles: ["plugin-host"],
    params: z.object({ pluginId: AnyPluginId, lines: z.array(utf16(4000)).max(500) }), result: Ok,
    doc: "A worker's log lines, for `logs/plugins/<id>.log`.",
  }),
} as const;

// -------------------------------------------------------------------------------------------------
// Events
// -------------------------------------------------------------------------------------------------

export const PluginChangedEvent = coreEvent("plugin_changed", {
  id: AnyPluginId, state: PluginState, enabled: z.boolean(),
  reason: utf16(2000).optional(), waitingFor: z.array(utf16(256)).max(64).optional(),
});
export const PluginRemovedEvent = coreEvent("plugin_removed", { id: AnyPluginId });
export const PluginUiChangedEvent = coreEvent("plugin_ui_changed", { pluginIds: z.array(AnyPluginId).max(1000) });
export const PluginLogEvent = coreEvent("plugin_log", { id: AnyPluginId, line: utf16(4000) });
/** A plugin's host half sent its components a message (`ui.send`): the app gives it to the components that listen
 *  (`host.on(event)`). */
/** A host half's message to its own components (`ui.send`). Sent while it serves a session's call (a tool call), it says
 *  whose (`call`: the core's own record of that call, never anything the plugin wrote), so a component can act for that
 *  session or bot only. */
export const PluginUiMessageEvent = coreEvent("plugin_ui_message", {
  pluginId: AnyPluginId, event: utf16(128, 1), value: z.unknown(),
  call: z.object({ session: SessionId, kind: SessionKind, bot: BotId.optional() }).optional(),
});
export const PluginStoreChangedEvent = coreEvent("plugin_store_changed", { pluginId: AnyPluginId, key: utf16(256, 1) });
/** A watch's value (`plugin.layer.watch`): a component's listener member (`files.watch`, `logs.follow`, `usage.watch`
 *  …) called on its own layer connection; each value the core's listener got, as JSON (bytes as `{ $bytes }`), for that
 *  connection alone. `ended` once, last: the watch is over (the connection's plugin stopped, was turned off or removed,
 *  lost the capability, or the source ended) and why. */
export const PluginApiEvent = coreEvent("plugin_api_event", {
  pluginId: AnyPluginId,
  watch: utf16(64, 1),
  value: z.unknown().optional(),
  ended: z.object({ reason: utf16(500, 1) }).optional(),
});
/** The entries of a point the plugin's tree declares changed (its name only, never the entries): for that plugin's
 *  own layer, whose `points.watch` reads them again. */
export const PluginPointChangedEvent = coreEvent("plugin_point_changed", { pluginId: AnyPluginId, point: utf16(128, 1) });
/** One of a plugin's settings changed: its key only (never its value, a secret's included), for that plugin's own
 *  layer (`settings.watch`). */
export const PluginSettingsChangedEvent = coreEvent("plugin_settings_changed", { pluginId: AnyPluginId, key: utf16(256, 1) });
export const PluginAuthChangedEvent = coreEvent("plugin_auth_changed", { id: AnyPluginId, auth: PluginAuthView });
/** A plugin was found on disk and waits for its OK, which is a sealed card (§5.1). */
export const PluginFoundEvent = coreEvent("plugin_found", { id: TopPluginId, folder: utf16(4096), card: CardId });
/** A yes on a plugin change card is applied after the call that raised it answered; what it couldn't do, in words, for
 *  the card (the Plugins page shows it where that card's result shows): never swallowed. */
export const PluginCardNoteEvent = coreEvent("plugin_card_note", { card: CardId, change: utf16(64, 1), note: utf16(500, 1) });

export const PLUGINS_EVENTS = {
  toolSettingsChanged: defineEvent({
    type: "tool_settings_changed", owner: "TS", roles: ["app", "cli", "layer"], capability: "tools.permissions", schema: ToolSettingsChangedEvent,
    fixture: { type: "tool_settings_changed", ts: 1781270000000, server: "blender", tool: "Render", availability: "on-demand" },
    doc: "A plugin tool's permission or availability changed on this computer.",
  }),
  pluginChanged: defineEvent({
    type: "plugin_changed", owner: "B", roles: ["app", "cli", "layer"], capability: "plugins.watch", schema: PluginChangedEvent,
    fixture: { type: "plugin_changed", ts: 1781270000000, id: "luna/tarot-panel", state: "waiting", enabled: true, reason: "waiting for `pill.target`", waitingFor: ["pill.target"] },
    doc: "A plugin's state, switch or reason changed.",
  }),
  pluginRemoved: defineEvent({
    type: "plugin_removed", owner: "B", roles: ["app", "cli", "layer"], capability: "plugins.watch", schema: PluginRemovedEvent,
    fixture: { type: "plugin_removed", ts: 1781270000000, id: "luna" },
    doc: "A plugin's folder was removed.",
  }),
  pluginFound: defineEvent({
    type: "plugin_found", owner: "B", roles: ["app", "cli", "layer"], capability: "plugins.watch", schema: PluginFoundEvent,
    fixture: { type: "plugin_found", ts: 1781270000000, id: "luna", folder: "/Users/me/.moss/plugins/luna", card: "card_0a1b2c3d" },
    doc: "A new folder in the plugins directory waits for the user's OK.",
  }),
  pluginAuthChanged: defineEvent({
    type: "plugin_auth_changed", owner: "A", roles: ["app", "cli"], schema: PluginAuthChangedEvent,
    fixture: { type: "plugin_auth_changed", ts: 1781270000000, id: "moss/model-openai", auth: { index: 0, method: "api-key", secret: "openai", state: "signed-in" } },
    doc: "One of a plugin's sign-ins changed state.",
  }),
  pluginUiChanged: defineEvent({
    type: "plugin_ui_changed", owner: "B", roles: ["app"], schema: PluginUiChangedEvent,
    fixture: { type: "plugin_ui_changed", ts: 1781270000000, pluginIds: ["luna", "luna/tarot-panel"] },
    doc: "These plugins' UI changed; the app re-reads `plugin.ui` and remounts them.",
  }),
  pluginLog: defineEvent({
    type: "plugin_log", owner: "B", roles: ["app"], schema: PluginLogEvent, transient: true,
    fixture: { type: "plugin_log", ts: 1781270000000, id: "luna", line: "connected to the tarot service" },
    doc: "A plugin's new log line, for Settings while it is open.",
  }),
  pluginUiMessage: defineEvent({
    type: "plugin_ui_message", owner: "B", roles: ["layer"], schema: PluginUiMessageEvent, transient: true,
    fixture: { type: "plugin_ui_message", ts: 1781270000000, pluginId: "luna", event: "drawn", value: { card: "The Fool" } },
    doc: "A plugin's host half sent its components a message (`ui.send`): only that plugin's own layer connection gets it (`PLUGIN_OWN_EVENTS`), and the app hands it to that plugin's parts' `host.on`.",
  }),
  pluginApiEvent: defineEvent({
    type: "plugin_api_event", owner: "A", roles: ["layer"], schema: PluginApiEvent, transient: true,
    fixture: { type: "plugin_api_event", ts: 1781270000000, pluginId: "luna", watch: "w_1", value: { type: "changed", path: "notes/today.md" } },
    doc: "A value of one of a component's watches (`plugin.layer.watch`): only the layer connection that opened it gets it, and `ended` once when the watch is over.",
  }),
  pluginSettingsChanged: defineEvent({
    type: "plugin_settings_changed", owner: "B", roles: ["layer", "app"], schema: PluginSettingsChangedEvent, transient: true,
    fixture: { type: "plugin_settings_changed", ts: 1781270000000, pluginId: "luna", key: "deck" },
    doc: "One of a plugin's settings changed (its key, never its value): of the plugins, only that plugin's own layer connection gets it (`PLUGIN_OWN_EVENTS`), for its parts' `settings.watch`; the app's main process gets it too, to open or close a surface entry whose `when.setting` names it.",
  }),
  pluginStoreChanged: defineEvent({
    type: "plugin_store_changed", owner: "D", roles: ["layer"], schema: PluginStoreChangedEvent, transient: true,
    fixture: { type: "plugin_store_changed", ts: 1781270000000, pluginId: "luna", key: "stage" },
    doc: "A key of a plugin's synced store changed (its name only): only that plugin's own layer connection gets it, for its parts' `storage.synced.watch`; at most one per key every 100 ms.",
  }),
  pluginPointChanged: defineEvent({
    type: "plugin_point_changed", owner: "A", roles: ["layer"], schema: PluginPointChangedEvent, transient: true,
    fixture: { type: "plugin_point_changed", ts: 1781270000000, pluginId: "luna", point: "luna.cards" },
    doc: "The entries of a point the plugin's own tree declares changed (the point's name only): only that plugin's own layer connection gets it (`PLUGIN_OWN_EVENTS`), for its parts' `points.watch`, which reads the entries again; at most one per point every 100 ms.",
  }),
  pluginCardNote: defineEvent({
    type: "plugin_card_note", owner: "B", roles: ["app", "cli", "layer"], capability: "plugins.watch", schema: PluginCardNoteEvent,
    fixture: { type: "plugin_card_note", ts: 1781270000000, card: "card_0a1b2c3d", change: "dev-folder", note: "This folder's 24 hours had already ended; add it again from Plugins › Add." },
    doc: "A yes on a plugin change card (a removal, an update, an index, a development folder, a connector whose sign-in follows) couldn't do what the card asked: why, for that card. A layer gets it only with `plugins.watch` (the Plugins page).",
  }),
} as const;
