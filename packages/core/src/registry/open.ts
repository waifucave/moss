// The registry as the daemon opens it: its records in `<mossHome>/plugins-state/`, the plugins folder
// `<mossHome>/plugins/` watched with its settle, the app's bundled plugins, and OK cards through the approval
// broker when there is one.
import { randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { registerPluginLoadFolders } from "../runtime-sdk/plugin-load-folders";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import type { Os } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { getOrCreateSecret, type SecretStore } from "../contracts/secret-store";
import { codeFieldsFrom } from "./changes";
import { RegistryCore, thisPlatform } from "./core";
import { PluginFolders, RegistryOpenStopped, fillsFrom } from "./folders";

export { RegistryOpenStopped };
import { brokerOkCards, type OkCardBroker } from "./ok-cards";
import { pluginFenceAvailable } from "./plugin-fence";
import { fileRegistryStore, type RecordIo, type RegistryStore } from "./state";
import { IndexClient, type IndexFetch } from "./indexes/client";
import { PluginUpdater } from "./indexes/update";
import { Leftovers } from "./leftovers";
import { installStagingDir } from "./install-folder";
import { applyCarry } from "../migration/old-home/carry";
import { blocking, during } from "../loop-watch";

export interface OpenRegistryOptions {
  mossHome: string;
  os: Os;
  /** The app's read-only plugin folders. */
  bundledDirs?: readonly string[];
  broker?: OkCardBroker;
  /** Holds the key that signs the registry's records (`plugins-state/`), made on first open, and each file's write
   *  counter. Required (#197's check 2): only a test may open the registry unsigned, with `unsigned: true`. */
  secrets?: SecretStore;
  unsigned?: boolean;
  settleMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** Called on this computer when the user approves a plugin's OK card here (`brokerOkCards`'s `onApproved`). */
  onOkApproved?: (pluginId: string) => void;
  /** Whether plugin processes here run fenced to their network proxy, which the OK then says (#371's review). Default:
   *  macOS with its sandbox there (the plugin host's own default); the daemon passes false when it runs them unfenced. */
  hostNetworkHeld?: boolean;
  /** This computer's platform for plugins' `platforms` (default `thisPlatform()`; a test names another). */
  platform?: string;
  /** The dev copy: plugins that wait only for their service to be live are there, to try it. */
  tryServices?: boolean;
  /** Whether plugin processes here run in the plugin fence, which the OK says when they don't (#406's review). Default:
   *  the fence is there (`pluginFenceAvailable`). */
  sandboxed?: boolean;
  /** The records' file writes; node:fs/promises unless a test gives its own. */
  recordIo?: RecordIo;
  /** The plugin indexes the user added and npm (§5.1), and updates from them (offered, applied on the user's click).
   *  Absent: no index. */
  indexes?: {
    cacheDir: string;
    fetch?: IndexFetch;
    /** The fetch for plugin downloads (default: `fetch` when given, else the pinned https fetch with the download limits). */
    download?: IndexFetch;
    /** The updater's folder renames: tests make one fail. */
    rename?: (from: string, to: string) => void;
  };
  /** True once the engine is stopping: the open gives up at its next piece (`RegistryOpenStopped`), writing nothing more and
   *  closing what it opened; what it wrote before stays whole. */
  stopping?: () => boolean;
  /** This environment's name, for a card whose picture a screen asks it for. */
  computer?: () => string | undefined;
}


export interface OpenedRegistry {
  registry: RegistryCore;
  folders: PluginFolders;
  /** The index client and the updater, when `indexes` was given. */
  indexes?: IndexClient;
  updater?: PluginUpdater;
  /** What a plugin leaves when its folder goes without `plugin.remove` (`leftovers.ts`). */
  leftovers?: Leftovers;
  /** The registry's MAC'd records (the index client keeps its own in them, `indexes.json`). */
  store: RegistryStore;
  close(): void;
}

/** The secret store's item for the key that signs the registry's records. */
export const REGISTRY_MAC_SECRET = { owner: { kind: "core" as const }, name: "plugin-registry:mac" };

/** The secret store's item for each file's write counter. */
export const REGISTRY_COUNTERS_SECRET = { owner: { kind: "core" as const }, name: "plugin-registry:counters" };

/** The key and the write counters, from the secret store; each write's counters are kept there in order. */
export async function registrySigning(secrets: SecretStore): Promise<{ macKey: Uint8Array; counters: Record<string, number>; onCounters: (c: Record<string, number>) => void }> {
  const macKey = await registryMacKey(secrets);
  const held = await secrets.get(REGISTRY_COUNTERS_SECRET);
  let counters: Record<string, number> = {};
  try {
    const parsed = held ? JSON.parse(held.value.reveal()) : {};
    if (parsed && typeof parsed === "object") counters = parsed as Record<string, number>;
  } catch {
    counters = {};
  }
  let chain: Promise<unknown> = Promise.resolve();
  const onCounters = (c: Record<string, number>) => {
    chain = chain.then(() => secrets.set(REGISTRY_COUNTERS_SECRET, JSON.stringify(c), { synced: false })).catch(() => undefined);
  };
  return { macKey, counters, onCounters };
}

/** The key that signs the registry's records: 32 random bytes, kept in the secret store and synced with the list. */
export async function registryMacKey(secrets: SecretStore): Promise<Uint8Array> {
  // Read, or made and written, in one step across processes (two starting on a fresh home make one key, not two).
  const held = await getOrCreateSecret(secrets, REGISTRY_MAC_SECRET, () => randomBytes(32).toString("base64"), { synced: true });
  return new Uint8Array(Buffer.from(held.value.reveal(), "base64"));
}

