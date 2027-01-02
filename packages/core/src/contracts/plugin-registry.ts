// Contract: PluginRegistry (spec §3.2 "Plugin registry", §5.1, §5.3, §5.4 "How it works", §5.6). Owner: lane B.
//
// The registry watches the plugins folder, asks before loading a found plugin, reads manifests without running
// anything, starts each contribution once its extension point exists, stops dependents first, and reloads live. The
// rest of the core reads contributions from it: the turn loop its hooks, tool dispatch its MCP servers, the app's
// plugin runtime its UI entries, the routine engine its triggers, the links their relays.
//
// What it promises:
// * States are Settings' (§5.1): found (waiting for its OK), refused, invalid, off, waiting (for a point or a
//   setting), running, stopped (after crashes, set by the plugin host) or blocked (revoked), each with a reason.
// * A child is switched on and off by itself, and switching its parent off switches it off (§5.1).
// * An entry whose point is missing waits ("waiting for `pill.target`"), and starts when the point appears. A UI spot
//   exists while the entry that declares it is active (§5.4); `app.root`, `app.surface` and `app.background` are the app's.
// * Entry ids other plugins refer to (a model provider, voice, agent backend, trigger type, computer provider) are
//   unique among enabled plugins: on a clash only that entry is refused, and the plugin enabled first, by the synced
//   list's order, keeps the id (§5.1 "Entry ids"). Commands are unique within their namespace (§5.4).
// * Change events come in dependency order: when something stops, the entries that depended on it change before the
//   plugin that declared their point does; when something starts, the declarer comes first (§5.4).
// * A well-known name's point is recorded with the catalog's declaration (the plugin SDK's `catalogPointDecl`),
//   whatever its declarer wrote, so its `keep` and `needs` hold (review S2): `conversation.message` keeps `approval`.
// * A point declared `private` takes entries only from its declarer's own tree; another plugin's entry is refused.
// * An OK card left unanswered never refuses a plugin: it stays found until the user answers; only their deny
//   (`refuse`) refuses it (the broker's rule 6).
// * Installs and the switch (F-M2's review, S1 and S2, the controller's rulings): an installed plugin lands found,
//   whoever installed it and from wherever (the app's index, the CLI, a bot, a paste), and the registry raises its
//   sealed OK card at once (`installed`): the one §5.1 describes, with what runs, the capabilities, the hosts, the
//   Windows and Linux warning and a checkbox per child. Its code runs only after the user's yes on that card; no
//   install, and no answer typed anywhere else, is the OK. Switching a found plugin on is a sensitive change (§5.5): it
//   raises the same card and never loads the plugin directly. Switching on a plugin the user OK'd and only switched off
//   applies at once. The switch is refused (`refused`) for a blocked, refused or invalid plugin, and switching the
//   bundled `moss` plugin off is refused: it would turn off Settings itself.
// * Only one enabled plugin may use a namespace (§6.7): a later one, by the synced list's order, stays off and says
//   whose it is.
// * The OK is bound to the tree the card showed (review S7): `approve` refuses with `changed` when the folder's tree
//   hash is no longer the one passed, and the app shows a new card. After its OK, a folder change that hits a trigger
//   or changes what runs (§5.6 "When the app asks again") waits for a new OK; another data edit applies at once,
//   except a change to card styling (§5.5), which applies to everything but approval cards: they keep the styling of
//   the tree last OK'd (`okHash`) until the user OKs it.
// * Where an OK lives: mid-run the core's memory holds it (the core is the records' only writer and persists before
//   `approve` returns), so a folder read that loaded the records before an answer never undoes it; at start the
//   durable record decides. A read of a folder that a newer read overtook (a removal's, an install's) puts nothing.
// * The app's layers read each plugin's UI as `UiPluginView` (`plugin.ui`, lane E): its source and when it was
//   enabled (§5.5 rules 5 and 6), its OK'd capabilities, its cleaned stylesheets, its `network:` hosts (the layer's CSP
//   and `Connection-Allowlist`) and, for a bot's plugin, the bot's name and theme. A client entry in TypeScript or TSX
//   is built by the registry into a cached ES module whose only bare imports are `CLIENT_BARE_IMPORTS`, rebuilt when
//   the tree hash changes, and the view's `clientEntry` names that module; a build that fails leaves the plugin
//   `invalid` with the bundler's message.
// * An always-on-top surface is any plugin's with the `overlay` capability (F4).
import type { PluginPlace, PluginProvenance, PluginState, PluginSummary, ValidationIssue } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "./common";
import type { CoreEntries, Manifest, PointDecl } from "./sdk-types";

