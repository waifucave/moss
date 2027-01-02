// The daemon's one plugin host (B-M2; spec §5.2, §5.4): a `CorePluginHost` over the plugin registry, its processes
// launched on the plugin Bun with MOSS's load guard, and the plugin API's router served to them.
//
// * Processes: one per key, `moss` (the bundled `moss` tree), `shared` (every other Bun plugin) and `own:<id>` (a
//   plugin that asks for its own), started when a plugin first needs one and started again after it exits. A Node
//   plugin's process isn't served yet: starting one fails with why, under the crash rules.
// * A process gets only a small environment (the path, home, temp folder and locale), never the daemon's: its workers
//   copy theirs from it.
// * The router: the process check (S4) and the capability gate, in front of the areas served here (points, synced
//   storage, settings, commands and, with an approval broker, confirm cards).
// * Logs: a worker's console lines go to `<home>/logs/plugins/<id>.log` (rate-limited, rotated at a cap:
//   `pluginLogWriter`), a process's own output to the daemon's log.
// * `pluginSecrets`: one plugin's own items, read-only, for the model plugins (lane A): `forPlugin(id).get(name)`
//   reads `{ owner: { kind: "plugin", pluginId: id }, name }` (where plugin settings put their `secret` fields) and
//   nothing else, so no reference to the core's, the user's or another plugin's items passes through (#322's review, S3).
import type { CardOpener } from "../devices/rpc";
import { wrapperOpensNetwork } from "../registry/wrap";
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { topPluginIdOf } from "@waifucave/moss-protocol";
import { fencedCommand, fencedSpawn, personReadDenies, pluginFenceAvailable, toolCacheEnv, type PluginFenceInput } from "../registry/plugin-fence";
import { pluginFenceProfileApart } from "../registry/plugin-fence-thread";
import { blocking } from "../loop-watch";
import { realPathSync } from "../real-path";
import { placedViewOf, stagedBundledDir } from "../registry/bundled-stage";
import { PluginHelpers, type HelperApp, type HelperLauncher, type HelperWorld, type PluginHelperAccess } from "../registry/plugin-helper";
import { API_CALLS, parseStagedProgram, reachesPublicNetwork, type ApiCallPath } from "@waifucave/moss-plugin-sdk";
import { hostAllowed, hostRules, startPluginProxy, type PluginProxy } from "./net-proxy";
import { dirname, join, sep } from "node:path";
import type { HostProcess, Platform } from "@waifucave/moss-protocol";
import { SystemClock } from "../clock/system-clock";
import { commandOwner, commandsApi } from "../commands/views";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError, isContractError } from "../contracts/common";
import { guardApiRouter, hostProcessFor, isCrashStop, type ApiRouter, type InstallRecord, type PluginHost } from "../contracts/plugin-host";
import { grantsInForce, RUNNING_STATES, type PluginRecord, type PluginRegistry } from "../contracts/plugin-registry";
import { TurnQueues } from "../turns/queue";
import { turnsApi } from "../turns/api";
import { StreamHub } from "../streams/hub";
import { activityApi } from "../activity/api";
import type { EngineActivityFeed } from "../activity/feed";
import { picturesApi, type PictureSessions } from "../pictures/api";
import type { EngineLivePictures } from "../pictures/live-pictures";
import { streamsApi } from "../streams/api";
import type { SecretStore, SecretValue } from "../contracts/secret-store";
import { areasParts, type AreaServices } from "./api/areas";
import { PointMessages } from "./api/point-messages";
import { confirmApi } from "./api/confirm";
import { keysApi } from "./api/keys";
import { logsApi } from "./api/logs";
import { PreviewLifetime } from "./preview-lifetime";
import { toolsApi } from "./api/tools";
import { envValue, noUserHome, outsideApi, outsideOf, outsideReadFolders, outsideWriteFolders, outsideServersApi, outsideSpawnsApi, resolveOutsideProgramAsync, resolveStagedProgramAsync, type StagedPrograms } from "./api/outside";
import { PluginServers } from "./api/outside-servers";
import { foldersHere, outsideWritesOf } from "../registry/outside-homes";
import { PluginSpawns } from "./api/outside-spawns";
import { builtCopy } from "../approvals/bundled-tools";
import { pointChanges, pointsApi } from "./api/points";
import { createApiRouter, handlerOf, type ApiHandlers } from "./api/router";
import { filePluginSettings, PluginSettings, settingsApi } from "./api/settings";
import { fileSyncedStores, storageApi, SyncedStores } from "./api/storage";
import { assetPath, pluginDataFolder, pluginPath } from "./paths";
import { CorePluginHost, type HostedRecord } from "./core-host";
import { bringsModels } from "./socket-wire";
import { withSettingHosts } from "../runtime-sdk/model-plugins/setting-hosts";
import { declaredDownloadNames, downloadsApi, hostProgramsPicksViaFiles, hostRunsPrograms, PluginDownloads, programDownloadFolders } from "../plugin-downloads";
import { thisPlatform } from "../registry/core";
import type { VerifiedFiles } from "./runtime";
import { hostProcessLaunch, spawnHostProcess, type HostProcessLaunch } from "./launch";
import { START_RANK, type StartLine } from "./start-line";
import type { RpcPeer } from "./link";

/** The environment variables a plugin-host process gets from the daemon's. */
const HOST_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "USER", "LOGNAME", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE"];

/** B's gate's network rule for `net.fetch`: a host on the plugin's GRANTED `network:` list, read as its proxy reads it
 *  (`hostRules`/`hostAllowed`, net-proxy.ts: no port means 443 and 80), or, when the granted set holds `network:public`
 *  (any plugin's, after its OK card's warning line), any host on 443 or 80 (that fetch is keyless, through MOSS's web safeguards:
 *  runtime-sdk/model-plugins/public-fetch.ts, which takes https on the default port only). `port` is the URL's, or its
 *  scheme's (the router's `targetOf`). The tree's proxy (net-proxy.ts) gives a `network:public` tree's programs the same
 *  reach with the same floors, by method: a CONNECT on 443 or a plain request on 80. */
export function pluginNetworkAllowed(caps: readonly string[], host: string, port?: number): boolean {
  if (port === undefined) return false;
  return hostAllowed(hostRules(caps), host, port) || (reachesPublicNetwork(caps) && (port === 443 || port === 80));
}

/** The process key a plugin's host half runs under (`moss`, `own:<id>`, `shared:<top id>`), as `connect` names it. */
export function hostProcessKey(process: HostProcess, pluginId: string): string {
  return process === "moss" ? "moss" : process === "own" ? `own:${pluginId}` : `${process}:${topPluginIdOf(pluginId)}`;
}

/** The temp folder of one host process: `<home>/run/plugin-tmp/<key>/`, its `TMPDIR`, `TMP` and `TEMP` whether or not it
 *  runs fenced (what a plugin's `os.tmpdir()` answers, and where a tool's file handed back by path must be). */
export function pluginTempFolder(home: string, key: string): string {
  return join(home, "run", "plugin-tmp", key.replace(/[^a-z0-9-]/g, "_"));
}

/** What one host process's fence holds (2f): its plugin tree's folder, its data and temp folders, what every host process
 *  reads, and its network. A process of one plugin's own that runs programs (`host.programs`, a top-level plugin's or a
 *  child of MOSS's own `moss` tree) gets any program and forks, the package managers' installs read-only, and the
 *  files the user picked for it, within the same walls; every other host runs only its Bun and starts no process.
 *  `downloadReads`: its own downloads' folders for this computer and the folders MOSS's build keeps for it (`downloads.program`),
 *  read only, and only for a process that runs programs. */
export function hostProcessFence(o: {
  mossHome: string; userHome: string; tree: string; tmp: string; data: string; key: string;
  reads: readonly string[]; outsideReads: readonly string[]; helperReads: readonly string[]; helperSocket?: string;
  network: PluginFenceInput["network"]; execBun: string; programs?: { read: readonly string[]; write: readonly string[] };
  downloadReads?: readonly string[];
  /** The user's folders its manifest names to write (`host.outside.write`), for a process of its own. */
  outsideWrites?: readonly string[];
}): PluginFenceInput {
  const helperSockets = o.helperSocket !== undefined ? { sockets: [o.helperSocket] } : {};
  const read = [o.tree, ...o.reads, ...o.outsideReads, ...o.helperReads];
  return o.programs !== undefined
    ? {
      mossHome: o.mossHome, userHome: o.userHome,
      read: [...read, ...(o.downloadReads ?? [])], write: [o.data, o.tmp, ...o.programs.write, ...(o.outsideWrites ?? [])], exec: "any", tools: true, network: o.network,
      ...(o.programs.read.length > 0 ? { picked: o.programs.read } : {}), ...helperSockets,
    }
    : {
      mossHome: o.mossHome, userHome: o.userHome,
      read, write: [o.data, o.tmp, ...(o.outsideWrites ?? [])], exec: "plugin", execs: [o.execBun], fork: false, network: o.network,
      ...(o.key === "moss" ? { noNativeCode: true } : {}), ...helperSockets,
    };
}

