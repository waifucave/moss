// Which capability each plugin-API call needs, and where it exists (spec §5.4 "Capabilities": "each one gates a fixed
// set of calls and live events, listed in the plugin SDK's reference"). The plugin host gates `pluginHost.api` calls
// by this table (B-M2); the UI runtime does the same in layers (lane E). `satisfies` keeps it exactly in step with
// `PluginApi`: a call added there and missing here, or the reverse, fails the typecheck.
import type {
  ApprovalsApi, BotsApi, DesktopNotifications, BrowserApi, CommandsApi, ComputersApi, ConversationApi, DevicesApi, FilesApi, HostApi, KeysApi,
  LogsApi, MemoryApi, ModelApi, NetApi, NotifyApi, OutsideApi, PluginApi, PluginsApi, PointsApi, RoutinesApi, SecretsApi, SettingsApi, SyncedStore,
  ShellApi, TerminalApi, UiSendApi, UsageApi,
  TurnsApi, StreamsApi, SessionsApi, TalksApi, ActivityApi, PicturesApi, DownloadsApi, ElsewhereApi, ToolsApi,
} from "../api/plugin-api";
import type { HostProcess } from "@waifucave/moss-protocol";
import { isKindFamily, kindCapability } from "@waifucave/moss-protocol/plugin-host";

type Fn = (...args: never[]) => unknown;
type FnKeys<T> = { [K in keyof T & string]-?: NonNullable<T[K]> extends Fn ? K : never }[keyof T & string];

/** Every call of the plugin API, by its dotted path. */
export type ApiCallPath =
  | FnKeys<PluginApi>
  | `points.${FnKeys<PointsApi>}` | `commands.${FnKeys<CommandsApi>}` | `host.${FnKeys<HostApi>}` | `ui.${FnKeys<UiSendApi>}`
  | `storage.synced.${FnKeys<SyncedStore>}` | `net.${FnKeys<NetApi>}` | `outside.${FnKeys<OutsideApi>}` | `secrets.${FnKeys<SecretsApi>}` | `keys.${FnKeys<KeysApi>}`
  | `settings.${FnKeys<SettingsApi>}` | `conversation.${FnKeys<ConversationApi>}` | `memory.${FnKeys<MemoryApi>}`
  | `bots.${FnKeys<BotsApi>}` | `routines.${FnKeys<RoutinesApi>}` | `computers.${FnKeys<ComputersApi>}` | `devices.${FnKeys<DevicesApi>}`
  | `approvals.${FnKeys<ApprovalsApi>}` | `files.${FnKeys<FilesApi>}` | `browser.${FnKeys<BrowserApi>}` | `terminal.${FnKeys<TerminalApi>}`
  | `plugins.${FnKeys<PluginsApi>}` | `shell.${FnKeys<ShellApi>}`
  | `usage.${FnKeys<UsageApi>}` | `logs.${FnKeys<LogsApi>}` | `notify.${FnKeys<NotifyApi>}`
  | `desktop.${FnKeys<DesktopNotifications>}`
  | `turns.${FnKeys<TurnsApi>}` | `streams.${FnKeys<StreamsApi>}`
  | `sessions.${FnKeys<SessionsApi>}` | `talks.${FnKeys<TalksApi>}` | `activity.${FnKeys<ActivityApi>}` | `pictures.${FnKeys<PicturesApi>}`
  | `downloads.${FnKeys<DownloadsApi>}` | `tools.${FnKeys<ToolsApi>}` | `model.${FnKeys<ModelApi>}`
  | `elsewhere.${FnKeys<ElsewhereApi>}`;

/** How many notifications a plugin may send in a minute, and in an hour (`notify.send`, its host half and its layer
 *  together). */
export const NOTIFY_PER_MINUTE = 3;
/** `outside.run` (P5): each of a program's outputs is cut at this many bytes; its time is 60 s unless asked, at most
 *  10 minutes. */
export const OUTSIDE_OUTPUT_MAX = 1_048_576;
export const OUTSIDE_TIMEOUT_MS = 60_000;
export const OUTSIDE_TIMEOUT_MAX_MS = 600_000;
/** `outside.serve`: how long a server has to print its ready line, or take a connection on its port. */
export const OUTSIDE_SERVE_READY_MS = 60_000;
/** The event a plugin's components hear on `host.on` each time one of its servers was started again after an exit nobody
 *  asked for: `{ name, url }`. */
