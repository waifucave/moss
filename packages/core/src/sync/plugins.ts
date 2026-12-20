// The synced plugin list on the link (spec §8.5 "Installed plugins"; the owner's decision of 2026-12-10): the list's
// records (`registry/synced-list.ts`) ride the signed record stream between the person's computers (`record-stream.ts`,
// prefix `plugins:`, state file `<home>/sync/plugin-list.json`: the latest write by the shared clock wins per record,
// writers checked against this computer's device registry, computers only, never a phone or a browser), and a local
// plugin's files are copied over the link (`plugin-copy.ts`).
//
// `startPluginListSync(deps)` opens both and gives the wiring what it calls: `removed(id)` for `plugin.remove`'s
// `onRemoved`, `list` for `pluginRegistryMethods`' `pluginList`, `stream`, `stop()`. Its first look and each catch-up
// run in the background: a store that unlocks (its status event) brings a look and a catch-up with every linked computer.
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore } from "../contracts/secret-store";
import type { OpenedRegistry } from "../registry/open";
import { SyncedPluginList, type SyncedPlugin, type SyncedPluginListOptions } from "../registry/synced-list";
import { computerNameIn, ConflictNotifier } from "./conflict-notices";
import { linkCopier, servePluginCopy } from "./plugin-copy";
import { isSyncComputer, RecordStream, type RecordSource } from "./record-stream";

/** The names of the person's computers the list syncs with (`isSyncComputer`: an engine on a desktop, server or cloud
 *  machine, not revoked), as the folder tree has them: what `plugin.setComputers` accepts. */
export function syncComputerNames(devices: readonly DeviceRecord[]): string[] {
  return devices.filter(isSyncComputer).map((d) => d.computer ?? d.name);
}

/** The device id of one of those computers, by its name in the folder tree (`plugin.setOptedOut`); a phone, a browser,
 *  a revoked computer or a name no computer has gives none. */
export function computerDeviceOf(devices: readonly DeviceRecord[], name: string): string | undefined {
  return devices.find((d) => isSyncComputer(d) && (d.computer ?? d.name) === name)?.id;
}

/** How often the plugin list stream scans and then pulls from every linked computer when the wiring gives no interval (a scan reads the in-memory list and hashes no trees). */
export const PLUGIN_LIST_SCAN_MS = 5 * 60_000;
/** How long a computer whose plugin list is empty at start waits to meet the others before it reads its own plugins into
 *  the list: a link comes up a few seconds after the engine starts (the dial and the key exchange), the sign-in
 *  refresher bounds its pull at 5 s (`catchUpMs`) with 15 s per ask, so 10 s lets a link that is coming up arrive and
 *  one pull finish. Only the first reading is held, never the engine's start. */
export const FIRST_CATCH_UP_MS = 10_000;
/** Once one computer has answered and no pull is running, how long the wait stays open for another link that is coming up
 *  (a paired computer that is off never holds the first reading for the whole bound). */
export const FIRST_CATCH_UP_GRACE_MS = 2_000;

/** The stream's prefix on the sync methods, and its state file's name. */
export const PLUGIN_LIST_PREFIX = "plugins:";
export const PLUGIN_LIST_FILE = "plugin-list";

export interface PluginListSyncDeps extends Omit<SyncedPluginListOptions, "registry" | "folders" | "store" | "indexes" | "self" | "copyFrom" | "computer" | "pinned"> {
  opened: Pick<OpenedRegistry, "registry" | "folders" | "store" | "indexes">;
  /** This computer's device id, its link key (signs its versions) and its name in the folder tree. */
  self: string;
  key: { sign(data: Uint8Array): Uint8Array };
  name: () => string;
  /** The contract secret store (the stream's digest key); its status events (`watch`) bring a catch-up on unlock. */
  secrets: Pick<SecretStore, "get" | "set"> & Partial<Pick<SecretStore, "watch">>;
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  devices: {
    get(id: string): DeviceRecord | undefined;
    verify(id: string, data: Uint8Array, signature: Uint8Array): Promise<boolean>;
    watch?(fn: (change: DeviceChange) => void): Unsubscribe;
    /** The person's devices: with it, a computer whose list is empty meets the other computers before it writes records. */
    list?(): DeviceRecord[];
  };
  /** The shared clock. */
  now: () => number;
  scanEveryMs?: number;
  /** The first full look runs without being waited for (the daemon's start path never waits on it). */
  firstScanInBackground?: boolean;
  onConflict?: (id: string, kept: string, dropped: string) => void;
  /** How long a burst of clashes is gathered into one notice (kind `plugin-sync-conflict`, said through `notices`; default 2 s). */
  conflictBurstMs?: number;
  /** How long an empty list waits for the other computers' records before this computer's plugins are read in (default
   *  `FIRST_CATCH_UP_MS`; tests give less). */
  firstCatchUpMs?: number;
  /** After the first computer answered, how long the wait stays open for another (default `FIRST_CATCH_UP_GRACE_MS`). */
  firstCatchUpGraceMs?: number;
}