export interface DaemonPluginHost {
  readonly preview?: PreviewLifetime;
  /** The one host: processes `moss`, `shared` and `own:<id>`, with the router and API channel inside. */
  readonly host: PluginHost;
  /** The registry it serves. */
  readonly registry: PluginRegistry;
  /** The one stream hub: a core feature offers named streams on it (`StreamHub.offer`) to components, host halves and the app's window. */
  readonly streams: StreamHub;
  /** One plugin's own items, read-only: the owner is fixed as `{ kind: "plugin", pluginId }`. */
  readonly pluginSecrets: PluginSecrets;
  /** A plugin tree's network proxy, for a hook or MCP server of one of its plugins (2g); undefined once closed. */
  proxyFor(pluginId: string): PluginProxy | undefined;
  /** The helper a plugin's stdio servers may use (§5.2, `registry/plugin-helper.ts`: its own, or the one whose owner
   *  lists it): its socket and data folder, and a lease each server holds while it runs. Undefined for a plugin that may
   *  use none, and once closed. */
  helperFor(pluginId: string): PluginHelperAccess | undefined;
  /** The pid of the process a plugin's host half runs in now, if one is up (a test kills only a process it started). */
  pidOf(pluginId: string): number | undefined;
  /** Ends the plugin's OWN host process if it has one up, and, for a top-level plugin (its whole tree is going), the tree's shared process too (a
   *  removal moves its data folder, which a running process may hold open on Windows). Answers the pids it ended. */
  stopOwn(pluginId: string): number[];
  /** Before an update renames the engine's tree (`placeEngineAsync`'s step): stops every server and spawn that runs from a
   *  bundled plugin's placed folder, and waits for them to exit for at most `boundMs` (an update never hangs on one that
   *  won't: the rename is tried anyway, and one that fails leaves the old tree in use). Each starts again at its plugin's
   *  next use. Answers what it stopped and whether all of them exited in time. */
  stopPlaced(boundMs: number): Promise<{ stopped: string[]; exited: boolean; restart: () => void }>;
  /** The user's side of plugin settings (`plugin.settings.get`/`set`). */
  readonly settings: PluginSettings;
  /** The plugins' synced stores, the one handle the plugin API serves (`storage.synced.*`): the settings sync (lead L12) writes
   *  another computer's store through it, so a plugin's own `storage.synced.watch` hears the change. */
  readonly stores: SyncedStores;
  /** The capability gate without the process check, for a component's call (`plugin.layer.api`, process `ui`). */
  readonly gate: ApiRouter;
  /** Serves more of the API after start (a core area that starts later, like the model plugins' keyed `net.fetch` and
   *  `secrets.get`). The router's gate (the call exists there, the plugin is on and running, its OK granted the call's
   *  capability) runs before any of them. A path another handler already serves is refused, never silently replaced.
   *  The result takes them away again. */
  addApiHandlers(handlers: ApiHandlers): () => void;
  /** Adds lines to a plugin's own log (`<home>/logs/plugins`), which its Settings page shows. */
  pluginLog(pluginId: string, lines: string[]): void;
  /** The files the user picked for a plugin changed (`plugin.grant.add`/`remove`, its removal): a host of its own that
   *  runs programs starts again in a new process, whose fence opens the picks as they are now (a fence is fixed when
   *  its process starts). Any other plugin's processes are left as they are: they reach picks through `files.*`. */
  picksChanged(pluginId: string): Promise<void>;
  /** The main computer is known (`main: "later"`), or changed: undefined makes this computer its own main. A host half
   *  whose `host.start` is `main` starts here when this computer is the main, and is let go when it stops being it. */
  setMain(main: MainHere | undefined): void;
  /** The routine engine's plugin triggers (§7, `TriggerHandler`): a routine file that names a plugin's trigger type is
   *  armed through that plugin's handler, and armed again each time its host half starts (a restart, an update, a
   *  crash, a plugin added after the routine). Kept here whether or not the arm reached the plugin. */
  readonly triggers: {
    arm(type: string, routine: string, fields: Record<string, unknown>, bot?: string): Promise<void>;
    disarm(type: string, routine: string): Promise<void>;
    /** An enabled routine here uses a type the core keeps itself (a schedule, a webhook), or no longer does: nothing is armed through its plugin. */
    uses(type: string, routine: string, on: boolean): void;
    /** The types plugins add that a bot may give a routine: not the core's own two. */
    offered(): { type: string; title: string; fields?: Record<string, unknown> }[];
    /** Asks the plugin whether such a trigger can work (`TriggerHandler.check`); throws with why not. */
    check(type: string, fields: Record<string, unknown>, bot?: string): Promise<{ summary?: string; says?: string; fields?: Record<string, unknown> }>;
    /** What a trigger said of itself as it was armed for a routine, now or when its plugin started. */
    onSaid(fn: (routine: string, said: TriggerSaid) => void): () => void;
  };
  /** The plugins' pinned downloads (`downloads.*`, the manifest's `downloads`): what the app's views name to serve. */
  readonly downloads: PluginDownloads;
  /** Stops every plugin and ends the processes. */
  close(): Promise<void>;
}

/** In words what starts a routine, or why nothing will. */
export interface TriggerSaid { summary?: string; why?: string; /** How it works now, for the person's form. */ note?: string }
/** Of a trigger's own words, what is shown. */
const triggerWords = (said: unknown): TriggerSaid => {
  const { summary, note } = (typeof said === "object" && said !== null ? said : {}) as { summary?: unknown; note?: unknown };
  const of = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, 300) : undefined);
  return { ...(of(summary) === undefined ? {} : { summary: of(summary)! }), ...(of(note) === undefined ? {} : { note: of(note)! }) };
};

/** What the plugin host reads of the main computer (`MainComputer`'s). */
export interface MainHere {
  /** Whether this computer is the main, or the takeover computer while the main is offline. */
  runsHere(): boolean;
  watch(fn: () => void): () => void;
}

/** A plugin's own secrets, read-only, by name: the owner is the plugin the handle was made for, never a reference. */
export interface PluginSecrets {
  forPlugin(pluginId: string): { get(name: string): Promise<SecretValue | null> };
}

/** `PluginSecrets` over the contract store. */
export function pluginSecretsOf(store: Pick<SecretStore, "get">): PluginSecrets {
  return {
    forPlugin(pluginId) {
      if (typeof pluginId !== "string" || pluginId === "") throw new ContractError("invalid", "a plugin's secrets need its id");
      const owner = Object.freeze({ kind: "plugin" as const, pluginId });
      return Object.freeze({
        get: (name: string) => {
          if (typeof name !== "string" || name === "") return Promise.reject(new ContractError("invalid", `${pluginId}'s secret needs a name`));
          return store.get({ owner, name });
        },
      });
    },
  };
}

export interface StartPluginHostOptions {
  /** The MOSS home: `plugin-data/`, `settings/plugins/`, `settings/plugin-stores/`, `logs/plugins/`, `run/`. */
  home: string;
  computer: string;
  registry: PluginRegistry;
  /** The bots that are there, once they are known (`PluginSettingsOptions.bots`). */
  bots?: () => readonly string[] | undefined;
  /** The contract secret store (lane C's). */
  secrets: SecretStore;
  /** The sealed card for a setting that moves a plugin's host (`PluginSettings.setByUser`). */
  openCard?: CardOpener;
  /** For `confirm` cards; absent, they're refused as not served. */
  approvals?: Pick<ApprovalBroker, "request">;
  /** The URL a component or host fetches a plugin's file from (lane E's asset server). */
  assetUrl?: (pluginId: string, path: string) => string;
  /** The daemon's log, for a process's own output. */
  log?: (line: string) => void;
  /** The other lanes' services the API's areas run on (`conversation`, `bots`, `computers`, `devices`, `files`,
   *  `terminal`), each read when a call arrives. */
  areas?: AreaServices;
  /** The core's own handlers that serve from the start (`notify.send` and the desktop door, lane D's), among the
   *  router's own; `addApiHandlers` stays for the model plugins'. */
  handlers?: readonly ApiHandlers[];
  /** Sends a core event to the app (a host half's `ui.send` becomes `plugin_ui_message`). */
  emit?: (event: { type: string; [key: string]: unknown }) => void;
  clock?: Clock;
  /** The bundled plugins' files as staging verified them (`stageBundledPlugins`' `digests`): a bundled plugin's entry
   *  runs only from bytes matching its digest, and not at all without one. */
  bundledDigests?: ReadonlyMap<string, string>;
  /** The staged copy's folder those digests are of (`stagedBundledDir`): with them, a plugin of the build's copy runs a
   *  file the build staged for its tree outside its sandbox (`staged:<path>`, `outside.run`). */
  bundledStagedDir?: string;
  /** By top plugin, its folders used in place and the tree they are in (`StageResult.inPlace`): a `staged:` program of one runs there. */
  bundledInPlace?: ReadonlyMap<string, { tree: string; folders: readonly string[] }>;
  /** False runs plugin processes unfenced (tests of what the fence doesn't cover). Default: fenced where the OS has one. */
  fence?: false;
  /** The origin the USER set for a plugin's provider (`providers.<id>.baseUrl`, runtime-sdk/model-plugins/
   *  user-endpoint.ts), read at each call: the gate lets that plugin's `net.fetch` reach it. */
  userEndpoint?: (pluginId: string) => string | undefined;
  /** Test seam: how the proxies open their upstream connections (default `Bun.connect`). */
  netConnect?: typeof Bun.connect;
  /** Test seam: how the proxies resolve a listed name (default: the system's resolver). */
  netResolve?: (host: string) => Promise<string[]>;
  /** The user's additions to the dangerous-domain list, read at each connection: a `network:public` host the proxies
   *  open is checked against it with the shipped list. */
  dangerousAdded?: () => readonly string[];
  /** The audit sink: one line for each public host a proxy opens or refuses. */
  audit?: (line: Record<string, unknown>) => void;
  /** The activity feed and the live pictures (spec revision 19, §3.6): served on the plugin API (`activity.*`, `pictures.*`)
   *  when given; `pictureSessions` says a session's kind and bot for the picture a tool call publishes. */
  activity?: EngineActivityFeed;
  pictures?: EngineLivePictures;
  pictureSessions?: PictureSessions;
  /** The user's home the fence denies (the daemon passes the user's on its default home; absent, an empty stand-in, never the real one). */
  userHome?: string;
  /** How long an added pick waits for a host that runs programs to have no call in flight before its process is
   *  replaced anyway (default `PICK_WAIT_MS`; tests pass less). */
  pickWaitMs?: number;
  /** The files and folders the user picked for a plugin (`PluginGrants.fencePaths`): a host of its own that runs
   *  programs gets them in its fence, read, or read and written. Absent: none. */
  picked?: (pluginId: string) => { read: readonly string[]; write: readonly string[] };
  /** Who is the main computer, for a host half whose `host.start` is `main` (§5.2): the main, or the takeover computer
   *  while the main is offline (the bots' `MainComputer`). Absent: this computer is its own main (a lone computer).
   *  `"later"`: not known yet, so such a host half waits for `setMain`. */
  main?: MainHere | "later";
  /** The line plugins start in by themselves (start-line.ts); without it a service starts at once. */
  starts?: Pick<StartLine, "run" | "first">;
  /** Test seams: the launch (default: the plugin Bun with the guard) and the environment it starts from. */
  launch?: HostProcessLaunch | (() => Promise<HostProcessLaunch>);
  /** Test seams: how a plugin's helper is started (default: Launch Services) and how its process is looked at. */
  helperLauncher?: HelperLauncher;
  helperWorld?: HelperWorld;
  /** MOSS's own app that a helper may be a part of (`helper.part`). */
  helperApp?: HelperApp;
  env?: Readonly<Record<string, string | undefined>>;
}

/** How long an added pick waits for a host that runs programs to finish its calls (an export) before its process is
 *  replaced anyway, with the reload's grace (the coordinator's ruling). */
export const PICK_WAIT_MS = 10 * 60_000;

/** `ui.send`'s limits: the serialized value's size, and messages per plugin per second. */
export const UI_SEND_MAX_BYTES = 64 * 1024;
export const UI_SEND_PER_SECOND = 50;
/** How often a store key's change reaches its plugin's UI layer at most (`plugin_store_changed`). */
export const STORE_CHANGED_MS = 100;