export const OUTSIDE_SERVER_RESTARTED_EVENT = "moss.outside.server-restarted";
export const NOTIFY_PER_HOUR = 20;
/** Point messages (`points.send`): the most one may carry, serialized, and how many a plugin may send a second (its host
 *  half and its parts together, every point). */
export const POINT_MESSAGE_MAX_BYTES = 65_536;
export const POINT_MESSAGES_PER_SECOND = 60;

export interface ApiCallInfo {
  /** The capability it needs; `call:*` is `call:<the target's top-level id>`, `network:*` the URL's host, and a family
   *  by kind (`activity.read.*`, `picture.read.*`, spec revision 19 §3.6) that family's capability for the kind of data
   *  the call reaches (`target.kind`). */
  readonly capability?: string;
  /** Host halves in any process; only a host half in a process of the plugin's own (`own`, never a worker of a shared
   *  process); only the `moss` process (the owner's answer to S4); components (UI layers); or both. */
  readonly where: "host" | "own" | "moss" | "ui" | "both";
  /** Listed, but no side serves it yet: why. The core refuses it with this reason ("isn't available yet"), whatever the
   *  plugin's capabilities, and the SDK's `PluginApi` types it as absent, so calling it is a type error. */
  readonly notYet?: string;
}

/** Where a call comes from: a component, or a host half in the process the core started it in (`HostProcess`). */
export type ApiCaller = "ui" | HostProcess;


const both = (capability?: string): ApiCallInfo => (capability ? { capability, where: "both" } : { where: "both" });
/** The MOSS Browser's calls: the bundled tree's Browser tool (its host half, for the session whose tool call it serves) and
 *  the bundled panel (its component, for the person). The core serves no other plugin's. */
const BROWSER: ApiCallInfo = { capability: "browser", where: "both" };