/** Opens the registry, reads every folder once, then watches. */
export async function openPluginRegistry(o: OpenRegistryOptions): Promise<OpenedRegistry> {
  if (!o.secrets && !o.unsigned) throw new ContractError("invalid", "the plugin registry needs the secret store, which holds the key its records are signed with");
  const stopped = (): void => { if (o.stopping?.() === true) throw new RegistryOpenStopped(); };
  const signing = o.secrets ? await during("registry: open: the signing key", () => registrySigning(o.secrets!)) : undefined;
  stopped();
  // A record that failed its check this run (a bad MAC, a counter rolled back): no plugin's leftovers are recorded.
  let untrusted = false;
  const store = blocking("registry: open: the records' store", () => fileRegistryStore(join(o.mossHome, "plugins-state"), {
    ...(signing ?? {}),
    ...(o.recordIo !== undefined ? { io: o.recordIo } : {}),
    onTampered: (file) => {
      untrusted = true;
      o.log?.(basename(file) === "indexes.json"
        // The index records: none of them is a plugin's OK, which stays.
        ? `plugins: ${file} was changed outside MOSS, so it isn't trusted; the indexes you added, your pins and the records of updates are reset (plugins keep their OK)`
        : `plugins: ${file} was changed outside MOSS, so it isn't trusted; plugins ask for their OK again`);
    },
  }));
  // An old install's home copied in (`migration/old-home/`): its plugins' switches and picks, carried, are written now
  // through this store, signed with this engine's key, before the registry reads them; once.
  try {
    await during("registry: open: the old home's carry", () => applyCarry(o.mossHome, store, o.log));
  } catch (err) {
    o.log?.(`plugins: the old home's carried switches weren't written (${(err as Error)?.message ?? String(err)}); plugins keep this home's`);
  }
  stopped();
  const hostNetworkHeld = o.hostNetworkHeld ?? (o.os === "macos" && pluginFenceAvailable());
  const sandboxed = o.sandboxed ?? pluginFenceAvailable();
  let folders: PluginFolders | undefined;
  const registry = blocking("registry: open: the core", () => new RegistryCore({
    catalog: catalogPointDecl,
    store,
    ...(o.now ? { now: o.now } : {}),
    ...(o.broker ? { cards: brokerOkCards(o.broker, (id) => folders!.okText(id, o.os, hostNetworkHeld, sandboxed), o.onOkApproved, o.log, o.computer) } : {}),
    onOk: (id, hash) => folders?.okGiven(id, hash),
    // A plugin whose `platforms` leave this computer out is off here, saying why.
    platform: o.platform ?? thisPlatform(),
    ...(o.tryServices === true ? { tryServices: true } : {}),
  }));
  folders = blocking("registry: open: the folders", () => new PluginFolders({
    core: registry, store, pluginsDir: join(o.mossHome, "plugins"),
    // A point's code fields from the catalog's declaration, or its declarer's; none at all counts as code whole.
    codeFieldsOf: (point) => codeFieldsFrom(catalogPointDecl(point) ?? registry.points().find((p) => p.name === point)?.decl),
    // A point's `fills` line, from its declarer, named by the declarer's own name (its fillers' OK cards show it).
    fillsOf: (point) => fillsFrom(registry, point),
    ...(o.bundledDirs ? { bundledDirs: o.bundledDirs } : {}),
    ...(o.settleMs === undefined ? {} : { settleMs: o.settleMs }),
    ...(o.now ? { now: o.now } : {}),
    ...(o.log ? { log: o.log } : {}),
  }));
  let indexes: IndexClient | undefined;
  let updater: PluginUpdater | undefined;
  let leftovers: Leftovers | undefined;
  if (o.indexes !== undefined) {
    const io = o.indexes;
    indexes = new IndexClient({
      store, cacheDir: io.cacheDir, ...(io.fetch ? { fetch: io.fetch } : {}), ...(io.download ? { download: io.download } : {}),
      ...(o.now ? { now: o.now } : {}), ...(o.log ? { log: o.log } : {}),
    });
    blocking("registry: open: the indexes' copies", () => indexes!.loadCached());
    leftovers = new Leftovers({ home: o.mossHome, ...(o.secrets ? { secrets: o.secrets } : {}), client: indexes, trusted: () => !untrusted, ...(o.now ? { now: o.now } : {}), ...(o.log ? { log: o.log } : {}) });
    folders.setLeftovers(leftovers);
    // Built before the first scan: an update cut short between its renames is undone before any folder is read.
    updater = blocking("registry: open: the updater", () => new PluginUpdater({
      client: indexes!, registry, folders: folders!, pluginsDir: join(o.mossHome, "plugins"), stagingDir: installStagingDir(o.mossHome), os: o.os,
      adultConfirmed: () => registry.adultConfirmed, ...(io.rename ? { rename: io.rename } : {}), ...(o.log ? { log: o.log } : {}),
    }));
  }
  // Where plugin code loads from, for the fence's `node_modules` denies (#234's check 5, K3): the development folders,
  // read live, and the bundled plugins.
  const unregisterLoadFolders = registerPluginLoadFolders(o.mossHome, () => [...(o.bundledDirs ?? []), ...folders!.devFolderPaths()]);
  const close = (): void => { unregisterLoadFolders(); updater?.close(); folders!.stop(); };
  try {
    blocking("registry: open: the folders' watch", () => folders!.start());
    await during("registry: open: the first scan", () => folders!.scan(o.stopping));
    stopped();
    // An update whose new version waited for its card when MOSS stopped: judged again now the folders are read.
    if (updater !== undefined) await during("registry: open: the updates' resume", () => updater!.resume());
    stopped();
  } catch (err) {
    close();
    throw err;
  }
  return {
    registry, folders, store, ...(indexes ? { indexes } : {}), ...(updater ? { updater } : {}), ...(leftovers ? { leftovers } : {}),
    close,
  };
}