export interface PluginRecord extends PluginSummary {
  /** The folder on this computer. */
  folder: string;
  /** The person's choice of where its servers are used from (`plugin.setPlace`); absent, the plugin's own (`computers/plugin-place.ts`). */
  placeChoice?: PluginPlace;
  /** The tree hash the user last OK'd (an OK card's approve); `treeHash` is the folder now. */
  okHash?: string;
  /** The catalog revision its OK was given at (`GRANT_REVISION`); absent for an OK from before revisions were kept. A grant
   *  made before revision 19 reads neither kind of data (`granted` leaves `conversation.read` and `sessions.read` out)
   *  until the plugin asks again (§3.6). */
  okRevision?: number;
  /** A change to its card styling waits for its OK: approval cards keep the styling of `okHash`. */
  cardStylingHeld?: boolean;
  /** As validated: refused contributions and entries left out; undefined when the plugin itself is refused. */
  manifest: Manifest | undefined;
  /** The capabilities its manifest declares, the folder as it is now. */
  capabilities: readonly string[];
  /** The capabilities the user granted: those its OK covers, empty before the OK, after a refusal or a block, and for an
   *  invalid plugin. `PluginDetail.capabilities` is this set. It stays set while the plugin is off or stopped (what the
   *  OK covers didn't change): what a plugin may USE now is `grantsInForce`, which every one of its connections and its
   *  host half's API calls go by. A plugin's layer connection gets exactly what its host process would get at that
   *  moment: nothing while it is off, stopped, blocked, refused, invalid or waiting for its OK; while a change waits for a
   *  new OK, the registry's own answer for its process (the old grant while the old version keeps running on the old
   *  OK, as an update that adds no trigger does; nothing while it is held until the OK). */
  granted: readonly string[];
  issues: readonly ValidationIssue[];
  provenance: PluginProvenance;
}

/** `off`: a part beside its plugin's bot while the user has those parts switched off (§5.5): listed, never used. */
export type ContributionState = "active" | "waiting" | "refused" | "off";

/** The states in which a plugin's code runs and may use what its OK granted (the plugin API router's own rule). */
export const RUNNING_STATES: ReadonlySet<PluginState> = new Set<PluginState>(["running", "waiting"]);

/** What a plugin may use now: its grant while it is on and in a running state, else nothing (see `granted`). An unknown
 *  plugin gets nothing. */
export function grantsInForce(record: Pick<PluginRecord, "enabled" | "state" | "granted"> | undefined): readonly string[] {
  return record !== undefined && record.enabled && RUNNING_STATES.has(record.state) ? record.granted : [];
}

/** Where an install came from: the OK's rule is the same for each, a sealed card (S1). */
export type InstallFrom = "cli" | "app" | "layer" | "bot";

/** A switch applied, or a found plugin's OK card raised. */
export type SwitchResult = { applied: true } | { applied: false; card: string };

export interface Contribution<T = unknown> {
  point: string;
  pluginId: string;
  /** Where the entry is in the manifest: `models/0`, `mcpServers/blender`, `ui/2`, `luna.cards/1`, `bot`. */
  ref: string;
  /** Its id where its point has one: the provider, voice, backend or computer provider id, the trigger type, the
   *  server's name, a command's `<namespace>.<name>`, a `ui` or theme entry's id. */
  entryId?: string;
  /** A keyed entry's key (`ui` entries' `key`, a trigger's type). */
  key?: string;
  value: T;
  state: ContributionState;
  /** "waiting for `pill.target`", "`fish` is taken by `fish-audio`". */
  reason?: string;
}