export interface PluginListSync {
  list: SyncedPluginList;
  stream: RecordStream<SyncedPlugin>;
  /** Settles when this computer's plugins have been read into the list: at once for a list that had entries or no other
   *  computer; for an empty list, after the first meeting with the others (or the end of the wait). */
  firstReading: Promise<void>;
  /** `plugin.remove`'s `onRemoved`: the removal goes to the other computers as a delete. */
  removed(id: string): void;
  stop(): void;
}

/** Starts the synced plugin list on this computer: the stream, the copy method, and reading this computer's changes. */
export async function startPluginListSync(deps: PluginListSyncDeps): Promise<PluginListSync> {
  const { opened, self, key, name, secrets, transport, devices, now, scanEveryMs, firstScanInBackground, onConflict, conflictBurstMs: _burst, firstCatchUpMs, firstCatchUpGraceMs, ...rest } = deps;
  const clashes = new ConflictNotifier({
    kind: "plugin-sync-conflict", words: { one: (w) => `${w} in your plugin list`, many: (l) => `plugin list's ${l}` }, computerName: (dev) => computerNameIn(devices, dev),
    ...(deps.notices ? { notices: deps.notices } : {}), ...(deps.conflictBurstMs !== undefined ? { debounceMs: deps.conflictBurstMs } : {}),
  });
  const list = new SyncedPluginList({
    ...rest,
    registry: opened.registry, folders: opened.folders, store: opened.store,
    ...(opened.indexes !== undefined ? { indexes: opened.indexes } : {}),
    self: () => ({ device: self, name: name() }),
    copyFrom: linkCopier({ transport, devices }),
    // One of the person's computers by device id, for a carried OK (`ok` in the record): none for a device this computer
    // doesn't know; `paired` false for a revoked computer, a phone or a browser.
    computer: (device) => {
      const d = devices.get(device);
      return d === undefined ? undefined : { name: d.computer ?? d.name, paired: isSyncComputer(d) };
    },
    ...(opened.indexes !== undefined ? { pinned: (id: string) => opened.indexes!.isPinned(id) } : {}),
  });
  // A computer that was off comes back: what waited for it (an update it couldn't copy) is tried again.
  const offLinks = transport.watch((view) => {
    if (view.up) list.peerBack(view.peer);
  });
  const offCopy = servePluginCopy({
    transport, devices, home: deps.home, registry: opened.registry, inList: (id) => list.read(id) !== undefined,
    ...(deps.log ? { log: deps.log } : {}),
  });
  // An empty list (its file lost, or restored from an older copy) on a computer that has others meets them first, bounded,
  // so their records and removals are taken before this computer writes a version of its own for every plugin it holds.
  // Until then the stream's scan waits (the list "can't be listed now", as with a locked store) and an item it holds a
  // record of reads as "can't be read here", which the stream leaves as it is, never taking it for a removal made here (a
  // record that arrives is still applied); the two stream lines saying so are not passed on. (The stream says a line once
  // per process, so a real "can't be listed now" for the same reason later would not be said again; not fixable here.)
  const others = devices.list?.().filter((d) => isSyncComputer(d) && d.id !== self).map((d) => d.id) ?? [];
  let waiting = others.length > 0 && list.list().length === 0;
  // Code "busy", never "locked": a real locked store keeps its own stream lines. The two lines the wait causes name it.
  const notReadable = () => new ContractError("busy", "this environment's plugin list is waiting for the others'");
  const source: RecordSource<SyncedPlugin> = {
    list: () => { if (waiting) throw notReadable(); return list.list(); },
    read: (id) => { if (waiting) throw notReadable(); return list.read(id); },
    apply: (id, value, from) => list.apply(id, value, from),
    // While waiting, a removal that arrives for a plugin the stream holds no record of is still applied (the stream puts a
    // deleted version it has no record of only for a source that doesn't offer the id).
    offers: () => !waiting,
    encode: (v) => list.encode(v), decode: (t) => list.decode(t), accepts: (id) => list.accepts(id),
  };
  // A stream that can't start leaves no copy method mounted behind it.
  let stream: RecordStream<SyncedPlugin>;
  try {
    stream = await RecordStream.start<SyncedPlugin>({
      home: deps.home, prefix: PLUGIN_LIST_PREFIX, fileName: PLUGIN_LIST_FILE, self, key, store: secrets, transport, registry: devices, now,
      source,
      scanEveryMs: scanEveryMs ?? PLUGIN_LIST_SCAN_MS,
      ...(firstScanInBackground === true ? { firstScanInBackground: true } : {}),
      onConflict: (id, kept, dropped) => {
        const n = opened.registry.get(id)?.manifest?.name;
        clashes.add(`${(typeof n === "string" ? n : n?.en) ?? id}`, kept, dropped);
        onConflict?.(id, kept, dropped);
      },
      ...(deps.log ? { log: (l: string) => { if (!waiting || !l.includes("(busy)")) deps.log!(`plugins sync: ${l}`); } } : {}),
    });
  } catch (e) {
    offCopy();
    offLinks();
    throw e;
  }
  let stopped = false;
  const first = waiting
    ? firstMeeting({ stream, transport, peers: others, ms: firstCatchUpMs ?? FIRST_CATCH_UP_MS, graceMs: firstCatchUpGraceMs ?? FIRST_CATCH_UP_GRACE_MS, ...(deps.log ? { log: (l: string) => deps.log!(`plugins sync: ${l}`) } : {}) })
    : undefined;
  // The list is readable again before it reads this computer's plugins in, and the stream then looks at all of it once.
  const met = first?.done.then(() => { waiting = false; });
  const reading = list.start(stream, met);
  const firstReading = met === undefined ? reading : reading.then(() => (stopped ? undefined : stream.scan()));
  const offStore = secrets.watch?.((c) => {
    if ("status" in c && c.status.state !== "locked") void stream.catchUp().catch(() => undefined);
  });
  return {
    list, stream, firstReading,
    removed: (id) => list.removed(id),
    stop: () => {
      stopped = true;
      first?.cancel();
      clashes.stop();
      offStore?.();
      list.stop();
      stream.close();
      offCopy();
      offLinks();
    },
  };
}