/** Where a plugin's files are served from until lane E names it: the layer of its top-level plugin. */
export function defaultAssetUrl(pluginId: string, encodedPath: string): string {
  // Given encoded (`assetPath`'s form); anything that isn't exactly that form is refused.
  let decoded: string | undefined;
  try {
    decoded = encodedPath.split("/").map((p) => decodeURIComponent(p)).join("/");
  } catch {
    decoded = undefined;
  }
  const safe = decoded === undefined ? undefined : assetPath(decoded);
  if (safe === undefined || safe !== encodedPath) throw new ContractError("invalid", `${JSON.stringify(encodedPath.slice(0, 200))} isn't a path inside ${pluginId}'s folder`);
  const top = pluginId.split("/")[0]!;
  const rest = pluginId.includes("/") ? `${pluginId.slice(top.length + 1)}/` : "";
  return `moss-plugin://${top}/${rest}${safe}`;
}

/** A plugin's log file's cap: past it, the file moves to `<id>.log.1` (replacing the one before) and a new one starts. */
export const PLUGIN_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** Lines a plugin may log per `PLUGIN_LOG_WINDOW_MS`; the rest of that window's are counted, then noted once. */
export const PLUGIN_LOG_LINES_PER_WINDOW = 1_000;
export const PLUGIN_LOG_WINDOW_MS = 10_000;

/** Writes plugins' console lines to `<dir>/<id>.log`, rate-limited per plugin and rotated at `PLUGIN_LOG_MAX_BYTES`
 *  (#322's review): a noisy plugin can't fill the disk. */
export function pluginLogWriter(o: { dir: string; log: (line: string) => void; now: () => number; maxBytes?: number; perWindow?: number; windowMs?: number }): (pluginId: string, lines: readonly string[]) => void {
  const maxBytes = o.maxBytes ?? PLUGIN_LOG_MAX_BYTES;
  const perWindow = o.perWindow ?? PLUGIN_LOG_LINES_PER_WINDOW;
  const windowMs = o.windowMs ?? PLUGIN_LOG_WINDOW_MS;
  const windows = new Map<string, { start: number; written: number; dropped: number }>();
  return (pluginId, lines) => {
    const now = o.now();
    let w = windows.get(pluginId);
    const out: string[] = [];
    const stamp = new Date(now).toISOString();
    if (w === undefined || now - w.start >= windowMs) {
      if (w !== undefined && w.dropped > 0) out.push(`${stamp} [moss] ${w.dropped} more lines dropped (over ${perWindow} in ${windowMs / 1000} s)`);
      w = { start: now, written: 0, dropped: 0 };
      windows.set(pluginId, w);
    }
    for (const l of lines) {
      if (w.written < perWindow) {
        w.written++;
        out.push(`${stamp} ${l}`);
      } else w.dropped++;
    }
    if (out.length === 0) return;
    try {
      const file = `${pluginPath(o.dir, pluginId)}.log`;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      let size = 0;
      try {
        size = statSync(file).size;
      } catch {
        size = 0;
      }
      if (size >= maxBytes) renameSync(file, `${file}.1`);
      appendFileSync(file, out.map((l) => `${l}\n`).join(""), { mode: 0o600 });
    } catch (err) {
      o.log(`[plugin-host] ${pluginId}'s log not written: ${(err as Error).message}`);
    }
  };
}

/** The daemon's target this process is (§3.1), or undefined on a computer that is none of the four. */
export function currentPlatform(os: NodeJS.Platform = process.platform, arch: string = process.arch): Platform | undefined {
  if (os === "darwin" && arch === "arm64") return "darwin-arm64";
  if (os === "win32" && arch === "x64") return "windows-x64";
  if (os === "linux" && arch === "x64") return "linux-x64";
  if (os === "linux" && arch === "arm64") return "linux-arm64";
  return undefined;
}

/** How often what a process starts with is read again while it keeps changing. */
const STARTS_READ_AGAIN = 5;

/** The registry states a plugin's host half may run in: OK'd and on (`running`, `waiting`), or stopped by the crash
 *  rules (`stopped`, which the user's restart starts again). Never `found` (no OK yet), `refused`, `invalid`, `off` or
 *  `blocked`. */
const STARTABLE = new Set(["running", "waiting", "stopped"]);

/** The capability that shows a plugin this device's id (`api.plugin.device`): the one that already shows it every paired
 *  device's id (`devices.list`), so the id tells a holder nothing new, and a plugin without it never learns a stable
 *  id for this device. */
export const DEVICE_ID_CAPABILITY = "devices.read";

/** `api.plugin.device` for a plugin: this device's id when the user's OK granted it `devices.read`, else nothing. */
export function deviceIdFor(record: Pick<PluginRecord, "granted"> | undefined, device: string | undefined): string | undefined {
  return device !== undefined && record !== undefined && record.granted.includes(DEVICE_ID_CAPABILITY) ? device : undefined;
}

/** The core's record of a plugin it may start, from the registry's: undefined when it isn't installed, isn't OK'd and
 *  on, or has no host code. `device` is this device's id (`DeviceRecord.id`), which only a plugin granted
 *  `devices.read` is told (`deviceIdFor`). */
export function hostedRecordOf(registry: Pick<PluginRegistry, "get">, home: string, pluginId: string, verified?: ReadonlyMap<string, string>, platform: Platform | undefined = currentPlatform(), device?: string): HostedRecord | undefined {
  const r = registry.get(pluginId);
  const host = r?.manifest?.host;
  if (r === undefined || host === undefined || !r.enabled || !STARTABLE.has(r.state)) return undefined;
  const top = r.parent === undefined ? r : registry.get(r.parent);
  // `platforms` (§5.1: code runs only on these): a computer outside it never starts the host half, the child's own list
  // or its tree's, whichever names one.
  const listed = r.manifest?.platforms ?? top?.manifest?.platforms;
  if (listed !== undefined && (platform === undefined || !listed.includes(platform))) return undefined;
  return {
    ...installRecordOf(r),
    folder: r.folder,
    root: top?.folder ?? r.folder,
    entry: host.entry,
    dataFolder: pluginDataFolder(home, pluginId),
    // What `api.plugin` says in its worker, as data.
    self: { namespace: r.namespace ?? pluginId.split("/")[0]!, version: r.version ?? "0.0.0", ...(deviceIdFor(r, device) === undefined ? {} : { device: deviceIdFor(r, device)! }) },
    // A bundled plugin runs only the entry bytes its staging verified (S2); with no digest recorded, it doesn't run.
    ...(r.source === "bundled" ? { verified: verifiedTree(verified, top?.folder ?? r.folder) } : {}),
    ...(bringsModels(r) ? { models: true as const } : {}),
  };
}

/** The build's verified copy for `outside.run`'s staged programs: its folder, its digests, and which plugins are of it
 *  (`builtCopy`, by each manifest's digest). */
function stagedProgramsOf(registry: Pick<PluginRegistry, "get">, dir: string, digests: ReadonlyMap<string, string>, inPlace?: ReadonlyMap<string, { tree: string; folders: readonly string[] }>): StagedPrograms {
  return { dir, digests, ...(inPlace !== undefined && inPlace.size > 0 ? { inPlace } : {}), built: builtCopy({ record: (id) => registry.get(id), staged: { dir, digests } }) };
}

function verifiedTree(verified: ReadonlyMap<string, string> | undefined, tree: string): VerifiedFiles {
  let root: string;
  try {
    root = realPathSync(tree);
  } catch {
    return { root: tree, files: {} };
  }
  const files: Record<string, string> = {};
  const prefix = root.endsWith(sep) ? root : root + sep;
  for (const [path, sha] of verified ?? []) if (path.startsWith(prefix)) files[path] = sha;
  return { root, files };
}

function installRecordOf(r: PluginRecord): InstallRecord {
  const host = r.manifest?.host;
  return {
    id: r.id,
    source: r.source,
    ...(host?.runtime !== undefined ? { runtime: host.runtime } : {}),
    ...(host?.process !== undefined ? { process: host.process } : {}),
  };
}