export const API_CALLS = {
  confirm: both(), confirmCard: both(),
  recordCost: { where: "host" }, bell: { where: "host" },
  // A component's own keys in the user's language (§5.5: components read them through `t`). A host half has none: its
  // calls cross to the core, and `t` answers at once with a string, which only a component's runtime can (`useT`).
  t: { where: "ui" },
  "points.entries": both(), "points.watch": both(), "points.call": both(),
  /** A one-at-a-time point's active entry (§5.4): its declarer's tree and its fillers read it. */
  "points.active": both(), "points.onActive": both(),
  /** Point messages: between a point's declarer and its fillers, both ways, in order, capped. Filling the point (its
   *  `fills` line on the filler's OK card) is the gate. */
  "points.send": both(), "points.onMessage": both(),
  /** Its own tree's commands with no capability; another plugin's with `call:<its top-level id>`. */
  "commands.run": both("call:*"), "commands.list": both(),
  "host.call": { where: "ui" }, "host.on": { where: "ui" },
  /** P5: the programs its manifest names (`host.outside.programs`, each on its OK card with a warning), run outside the
   *  sandbox with the user's own access; the list is the grant, so no capability. Host halves only. */
  "outside.run": { where: "host" },
  /** Its manifest's servers (`host.outside.servers`), started as the person and kept running; the list is the grant.
   *  Only a host half in a process of its own. */
  "outside.serve": { where: "own" }, "outside.stop": { where: "own" },
  /** Its manifest's spawns (`host.outside.spawns`): a program the engine starts as the person and keeps running, whose output and
   *  input the host half gets as byte streams (the engine's own streams, `outside/…`). The list is the grant. Only a host half
   *  in a process of its own. */
  "outside.spawn": { where: "own" },
  "ui.send": { where: "host" },
  /** A layer reads its own store (`plugin.layer.call`) and hears its changes (`plugin_store_changed`); only its host half
   *  writes it, so what a component hands over is checked by the plugin's own code first. */
  "storage.synced.get": both(), "storage.synced.keys": both(),
  "storage.synced.set": { where: "host" }, "storage.synced.delete": { where: "host" }, "storage.synced.watch": { where: "host" },
  "net.fetch": both("network:*"),
  "net.page": { capability: "browser.page", where: "moss" },
  /** A host half's alone: a component has no connection of its own. */
  "net.socket": { capability: "network:*", where: "host" },
  /** Only a process of the plugin's own; never a worker of a shared process, never a layer (§5.2). */
  "secrets.get": { where: "own" },
  /** Only the `moss` process (S4): a bundled plugin's own per-computer key pairs, whose private half stays in the core. */
  "keys.publicKey": { where: "moss" }, "keys.open": { where: "moss" }, "keys.delete": { where: "moss" },
  "settings.get": both(), "settings.watch": both(), "settings.set": both(),
  "conversation.list": both("conversation.read"), "conversation.get": both("conversation.read"),
  "conversation.history": both("conversation.read"), "conversation.watch": both("conversation.read"), "conversation.follow": both("conversation.read"),
  "conversation.note": both("conversation.post"), "conversation.send": both("conversation.post"), /** A component's only, and only as the user's own answer (the conversation part answers the question card the user filled
   *  in, through the app's `session.answer`): no host half answers a question as the user. */
  "conversation.answer": { capability: "conversation.post", where: "ui" },
  /** A bot plugin's own bot's memory needs no capability; any other bot's needs `memory.read`, which the core checks per
   *  bot (the coordinator's ruling: what the OK card says decides). Read-only. */
  "memory.list": both(), "memory.read": both(),
  "bots.list": both("bots.read"), "bots.get": both("bots.read"), "bots.watch": both("bots.read"),
  /** A bot plugin's own bot's routines need no capability; every bot's need `routines.read`, checked per bot. */
  "routines.list": both(), "routines.runs": both(),
  /** A host half's own trigger firing a routine it was armed for: no capability, the core checks the plugin contributes
   *  that trigger type (its card says it starts routines). */
  "routines.fire": { where: "host" }, "routines.say": { where: "host" },
  /** A talk the person opened with a press in a part of this plugin's (`useTalk`): its host half sends that one session what it hears them say. */
  "talks.say": { capability: "user.send", where: "host" }, "talks.close": { capability: "user.send", where: "host" }, "talks.watch": { capability: "user.send", where: "host" },
  "computers.list": both("computers.read"), "computers.get": both("computers.read"), "computers.watch": both("computers.read"),
  "computers.holds": both("computers.control"), "computers.takeHold": { capability: "computers.control", where: "host" },
  "computers.releaseHold": { capability: "computers.control", where: "host" }, "computers.setUserWorking": { capability: "computers.control", where: "host" },
  "computers.setActionRunning": { capability: "computers.control", where: "host" }, "computers.mossWindows": { capability: "computers.control", where: "host" },
  "devices.list": both("devices.read"), "devices.watch": both("devices.read"), "devices.revoked": both("devices.read"),
  /** Components only, with `approvals`: which cards wait for this plugin's own bot (the bundled `moss` tree: all), ids and
   *  places, never a card's text. A host half has no cards: they are the user's, and a sealed frame is a component's. */
  "approvals.pending": { capability: "approvals", where: "ui" }, "approvals.watch": { capability: "approvals", where: "ui" },
  "files.stat": both("files"), "files.readText": both("files"), "files.readBytes": both("files"), "files.write": both("files"),
  "files.writeBegin": both("files"), "files.writePiece": both("files"), "files.writeEnd": both("files"),
  "files.list": both("files"), "files.remove": both("files"), "files.move": both("files"), "files.glob": both("files"), "files.grep": both("files"),
  "files.watch": both("files"),
  "files.path": { capability: "files", where: "host" },
  "files.folderSave": { capability: "files", where: "host" },
  /** The pickers and the media URL: a component's (the page asks the app's own dialog, gesture-bound). Lane A adds the host
   *  half's `files.path` (a grant's real path, never a page's) beside them. */
  "files.pickOpen": { capability: "files", where: "ui" }, "files.pickFolder": { capability: "files", where: "ui" }, "files.pickSave": { capability: "files", where: "ui" },
  "files.url": { capability: "files", where: "ui" }, "files.onDrop": { capability: "files", where: "ui" },
  /** The bundled `moss` tree's host halves only, for a tool call they serve (the Browser tool): the session that call
   *  is for drives the MOSS Browser, under its own rules; the bundled panel's component acts for the person and alone
   *  places a tab in a view and hears the tabs change. A third-party plugin's `browser` isn't served: raw DevTools on the
   *  person's signed-in pages is more than an OK card's one line can carry. */
  "browser.toolCaller": { capability: "browser", where: "host" }, "browser.tabs": BROWSER, "browser.open": BROWSER,
  "browser.close": BROWSER, "browser.navigate": BROWSER,
  "browser.show": BROWSER, "browser.hide": BROWSER, "browser.screenshot": BROWSER, "browser.cdp": BROWSER,
  /** Components only: a listener can't cross a call, so the panel hears the tabs change as the core's `tab_changed` and
   *  `tab_closed` events; a page's DevTools events (`onCdpEvent`) are a component's watch, the panel's alone, of the `Page.*` events. */
  "browser.watch": { capability: "browser", where: "ui" }, "browser.onCdpEvent": { capability: "browser", where: "ui" },
  /** Components only: the person's explicit give-back of a tab they took over. */
  "browser.giveBack": { capability: "browser", where: "ui" },
  /** Components only: what the person points at in the page, one call for each press of theirs. */
  "browser.point": { capability: "browser", where: "ui" },
  /** Components only, of the bundled `moss` tree: what reaches a terminal the runtime derives from trusted events. */
  "terminal.open": { capability: "terminal", where: "ui" }, "terminal.join": { capability: "terminal", where: "ui" }, "terminal.input": { capability: "terminal", where: "ui" },
  "terminal.onData": { capability: "terminal", where: "ui" }, "terminal.resize": { capability: "terminal", where: "ui" },
  "terminal.close": { capability: "terminal", where: "ui" },
  /** Components only (a layer's own frames in a bot's tab or filling a sidebar or bar spot): the window itself. The reads answer where it is; the acts
   *  count only inside the user's own key press or click in the calling frame (the Plugins page's rule). */
  "shell.state": { capability: "shell.read", where: "ui" }, "shell.watch": { capability: "shell.read", where: "ui" }, "shell.apps": { capability: "shell.read", where: "ui" }, "shell.account": { capability: "shell.read", where: "ui" },
  "shell.openBotEditor": { capability: "shell.control", where: "ui" }, "shell.openPanel": { capability: "shell.control", where: "ui" },
  "shell.closePanel": { capability: "shell.control", where: "ui" }, "shell.togglePanel": { capability: "shell.control", where: "ui" },
  "shell.setSidebar": { capability: "shell.control", where: "ui" }, "shell.toggleSidebar": { capability: "shell.control", where: "ui" },
  "shell.go": { capability: "shell.control", where: "ui" }, "shell.openSettings": { capability: "shell.control", where: "ui" }, "shell.dragWindow": { capability: "shell.control", where: "ui" }, "shell.provide": { capability: "shell.control", where: "ui" },
  /** Components only, of the bundled `moss` tree (the plugin index browser). */
  "plugins.install": { capability: "plugins.install", where: "ui" },
  /** Lane D's usage rows and this computer's plan readings, read-only. */
  "usage.rows": both("usage.read"), "usage.plans": both("usage.read"),
  "usage.summary": both("usage.read"), "usage.watch": both("usage.read"),
  /** A plugin's own tree's logs need no capability; MOSS's own (`"core"`) and any other plugin's need `logs.read`,
   *  which the core checks per source (the coordinator's ruling: what the OK card says decides). */
  "logs.read": both(), "logs.follow": both(),
  "notify.send": both("notify"),
  /** This computer's own notifications (the local app's `app.notify`): only the bundled `moss` tree's process, for its
   *  desktop notifier (§10). Any other plugin reaches the user through `notify.send`, under the core's rules (its name
   *  shown, its rate, the user's mute, never while a card waits). */
  "desktop.show": { where: "moss" }, "desktop.close": { where: "moss" },
  /** One-at-a-time queues (§5.4 "Turns"), in both halves, with no capability of their own: the name decides. A plugin's
   *  own (`<its id>/<name>`) is open to it; another plugin's only if that plugin's manifest lists the name
   *  (`contributes.turns`); a device turn (`device/speech`) needs the capability the turns catalog names (`audio`). */
  "turns.take": both(), "turns.done": both(), "turns.extend": both(), "turns.state": both(), "turns.watch": both(),
  /** Byte streams between a plugin's own two halves (§5.4 "Streams"), in both halves, with no capability: a stream
   *  connects only one plugin's own halves, or (`points.stream`) a caller to a handler it may already `points.call`. */
  "points.stream": both(),
  "streams.open": both(), "streams.accept": both(), "streams.fromEngine": both(), "streams.intoEngine": both(), "streams.write": both(), "streams.end": both(), "streams.cancel": both(), "streams.ack": both(),
  /** Spec revision 19 (§3.6, G4 to G6), shapes pinned by lane SP; lane AF serves them. Code sessions by `sessions.read`;
   *  the activity feed and live pictures by kind; `pictures.publish` by the server's manifest (`picture: true`) and the
   *  tool call it serves, with no capability. */
  "sessions.list": { capability: "sessions.read", where: "both" }, "sessions.get": { capability: "sessions.read", where: "both" },
  "sessions.watch": { capability: "sessions.read", where: "both" }, "sessions.history": { capability: "sessions.read", where: "both" },
  "sessions.follow": { capability: "sessions.read", where: "both" },
  /** Which sessions there are and when each begins and ends, for a host half that keeps something for each: names only, by a capability of its own. */
  "sessions.names": { capability: "sessions.names", where: "host" }, "sessions.watchNames": { capability: "sessions.names", where: "host" },
  "activity.list": { capability: "activity.read.*", where: "both" }, "activity.watch": { capability: "activity.read.*", where: "both" },
  "pictures.list": { capability: "picture.read.*", where: "both" }, "pictures.watch": { capability: "picture.read.*", where: "both" },
  "pictures.open": { capability: "picture.read.*", where: "both" },
  "pictures.publish": { where: "host" },
  /** The archives its own manifest names (`downloads`), in both halves, with no capability: the OK card names each one,
   *  and a plugin reaches only its own. */
  "downloads.status": both(), "downloads.fetch": both(), "downloads.list": both(),
  /** A file of its own ready download, read by its host half (a page's `index.html`, up to 4 MiB). */
  "downloads.read": { where: "host" },
  /** A program file of its own ready download, checked and made executable, for a host half that runs programs (a
   *  process of its own with `host.programs`). */
  "downloads.program": { where: "own" },
  /** A component's import of a module of its own ready download, made in the layer by the SDK (its own origin, under the
   *  download's base), never sent to the core: a host half reads files with `read`. */
  "downloads.import": { where: "ui" },
  /** Whose tool call a host half is serving (the session, its kind and bot, as the core recorded it): no capability, a host
   *  half's alone, refused outside a tool call. */
  "tools.currentCaller": { where: "host" },
  /** A tool of the plugin's own MCP server that only reads, outside any session (`ToolsApi.read`): the bundled tree's triggers. */
  "tools.read": { capability: "tools.read", where: "moss" },
  /** The same plugin's host half on the person's other environments (`ElsewhereApi`): the bundled tree's alone, no capability. */
  "elsewhere.tell": { where: "moss" }, "elsewhere.watch": { where: "moss" },
  /** One model call for the session whose tool call the host half is serving, under that session's provider credentials
   *  inside the core (the plugin never sees a key): no capability, a host half's alone, refused outside a tool call and
   *  when the session's provider has no small model to run it. Absent a named model tag it runs on the session's
   *  provider's light model (the titles job's choice for that session's model). */
  "model.complete": { where: "host" },
  "model.background": { where: "host" },
} as const satisfies Record<ApiCallPath, ApiCallInfo>;

/** Whether a plugin with these capabilities has a call, where it runs (§5.4: without the capability, the call doesn't
 *  exist for that plugin). `target` is the command's plugin for `commands.run`, the URL's host for `net.fetch`. */
export function apiCallAllowed(call: string, where: ApiCaller, capabilities: readonly string[], target?: { plugin?: string; host?: string; port?: number; kind?: "sessions" | "bots" }, allowNetwork?: (caps: readonly string[], host: string, port?: number) => boolean): boolean {
  const info = (API_CALLS as Record<string, ApiCallInfo>)[call];
  if (!info) return false;
  const reaches = info.where === "both"
    || info.where === where
    || (info.where === "host" && where !== "ui");
  if (!reaches) return false;
  if (info.capability === undefined) return true;
  if (info.capability === "call:*") return target?.plugin !== undefined && capabilities.includes(`call:${target.plugin.split("/")[0]}`);
  if (info.capability === "network:*") return target?.host !== undefined && allowNetwork !== undefined && allowNetwork(capabilities, target.host, target.port);
  if (isKindFamily(info.capability)) return target?.kind !== undefined && capabilities.includes(kindCapability(info.capability, target.kind));
  return capabilities.includes(info.capability);
}