/** The first meeting after start: one pull from each of the person's other computers that is linked, and from one whose
 *  link comes up in time. Settles when every one of them has been pulled from; or `graceMs` after the last pull ended once
 *  one computer has answered and no pull is running; or when `ms` ends. Says so in one line when no computer answered. */
function firstMeeting(o: { stream: Pick<RecordStream<SyncedPlugin>, "catchUpFrom">; transport: Pick<LinkTransport, "links" | "watch">; peers: string[]; ms: number; graceMs: number; log?: (line: string) => void }): { done: Promise<void>; cancel(): void } {
  let cancel = () => {};
  const done = new Promise<void>((resolve) => {
    const asked = new Set<string>();
    const answered = new Set<string>();
    let running = 0;
    let over = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (say: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(grace);
      off();
      if (say && answered.size === 0) o.log?.(`none of your other environments answered within ${o.ms / 1000} s; this environment's plugins go into the list without their records`);
      resolve();
    };
    const settle = () => {
      running -= 1;
      if (over || running > 0 || answered.size === 0) return;
      if (answered.size === o.peers.length) return finish(true);
      grace = setTimeout(() => finish(true), o.graceMs);
    };
    const ask = (peer: string) => {
      if (over || !o.peers.includes(peer) || asked.has(peer)) return;
      asked.add(peer);
      running += 1;
      clearTimeout(grace);
      o.stream.catchUpFrom(peer).then(
        () => { answered.add(peer); settle(); },
        () => { asked.delete(peer); settle(); },
      );
    };
    const timer = setTimeout(() => finish(true), o.ms);
    const off = o.transport.watch((view) => { if (view.up) ask(view.peer); });
    for (const l of o.transport.links()) if (l.up) ask(l.peer);
    cancel = () => finish(false);
  });
  return { done, cancel: () => cancel() };
}