export interface RegisteredPoint {
  name: string;
  shape: PointDecl["shape"];
  /** `core` for the core's points; otherwise the entry that declares it. */
  declaredBy: "core" | { pluginId: string; ref: string };
  /** Has `props`: a UI spot, filled through `ui` (§5.4). */
  spot: boolean;
  /** It exists now: its declaring entry is active. */
  active: boolean;
  /** The catalog's declaration for a well-known name (review S2), whatever the declarer wrote; the declarer's for any
   *  other point. */
  decl?: PointDecl;
}

/** `changed`: the folder is no longer the tree the card showed, so nothing was approved (review S7). */
export type ApproveResult = "approved" | "changed";

export type RegistryChange =
  | { type: "plugin"; id: string; state: PluginState }
  | { type: "entries"; point: string }
  | { type: "removed"; id: string };

export interface PluginRegistry {
  list(): PluginRecord[];
  get(id: string): PluginRecord | undefined;
  /** A point's entries from every plugin that is on, in the synced list's order, whatever their state. */
  entries<P extends keyof CoreEntries>(point: P): Contribution<CoreEntries[P]>[];
  entries(point: string): Contribution[];
  points(): RegisteredPoint[];
  /** The user's switch (§5.1). On a found plugin it raises the sealed OK card (`{ applied: false, card }`) and loads
   *  nothing; on a plugin OK'd and switched off it applies. Rejects `refused` for a blocked, refused or invalid plugin,
   *  and for switching the bundled `moss` plugin off. With `part: "app"`, only the plugin's parts beside its bot
   *  (§5.5): the bot and the plugin's own switch stay; refused for a plugin with no such parts. */
  setEnabled(id: string, enabled: boolean, opts?: { part?: "app" }): Promise<SwitchResult>;
  /** A plugin installed into the folder (`plugin.install`), from anywhere: found, with its sealed OK card raised at once
   *  (`card`). A plugin already OK'd for this tree, or not found, raises none. */
  installed(id: string, from: InstallFrom): Promise<{ state: PluginState; card?: string }>;
  /** The user's OK for a found plugin, or for a change waiting for one: one card covers a plugin and its children, with
   *  a checkbox each (§5.1). `treeHash` is the tree the card showed; `selection` the children's checkboxes. */
  approve(id: string, treeHash: string, selection?: Readonly<Record<string, boolean>>): Promise<ApproveResult>;
  /** The user refused it; it stays off until its folder changes. */
  refuse(id: string): Promise<void>;
  /** Resolves once the records a person's action wrote are on disk; rejects `failed` when a write failed (the change is
   *  kept and tried again). */
  recorded?(): Promise<void>;
  watch(fn: (change: RegistryChange) => void): Unsubscribe;
  /** A plugin's tree changed under its id while its state stayed (an update applied that keeps running, a workshop
   *  plugin's edit in place): what `watch` doesn't report. The plugin host reloads its host half on it and its MCP
   *  servers are listed again. Optional: a registry whose trees never change in place has none. */
  watchTrees?(fn: (changed: { id: string }) => void): Unsubscribe;
  /** The user's choice for a one-at-a-time point (§5.4 "One at a time"), kept with the records: the entry they picked
   *  in Settings, whether it runs now or not; undefined when they picked none. A removed plugin's choices go with it. */
  chosen?(point: string): { pluginId: string; entryId: string } | undefined;
  /** Keeps the user's choice (only the user's own door calls it: Settings' picker, `point.active.set`), or forgets it;
   *  reported as an `entries` change of the point. */
  choose?(point: string, ref: { pluginId: string; entryId: string } | undefined): void;
}

/** The entry field each core point keeps unique among enabled plugins (§5.1 "Entry ids"); the plugin SDK's catalog
 *  (`CORE_POINTS[].uniqueBy`) says the same, which a test checks. */
export const UNIQUE_ENTRY_FIELD: Readonly<Partial<Record<keyof CoreEntries, string>>> = {
  models: "provider",
  agentBackends: "id",
  triggers: "type",
  computerProviders: "id",
};

/** The spots the app's own plugin runtime declares (§5.3 "App core points"). Every other spot is a plugin's, and an entry at one waits until it is declared. The
 *  catalog's spots of `app`, written out because the contracts import no SDK (plugin-host/tests/bot-switches.test.ts holds them equal). */
export const CORE_SPOTS: readonly string[] = ["app.root", "bot.head", "app.surface", "app.background", "app.tray"];
