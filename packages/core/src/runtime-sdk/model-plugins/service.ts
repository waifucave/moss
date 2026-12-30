// The model plugins on this computer (spec §3.3, §5.3 `models`): every provider a session can use is an enabled
// model plugin's entry, loaded through the plugin registry and, for a code plugin, the plugin host (lane B's
// contracts; their fakes until B-M1 and B-M2). Owner: lane A.
//
// What it keeps, rebuilt whenever the registry changes:
// * the catalog of the enabled entries (`load.ts`), written to `<home>/run/models/catalog-<sha256>.json`, content-
//   addressed, which each session reads at its start (`Options.modelProviders.catalog`; a session's options carry the
//   path and the digest, never the megabytes);
// * for each code plugin, its adapter's identity (`describe`, asked once per load), so a session registers a stub
//   for it and its calls come back here (`sessionOption`'s `serve`), to run on the plugin through the plugin host.
// A code plugin whose adapter can't describe itself, or describes another id than its bundled catalog file names,
// is left out of the served set with the reason: its rows stay, and a turn on them refuses `no-adapter`, typed.
//
// A start never waits for a describe. Each rebuild publishes its catalog at once with what is known: a code adapter
// whose plugin is the same tree as at its last answered describe is served on that answer (remembered in the engine's
// own run folder, `described.json`, keyed on the plugin's installed tree; the run folder is denied to bots' reads and
// writes, and a record there is served only on its tree's key and its catalog file's adapter id), and one that isn't yet stays out (a bundled provider on this build's own adapter, `mergeWithCompiled`). No
// plugin is started only to be asked what it answered before: one served on a remembered answer is asked once its plugin runs (a turn on it
// starts it) or can't. Every other is asked in the background; when the answers are in, the catalog is published again when they
// moved it, a remembered answer the adapter no longer gives is forgotten, and a mismatch leaves it out as before.
//
// The keys: a declarative provider's key reaches its session as today (the host credential broker, by provider
// slot); a code plugin's key never reaches a session at all. The plugin reaches its provider through the core's
// keyed fetch (`plugin-api.ts`), which reads it through `tokens`.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import { errorCode, queuedText, queueFileWrite } from "../../file-writes";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import type { HostServedAdapter, ModelProvidersOption } from "@waifucave/clover-agent-sdk";
import { createHostModelAdapterServer, createShippedAdapters, hostServedProviderAdapter, MODEL_ADAPTER_INTERFACE_VERSION, ProviderRequestError, type HostModelAdapter, type ModelAdapterDescription, type ProviderAdapter } from "@waifucave/clover-provider-runtime";
import { loadCatalog, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { blocking, during } from "../../loop-watch";
import type { Clock, TimerHandle } from "../../contracts/clock";
import { isContractError, type Unsubscribe } from "../../contracts/common";
import type { PluginHost } from "../../contracts/plugin-host";
import type { PluginRecord, PluginRegistry } from "../../contracts/plugin-registry";
import { describeModelAdapter, pluginHostModelAdapter } from "./host-adapter";
import { buildModelPluginSet, buildModelPluginSetSliced, planModelPluginReads, SliceAborted, readModelPlugins, readModelPluginsAsync, type ModelPluginSet, type PlannedModelEntry } from "./load";
import { buildInputsOf, finishBuildInputs, planBuildInputs, readKeptCatalog, readPlannedInputsAsync, sdkCatalogIdentity, sdkCatalogIdentityMade, setFromKept, writeKeptCatalog, type BuildInputs, type InputsPlan } from "./kept-catalog";
import { modelPluginId } from "./bundled";
import { CLAUDE_ON_GOOGLE, CLAUDE_ON_GOOGLE_PLUGIN, googleChoice, placeKey as googlePlaceKey, projectKey, withGoogleChoice, type GoogleChoice } from "./google-cloud";
import { TurnWays } from "./turn-ways";
import { withoutWebSocket } from "./websocket-switch";
import { WEBSOCKET_SETTING } from "@waifucave/moss-plugin-sdk/model-socket";
import { TENANTS, tenantProfile, type TenantProfile } from "./tenant";
import { BEDROCK_PLUGIN, bedrockChoice, bedrockRoute, regionKey, placeKey, withBedrockChoice, type BedrockChoice } from "./bedrock";
import type { PluginSettings } from "../../plugin-host/api/settings";
import { START_RANK, type StartLine } from "../../plugin-host/start-line";

/** A served code adapter: which plugin's handler it is, and who it says it is. */
export interface ServedModelAdapter {
  adapterId: string;
  pluginId: string;
  provider: string;
  handler: string;
  description: ModelAdapterDescription;
}

export interface ModelPluginRefusalView {
  pluginId: string;
  provider: string;
  code: string;
  message: string;
  /** Set on an adapter that didn't answer: it is asked again later. */
  retryable?: boolean;
}

class IdentityMismatch extends Error {}

/** What a `refresh` that was waiting on a build rejects with when the service is stopped before the build is done. */
export class ModelPluginsStopped extends Error {
  constructor() {
    super("the model plugins were stopped before the catalog was built");
  }
}

export interface ModelPluginsOptions {
  settings?: Pick<PluginSettings, "valuesOf" | "watch">;
  registry: PluginRegistry;
  host: PluginHost;
  /** The MOSS home: the catalog file goes in `<home>/run/models/`. */
  home: string;
  /** After each rebuild (the daemon's: `modelCatalogMaybeChanged`, which tells the sessions when what they are given
   *  moved). */
  changed?: () => void;
  /** The person switched a provider's connection off or on (`websocket-switch.ts`): told at once, before the catalog that says so. */
  connectionSwitched?: (provider: string, off: boolean) => void;
  /** Fills what a code adapter reads off its connection beside the key (a sign-in's account id), per plugin. */
  connectionFor?: (pluginId: string, connection: HostModelAdapterContextConnection) => HostModelAdapterContextConnection | Promise<HostModelAdapterContextConnection>;
  readFile?: (path: string) => string;
  log?: (line: string) => void;
  /** The clock the retry of a left-out adapter waits on (a test's `FakeClock`); the machine's timers otherwise. */
  clock?: Clock;
  /** The line plugins start in by themselves; without it every adapter is asked at once. */
  starts?: Pick<StartLine, "run">;
  /** How long a code adapter has to describe itself, its plugin's start included. Default `DESCRIBE_LIMIT_MS`. */
  describeLimitMs?: number;
  /** When a left-out adapter is asked again after a build, in order (one entry per attempt). Default `DESCRIBE_RETRY_MS`. */
  retryAfterMs?: readonly number[];
  /** False when the plugin API can't carry a code plugin's keyed `net.fetch` (a host without `addApiHandlers`) or
   *  serving is turned off: no code adapter is served, so every code provider stays on the compiled path
   *  (`mergeWithCompiled`). */
  serveCodeAdapters?: boolean;
  /** The key the catalog build kept across starts is signed with (`kept-catalog.ts`; the registry's, from the secret
   *  store). Absent: nothing is kept across starts, and a refresh with no change still reuses the build in memory. */
  keptCatalogKey?: Uint8Array;
  /** Read the catalog files of a build that has to read them in full off the event loop (asynchronous reads, the loop
   *  given a turn between a few parsed files), the engine's way. The same catalog, key and refusals as the synchronous
   *  read; a refresh that comes while one build is being read is folded into one more run after it. Absent: the build
   *  reads them in one synchronous step (the tests that look at a build as it happens). */
  readOffLoop?: boolean;
  /** Work between two turns of the loop when the set is built off it, in ms. Default 50; a test's, to make many slices. */
  setSliceMs?: number;
  /** True once the engine this serves is stopping or gone (the daemon's own flag, which `stop()` of this service may not
   *  have been reached yet for, a start still being made): from then on nothing is read, published, remembered, kept or
   *  written under the home, and the callers are told. */
  stopping?: () => boolean;
  /** Test seams for the kept build's key: this engine's version (default `CORE_VERSION`) and the SDK catalog's identity. */
  engineVersion?: string;
  sdkCatalogIdentity?: string;
}

/** How each build was made, for the tests: from the memory of the last one, from the kept build, or read in full; and
 *  the catalog files and kept builds written. */
export interface ModelPluginsBuildStats {
  memo: number;
  kept: number;
  read: number;
  keptWrites: number;
  catalogWrites: number;
}

type HostModelAdapterContextConnection = Parameters<HostModelAdapter["validateCredential"]>[0]["connection"];

export interface ModelPluginsSnapshot {
  tenants?: Record<string, TenantProfile>;
  bedrock?: BedrockChoice;
  google?: GoogleChoice;
  set: ModelPluginSet;
  /** Whether the merged catalog overrides the SDK's own (a model plugin is on, or one was turned off). */
  override: boolean;
  catalogPath: string;
  catalogSha256: string;
  served: Map<string, ServedModelAdapter>;
  refused: ModelPluginRefusalView[];
  /** The code adapters still being asked who they are (a published catalog that doesn't wait for them): their plugin
   *  ids. Empty once this build's answers are all in. */
  describing: string[];
}

/** The file in `<home>/run/models/` that remembers each code adapter's last answered describe. */
export const DESCRIBED_FILE = "described.json";
/** A remembered-describe file larger than this is not read (it holds a few hundred bytes per code plugin). */
const DESCRIBED_FILE_MAX = 1024 * 1024;

interface RememberedDescription {
  key: string;
  description: ModelAdapterDescription;
}

/** What a remembered describe is keyed on: the plugin's installed tree (its tree hash, which changes with any file of
 *  it, and its version), the export the core calls, the adapter id its catalog file names and this core's adapter
 *  interface. A development folder (its imports can resolve outside its tree) and a record with no tree hash are never
 *  remembered. */
export function describedKey(record: Pick<PluginRecord, "treeHash" | "version" | "dev"> | undefined, a: { pluginId: string; handler: string; adapterId: string }): string | undefined {
  if (record === undefined || record.dev || typeof record.treeHash !== "string" || record.treeHash === "") return undefined;
  return createHash("sha256").update(JSON.stringify([a.pluginId, a.handler, a.adapterId, record.treeHash, record.version, MODEL_ADAPTER_INTERFACE_VERSION])).digest("hex");
}

/** A remembered description, checked as a live answer is: this core's interface, the id its catalog file names. */
function validDescription(d: unknown, adapterId: string): d is ModelAdapterDescription {
  if (d === null || typeof d !== "object") return false;
  const x = d as Record<string, unknown>;
  return x.interfaceVersion === MODEL_ADAPTER_INTERFACE_VERSION && x.id === adapterId && typeof x.version === "string" && x.version.length <= 256
    && typeof x.family === "string" && typeof x.protocol === "string" && (x.countTokens === undefined || typeof x.countTokens === "boolean");
}

/** What a build is made of before any code adapter answers. */
interface Prepared {
  set: ModelPluginSet;
  /** The code adapters this build asks, by provider. */
  asked: [string, { adapterId: string; pluginId: string; handler: string }][];
  /** Those of them whose answer is remembered for the plugin's files of now, by adapter id. */
  remembered: ReadonlySet<string>;
  /** Served on a remembered answer, by adapter id. */
  known: Map<string, ServedModelAdapter>;
}

/** A build that has to read its catalog files in full, when it is to be done off the event loop (`readOffLoop`): what the
 *  read needs, all taken in the step that found the build was not in memory or kept. */
class PendingRead {
  constructor(
    readonly inputs: BuildInputs,
    readonly why: string,
    readonly plan: PlannedModelEntry[],
    readonly readFile: (path: string) => Promise<string>,
  ) {}
}

/** A build whose key needs files read (a development folder's catalog, or an entry with no tree hash), when it is to be done
 *  off the event loop: the plan of the key and of the read, both taken in the same step. */
class PendingInputs {
  constructor(
    readonly plan: InputsPlan,
    readonly readPlan: PlannedModelEntry[],
    readonly options: { engineVersion?: string; sdkIdentity?: string },
    readonly readFile: (path: string) => Promise<string>,
  ) {}
}

/** This build's own adapter ids: a provider whose code adapter isn't served stays on one of these (the agent SDK
 *  registers it for a host-catalog provider, 0.0.75). */
/** The event loop's turn: what waits on it (a hello, a socket's bytes, a timer) runs before the build's next piece. */
const loopTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const COMPILED_ADAPTER_IDS: ReadonlySet<string> = new Set(createShippedAdapters(loadCatalog()).map((a) => a.id));

/**
 * What a session on `provider` is given, as one string: its catalog entry and rows (hashed) and how its adapter is
 * served (`host:<adapter>@<version>` by its plugin through the plugin host, `compiled:<adapter>` this build's own,
 * `generic:<adapter>` a declarative provider's generic one), or `absent` when the catalog has no such provider. A
 * session is replaced or reopened only when its own provider's key changes, so another plugin's install, update or
 * restart leaves it alone.
 */
export function providerKeyIn(catalog: WinterCatalog, provider: string, served: ReadonlyMap<string, { provider: string; description: { version: string } }>): string {
  const p = catalog.providers.find((x) => x.id === provider);
  if (p === undefined) return "absent";
  const rows = catalog.models.filter((m) => m.providerId === provider);
  const hash = createHash("sha256").update(JSON.stringify({ p, rows })).digest("hex").slice(0, 24);
  const host = served.get(p.adapterId);
  const how = host !== undefined && host.provider === provider ? `host:${p.adapterId}@${host.description.version}`
    : COMPILED_ADAPTER_IDS.has(p.adapterId) ? `compiled:${p.adapterId}` : `generic:${p.adapterId}`;
  return `${how}:${hash}`;
}

/** `providerKeyIn` on the SDK's compiled catalog (no model plugin up). */
export function compiledProviderKey(provider: string): string {
  return providerKeyIn(loadCatalog(), provider, new Map());
}

/**
 * MERGE, never replace (#302's review, B3): the plugins' catalog, and
 * - a provider whose code plugin's adapter isn't served (serving is off, or its plugin couldn't start or describe
 *   itself) keeps the compiled catalog's provider and rows, on this build's own adapter; a third party's has no compiled
 *   adapter, so its rows go: never a row without a working adapter;
 * - a compiled provider no plugin brings (its plugin failed to load, or there is none) stays, unless the user turned
 *   its bundled plugin off.
 */
export function mergeWithCompiled(set: ModelPluginSet, served: ReadonlyMap<string, unknown>, turnedOff: (provider: string) => boolean): WinterCatalog {
  const sdk = loadCatalog();
  const unserved = new Set<string>();
  for (const [provider, a] of set.adapters) if (a.handler !== undefined && !served.has(a.adapterId)) unserved.add(provider);
  const keepFromPlugins = (provider: string) => !unserved.has(provider);
  const fromCompiled = (provider: string): boolean => {
    if (turnedOff(provider) || (!unserved.has(provider) && set.byProvider.has(provider))) return false;
    const adapter = sdk.providers.find((p) => p.id === provider)?.adapterId;
    return adapter !== undefined && COMPILED_ADAPTER_IDS.has(adapter);
  };
  const providers = [
    ...set.catalog.providers.filter((p) => keepFromPlugins(p.id)),
    ...sdk.providers.filter((p) => !set.catalog.providers.some((q) => q.id === p.id && keepFromPlugins(q.id)) && fromCompiled(p.id)),
  ];
  const ids = new Set(providers.map((p) => p.id));
  const pluginRows = set.catalog.models.filter((m) => keepFromPlugins(m.providerId) && ids.has(m.providerId));
  const fromPlugins = new Set(pluginRows.map((m) => m.providerId));
  const models = [...pluginRows, ...sdk.models.filter((m) => ids.has(m.providerId) && !fromPlugins.has(m.providerId))];
  return { ...set.catalog, providers, models };
}

/** A code adapter's `describe` limit. The plugin host's default (10 s) counts from the call, and the call waits for the
 *  plugin's worker to start: after an install the whole bundled tree is new and starts cold at once, and that took longer
 *  (the owner's log: "ran past 10000 ms", at the first start after each of four installs). */
export const DESCRIBE_LIMIT_MS = 60_000;
/** How long a registry change waits for the ones that follow it before the rebuild they share. */
export const REFRESH_FOLD_MS = 25;
/** A left-out adapter is asked again after these waits (each build that still leaves one out arms the next). */
export const DESCRIBE_RETRY_MS: readonly number[] = [15_000, 60_000, 180_000, 600_000];

/** A file's size; undefined when it isn't there. */
function sizeOf(path: string): number | undefined {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}

/** How many catalog files are kept: the current one and the two before it (a rebuild writes one at once and one when
 *  its code adapters have answered), which a session starting during a rebuild may still be reading. */
const KEPT_CATALOG_FILES = 3;

export class ModelPlugins {
  readonly #o: ModelPluginsOptions;
  #snapshot: ModelPluginsSnapshot | undefined;
  /** The latest build, and the latest whose answers are all in: a rebuild is running while they differ. */
  #gen = 0;
  #settledGen = 0;
  /** `refresh` callers waiting for the latest build's answers. */
  #waiters: { resolve: (s: ModelPluginsSnapshot) => void; reject: (err: unknown) => void }[] = [];
  #published: { promise: Promise<ModelPluginsSnapshot>; resolve: (s: ModelPluginsSnapshot) => void };
  /** The remembered describes (`DESCRIBED_FILE`), by plugin id; read once, at the first build. */
  #remembered: Map<string, RememberedDescription> | undefined;
  #off: Unsubscribe | undefined;
  /** Plugins served on a remembered answer and not asked in this run, as they don't run: asked when they do, or can't. */
  readonly #rested = new Set<string>();
  /** A registry change's rebuild, folded with the changes that come within `REFRESH_FOLD_MS`. */
  #foldTimer: ReturnType<typeof setTimeout> | undefined;
  /** The remembered describes this process asked and got no answer from (a worker that is slow or can't start): not
   *  served on what was remembered again until one answers, so a retry doesn't put back what the last answers left out. */
  #unanswered = new Set<string>();
  #retryTimer: TimerHandle | ReturnType<typeof setTimeout> | undefined;
  #retries = 0;
  /** The last build and its key: a refresh whose inputs didn't move reuses it (no catalog read, no digest). */
  #memo: { key: string; set: ModelPluginSet } | undefined;
  /** The key the kept build on disk holds, once read or written: another key doesn't read it again. */
  #keptOnDisk: string | undefined;
  /** A build to keep, written after its publish (a miss's only). */
  #keep: { key: string; set: ModelPluginSet } | undefined;
  #keeping: Promise<void> = Promise.resolve();
  /** The armed keep's timer and the end of its promise: a stop cancels the one and settles the other. */
  #keepTimer: { handle: ReturnType<typeof setTimeout>; done: () => void } | undefined;
  /** Set by `stop`, cleared by `start`: a stopped service keeps nothing, whenever a build of it is published. */
  #stopped = false;
  /** Bumped by `stop`: a build that was being read when it ran belongs to nobody. */
  #epoch = 0;
  /** The build whose files are being read off the loop (`readOffLoop`); a refresh meanwhile sets `#again`. */
  #preparing: Promise<Prepared | undefined> | undefined;
  #again = false;
  /** The answers of a build that came while another was being read: applied if that one fails, dropped once it publishes. */
  #late: { gen: number; r: { snap: ModelPluginsSnapshot } | { err: unknown } } | undefined;
  /** The last merge and its file: a snapshot of the same set, served adapters and switches reuses them. */
  #merged: { set: ModelPluginSet; key: string; merged: WinterCatalog; path: string; sha256: string; size: number } | undefined;
  readonly #stats: ModelPluginsBuildStats = { memo: 0, kept: 0, read: 0, keptWrites: 0, catalogWrites: 0 };

  constructor(opts: ModelPluginsOptions) {
    this.#o = opts;
    let resolve!: (s: ModelPluginsSnapshot) => void;
    const promise = new Promise<ModelPluginsSnapshot>((r) => { resolve = r; });
    this.#published = { promise, resolve };
  }

  /** How the builds so far were made (tests). */
  get buildStats(): Readonly<ModelPluginsBuildStats> {
    return { ...this.#stats };
  }

  /** Settles when the last build to keep has been written (tests). */
  keptWritten(): Promise<void> {
    return this.#keeping;
  }

  /** The first catalog published: at the start, before any code adapter has answered (`refresh` waits for them). */
  whenPublished(): Promise<ModelPluginsSnapshot> {
    return this.#published.promise;
  }

  /** The current snapshot; undefined before the first `refresh`. */
  get snapshot(): ModelPluginsSnapshot | undefined {
    return this.#snapshot;
  }

  /** Whether the current snapshot carries any model plugin's provider. With none (none installed or every one off),
   *  nothing is overridden: the sessions resolve on the SDK's own catalog and routing, and they move onto the plugins'
   *  set live, as the registry gains one (and back as it loses the last). */
  get active(): boolean {
    return this.#snapshot?.override === true;
  }

  /** Whether a rebuild is running (a plugin just installed, turned on or off, or a code adapter still being asked who it
   *  is): what the sessions are given may still move. */
  get rebuilding(): boolean {
    return this.#foldTimer !== undefined || this.#gen !== this.#settledGen || this.#preparing !== undefined;
  }

  /** The catalog the sessions resolve against; undefined (the SDK's own) while no model plugin is active. */
  get catalog(): WinterCatalog | undefined {
    return this.active ? this.#snapshot?.set.catalog : undefined;
  }

  /** Loads now, then follows the registry: each change rebuilds (one rebuild at a time, the last change always seen). */
  async start(): Promise<ModelPluginsSnapshot> {
    this.#stopped = false;
    if (this.#off !== undefined) return this.refresh();
    const rebuild = (): void => {
      // A burst of changes (every plugin starting at boot) is one rebuild: a rebuild reads the whole registry and
      // writes the catalog on this thread.
      if (this.#foldTimer !== undefined) return;
      this.#foldTimer = setTimeout(() => {
        this.#foldTimer = undefined;
        if (this.#off === undefined) return; // stopped
        void this.refresh().catch((err: unknown) => { if (!(err instanceof ModelPluginsStopped)) this.#o.log?.(`model plugins: rebuild failed (${err instanceof Error ? err.message : String(err)})`); });
      }, REFRESH_FOLD_MS);
      (this.#foldTimer as { unref?: () => void }).unref?.();
    };
    const offRegistry = this.#o.registry.watch((change) => {
      if (change.type === "entries" && change.point !== "models") return;
      this.#retries = 0;
      rebuild();
    });
    const offHost = this.#o.host.watch((s) => { if ((s.state === "running" || s.state === "stopped") && this.#rested.delete(s.pluginId)) rebuild(); });
    const offSettings = this.#o.settings?.watch(({ pluginId, key }) => { if (pluginId === BEDROCK_PLUGIN || pluginId === CLAUDE_ON_GOOGLE_PLUGIN || TENANTS.some(id => modelPluginId(id) === pluginId) || key === WEBSOCKET_SETTING) rebuild();
      if (key !== WEBSOCKET_SETTING) return;
      const off = this.#o.settings?.valuesOf(pluginId).account?.[WEBSOCKET_SETTING] === false;
      for (const [provider, e] of this.snapshot?.set.byProvider ?? []) if (e.input.pluginId === pluginId) this.#o.connectionSwitched?.(provider, off);
    });
    this.#off = () => { offRegistry(); offHost(); offSettings?.(); };
    return this.refresh();
  }

  stop(): void {
    this.#off?.();
    this.#off = undefined;
    this.#cancelRetry();
    if (this.#foldTimer !== undefined) clearTimeout(this.#foldTimer);
    this.#foldTimer = undefined;
    // A build published as the engine stops is not kept: the next start reads the catalog in full, as after a failed keep.
    this.#stopped = true;
    this.#epoch++;
    if (this.#preparing !== undefined) {
      // A build still reading its files: nothing of it is built, published or kept; its callers are told.
      this.#preparing = undefined;
      this.#again = false;
      this.#late = undefined;
    }
    // Every caller still waiting is told now (a build reading its files, or one whose code adapters are still asked): a stop
    // never waits on an answer, and the build's late answers are dropped (`#settle` keeps the latest generation only).
    this.#gen++;
    this.#settledGen = this.#gen;
    for (const w of this.#waiters.splice(0)) w.reject(new ModelPluginsStopped());
    if (this.#keepTimer !== undefined) {
      clearTimeout(this.#keepTimer.handle);
      this.#keepTimer.done();
      this.#keepTimer = undefined;
    }
  }

  #cancelRetry(): void {
    if (this.#retryTimer === undefined) return;
    if (this.#o.clock !== undefined) this.#o.clock.clearTimeout(this.#retryTimer as TimerHandle);
    else clearTimeout(this.#retryTimer as ReturnType<typeof setTimeout>);
    this.#retryTimer = undefined;
  }

  /** After a build that left an adapter out because it didn't answer (not because it says it is another one), asks again
   *  later: a slow start costs the person a provider only until it has come up, not until the engine restarts. */
  #armRetry(snap: ModelPluginsSnapshot): void {
    this.#cancelRetry();
    if (this.#off === undefined) return; // stopped
    if (!snap.refused.some((r) => r.code === "adapter-unavailable" && r.retryable === true)) {
      this.#retries = 0;
      return;
    }
    const waits = this.#o.retryAfterMs ?? DESCRIBE_RETRY_MS;
    const wait = waits[this.#retries];
    if (wait === undefined) return;
    this.#retries++;
    const fire = () => {
      this.#retryTimer = undefined;
      this.#o.log?.(`model plugins: asking the adapters left out again (attempt ${this.#retries} of ${waits.length})`);
      void this.refresh().catch((err: unknown) => { if (!(err instanceof ModelPluginsStopped)) this.#o.log?.(`model plugins: retry failed (${err instanceof Error ? err.message : String(err)})`); });
    };
    if (this.#o.clock !== undefined) this.#retryTimer = this.#o.clock.setTimeout(fire, wait);
    else {
      const t = setTimeout(fire, wait);
      (t as { unref?: () => void }).unref?.();
      this.#retryTimer = t;
    }
  }

  /** Rebuilds from the registry. Calls made while one runs are folded into one more run after it. */
  refresh(): Promise<ModelPluginsSnapshot> {
    // The catalog is published at once with what is known (a remembered or current answer); the code adapters are asked
    // in the background, and the build's answers publish it again. A later build supersedes an earlier one: the earlier
    // one's answers are dropped, and every caller gets the latest build's settled snapshot.
    if (this.#gone()) return Promise.reject(new ModelPluginsStopped());
    if (this.#preparing !== undefined) {
      // A build is reading its files off the loop: what moved since is one more run after it, and this caller waits for it.
      this.#again = true;
      return this.#wait();
    }
    if (this.#stopped && this.#o.readOffLoop === true) return Promise.reject(new ModelPluginsStopped());
    if (this.#o.readOffLoop === true) {
      // Built in pieces with the loop given a turn between each: no piece of a start's build holds the loop for long.
      const settled = this.#wait();
      this.#readThenBegin();
      return settled;
    }
    let step: Prepared | PendingRead | PendingInputs;
    try {
      step = blocking("model plugins: build the catalog", () => this.#prepare());
    } catch (err) {
      return Promise.reject(err);
    }
    const settled = this.#wait();
    this.#proceed(step);
    return settled;
  }

  /** `#prepare` in pieces, the loop given a turn before each: the SDK catalog's identity (once per process), what the key
   *  and the read are made of, the key, the set (the last build's, the kept one, or a read to make off the loop), and what
   *  is known of its code adapters. Undefined once the build is given up (a stop, an engine going). */
  async #prepareInTurns(live: () => boolean): Promise<Prepared | PendingRead | PendingInputs | undefined> {
    await loopTurn();
    if (!live()) return undefined;
    if (this.#o.sdkCatalogIdentity === undefined) {
      // Made once per process (free after), and named on its own piece every build.
      blocking("model plugins: sdk catalog identity", () => sdkCatalogIdentity());
      await loopTurn();
      if (!live()) return undefined;
    }
    const options = {
      ...(this.#o.engineVersion !== undefined ? { engineVersion: this.#o.engineVersion } : {}),
      ...(this.#o.sdkCatalogIdentity !== undefined ? { sdkIdentity: this.#o.sdkCatalogIdentity } : {}),
    };
    // What the key and the read are made of is taken together, in one step: the same moment of the registry.
    const { plan, readPlan } = blocking("model plugins: build the catalog", () => ({
      plan: this.#keyOf(() => planBuildInputs(this.#o.registry)),
      readPlan: planModelPluginReads(this.#o.registry),
    }));
    if (plan.items.some((item) => item.path !== undefined)) return new PendingInputs(plan, readPlan, options, this.#readLater());
    await loopTurn();
    if (!live()) return undefined;
    const inputs = blocking("model plugins: build the catalog", () => this.#keyOf(() => finishBuildInputs(plan, [], options)));
    return this.#fromInputs(inputs, readPlan, live);
  }

  /** The set of `inputs` (the last build's, the kept one, or a read to make off the loop), then what is known of its code
   *  adapters, the loop given a turn before each. */
  async #fromInputs(inputs: BuildInputs, readPlan: PlannedModelEntry[], live: () => boolean): Promise<Prepared | PendingRead | undefined> {
    await loopTurn();
    if (!live()) return undefined;
    const set = blocking("model plugins: build the catalog", () => this.#buildSetFrom(inputs, readPlan));
    if (set instanceof PendingRead) return set;
    await loopTurn();
    if (!live()) return undefined;
    const prepared = blocking("model plugins: build the catalog", () => this.#preparedOf(set));
    await loopTurn();
    return live() ? prepared : undefined;
  }

  /** This service was stopped, or the engine it serves is going: nothing more of a build is made or written. */
  #gone(): boolean {
    return this.#stopped || this.#o.stopping?.() === true;
  }

  #wait(): Promise<ModelPluginsSnapshot> {
    return new Promise<ModelPluginsSnapshot>((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  #proceed(step: Prepared | PendingRead | PendingInputs): void {
    if (step instanceof PendingRead || step instanceof PendingInputs) this.#readThenBegin(step);
    else this.#begin(step);
  }

  /** The run that was asked for while a build was being read. */
  #runAgain(): void {
    if (this.#gone()) {
      this.#failWaiters(new ModelPluginsStopped());
      return;
    }
    if (this.#o.readOffLoop === true) {
      this.#readThenBegin();
      return;
    }
    let step: Prepared | PendingRead | PendingInputs;
    try {
      step = blocking("model plugins: build the catalog", () => this.#prepare());
    } catch (err) {
      this.#failWaiters(err);
      return;
    }
    this.#proceed(step);
  }

  /** Reads the files of a build off the loop, then builds the set from them on the loop (the part that is still one
   *  step) and goes on as a build whose set was at hand. */
  #readThenBegin(start?: PendingRead | PendingInputs): void {
    const epoch = this.#epoch;
    const live = (): boolean => epoch === this.#epoch && !this.#gone();
    const mine: Promise<Prepared | undefined> = (async () => {
      let first: Prepared | PendingRead | PendingInputs | undefined = start;
      if (first === undefined) {
        first = await this.#prepareInTurns(live);
        if (first === undefined) return undefined;
        if (!(first instanceof PendingRead || first instanceof PendingInputs)) return first;
      }
      let pending: PendingRead;
      if (first instanceof PendingInputs) {
        // The files the key needs, read off the loop; the key, and what is kept or in memory, are then made from them.
        const texts = await during("model plugins: catalog inputs", () => readPlannedInputsAsync(first.plan, first.readFile));
        await loopTurn();
        if (!live()) return undefined;
        const plan = first;
        const inputs = blocking("model plugins: build the catalog", () => this.#keyOf(() => finishBuildInputs(plan.plan, texts, plan.options)));
        const next = await this.#fromInputs(inputs, plan.readPlan, live);
        if (next === undefined) return undefined;
        if (!(next instanceof PendingRead)) return next;
        pending = next;
      } else {
        pending = first;
      }
      await loopTurn();
      if (!live()) return undefined;
      const read = await during("model plugins: catalog read", () => readModelPluginsAsync(pending.plan, pending.readFile));
      if (epoch !== this.#epoch || this.#gone()) return undefined;
      // The set is built in slices of about 50 ms with the loop given a turn between (the same set, byte for byte, as the
      // one-step build): the whole is a step with awaits in it, each slice one without.
      let set: ModelPluginSet;
      try {
        set = await during("model plugins: set build", () => buildModelPluginSetSliced(read, {
          ...(this.#o.setSliceMs !== undefined ? { sliceMs: this.#o.setSliceMs } : {}),
          // A stop, or an engine that is going, gives the build up between two slices: nothing more is computed.
          aborted: () => epoch !== this.#epoch || this.#gone(),
          step: (name, fn) => blocking(`model plugins: set build ${name}`, fn),
        }));
      } catch (err) {
        if (err instanceof SliceAborted) return undefined;
        throw err;
      }
      // The build ends with its longest step (the check of the whole catalog): the loop has its turn before the set is taken in.
      await loopTurn();
      if (!live()) return undefined;
      const adopted = blocking("model plugins: build the catalog", () => this.#adopt(set, pending.inputs, pending.why));
      await loopTurn();
      if (!live()) return undefined;
      const prepared = blocking("model plugins: build the catalog", () => this.#preparedOf(adopted));
      await loopTurn();
      return live() ? prepared : undefined;
    })();
    this.#preparing = mine;
    void mine.then(
      (prepared) => {
        if (this.#preparing !== mine) return; // stopped (and maybe started again) meanwhile
        this.#preparing = undefined;
        if (prepared === undefined) {
          // The engine is going: nothing of this build is made, and its callers are told.
          this.#again = false;
          this.#failWaiters(new ModelPluginsStopped());
          return;
        }
        if (this.#again) {
          // The registry moved while this build was read: it is not published (its set stays in memory for the rerun to
          // reuse if nothing else moved), and the callers wait for the rerun's catalog.
          this.#again = false;
          this.#runAgain();
          return;
        }
        try {
          this.#begin(prepared);
        } catch (err) {
          // Off the call that asked for it now, a throw (a listener of `changed`) settles the callers instead.
          this.#settle(this.#gen, { err });
        }
      },
      (err: unknown) => {
        if (this.#preparing !== mine) return;
        this.#preparing = undefined;
        this.#again = false;
        this.#failWaiters(err);
      },
    );
  }

  /** A build that couldn't be made: its callers are rejected; the answers of the build before it, which came while this
   *  one was being read, are applied, so the service never stays "rebuilding" for good. */
  #failWaiters(err: unknown): void {
    const waiters = this.#waiters.splice(0);
    const late = this.#late;
    this.#late = undefined;
    if (late !== undefined) this.#settle(late.gen, late.r);
    for (const w of waiters) w.reject(err);
  }

  /** A prepared build is the latest: its interim publish, its keep, its code adapters asked. */
  #begin(prepared: Prepared): void {
    const gen = ++this.#gen;
    this.#late = undefined;
    let interim: ModelPluginsSnapshot;
    try {
      interim = blocking("model plugins: snapshot", () => this.#snapshotOf(prepared.set, new Map(prepared.known), [...this.#baseRefusals(prepared.set)], prepared.asked.filter(([, a]) => !prepared.known.has(a.adapterId)).map(([, a]) => a.pluginId)));
    } catch (err) {
      this.#settle(gen, { err });
      return;
    }
    this.#publish(interim);
    this.#keepLater();
    void this.#answers(prepared, gen).then(
      (snap) => { if (snap !== undefined) this.#settle(gen, { snap }); },
      (err: unknown) => this.#settle(gen, { err }),
    );
  }

  /** A build's answers are in: the latest build's publish, are remembered, and wake the callers; an earlier build's are
   *  dropped. */
  #settle(gen: number, r: { snap: ModelPluginsSnapshot } | { err: unknown }): void {
    if (gen !== this.#gen) return;
    if (this.#preparing !== undefined) {
      // Another build is being read: it will supersede this one (or fail, and this is applied then).
      this.#late = { gen, r };
      return;
    }
    this.#settledGen = gen;
    const waiters = this.#waiters.splice(0);
    if ("err" in r) {
      for (const w of waiters) w.reject(r.err);
      return;
    }
    this.#publish(r.snap, true);
    this.#armRetry(r.snap);
    for (const w of waiters) w.resolve(r.snap);
  }

  /** Makes `snap` the sessions' (its `changed` when it moved what they are given, and always for a build's answers). */
  #publish(snap: ModelPluginsSnapshot, answered = false): void {
    const before = this.#snapshot === undefined ? undefined : this.sessionKey();
    this.#snapshot = snap;
    if (answered || before !== this.sessionKey()) this.#o.changed?.();
    this.#published.resolve(snap);
  }

  /** The registry's refusals of this set (a refused entry, a reserved provider id), as the snapshot shows them. */
  #baseRefusals(set: ModelPluginSet): ModelPluginRefusalView[] {
    return set.refused.map((r) => ({ pluginId: r.pluginId, provider: r.provider, code: r.code, message: r.message }));
  }

  /** Reads the set, and what is known of its code adapters before any answers: a remembered describe of the same
   *  installed tree, or, for a plugin that can't be remembered (no tree hash, a development folder), the answer the
   *  sessions are on now. */
  #prepare(): Prepared | PendingRead | PendingInputs {
    const options = {
      ...(this.#o.engineVersion !== undefined ? { engineVersion: this.#o.engineVersion } : {}),
      ...(this.#o.sdkCatalogIdentity !== undefined ? { sdkIdentity: this.#o.sdkCatalogIdentity } : {}),
    };
    let set: ModelPluginSet | PendingRead;
    if (this.#o.readOffLoop === true) {
      // What the key and the read are made of is taken now, together; the files they need are read after, off the loop.
      const plan = this.#keyOf(() => planBuildInputs(this.#o.registry));
      const readPlan = planModelPluginReads(this.#o.registry);
      if (plan.items.some((item) => item.path !== undefined)) return new PendingInputs(plan, readPlan, options, this.#readLater());
      set = this.#buildSetFrom(this.#keyOf(() => finishBuildInputs(plan, [], options)), readPlan);
    } else {
      set = this.#buildSetFrom(this.#keyOf(() => buildInputsOf(this.#o.registry, this.#o.readFile ?? ((p: string) => readFileSync(p, "utf8")), options)));
    }
    return set instanceof PendingRead ? set : this.#preparedOf(set);
  }

  /** A step of the key of a build, named for the loop watch; the SDK catalog's identity, which the key holds and which is
   *  made once per process, is named apart before it. */
  #keyOf<T>(fn: () => T): T {
    if (this.#o.sdkCatalogIdentity === undefined && !sdkCatalogIdentityMade()) blocking("model plugins: sdk catalog identity", () => sdkCatalogIdentity());
    return blocking("model plugins: inputs key", fn);
  }

  /** A file read asynchronously: the bytes read for the key when there are such, else from disk (or the test's seam). */
  #readLater(inputs?: BuildInputs): (path: string) => Promise<string> {
    return (path) => {
      const have = inputs?.reads.get(path);
      if (have !== undefined) return Promise.resolve(have);
      return this.#o.readFile !== undefined ? Promise.resolve().then(() => this.#o.readFile!(path)) : readFileAsync(path, "utf8");
    };
  }

  #preparedOf(set: ModelPluginSet): Prepared {
    const asked = [...set.adapters].filter(([, a]) => a.handler !== undefined && this.#o.serveCodeAdapters !== false)
      .map(([provider, a]) => [provider, { adapterId: a.adapterId, pluginId: a.pluginId, handler: a.handler! }] as [string, { adapterId: string; pluginId: string; handler: string }]);
    const remembered = this.#rememberedNow(), sure = new Set<string>();
    const known = new Map<string, ServedModelAdapter>();
    for (const [provider, a] of asked) {
      const key = describedKey(this.#o.registry.get(a.pluginId), a);
      let description: ModelAdapterDescription | undefined;
      if (key !== undefined) {
        const r = remembered.get(a.pluginId);
        if (r !== undefined && r.key === key && !this.#unanswered.has(key) && validDescription(r.description, a.adapterId)) { description = r.description; sure.add(a.adapterId); }
      }
      // Nothing valid is remembered for this tree (no tree hash, or the files changed since the last answered describe):
      // the answer the sessions are on now keeps the provider listed until the new describe lands, so an update never
      // takes its models out for the length of a cold start. Not for a tree whose describe has failed: that one is out.
      if (description === undefined && (key === undefined || !this.#unanswered.has(key))) {
        const now = this.#snapshot?.served.get(a.adapterId);
        if (now !== undefined && now.pluginId === a.pluginId && now.handler === a.handler) description = now.description;
      }
      if (description !== undefined) known.set(a.adapterId, { adapterId: a.adapterId, pluginId: a.pluginId, provider, handler: a.handler, description });
    }
    return { set, asked, known, remembered: sure };
  }

  /** The set of the enabled entries: the last build's when nothing it read moved, else the kept build's when it was made
   *  of the same inputs, else read in full (and kept, after its publish). */
  #buildSetFrom(inputs: BuildInputs, readPlan?: PlannedModelEntry[]): ModelPluginSet | PendingRead {
    const readFile = this.#o.readFile ?? ((p: string) => readFileSync(p, "utf8"));
    if (this.#memo?.key === inputs.key) {
      this.#stats.memo++;
      return this.#memo.set;
    }
    const macKey = this.#o.keptCatalogKey;
    const dir = join(this.#o.home, "run", "models");
    let why: string;
    if (!inputs.keepable) why = inputs.why ?? "not keepable";
    else if (macKey === undefined) why = "nothing is kept without the registry's key";
    else if (this.#keptOnDisk !== undefined && this.#keptOnDisk !== inputs.key) why = "the inputs changed since the kept build";
    else {
      const kept = blocking("model plugins: catalog kept", () => {
        const r = readKeptCatalog(dir, macKey, inputs.key);
        if (!r.ok) return r;
        try {
          return { set: setFromKept(r.body, this.#o.registry, readFile) };
        } catch {
          return { ok: false as const, why: "the kept build failed its check" };
        }
      });
      if ("set" in kept) {
        this.#keptOnDisk = inputs.key;
        this.#memo = { key: inputs.key, set: kept.set };
        this.#stats.kept++;
        this.#o.log?.(`[model-plugins] catalog from the kept build (${inputs.count} plugins, key ${inputs.key.slice(0, 12)})`);
        return kept.set;
      }
      if (kept.onDisk !== undefined) this.#keptOnDisk = kept.onDisk;
      why = kept.why;
    }
    // The fresh entries' files were read for the key: the build takes the same bytes.
    const read = (path: string): string => inputs.reads.get(path) ?? readFile(path);
    if (this.#o.readOffLoop === true) {
      // The entries are taken now, the files are read after (`readOffLoop`): the same set of this moment's registry.
      return new PendingRead(inputs, why, readPlan ?? planModelPluginReads(this.#o.registry), this.#readLater(inputs));
    }
    const set = blocking("model plugins: catalog read", () => {
      const entries = readModelPlugins(this.#o.registry, read);
      return blocking("model plugins: set build", () => buildModelPluginSet(entries));
    });
    return this.#adopt(set, inputs, why);
  }

  /** A build read in full: counted, said, and remembered (and kept, after its publish). */
  #adopt(set: ModelPluginSet, inputs: BuildInputs, why: string): ModelPluginSet {
    this.#stats.read++;
    this.#o.log?.(`[model-plugins] catalog read in full (${inputs.count} plugins): ${why}`);
    this.#memo = { key: inputs.key, set };
    if (inputs.keepable && this.#o.keptCatalogKey !== undefined) this.#keep = { key: inputs.key, set };
    return set;
  }

  /** Writes the build to keep, off the start's path: after its publish, on a later turn of the loop. */
  #keepLater(): void {
    const keep = this.#keep;
    const macKey = this.#o.keptCatalogKey;
    this.#keep = undefined;
    if (keep === undefined || macKey === undefined || this.#stopped) return;
    this.#keeping = new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        this.#keepTimer = undefined;
        if (this.#stopped || this.#gone()) return resolve();
        // A later build that moved on since: only the latest is worth keeping.
        if (this.#memo?.set === keep.set) {
          // Queued off the main thread (`file-writes.ts`): read from its text until it lands, and a failed write is kept and
          // tried again. `kept()` resolves once it is on disk or its try failed.
          let written: Promise<void>;
          try {
            written = blocking("model plugins: keep the catalog", () => writeKeptCatalog(join(this.#o.home, "run", "models"), macKey, keep.key, keep.set));
          } catch (err) {
            this.#o.log?.(`[model-plugins] the catalog build couldn't be kept (${errorCode(err)}); the next start reads it in full`);
            return resolve();
          }
          this.#keptOnDisk = keep.key;
          written.then(
            () => { this.#stats.keptWrites++; resolve(); },
            (err: unknown) => { this.#o.log?.(`[model-plugins] the catalog build couldn't be kept yet (${errorCode(err)}); it is tried again`); resolve(); },
          );
          return;
        }
        resolve();
      }, 0);
      (t as { unref?: () => void }).unref?.();
      this.#keepTimer = { handle: t, done: resolve };
    });
  }

  /** Asks every code adapter who it is, and builds the snapshot of the answers. */
  async #answers(prepared: Prepared, gen: number): Promise<ModelPluginsSnapshot | undefined> {
    const { set, asked } = prepared;
    // The remembered key is the tree this build asked about, taken before the await: a plugin updated meanwhile is
    // another build's to remember.
    const keys = new Map(asked.map(([, a]) => [a.pluginId, describedKey(this.#o.registry.get(a.pluginId), a)] as const));
    const refused = this.#baseRefusals(set);
    const served = new Map<string, ServedModelAdapter>();
    // Each is its own plugin's worker, woken in the line plugins start in (`plugin-host/start-line.ts`): all at once they filled a small
    // computer. Nobody waits for them: a turn on a provider starts its plugin itself, and until it has answered the provider works as before. A third party's code adapter is served as a bundled
    // one's: its keyed fetch reaches only its own declared hosts with only its own stored keys (plugin-api.ts), and its
    // processes are fenced to those hosts (B's 2f, 2g).
    const limit = this.#o.describeLimitMs ?? DESCRIBE_LIMIT_MS;
    const now = (): number => (this.#o.clock !== undefined ? this.#o.clock.monotonic() : performance.now());
    const answers = await Promise.all(asked.map(async ([provider, a]) => {
      let began = now();
      // (Taken as it stands, with nothing woken: its plugin rests.)
      const before = prepared.remembered.has(a.adapterId) && this.#o.host.status(a.pluginId).state === "idle" ? prepared.known.get(a.adapterId) : undefined;
      if (before !== undefined) { this.#rested.add(a.pluginId); return { provider, a, description: before.description } as const; }
      this.#rested.delete(a.pluginId);
      try {
        const ask = () => {
          // Its turn has come, and a later build has taken this one's place: its plugin isn't woken for an answer nobody reads.
          if (gen !== this.#gen || this.#gone()) return Promise.reject(new Error("a later build asks it"));
          began = now();
          return describeModelAdapter(this.#o.host, { pluginId: a.pluginId, handler: a.handler }, { timeoutMs: limit });
        };
        const up = this.#o.starts === undefined || this.#o.host.status?.(a.pluginId)?.state === "running";
        const description = await (up ? ask() : this.#o.starts!.run(`model:${a.pluginId}`, START_RANK.adapter, ask, a.pluginId));
        if (description.id !== a.adapterId) throw new IdentityMismatch(`its adapter says it is ${description.id}, and its catalog file names ${a.adapterId}`);
        const took = Math.round(now() - began);
        if (took >= 2000) this.#o.log?.(`model plugins: ${a.pluginId} described its adapter in ${took} ms`);
        return { provider, a, description } as const;
      } catch (err) {
        return { provider, a, err, took: Math.round(now() - began) } as const;
      }
    }));
    // A later build supersedes this one: its answers are dropped, with no memory and no catalog file written.
    if (gen !== this.#gen) return undefined;
    if (this.#gone()) throw new ModelPluginsStopped();
    const remembered = new Map(this.#rememberedNow());
    const askedIds = new Set(asked.map(([, a]) => a.pluginId));
    for (const id of [...remembered.keys()]) if (!askedIds.has(id)) remembered.delete(id);
    for (const r of answers) {
      const key = keys.get(r.a.pluginId);
      if (!("err" in r)) {
        served.set(r.a.adapterId, { adapterId: r.a.adapterId, pluginId: r.a.pluginId, provider: r.provider, handler: r.a.handler, description: r.description });
        if (key !== undefined) {
          remembered.set(r.a.pluginId, { key, description: r.description });
          this.#unanswered.delete(key);
        } else remembered.delete(r.a.pluginId);
      } else {
        // An adapter that answered as another one, or on another interface version, stays out until its plugin changes,
        // and what was remembered of it is forgotten; one that didn't answer in time or whose worker failed to start is
        // asked again (`#armRetry`), and a remembered answer of the same tree is kept for the next start.
        const permanent = r.err instanceof IdentityMismatch || (isContractError(r.err) && r.err.code === "failed" && /adapter (interface|did not describe)/.test(r.err.message));
        if (permanent || remembered.get(r.a.pluginId)?.key !== key) remembered.delete(r.a.pluginId);
        else if (key !== undefined) this.#unanswered.add(key);
        refused.push({ pluginId: r.a.pluginId, provider: r.provider, code: "adapter-unavailable", message: `${r.err instanceof Error ? r.err.message : String(r.err)} (after ${r.took} ms)`, retryable: !permanent });
      }
    }
    this.#remember(remembered);
    for (const r of refused) this.#o.log?.(`model plugins: ${r.pluginId} (${r.provider}) left out: ${r.code}: ${r.message}`);
    // The snapshot of the answers is its own piece: the loop has a turn after the interim one's.
    if (this.#o.readOffLoop === true) {
      await loopTurn();
      if (gen !== this.#gen) return undefined;
      if (this.#gone()) throw new ModelPluginsStopped();
    }
    return blocking("model plugins: snapshot", () => this.#snapshotOf(set, served, refused, []));
  }

  #snapshotOf(set: ModelPluginSet, served: Map<string, ServedModelAdapter>, refused: ModelPluginRefusalView[], describing: string[]): ModelPluginsSnapshot {
    const turnedOff = (provider: string): boolean => {
      const r = this.#o.registry.get(modelPluginId(provider));
      return r !== undefined && r.source === "bundled" && !r.enabled;
    };
    // What the merge reads besides the set: which of its code adapters aren't served, and which bundled providers the
    // user turned off. The same set with the same of both is the same file.
    const off = loadCatalog().providers.filter((p) => turnedOff(p.id)).map((p) => p.id);
    const unserved = [...set.adapters].filter(([, a]) => a.handler !== undefined && !served.has(a.adapterId)).map(([provider]) => provider);
    const fieldsOf = (provider: string, pluginId: string) => {
      const owner = set.byProvider.get(provider)?.input;
      return owner?.trusted && owner.pluginId === pluginId ? this.#o.settings?.valuesOf(pluginId).account ?? {} : undefined;
    };
    const fields = fieldsOf("bedrock", BEDROCK_PLUGIN), googleFields = fieldsOf(CLAUDE_ON_GOOGLE, CLAUDE_ON_GOOGLE_PLUGIN);
    const bedrock = bedrockChoice(fields?.[regionKey], fields?.[placeKey]);
    const google = googleFields && googleChoice(googleFields[googlePlaceKey], googleFields[projectKey]);
    const tenants: Record<string, TenantProfile> = {};
    for (const id of TENANTS) {
      const profile = tenantProfile(id, fieldsOf(id, modelPluginId(id)));
      if (profile) tenants[id] = profile;
    }
    const connection = { tenants, ...(bedrock ? { bedrock } : {}), ...(google ? { google } : {}) };
    // The providers whose WebSocket the person turned off: their plugin's own switch.
    const plain = [...set.byProvider].filter(([, e]) => this.#o.settings?.valuesOf(e.input.pluginId).account?.[WEBSOCKET_SETTING] === false).map(([provider]) => provider).sort();
    const key = JSON.stringify([unserved, off, bedrock, google?.place, plain]);
    // Nothing is overridden while no model plugin is on and none was turned off (a test daemon's own store).
    const override = set.byProvider.size > 0 || off.length > 0;
    const m = this.#merged;
    if (m !== undefined && m.set === set && m.key === key && sizeOf(m.path) === m.size) {
      return { ...connection, set: { ...set, catalog: m.merged }, catalogPath: m.path, catalogSha256: m.sha256, served, refused, override, describing };
    }
    const merged = withoutWebSocket(withGoogleChoice(withBedrockChoice(mergeWithCompiled(set, served, turnedOff), bedrock), google), plain);
    const { path, sha256, size } = blocking("model plugins: write the catalog", () => this.#writeCatalog(merged));
    this.#merged = { set, key, merged, path, sha256, size };
    return { ...connection, set: { ...set, catalog: merged }, catalogPath: path, catalogSha256: sha256, served, refused, override, describing };
  }

  /** The remembered describes, read from the engine's run folder once (the engine's own state, denied to bots' reads and
   *  writes). An unreadable or oversized file is no memory. */
  #rememberedNow(): Map<string, RememberedDescription> {
    if (this.#remembered !== undefined) return this.#remembered;
    const out = new Map<string, RememberedDescription>();
    blocking("model plugins: described read", () => {
      try {
        const path = join(this.#o.home, "run", "models", DESCRIBED_FILE);
        // Answers remembered in this run and not yet on disk are read from their queued text.
        const queued = queuedText(path);
        const text = queued !== undefined
          ? (queued.text === undefined ? undefined : typeof queued.text === "string" ? queued.text : Buffer.from(queued.text).toString("utf8"))
          : statSync(path).size <= DESCRIBED_FILE_MAX ? readFileSync(path, "utf8") : undefined;
        if (text !== undefined && Buffer.byteLength(text) <= DESCRIBED_FILE_MAX) {
          const parsed = JSON.parse(text) as { v?: unknown; adapters?: unknown };
          if (parsed.v === 1 && parsed.adapters !== null && typeof parsed.adapters === "object") {
            for (const [id, r] of Object.entries(parsed.adapters as Record<string, unknown>)) {
              const x = r as { key?: unknown; description?: unknown } | null;
              if (x !== null && typeof x === "object" && typeof x.key === "string" && x.description !== null && typeof x.description === "object") out.set(id, { key: x.key, description: x.description as ModelAdapterDescription });
            }
          }
        }
      } catch {
        // none yet, or unreadable: every code adapter is asked before it is served
      }
    });
    this.#remembered = out;
    return out;
  }

  #remember(next: Map<string, RememberedDescription>): void {
    const before = JSON.stringify([...(this.#remembered ?? new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)));
    const after = JSON.stringify([...next.entries()].sort(([a], [b]) => a.localeCompare(b)));
    this.#remembered = next;
    if (before === after || this.#gone()) return;
    // Queued off the main thread (`file-writes.ts`): a failed write is kept and tried again, and its log line names the file.
    const path = join(this.#o.home, "run", "models", DESCRIBED_FILE);
    void queueFileWrite(path, JSON.stringify({ v: 1, adapters: Object.fromEntries(next) }), {
      tmp: (p) => `${p}.${process.pid}.tmp`, mode: 0o600, dirMode: 0o700, what: "model plugins: the remembered answers",
    });
  }

  #writeCatalog(catalog: WinterCatalog): { path: string; sha256: string; size: number } {
    // Never after a stop: the engine's home is not written once it has gone (nor its folder made again).
    if (this.#gone()) throw new ModelPluginsStopped();
    const dir = join(this.#o.home, "run", "models");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const bytes = JSON.stringify(catalog);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const size = Buffer.byteLength(bytes);
    const path = join(dir, `catalog-${sha256}.json`);
    // The file is named by its content: one already there at the same size (an earlier build's, this run's or the
    // last start's) is these bytes.
    if (sizeOf(path) !== size) {
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, bytes, { mode: 0o600 });
      renameSync(tmp, path);
      this.#stats.catalogWrites++;
    }
    // Keep the newest few: the file names carry no time, so order by when this process wrote them.
    this.#written = [path, ...this.#written.filter((p) => p !== path)];
    // Never the file the sessions are on now.
    const live = this.#snapshot?.catalogPath;
    for (const old of this.#written.splice(KEPT_CATALOG_FILES)) {
      if (old === live) this.#written.push(old);
      else rmSync(old, { force: true });
    }
    // A temporary file an earlier run left. Never this process's own: a queued write (the kept build, the remembered
    // answers) may be writing one now.
    for (const name of readdirSync(dir)) if (name.endsWith(".tmp") && !name.endsWith(`.${process.pid}.tmp`)) rmSync(join(dir, name), { force: true });
    return { path, sha256, size };
  }

  #written: string[] = [];
  readonly #ways = new TurnWays((line) => this.#o.log?.(line));

  /** What a session on `provider` is given now (`providerKeyIn`): its catalog rows and how its adapter is served. */
  providerKey(provider: string): string {
    const snap = this.#snapshot;
    if (snap === undefined || !this.active) return compiledProviderKey(provider);
    return providerKeyIn(snap.set.catalog, provider, snap.served) + (snap.tenants?.[provider] ? JSON.stringify(snap.tenants[provider]) : "") + (provider === "bedrock" && snap.bedrock ? JSON.stringify(snap.bedrock) : provider === CLAUDE_ON_GOOGLE && snap.google ? JSON.stringify(snap.google) : "");
  }

  /** What a session's `modelProviders` option is made of now: the catalog file and the code adapters served, or
   *  "compiled" while no model plugin is active (the SDK's own catalog). A runtime opened on another reopens (the bot
   *  driver's `modelCatalogKey`). */
  sessionKey(): string {
    const snap = this.#snapshot;
    if (snap === undefined || !this.active) return "compiled";
    return `${snap.catalogSha256}:${[...snap.served.keys()].sort().join(",")}` + (snap.tenants && Object.keys(snap.tenants).length ? JSON.stringify(snap.tenants) : "") + (snap.bedrock ? JSON.stringify(snap.bedrock) : "") + (snap.google ? JSON.stringify(snap.google) : "");
  }

  /**
   * One session's `Options.modelProviders`: the current catalog file and the code adapters it may call, answered
   * here through the plugin host as `caller` (the session, R7). Undefined before the first load. `providers`, when
   * given, narrows the code adapters to the providers it allows (a bot's allowlist): any other code plugin's adapter
   * is neither offered nor answered, so its provider isn't reachable through the plugin's own key.
   */
  sessionOption(opts: { caller: Caller; session?: string; providers?: (provider: string) => boolean }): ModelProvidersOption | undefined {
    const snap = this.#snapshot;
    if (snap === undefined || !this.active) return undefined;
    const allows = opts.providers;
    const served = allows === undefined ? snap.served : new Map([...snap.served].filter(([, s]) => allows(s.provider)));
    const hostAdapters: HostServedAdapter[] = [...served.values()].map((s) => ({ id: s.adapterId, version: s.description.version, family: s.description.family, protocol: s.description.protocol, ...(s.description.countTokens ? { countTokens: true } : {}) }));
    const connectionFor = this.#o.connectionFor;
    const server = createHostModelAdapterServer((id) => {
      const s = served.get(id);
      if (s === undefined) return undefined;
      const named = this.#o.registry.get(s.pluginId)?.manifest?.name;
      const name = (typeof named === "string" ? named : named?.en) ?? s.pluginId;
      const adapter = pluginHostModelAdapter(this.#o.host, { pluginId: s.pluginId, handler: s.handler }, { caller: opts.caller, ...(opts.session !== undefined ? { session: opts.session } : {}), countTokens: s.description.countTokens, name, went: (conversation, way) => this.#ways.note(s.provider, conversation, way) });
      const bedrock = s.pluginId === BEDROCK_PLUGIN ? snap.bedrock : undefined;
      const google = s.pluginId === CLAUDE_ON_GOOGLE_PLUGIN ? snap.google : undefined;
      if (connectionFor === undefined && !bedrock && !google) return adapter;
      const fill = async <C extends { connection: HostModelAdapterContextConnection }>(ctx: C): Promise<C> => {
        const own = google ? { ...ctx.connection, location: google.place, ...(google.project !== undefined ? { project: google.project } : {}) } : ctx.connection;
        const connection = connectionFor ? await connectionFor(s.pluginId, own) : own;
        return { ...ctx, connection: bedrock ? { ...connection, region: bedrock.region } : connection };
      };
      const filled: HostModelAdapter = {
        streamTurn: (req, ctx) => (async function* () {
          const route = bedrock ? bedrockRoute(req.model, bedrock) : undefined;
          if (route && "refused" in route) throw new ProviderRequestError({ code: "capability", message: route.refused, retryable: false });
          yield* adapter.streamTurn(route ? { ...req, model: route.model } : req, await fill(ctx));
        })(),
        listModels: async (ctx) => adapter.listModels(await fill(ctx)),
        validateCredential: async (ctx) => adapter.validateCredential(await fill(ctx)),
      };
      if (adapter.countTokens !== undefined) {
        const count = adapter.countTokens.bind(adapter);
        filled.countTokens = async (req, ctx) => count(req, await fill(ctx));
      }
      return filled;
    });
    return {
      catalog: { path: snap.catalogPath, sha256: snap.catalogSha256 },
      ...(hostAdapters.length > 0 ? { hostAdapters, serve: (subtype: string, payload: unknown) => server.handle(subtype, payload) } : {}),
    };
  }

  /**
   * The core's own calls on a provider (its internal jobs: titles, the bash reviewer, the dreamer, the cleaner): the
   * provider's code adapter as a `ProviderAdapter`, run on its plugin through the plugin host as `caller`, the same
   * path a session's stub takes. Undefined when the provider has no served code adapter (a declarative provider runs
   * on its protocol's generic adapter in the core, which the caller builds as before).
   */
  providerAdapterFor(providerId: string, opts: { caller: Caller }): ProviderAdapter | undefined {
    const served = this.#snapshot === undefined ? undefined : [...this.#snapshot.served.values()].find((s) => s.provider === providerId);
    if (served === undefined) return undefined;
    const option = this.sessionOption({ caller: opts.caller });
    const identity = option?.hostAdapters?.find((a) => a.id === served.adapterId);
    const serve = option?.serve;
    if (identity === undefined || serve === undefined) return undefined;
    // The agent SDK spells `family` as a string on the wire; the identity came from this adapter's own `describe`.
    return hostServedProviderAdapter(identity as Parameters<typeof hostServedProviderAdapter>[0], {
      async request<T>(subtype: string, payload: unknown): Promise<T> {
        const answer = await serve(subtype, payload, { signal: new AbortController().signal });
        if (!answer.ok) throw new ProviderRequestError({ code: "network", message: answer.error.message, retryable: false });
        return answer.value as T;
      },
    });
  }
}