export async function startPluginHost(o: StartPluginHostOptions): Promise<DaemonPluginHost> {
  const log = o.log ?? (() => {});
  const base: Record<string, string> = {};
  const env = o.env ?? process.env;
  for (const k of HOST_ENV_KEYS) if (typeof env[k] === "string") base[k] = env[k]!;
  // A launch that can't be made (a compiled core without the host's bundles, until lane M ships them) fails every
  // plugin's start with why, under the crash rules, and leaves the rest of the daemon running.
  let launch: HostProcessLaunch | Error;
  try {
    launch = typeof o.launch === "function" ? await o.launch()
      : o.launch ?? await hostProcessLaunch({ runDir: join(o.home, "run", "plugin-host"), computer: o.computer, base, mossHome: o.home });
  } catch (err) {
    launch = err instanceof Error ? err : new Error(String(err));
    log(`[plugin-host] plugin processes can't start: ${launch.message}`);
  }
  const processes = new Map<string, { peer: RpcPeer; pid?: number | undefined; kill(): void }>();
  // What each `own:<id>` process was started with: whether it runs programs, and its fence's picks then (and as a key).
  type Picks = { read: readonly string[]; write: readonly string[] };
  const startedFence = new Map<string, { key: string; programs: Picks | undefined }>();
  // An added pick waiting for its host's calls to end, by plugin: ends the wait early.
  const pickWaits = new Map<string, () => void>();
  const picksKey = (p: { read: readonly string[]; write: readonly string[] }) => JSON.stringify([[...p.read].sort(), [...p.write].sort()]);
  // A host half of its own that runs programs (`host.programs`, valid only with `process: "own"`), by its OK'd tree.
  const runsPrograms = (pluginId: string): boolean => hostRunsPrograms(o.registry.get(pluginId)?.manifest);
  // Its own downloads' folders for this computer, which a process that runs programs reads (`downloads.program`): one
  // per name, so a new pin of a name is in it without a restart; a change of names restarts it (`fenceKey`).
  // And, for a plugin of the build's copy, the folders of its own used where the build keeps them (`staged:` programs are there).
  const downloadReadsNow = (pluginId: string): string[] => {
    const r = o.registry.get(pluginId);
    const placed = r !== undefined && hostRunsPrograms(r.manifest) && o.bundledStagedDir !== undefined && o.bundledInPlace !== undefined
      ? placedViewOf(r, o.bundledStagedDir, o.bundledInPlace).map((f) => f.at) : [];
    return [...programDownloadFolders(o.home, pluginId, r?.manifest, thisPlatform()), ...placed];
  };
  // What an own process's fence holds of programs now: undefined for none, else its picks.
  // A host that declares `programs: { picks: "files" }` has none of the person's picks in its fence (they reach it through
  // `files.*`), so a pick never changes its fence key and never starts its process again.
  const programsNow = (pluginId: string) => (!runsPrograms(pluginId) ? undefined : hostProgramsPicksViaFiles(o.registry.get(pluginId)?.manifest) ? { read: [], write: [] } : o.picked?.(pluginId) ?? { read: [], write: [] });
  /** P5: the folders its manifest names to read outside its sandbox, as its own process's fence takes them. */
  const outsideReadsNow = (pluginId: string): string[] => outsideReadFolders(o.registry.get(pluginId), { userHome: o.userHome ?? noUserHome(), mossHome: o.home });
  /** The ones it names to write, for the same process alone (a `stdio` server has its own: `pluginStdioPrepare`). */
  const outsideWritesNow = (pluginId: string): string[] => outsideWriteFolders(o.registry.get(pluginId), { userHome: o.userHome ?? noUserHome(), mossHome: o.home });
  /** Every folder of the user's a plugin can write, so that no program in one counts as the user's own. */
  const writableNow = (pluginId: string): string[] => [...(o.picked?.(pluginId)?.write ?? []),
    ...foldersHere([...outsideWritesOf(o.registry.get(pluginId)?.manifest).host, ...Object.values(outsideWritesOf(o.registry.get(pluginId)?.manifest).servers).flat()], { userHome: o.userHome ?? noUserHome(), mossHome: o.home })];
  const fenceKey = (programs: { read: readonly string[]; write: readonly string[] } | undefined, pluginId?: string) =>
    `${programs === undefined ? "no programs" : picksKey(programs)}|${pluginId === undefined ? "" : [...outsideReadsNow(pluginId), "", ...outsideWritesNow(pluginId)].join("\u0000")}|${pluginId === undefined ? "" : downloadReadsNow(pluginId).join("\u0000")}`;
  // A live own process whose fence no longer says what its plugin's OK'd tree and picks say (it gained or lost
  // `programs`, or its picks changed): it must not serve the plugin again.
  const staleOwn = (pluginId: string): { key: string; live: { peer: RpcPeer; kill(): void } } | undefined => {
    const key = `own:${pluginId}`;
    const live = processes.get(key);
    if (live === undefined || live.peer.closed) return undefined;
    return startedFence.get(key)?.key === fenceKey(programsNow(pluginId), pluginId) ? undefined : { key, live };
  };
  const endOwn = (s: { key: string; live: { peer: RpcPeer; kill(): void } }) => () => {
    if (processes.get(s.key) === s.live) {
      processes.delete(s.key);
      startedFence.delete(s.key);
    }
    s.live.kill();
  };
  // Each plugin tree's network proxy (2g): what its host process, hooks and MCP servers reach the network through, only
  // to the hosts the tree's OKs granted (`network:`), and to any public website when a plugin of it holds `network:public`
  // (net-proxy.ts's floors), read at each connection. The moss tree's is the union of its
  // plugins' lists, as they share a process.
  const proxies = new Map<string, PluginProxy>();
  const proxyFor = (pluginId: string): PluginProxy | undefined => {
    if (closed) return undefined;
    const top = topPluginIdOf(pluginId);
    let p = proxies.get(top);
    if (p === undefined) {
      p = startPluginProxy({
        pluginId: top,
        capabilities: () => o.registry.list().filter((r) => topPluginIdOf(r.id) === top && r.enabled).flatMap((r) => r.granted),
        log,
        ...(o.netConnect !== undefined ? { connect: o.netConnect } : {}),
        ...(o.netResolve !== undefined ? { resolve: o.netResolve } : {}),
        ...(o.dangerousAdded !== undefined ? { dangerousAdded: o.dangerousAdded } : {}),
        ...(o.audit !== undefined ? { audit: o.audit } : {}),
      });
      proxies.set(top, p);
    }
    return p;
  };
  // Each plugin's helper (§5.2): run while a process that may use it runs (a stdio server, through `helperFor`; a host
  // process of its own, below), each holding a lease; stopped with its owner and at close.
  const helpers = new PluginHelpers({
    home: o.home, registry: o.registry, log,
    ...(o.helperLauncher !== undefined ? { launcher: o.helperLauncher } : {}),
    ...(o.helperWorld !== undefined ? { world: o.helperWorld } : {}),
    ...(o.helperApp !== undefined ? { app: o.helperApp } : {}),
  });
  // The fence for one process (2f): its plugin tree's folder (for `moss`, the verified copy of the bundled plugins),
  // its data folder and its own temp folder, with what every host process reads; and for a process of one plugin's own,
  // the socket and data folder of the helper that plugin may use.
  // It is worked out in two steps: what goes into it here, and the profile of its fence apart from the main thread (`pluginFenceProfileApart`), since that asks
  // the disk for some 350 places. `launchFolders` are made before, off the loop too: a busy Windows disk took 1.7 s to make one (2027-01-02).
  const fenceTreeOf = (top: string): string | undefined => o.fence === false || !pluginFenceAvailable() ? undefined : top === "moss" ? join(stagedBundledDir(o.home), "moss") : o.registry.get(top)?.folder;
  const launchFolders = async (key: string, top: string, dataOf: string, runsIts: boolean): Promise<void> => {
    const tmp = pluginTempFolder(o.home, key);
    const fenced = fenceTreeOf(top) !== undefined;
    for (const dir of [tmp, ...(fenced ? [pluginPath(join(o.home, "plugin-data"), dataOf)] : []), ...(fenced && runsIts ? [join(tmp, "cache")] : [])]) await mkdir(dir, { recursive: true, mode: 0o700 });
  };
  const launchInput = (l0: HostProcessLaunch, key: string, top: string, dataOf: string, programs?: { read: readonly string[]; write: readonly string[] }, helper?: { socket: string; data: string }): { l: HostProcessLaunch; fence?: PluginFenceInput } => {
    // Every host process has its own temp folder as its temp folder, fenced or not: a file it hands back by path is found
    // there (`handedFile`).
    const tmp = pluginTempFolder(o.home, key);
    const l: HostProcessLaunch = { ...l0, env: { ...l0.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } };
    const tree = fenceTreeOf(top);
    if (tree === undefined) return { l };
    // Its data folder: the tree's, or for a process of one plugin's own, that plugin's alone.
    const data = pluginPath(join(o.home, "plugin-data"), dataOf);
    // The network: its tree's proxy; a wrapper with the grant on its install record, any host (the same fact the
    // stdio servers' and hooks' guard reads, `wrapperOpensNetwork`).
    // A host process may hold a child's code too: open only for a tree that is the top plugin alone.
    const open = top !== "moss" && !o.registry.list().some((r) => r.id !== top && topPluginIdOf(r.id) === top) && wrapperOpensNetwork(o.registry, top);
    const proxy = open ? undefined : proxyFor(top);
    const network: PluginFenceInput["network"] = open ? "open" : proxy !== undefined ? { proxyPort: proxy.port } : "none";
    // A host of its own that runs programs (the coordinator's ruling): what its stdio servers get (`toolFence`), any
    // program and forks, the package managers' installs read-only, within the same walls: its tree, its data and temp
    // folders, the files the user picked for it (an open pick read, a save pick or an export folder read and written),
    // its tree's proxy. Every other host runs only its Bun and starts no process.
    // P5: the folders of the user's its manifest names to read outside its sandbox (`host.outside.read`), read only, for
    // the process of its own the manifest then has (`host.process: "own"`). The fence's last denies (the Keychain's
    // files, the tools' credential files) still hold inside them.
    const userHome = o.userHome ?? noUserHome();
    const outsideReads = key.startsWith("own:") ? outsideReadsNow(dataOf) : [];
    const outsideWrites = key.startsWith("own:") ? outsideWritesNow(dataOf) : [];
    const helperReads = helper !== undefined ? [helper.data] : [];
    const fence = hostProcessFence({
      mossHome: o.home, userHome, tree, tmp, data, key, reads: l.reads ?? [], outsideReads, ...(outsideWrites.length > 0 ? { outsideWrites } : {}), helperReads, ...(helper !== undefined ? { helperSocket: helper.socket } : {}),
      network, execBun: l.cmd[0]!, ...(programs !== undefined ? { programs, downloadReads: key.startsWith("own:") ? downloadReadsNow(dataOf) : [] } : {}),
    });
    // A process of its own that reads the user's folders (`host.outside`) is told the one home the door and the fence use.
    const env = { ...l.env, ...(key.startsWith("own:") ? { HOME: userHome } : {}), ...(proxy?.env ?? {}), ...(programs !== undefined ? toolCacheEnv(tmp) : {}), TMPDIR: tmp, TMP: tmp, TEMP: tmp };
    return { l: { ...l, env }, fence };
  };
  /** The launch under its fence, whose profile is worked out. */
  const fencedLaunch = (l: HostProcessLaunch, fence: PluginFenceInput, profile: string): HostProcessLaunch => {
    // Through the spawn trampoline, keeping its link (descriptor 3): its own TCC-responsible process (the controller's
    // ruling after #345). A launch that names no run files (a test's) is fenced without it.
    if (l.files === undefined) return { ...l, cmd: fencedCommand(l.cmd, fence, process.platform, profile) };
    const spawned = fencedSpawn({ cmd: l.cmd, env: l.env, fence, files: l.files, fds: [0, 1, 2, 3], profile });
    return { ...l, cmd: spawned.cmd, env: spawned.env, ...(spawned.cwd !== undefined ? { cwd: spawned.cwd } : {}) };
  };
  let closed = false;
  /** This device's id, once the device links are up (read at each start; a host half started before has none). */
  const thisDevice = (): string | undefined => {
    try {
      return o.areas?.links()?.registry.self().id;
    } catch {
      return undefined;
    }
  };

  const pluginLog = pluginLogWriter({ dir: join(o.home, "logs", "plugins"), log, now: () => Date.now() });

  // The host, which also says where a plugin's host half keeps its temp folder (the plugin MCP reads it, duck-typed).
  class DaemonCorePluginHost extends CorePluginHost {
    tempFolderOf(pluginId: string): string | undefined {
      const process = this.processOf(pluginId);
      return process === undefined ? undefined : pluginTempFolder(o.home, hostProcessKey(process, pluginId));
    }
  }
  const host = new DaemonCorePluginHost({
    clock: o.clock ?? new SystemClock(),
    computer: o.computer,
    record: (id) => hostedRecordOf(o.registry, o.home, id, o.bundledDigests, currentPlatform(), thisDevice()),
    async connect(process: HostProcess, pluginId: string): Promise<RpcPeer> {
      if (closed) throw new ContractError("cancelled", "the plugin host is closing");
      if (process === "own" && o.registry.get(pluginId)?.manifest?.host?.runtime === "node") {
        throw new ContractError("refused", `${pluginId} runs on Node, whose plugin processes this MOSS doesn't start yet`);
      }
      // One process per plugin tree (the coordinator's ruling on 2f, a change to spec §5.2): a third-party plugin, and
      // its children, never share a process with another plugin, so each process's fence names that plugin's folder
      // and data only. The bundled `moss` tree keeps its one process. The cost is a Bun process per installed plugin
      // with host code (about 30 to 50 MB each).
      const top = topPluginIdOf(pluginId);
      // A plugin that asks for a process of its own (`host.process: "own"`, a Node plugin, or a bundled one with native
      // code, which the moss process doesn't load) gets one by its id; any other third-party tree, one by its top id.
      const key = hostProcessKey(process, pluginId);
      if (launch instanceof Error) throw new ContractError("failed", `plugin processes can't start here: ${launch.message}`);
      // An own process started with another fence (its plugin gained or lost `programs` meanwhile, or its picks changed
      // while it wasn't serving) ends first: a plugin is never served from a fence its OK doesn't describe.
      if (process === "own") {
        const stale = staleOwn(pluginId);
        if (stale !== undefined) endOwn(stale)();
      }
      const live = processes.get(key);
      if (live !== undefined && !live.peer.closed) return live.peer;
      // The moss process holds many plugins: none of them runs native code there (B3, its guard's flag).
      const forKey = process === "moss" ? { ...launch, env: { ...launch.env, MOSS_PLUGIN_NO_NATIVES: "1" } } : launch;
      const ofTree = process === "moss" ? "moss" : top, dataOf = process === "own" ? pluginId : top;
      // What it is started with is read before the two waits below and once more after them: a file picked, a setting of its manifest or a read rule that changed
      // meanwhile counts for this start, and a plugin that went meanwhile isn't started.
      type Ready = { lease: { release(): void } | undefined; programs: Picks | undefined; input: ReturnType<typeof launchInput> };
      const ready = (): Ready => blocking("plugin host: what it starts with", () => {
        const programs = process === "own" ? programsNow(pluginId) : undefined;
        // The helper its plugin may use (its own, or the one whose owner lists it), for a host process of its own only
        // (`host.process: "own"`), never one that holds other plugins: a lease held while the process runs, its socket and
        // data folder in the fence and named in the environment (`MOSS_HELPER_SOCKET`, `MOSS_HELPER_DATA`), which the
        // plugin's worker reads.
        const helper = process === "own" ? helpers.access(pluginId) : undefined;
        const withHelper = helper === undefined ? forKey : { ...forKey, env: { ...forKey.env, MOSS_HELPER_SOCKET: helper.socket, MOSS_HELPER_DATA: helper.data } };
        const lease = helper?.acquire();
        try {
          return { lease, programs, input: launchInput(withHelper, key, ofTree, dataOf, programs, helper) };
        } catch (err) {
          lease?.release();
          throw err;
        }
      });
      const said = (r: Ready): string => JSON.stringify([r.input.l.env, r.input.fence ?? null, r.input.fence === undefined ? [] : personReadDenies()]);
      const still = (): void => {
        if (closed) throw new ContractError("cancelled", "the plugin host is closing");
        if (host.processOf(pluginId) !== process) throw new ContractError("cancelled", `${pluginId} was stopped as its process started`);
      };
      await launchFolders(key, ofTree, dataOf, process === "own" && programsNow(pluginId) !== undefined);
      still();
      let now = ready(), started: ReturnType<typeof spawnHostProcess>;
      try {
        let profile: string | undefined;
        for (let tries = 1; now.input.fence !== undefined; tries++) {
          const asked = said(now);
          profile = await pluginFenceProfileApart(now.input.fence);
          still();
          const was = now;
          now = ready();
          was.lease?.release(); // (taken again above: its helper never ends in between)
          if (said(now) === asked) break;
          if (tries === STARTS_READ_AGAIN) throw new ContractError("failed", `what ${pluginId} may reach kept changing as its process started`);
        }
        const { l, fence } = now.input;
        started = blocking("plugin host: its process started", () => spawnHostProcess({ ...(fence === undefined ? l : fencedLaunch(l, fence, profile!)), onOutput: (line) => log(`[plugin-host ${key}] ${line}`) }));
      } catch (err) {
        now.lease?.release();
        throw err;
      }
      const { lease, programs } = now;
      processes.set(key, started);
      log(`[plugin-host] ${key} runs in process ${started.pid ?? "?"}, started for ${pluginId}`);
      if (process === "own") startedFence.set(key, { key: fenceKey(programs, pluginId), programs });
      started.peer.onClose(() => {
        lease?.release();
        if (processes.get(key) === started) {
          processes.delete(key);
          startedFence.delete(key);
        }
      });
      // Known from here on (whoever ends it ends it, also before it runs), and served from once it runs.
      await started.begun;
      return started.peer;
    },
    log: pluginLog,
  });

  const settings = new PluginSettings({ registry: o.registry, backend: filePluginSettings(o.home), secrets: o.secrets, ...(o.bots ? { bots: o.bots } : {}), ...(o.openCard ? { openCard: o.openCard } : {}), ...(o.emit ? { emit: o.emit } : {}), ...(o.log ? { log: o.log } : {}) });
  // A setting changed: its plugin's own layer hears which key (`settings.watch` in its parts), never the value.
  const offSettingsEvents = settings.watch((c) => o.emit?.({ type: "plugin_settings_changed", pluginId: c.pluginId, key: c.key }));
  const uiSendWindows = new Map<string, { start: number; n: number }>();
  // A store key's change, for its plugin's own UI layer (`plugin_store_changed`, the key only): at most one per key
  // every STORE_CHANGED_MS, the last one always sent.
  const storeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const storeChanged = (pluginId: string, key: string): void => {
    const k = `${pluginId}\u0000${key}`;
    if (storeTimers.has(k)) return;
    storeTimers.set(k, setTimeout(() => {
      storeTimers.delete(k);
      o.emit?.({ type: "plugin_store_changed", pluginId, key });
    }, STORE_CHANGED_MS));
  };
  // A point's entries changed as its declaring tree sees them: that tree's own layers hear the point's name
  // (`plugin_point_changed`), and their `points.watch` reads the entries again.
  const offPointEvents = pointChanges({ registry: o.registry, assetUrl: o.assetUrl ?? defaultAssetUrl }, (pluginId, point) => o.emit?.({ type: "plugin_point_changed", pluginId, point }), STORE_CHANGED_MS);
  // The host binds a single page to the routine's owner. Only a reference to that binding
  // goes to the worker. Neither a trigger field nor a net.page argument chooses a bot.
  const reads = new Map<string, { plugin: string; url: string; bot: string }>();
  const bindRead = (plugin: string, fields: Record<string, unknown>, bot?: string) => {
    if (!bot || fields.browser !== "bot" || typeof fields.url !== "string" || !URL.canParse(fields.url)
      || !grantsInForce(o.registry.get(plugin)).includes("browser.page")) return undefined;
    const url = new URL(fields.url);
    if (url.protocol === "http:") url.protocol = "https:";
    const id = crypto.randomUUID();
    reads.set(id, { plugin, url: url.href, bot });
    return { id, bot };
  };
  const areas = o.areas !== undefined ? areasParts({ pageOwner(plugin, id, url) {
    const read = reads.get(id);
    return read?.plugin === plugin && read.url === url ? read.bot : undefined;
  }, home: o.home, dangerousAdded: o.dangerousAdded, audit: o.audit, plugins: o.registry, ...o.areas }) : undefined;
  // `logs.*`: a plugin's own tree's log files, as `pluginLog` writes them.
  const logs = logsApi({ home: o.home, granted: (id) => grantsInForce(o.registry.get(id)) });
  // Turns (§5.4): the one-at-a-time queues, one set for both halves of every plugin. A plugin that stops loses its turns
  // and its waiting takes; a host half that stops or restarts loses those its host process made.
  const turns = new TurnQueues({ clock: o.clock ?? new SystemClock(), log });
  const offTurnsRegistry = o.registry.watch((c) => {
    if (c.type === "removed") return turns.endPlugin(c.id, "its plugin was removed");
    if (c.type !== "plugin") return;
    const r = o.registry.get(c.id);
    if (r === undefined || !r.enabled || !RUNNING_STATES.has(r.state)) turns.endPlugin(c.id, `its plugin is ${r === undefined ? "gone" : r.enabled ? r.state : "off"}`);
  });
  const offTurnsHost = host.watch((s) => {
    if (s.state === "stopped" || s.state === "restarting" || s.state === "idle") turns.endPlugin(s.pluginId, `its host half is ${s.state}`, (side) => side !== "ui");
  });
  // Streams (§5.4): the byte streams between a plugin's halves, one hub for every plugin. A plugin that stops loses its
  // streams and its acceptors; a host half that stops or restarts loses those its process wrote or read.
  const streams = new StreamHub({ log });
  // A live picture ends with its plugin (stopped, off, removed) and with the tool call it was tied to (`endsWithCall`).
  const preview = new PreviewLifetime(async (session) => {
    if (o.registry.get("preview")?.source !== "bundled") return;
    await host.invoke({ pluginId: "preview", handler: "previewReleased", args: session ? { session } : {}, caller: { kind: "core" }, timeoutMs: 5000 });
  });
  const offStreamsRegistry = o.registry.watch((c) => {
    if (c.type === "removed") {
      if (c.id === "preview") void preview.stop();
      o.pictures?.pluginStopped(c.id);
      return streams.endPlugin(c.id, "its plugin was removed");
    }
    if (c.type !== "plugin") return;
    const r = o.registry.get(c.id);
    if (r === undefined || !r.enabled || !RUNNING_STATES.has(r.state)) {
      o.pictures?.pluginStopped(c.id);
      if (c.id === "preview") void preview.stop();
      streams.endPlugin(c.id, `its plugin is ${r === undefined ? "gone" : r.enabled ? r.state : "off"}`);
    }
  });
  const offStreamsHost = host.watch((s) => {
    if (s.state === "stopped" || s.state === "restarting" || s.state === "idle") {
      o.pictures?.pluginStopped(s.pluginId);
      streams.endPlugin(s.pluginId, `its host half is ${s.state}`, (side) => side !== "ui");
    }
  });
  const offCallEnded = o.pictures === undefined ? undefined : host.invocations.onEnded((id) => o.pictures!.callEnded(id));
  // Point messages (`points.send`, `points.onMessage`): a plugin that stops, goes off or is removed loses its listeners.
  const pointMessages = new PointMessages({ registry: o.registry });
  const offMessagesRegistry = o.registry.watch((c) => {
    if (c.type === "removed") return pointMessages.endPlugin(c.id);
    if (c.type !== "plugin") return;
    const r = o.registry.get(c.id);
    if (r === undefined || !r.enabled || !RUNNING_STATES.has(r.state)) pointMessages.endPlugin(c.id);
  });
  // A plugin's pinned downloads (`downloads.*`): fetched when it asks, removed with it.
  const downloads = new PluginDownloads({ home: o.home, log, ...(process.platform === "darwin" && process.arch === "arm64" ? { carriedPreview: join(dirname(process.execPath), "..", "preview") } : {}) });
  /** Set below, once the servers and spawns exist: it asks them what still runs from a download. */
  let sweepDownloads: (id: string) => void = () => {};
  const offDownloadsRegistry = o.registry.watch((c) => {
    if (c.type === "removed") return void downloads.forget(c.id);
    if (c.type === "plugin") sweepDownloads(c.id);
  });
  const syncedStores = new SyncedStores(fileSyncedStores(o.home), { changed: storeChanged });
  // A plugin's own servers (`host.outside.servers`, `outside.serve`): started as the person and kept running by the engine. It
  // follows the registry itself (a plugin removed, off or on a changed tree loses them); a restart reaches the plugin's
  // components as a UI message, as a host half's `ui.send` does.
  const staged = o.bundledDigests !== undefined && o.bundledStagedDir !== undefined ? stagedProgramsOf(o.registry, o.bundledStagedDir, o.bundledDigests, o.bundledInPlace) : undefined;
  const servers = new PluginServers({
    ...(staged !== undefined ? { staged } : {}),
    home: o.home, userHome: o.userHome ?? noUserHome(), registry: o.registry, downloads, log,
    notify: (pluginId, event, value) => o.emit?.({ type: "plugin_ui_message", pluginId, event, value }),
    writable: writableNow,
  });
  // A plugin's own spawned programs (`host.outside.spawns`, `outside.spawn`): started as the person, kept running, and talked to through
  // their input and output as the engine's own streams on the hub (`outside/…`). It follows the registry itself, as the servers do.
  // Its program is resolved as `outside.serve`'s is.
  const spawns = new PluginSpawns({
    hub: streams, userHome: o.userHome ?? noUserHome(), registry: o.registry, log,
    declared: (id) => outsideOf(o.registry.get(id)).spawns,
    resolve: (id, record, program) => resolveOutsideProgramAsync(program, { pluginId: id, record }, { mossHome: o.home, path: envValue(process.env, "PATH"), writable: writableNow(id), downloads, ...(staged !== undefined ? { staged } : {}) }),
  });
  // A manifest the registry loaded and accepted names the downloads that are its own: the folders of any other name are orphans
  // (a download the manifest dropped) and go, but not while a server or spawn of the plugin runs from them. A manifest that failed to
  // load names nothing (`declaredDownloadNames`), so nothing is dropped. Asked for every plugin now (those loaded before this watch) and at each change.
  sweepDownloads = (id) => {
    const names = declaredDownloadNames(o.registry.get(id));
    if (names === undefined) return;
    const running = (name: string) => [...servers.programsOf(id), ...spawns.programsOf(id)].some((p) => p.startsWith(`download:${name}/`));
    void downloads.dropUndeclared(id, names, running).catch((err) => log(`downloads: ${id}: ${(err as Error).message}`));
  };
  for (const r of o.registry.list()) sweepDownloads(r.id);
  /** What a component asks of its plugin: when that isn't up yet its start comes before those in line, which wait until this is answered. */
  const opened = <T>(id: string, ask: () => Promise<T>): Promise<T> => (o.starts === undefined || host.status(id).state === "running" ? ask() : o.starts.first(ask));
  const handlers: ApiHandlers[] = [
    pointsApi({ registry: o.registry, host, assetUrl: o.assetUrl ?? defaultAssetUrl, streams }),
    storageApi(syncedStores),
    settingsApi(settings),
    commandsApi(o.registry, host),
    logs.handlers,
    toolsApi(id => o.areas?.bots()?.bots.get(id)?.name),
    keysApi({ secrets: o.secrets }),
    // P5: the programs a plugin's manifest names, run by the daemon outside its sandbox with the user's own access.
    outsideApi({
      preview,
      userHome: o.userHome ?? noUserHome(), mossHome: o.home, log, writable: writableNow, downloads,
      // A file the build staged for a tree (`staged:`): only for a plugin of the build's verified copy, checked at each start.
      ...(staged !== undefined ? { staged } : {}),
    }),
    outsideServersApi(servers, spawns),
    outsideSpawnsApi(spawns),
    ...(areas !== undefined ? [areas.handlers] : []),
    pointMessages.handlers(),
    turnsApi({ queues: turns, record: (id) => o.registry.get(id) }),
    streamsApi({
      hub: streams,
      startHost: async (id) => {
        if (host.status(id).state === "running" || hostedRecordOf(o.registry, o.home, id, o.bundledDigests) === undefined) return false;
        await opened(id, () => host.ensureStarted(id));
        return true;
      },
    }),
    // A program of the plugin's own that MOSS's build staged runs in its host half's process, under that process's fence.
    downloadsApi(downloads, staged === undefined ? {} : {
      staged: (program, id) => {
        const at = parseStagedProgram(program);
        if (at === undefined) throw new ContractError("invalid", `${program} isn't a file the build staged: "staged:" and a plain path from the tree's top folder`);
        return resolveStagedProgramAsync(program, at.path, id, staged);
      },
    }),
    ...(o.activity !== undefined ? [activityApi(o.activity)] : []),
    ...(o.pictures !== undefined && o.pictureSessions !== undefined ? [picturesApi({ pictures: o.pictures, hub: streams, sessions: o.pictureSessions, now: () => (o.clock ?? new SystemClock()).now() })] : []),
    ...(o.approvals !== undefined ? [confirmApi(o.approvals)] : []),
    ...(o.handlers ?? []),
    {
      // A trigger's own words for a routine it holds are others now (Slack tells of messages itself, or no longer does).
      "routines.say": async (ctx, args) => {
        const [routine, type, words] = args;
        if (typeof routine !== "string" || typeof type !== "string") throw new ContractError("invalid", "the routine and the trigger's type are strings");
        if (triggerOf(type)?.pluginId !== ctx.pluginId) throw new ContractError("refused", `${ctx.pluginId} adds no ${type} trigger`);
        if (wanted.get(type)?.has(routine) !== true) throw new ContractError("not_found", `the routine ${routine} doesn't use the ${type} trigger here`);
        toldOf.set(`${type} ${routine}`, (toldOf.get(`${type} ${routine}`) ?? 0) + 1);
        tell(routine, triggerWords(words));
        return null;
      },
      // A component runs one of its plugin's host handlers for the session it shows. It acts as the plugin, never the
      // user: a layer's caller is `{ kind: "plugin", pluginId }` (#333's ruling), and the handler gets that caller.
      // Its arguments are `HostApi.call`'s, in order: the handler's name, its args, and options (`timeoutMs`).
      "host.call": async (ctx, args) => {
        const [handler, callArgs, opts] = args as [unknown, unknown, { timeoutMs?: unknown } | undefined];
        if (typeof handler !== "string" || handler === "") throw new ContractError("invalid", "host.call takes the handler's name first");
        const timeoutMs = typeof opts?.timeoutMs === "number" ? opts.timeoutMs : undefined;
        // Only what the plugin put in its `ui` table (`HostModule.ui`): a component never reaches its tool, hook, command
        // or trigger handlers this way.
        return opened(ctx.pluginId, () => host.invoke({ pluginId: ctx.pluginId, handler, ui: true, args: callArgs ?? null, caller: ctx.caller, ...(ctx.session !== undefined ? { session: ctx.session } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) }));
      },
      // A host half's message to its components, relayed by the app to their `host.on`.
      // The value is capped at UI_SEND_MAX_BYTES serialized, and each plugin at UI_SEND_PER_SECOND (#333's review).
      "ui.send": (ctx, args) => {
        const event = args[0];
        if (typeof event !== "string" || event === "" || event.length > 128) throw new ContractError("invalid", "ui.send takes an event name");
        let text: string | undefined;
        try {
          text = JSON.stringify(args[1] ?? null);
        } catch {
          text = undefined;
        }
        if (text === undefined) throw new ContractError("invalid", "ui.send takes a JSON value");
        const size = new TextEncoder().encode(text).length;
        if (size > UI_SEND_MAX_BYTES) throw new ContractError("invalid", `ui.send's value is ${size} bytes; at most ${UI_SEND_MAX_BYTES}`);
        const now = Date.now();
        const w = uiSendWindows.get(ctx.pluginId);
        if (w === undefined || now - w.start >= 1000) uiSendWindows.set(ctx.pluginId, { start: now, n: 1 });
        else if (++w.n > UI_SEND_PER_SECOND) throw new ContractError("refused", `${ctx.pluginId} sent more than ${UI_SEND_PER_SECOND} UI messages this second`);
        // Sent while serving a session's call: whose, from the core's own record of the call (the caller it bound).
        const c = ctx.caller;
        const call = c.kind === "session" && c.sessionKind !== undefined ? { session: c.sessionId, kind: c.sessionKind, ...(c.bot !== undefined ? { bot: c.bot } : {}) } : undefined;
        o.emit?.({ type: "plugin_ui_message", pluginId: ctx.pluginId, event, value: JSON.parse(text), ...(call !== undefined ? { call } : {}) });
      },
    },
  ];
  const recordOf = (id: string) => {
    const r = o.registry.get(id);
    return r === undefined ? undefined : installRecordOf(r);
  };
  // `net.fetch` reaches the hosts the plugin's OK granted, read the way its process's proxy reads them (2g): an entry
  // without a port is 443 and 80, one with a port only that port (the router hands every call its URL's port, or its
  // scheme's). A host named by a setting (`${setting:region}`) fails closed, but for MOSS's own model plugins (setting-hosts.ts). A host outside the list passes only when
  // the GRANTED set holds `network:public` (any plugin's, after its OK card's warning line), on 443 or 80: that fetch is keyless,
  // through MOSS's web safeguards (runtime-sdk/model-plugins/public-fetch.ts, which allows https and the default port
  // only).
  const gate = createApiRouter({ registry: o.registry, handlers, starting: path => o.areas?.starting?.(path), commandOwner: (name) => commandOwner(o.registry, name), allowNetwork: pluginNetworkAllowed, settingHosts: (record) => withSettingHosts(record, (id) => settings.valuesOf(id).account), ...(o.pictures !== undefined ? { pictureKind: (id: string) => o.pictures!.kindOf(id) } : {}), ...(o.userEndpoint !== undefined ? { userEndpoint: o.userEndpoint } : {}) });
  host.serveApi(guardApiRouter(gate, recordOf));

  // The registry's changes: a plugin removed or no longer startable (off, refused, its host code gone) is dropped, its
  // calls failing, and starts fresh on its next use; one running from a tree that has since changed reloads.
  const startedFrom = new Map<string, string | undefined>();
  /** The tree each plugin the crash rules stopped was on: a different one, applied, starts it again. */
  const crashedOn = new Map<string, string | undefined>();
  const offHost = host.watch((s) => {
    // The Plugins page reads it again: it says that the plugin stopped and why (`registry-methods.ts`), or that it runs again.
    const stops = s.state === "stopped" && isCrashStop(s.reason), r = o.registry.get(s.pluginId);
    if (r !== undefined && stops !== crashedOn.has(s.pluginId)) o.emit?.({ type: "plugin_changed", id: r.id, state: r.state, enabled: r.enabled });
    if (s.state === "running") startedFrom.set(s.pluginId, o.registry.get(s.pluginId)?.treeHash);
    if (s.state === "stopped" && isCrashStop(s.reason)) crashedOn.set(s.pluginId, o.registry.get(s.pluginId)?.treeHash);
    else if (s.state !== "stopped") crashedOn.delete(s.pluginId);
    // Stopped (by the user or the crash rules): what it had open in the areas closes (#334's review).
    if (s.state === "stopped") {
      void areas?.forget(s.pluginId);
      logs.forget(s.pluginId);
      // The servers it started go with it. A restart (the `restarting` state, which is not this one) keeps them: its next `serve` answers
      // the running one. After a stop its next `serve` starts a new one, on a fresh token; a plugin that keeps a server for a panel
      // serves again when its panel next calls (the MOSS Editor panel's beat does).
      servers.stopPlugin(s.pluginId, `its host half stopped${s.reason !== undefined ? `: ${s.reason}` : ""}`);
      // Its spawned programs too; a restart or an idle host half keeps them (its next `spawn` attaches to the running one).
      spawns.stopPlugin(s.pluginId, `its host half stopped${s.reason !== undefined ? `: ${s.reason}` : ""}`);
    }
  });
  const changed = (c: { type: "plugin" | "removed"; id: string }) => {
    const fail = (err: unknown) => log(`[plugin-host] ${c.id}: ${(err as Error).message}`);
    if (c.type === "removed" || hostedRecordOf(o.registry, o.home, c.id, o.bundledDigests) === undefined) {
      startedFrom.delete(c.id);
      crashedOn.delete(c.id);
      void areas?.forget(c.id);
      logs.forget(c.id);
      return void host.removed(c.id).catch(fail);
    }
    // Stopped by the crash rules, and a changed tree is applied (its OK covers it: a builder's edit that asks for
    // nothing new, or a development folder's change): a different program, so it starts again with a fresh crash count.
    // An edit that asks for more waits for its OK first; a plugin the user stopped stays stopped.
    const r = o.registry.get(c.id);
    const status = host.status(c.id);
    if (status.state === "stopped" && crashedOn.has(c.id) && isCrashStop(status.reason) && r !== undefined
      && crashedOn.get(c.id) !== r.treeHash && (r.okHash === r.treeHash || r.dev === true)) {
      crashedOn.delete(c.id);
      log(`[plugin-host] ${c.id}: its tree changed after the crash rules stopped it; it starts again`);
      // Its worker crashed, but a process of its own may still run, with the fence of the tree it crashed on: when the
      // applied tree no longer says the same of programs (a builder's edit that drops them), or its picks changed, that
      // process ends first (still `stopped`: no start, no crash), so the restart's start opens one with the right fence.
      const stale = staleOwn(c.id);
      return void (stale !== undefined ? host.relaunch(c.id, endOwn(stale)) : Promise.resolve()).then(() => host.restart(c.id)).catch(fail);
    }
    if (host.status(c.id).state === "running" && startedFrom.get(c.id) !== o.registry.get(c.id)?.treeHash) {
      // One whose own process no longer has the fence its tree asks for (it gained or dropped `programs`) starts in a
      // new process; any other reloads in its process.
      const stale = staleOwn(c.id);
      log(`[plugin-host] ${c.id}: its tree changed; its host half ${stale !== undefined ? "starts again in a new process" : "reloads"}`);
      void (stale !== undefined ? host.relaunch(c.id, endOwn(stale)) : host.reload(c.id)).catch(fail);
    }
    startDue(c.id);
  };
  const offRegistry = o.registry.watch((c) => {
    if (c.type !== "entries") changed(c);
    tellUnheld();
  });
  // A tree changed while the plugin kept running (an update applied, a workshop plugin edited in place): the registry's
  // `watch` says nothing of it, so its host half would keep running the old code.
  const offTrees = o.registry.watchTrees?.(({ id }) => changed({ type: "plugin", id }));
  // `host.start` (§5.2): a host half that runs a service of its own starts at once where it says, not on its first use.
  // `each` is every computer; `main` the main, or the takeover computer while the main is offline; `chosen` the
  // computers the user ticks, where a new plugin starts ticked on the computer it was added on. Ticking others waits for
  // the synced plugin list between the user's computers (parked), so `chosen` is the computer it was added on: this one.
  // One stopped (by the user, or the crash rules) stays stopped; one waiting out a crash's delay restarts on its own.
  // One that adds a routine's trigger starts at once too where an enabled routine uses its type, and only there.
  // What the routine engine wants armed (§7), by type and routine, with the fields; and who uses the types it keeps itself.
  type Wanted = { fields: Record<string, unknown>; bot?: string; read?: string };
  const wanted = new Map<string, Map<string, Wanted>>(), used = new Map<string, Set<string>>();
  const routineUses = (pluginId: string): boolean =>
    (o.registry.get(pluginId)?.manifest?.contributes?.triggers ?? []).some(({ type }) => (wanted.get(type)?.size ?? 0) > 0 || (used.get(type)?.size ?? 0) > 0);
  let main: MainHere | undefined | "later" = o.main;
  let offMain: (() => void) | undefined;
  const startsHere = (pluginId: string): boolean => {
    if (routineUses(pluginId)) return true;
    const start = o.registry.get(pluginId)?.manifest?.host?.start;
    if (start === undefined) return false;
    if (start !== "main") return true;
    return main === undefined || (main !== "later" && main.runsHere());
  };
  const startDue = (pluginId: string): void => {
    if (closed || !startsHere(pluginId) || hostedRecordOf(o.registry, o.home, pluginId, o.bundledDigests) === undefined) return;
    if (host.status(pluginId).state !== "idle") return;
    log(`[plugin-host] ${pluginId}: ${routineUses(pluginId) ? "a routine here uses its trigger, so it starts" : "its host.start says it starts here at once"}`);
    const start = () => host.ensureStarted(pluginId);
    void (o.starts === undefined ? start() : o.starts.run(`service:${pluginId}`, START_RANK.service, start, pluginId)).catch((err: unknown) => log(`[plugin-host] ${pluginId}: ${(err as Error).message}`));
  };
  /** This computer stopped being the main: a `main` host half started here is let go (its calls fail), and starts again
   *  only on its next use here. */
  const mainMoved = (): void => {
    for (const r of o.registry.list()) {
      if (r.manifest?.host?.start !== "main" || startsHere(r.id)) continue;
      const state = host.status(r.id).state;
      if (state === "idle" || state === "stopped") continue;
      log(`[plugin-host] ${r.id}: this environment is no longer the main, so its host half stops here`);
      void host.removed(r.id).catch((err: unknown) => log(`[plugin-host] ${r.id}: ${(err as Error).message}`));
    }
  };
  const followMain = (m: MainHere | undefined | "later"): void => {
    offMain?.();
    offMain = undefined;
    main = m;
    if (m !== undefined && m !== "later") {
      offMain = m.watch(() => {
        if (closed) return;
        mainMoved();
        for (const r of o.registry.list()) startDue(r.id);
      });
    }
    mainMoved();
    for (const r of o.registry.list()) startDue(r.id);
  };
  followMain(main);

  // Routine triggers (§7), from `wanted`: a plugin's worker keeps what it was armed with only while it runs, so each start
  // of a trigger's host half arms its routines again.
  const triggerOf = (type: string): { pluginId: string; handler: string } | undefined => {
    const c = o.registry.entries("triggers").find((e) => e.state === "active" && (e.entryId === type || (e.value as { type?: unknown }).type === type));
    const handler = (c?.value as { handler?: unknown } | undefined)?.handler;
    return c !== undefined && typeof handler === "string" ? { pluginId: c.pluginId, handler } : undefined;
  };
  const callTrigger = (t: { pluginId: string; handler: string }, method: "arm" | "disarm" | "check", args: Record<string, unknown>) =>
    host.invoke({ pluginId: t.pluginId, handler: t.handler, method, args, caller: { kind: "core" },
      // A check that can render a page includes the plain fetch, waiting for the browser and the read itself; one that asks a service, its answers.
      ...(method === "check" && grantsInForce(o.registry.get(t.pluginId)).some((c) => c === "browser.page" || c === "tools.read") ? { timeoutMs: 120_000 } : {}),
    });
  /** What a trigger says of itself for a routine as it is armed: in words, or why it couldn't be. */
  const told = new Set<(routine: string, said: TriggerSaid) => void>();
  /** How often a trigger told of a routine by itself, by type and routine. */
  const toldOf = new Map<string, number>();
  const tell = (routine: string, said: TriggerSaid): void => { for (const fn of told) fn(routine, said); };
  const arming = async (t: { pluginId: string; handler: string }, type: string, routine: string, request: Wanted): Promise<void> => {
    const key = `${type} ${routine}`, before = toldOf.get(key);
    if (request.read) reads.delete(request.read);
    const watch = bindRead(t.pluginId, request.fields, request.bot);
    request.read = watch?.id;
    try {
      const words = triggerWords(await callTrigger(t, "arm", { routine, type, fields: request.fields, ...(watch && { watch }) }));
      // What it told of the routine meanwhile (`routines.say`) is newer than the arming's own answer, and can be here before it.
      if (toldOf.get(key) === before) tell(routine, words);
    } catch (err) {
      if (watch) reads.delete(watch.id);
      tell(routine, { why: (err as Error).message.slice(0, 300) });
      throw err;
    }
  };
  /** Routines whose trigger no plugin that is on adds (its connector was turned off, say): their lists say so, once for each time it goes. */
  const unheld = new Set<string>(), NOT_ADDED = "the plugin that adds its trigger isn't on here";
  const tellUnheld = (): void => {
    for (const [type, routines] of wanted) {
      if (triggerOf(type) !== undefined) { unheld.delete(type); continue; }
      if (unheld.has(type)) continue;
      unheld.add(type);
      for (const routine of routines.keys()) tell(routine, { why: NOT_ADDED });
    }
  };
  const armAll = (pluginId: string): void => {
    for (const [type, routines] of wanted) {
      const t = triggerOf(type);
      if (t?.pluginId !== pluginId) continue;
      for (const [routine, request] of routines) {
        void arming(t, type, routine, request).catch((err: unknown) => log(`[plugin-host] ${pluginId}: arming its ${type} trigger for the routine ${routine} failed: ${(err as Error).message}`));
      }
    }
  };
  const offArm = host.watch((s) => {
    if (s.state === "running" && !closed) armAll(s.pluginId);
  });
  const triggers: DaemonPluginHost["triggers"] = {
    async arm(type, routine, fields, bot) {
      let routines = wanted.get(type);
      if (routines === undefined) wanted.set(type, (routines = new Map()));
      const previous = routines.get(routine);
      if (previous?.read) reads.delete(previous.read);
      const request = { fields, bot };
      routines.set(routine, request);
      const t = triggerOf(type);
      if (t === undefined) {
        log(`[plugin-host] the routine ${routine} uses the ${type} trigger, which no plugin here adds yet; it's armed when one does`);
        tell(routine, { why: NOT_ADDED });
        return;
      }
      const state = host.status(t.pluginId).state;
      if (state === "stopped") throw new ContractError("plugin_stopped", `${t.pluginId}, which adds the ${type} trigger, is stopped; the routine is armed when it starts again`);
      if (state === "running") return arming(t, type, routine, request);
      // Starting (or about to): armed when it runs.
      if (state === "idle") void host.ensureStarted(t.pluginId).catch((err: unknown) => log(`[plugin-host] ${t.pluginId}: ${(err as Error).message}`));
    },
    offered: () => o.registry.entries("triggers").filter((c) => c.state === "active").map((c) => c.value as { type: string; title: string; fields?: Record<string, unknown> }).filter((v) => v.type !== "schedule" && v.type !== "webhook"),
    async check(type, fields, bot) {
      const t = triggerOf(type);
      if (t === undefined) throw new ContractError("not_found", `no plugin that is on adds the ${type} trigger`);
      await host.ensureStarted(t.pluginId);
      const watch = bindRead(t.pluginId, fields, bot);
      try { return await callTrigger(t, "check", { type, fields, ...(watch && { watch }) }) as { summary?: string; says?: string; fields?: Record<string, unknown> } | undefined ?? {}; }
      catch (err) { if (isContractError(err) && err.code === "not_installed") return {}; throw err; }
      finally { if (watch) reads.delete(watch.id); }
    },
    onSaid(fn) { told.add(fn); return () => { told.delete(fn); }; },
    async disarm(type, routine) {
      const read = wanted.get(type)?.get(routine)?.read;
      if (read) reads.delete(read);
      wanted.get(type)?.delete(routine);
      toldOf.delete(`${type} ${routine}`);
      const t = triggerOf(type);
      if (t !== undefined && host.status(t.pluginId).state === "running") await callTrigger(t, "disarm", { routine, type });
    },
    uses(type, routine, on) {
      if (!on) return void used.get(type)?.delete(routine);
      used.set(type, (used.get(type) ?? new Set()).add(routine));
      // (One no plugin here adds yet starts with that plugin.)
      const t = triggerOf(type);
      if (t !== undefined) startDue(t.pluginId);
    },
  };

  return {
    host, preview,
    registry: o.registry,
    streams,
    pluginSecrets: pluginSecretsOf(o.secrets),
    proxyFor,
    helperFor: (pluginId) => (closed ? undefined : helpers.access(pluginId)),
    async stopPlaced(boundMs) {
      const folders = [...(o.bundledInPlace?.values() ?? [])].flatMap((p) => p.folders.map((f) => join(p.tree, ...f.split("/"))));
      const none = () => {};
      if (folders.length === 0) return { stopped: [], exited: true, restart: none };
      const why = "MOSS is updating: its tree is being replaced";
      const a = servers.stopUnder(folders, why);
      const b = spawns.stopUnder(folders, why);
      const stopped = [...a.names, ...b.names];
      if (stopped.length === 0) return { stopped, exited: true, restart: none };
      // The update didn't happen (the rename failed; the old tree is still in use): the servers start again as they were, so an
      // open panel reaches its server again with nothing for the person to do. A spawn was one call's program: that call ended.
      const restart = () => {
        const again = a.restart("the update's swap failed, so the tree it runs from is still in use");
        if (again.length > 0) log(`[plugins] after the update's failed swap: started again ${again.join(", ")}`);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const exited = await Promise.race([
        Promise.all([a.exited, b.exited]).then(() => true),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), boundMs); }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      log(`[plugins] before the update's swap: stopped ${stopped.join(", ")}${exited ? "" : ` (not all exited within ${boundMs} ms; the swap is tried anyway)`}`);
      return { stopped, exited, restart };
    },
    stopOwn(pluginId) {
      // The servers it keeps running end with its processes (a removal moves its data folder); their pids are named too.
      const ended: number[] = [...servers.pidsOf(pluginId), ...spawns.pidsOf(pluginId)];
      servers.stopPlugin(pluginId, "its processes were stopped");
      spawns.stopPlugin(pluginId, "its processes were stopped");
      for (const key of pluginId.includes("/") ? [`own:${pluginId}`] : [`own:${pluginId}`, `shared:${pluginId}`]) {
        const live = processes.get(key);
        if (live === undefined || live.peer.closed) continue;
        if (live.pid !== undefined) ended.push(live.pid);
        endOwn({ key, live })();
      }
      return ended;
    },
    pidOf(pluginId) {
      const r = recordOf(pluginId);
      if (r === undefined) return undefined;
      const p = hostProcessFor(r);
      const live = processes.get(p === "moss" ? "moss" : p === "own" ? `own:${pluginId}` : `${p}:${topPluginIdOf(pluginId)}`);
      return live === undefined || live.peer.closed ? undefined : live.pid;
    },
    settings,
    stores: syncedStores,
    gate,
    downloads,
    pluginLog: (pluginId, lines) => pluginLog(pluginId, lines),
    async picksChanged(pluginId) {
      if (closed) return;
      // Only a process whose fence holds picks (one that runs programs) has anything to change; any other reaches its
      // picks through `files.*`, and a plugin not running now reads them at its next start.
      const stale = staleOwn(pluginId);
      if (stale === undefined) {
        pickWaits.get(pluginId)?.();
        return;
      }
      // The coordinator's ruling: a pick taken back ends what the process may reach now (the reload's grace for calls in
      // flight); a pick added never cuts a running call short (an export): the process is replaced as soon as it has
      // no call in flight, or after PICK_WAIT_MS with the grace.
      const was = startedFence.get(stale.key)?.programs;
      const now = programsNow(pluginId);
      const kept = new Set([...(now?.read ?? []), ...(now?.write ?? [])]);
      const lost = was === undefined || now === undefined || was.read.some((p) => !kept.has(p)) || was.write.some((p) => !(now.write as readonly string[]).includes(p));
      if (lost || !host.busy(pluginId)) {
        pickWaits.get(pluginId)?.();
        log(`[plugin-host] ${pluginId}: the files picked for it changed; its process starts again`);
        await host.relaunch(pluginId, endOwn(stale));
        return;
      }
      if (pickWaits.has(pluginId)) return; // already waiting: it reads the picks as they are when it ends
      log(`[plugin-host] ${pluginId}: a file was picked for it while it works; its process starts again once its calls end`);
      const timedOut = await new Promise<boolean>((resolve) => {
        let ended = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let offIdle: (() => void) | undefined;
        const done = (late: boolean): void => {
          if (ended) return;
          ended = true;
          if (timer !== undefined) clearTimeout(timer);
          offIdle?.();
          if (pickWaits.get(pluginId) === cancel) pickWaits.delete(pluginId);
          resolve(late);
        };
        const cancel = () => done(false);
        pickWaits.set(pluginId, cancel);
        timer = setTimeout(() => done(true), o.pickWaitMs ?? PICK_WAIT_MS);
        offIdle = host.whenIdle(pluginId, () => done(false));
        if (ended) offIdle();
      });
      if (closed) return;
      const still = staleOwn(pluginId);
      if (still === undefined) return; // replaced meanwhile (a pick taken back), or the picks are as they were
      if (timedOut) log(`[plugin-host] ${pluginId}: its calls still ran ${Math.round((o.pickWaitMs ?? PICK_WAIT_MS) / 1000)} s after a pick; its process starts again`);
      await host.relaunch(pluginId, endOwn(still));
    },
    addApiHandlers(added) {
      const paths = Object.keys(added) as ApiCallPath[];
      for (const p of paths) {
        if (!Object.hasOwn(API_CALLS, p)) throw new ContractError("invalid", `${p} isn't a call of the plugin API`);
        if (typeof added[p] !== "function") throw new ContractError("invalid", `${p}'s handler isn't a function`);
        if (handlerOf(handlers, p) !== undefined) throw new ContractError("invalid", `${p} is already served`);
      }
      const entry: ApiHandlers = Object.freeze({ ...added });
      handlers.push(entry);
      return () => {
        const i = handlers.indexOf(entry);
        if (i >= 0) handlers.splice(i, 1);
      };
    },
    setMain(m) {
      if (!closed) followMain(m);
    },
    triggers,
    async close() {
      for (const t of storeTimers.values()) clearTimeout(t);
      storeTimers.clear();
      if (closed) return;
      closed = true;
      for (const end of [...pickWaits.values()]) end();
      offRegistry();
      offTrees?.();
      offMain?.();
      offArm();
      offSettingsEvents();
      offPointEvents();
      offHost();
      offTurnsRegistry();
      offTurnsHost();
      turns.close();
      offStreamsRegistry();
      await preview.stop();
      offMessagesRegistry();
      offDownloadsRegistry();
      // The servers end while the plugins stop; the stop waits for both (a server's children with it, lane CE12).
      const serversEnded = servers.close();
      spawns.close();
      offStreamsHost();
      offCallEnded?.();
      streams.close();
      const running = o.registry.list().map((p) => p.id);
      await Promise.allSettled([...running.map((id) => host.stop(id, "MOSS is stopping")), serversEnded]);
      for (const p of processes.values()) p.kill();
      for (const p of proxies.values()) p.close();
      proxies.clear();
      processes.clear();
      helpers.close();
    },
  };
}

