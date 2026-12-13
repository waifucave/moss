// The synced plugin list on the link (spec §8.5 "Installed plugins"; the owner's decision of 2026-12-10): the list's
// records (`registry/synced-list.ts`) ride the signed record stream between the person's computers (`record-stream.ts`,
// prefix `plugins:`, state file `<home>/sync/plugin-list.json`: the latest write by the shared clock wins per record,
// writers checked against this computer's device registry, computers only, never a phone or a browser), and a local
// plugin's files are copied over the link (`plugin-copy.ts`).
//
// `startPluginListSync(deps)` opens both and gives the wiring what it calls: `removed(id)` for `plugin.remove`'s
// `onRemoved`, `list` for `pluginRegistryMethods`' `pluginList`, `stream`, `stop()`. Its first look and each catch-up
// run in the background: a store that unlocks (its status event) brings a look and a catch-up with every linked computer.
import type { Unsubscribe } from "../contracts/common";
import type { DeviceChange, DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { SecretStore } from "../contracts/secret-store";
import type { OpenedRegistry } from "../registry/open";
import { SyncedPluginList, type SyncedPlugin, type SyncedPluginListOptions } from "../registry/synced-list";
import { computerNameIn, ConflictNotifier } from "./conflict-notices";
import { linkCopier, servePluginCopy } from "./plugin-copy";
import { isSyncComputer, RecordStream } from "./record-stream";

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
  };
  /** The shared clock. */
  now: () => number;
  scanEveryMs?: number;
  /** The first full look runs without being waited for (the daemon's start path never waits on it). */
  firstScanInBackground?: boolean;
  onConflict?: (id: string, kept: string, dropped: string) => void;
  /** How long a burst of clashes is gathered into one notice (kind `plugin-sync-conflict`, said through `notices`; default 2 s). */
  conflictBurstMs?: number;
}

export interface PluginListSync {
  list: SyncedPluginList;
  stream: RecordStream<SyncedPlugin>;
  /** `plugin.remove`'s `onRemoved`: the removal goes to the other computers as a delete. */
  removed(id: string): void;
  stop(): void;
}

/** Starts the synced plugin list on this computer: the stream, the copy method, and reading this computer's changes. */
export async function startPluginListSync(deps: PluginListSyncDeps): Promise<PluginListSync> {
  const { opened, self, key, name, secrets, transport, devices, now, scanEveryMs, firstScanInBackground, onConflict, conflictBurstMs: _burst, ...rest } = deps;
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
  // A stream that can't start leaves no copy method mounted behind it.
  let stream: RecordStream<SyncedPlugin>;
  try {
    stream = await RecordStream.start<SyncedPlugin>({
      home: deps.home, prefix: PLUGIN_LIST_PREFIX, fileName: PLUGIN_LIST_FILE, self, key, store: secrets, transport, registry: devices, now,
      source: list,
      ...(scanEveryMs !== undefined ? { scanEveryMs } : {}),
      ...(firstScanInBackground === true ? { firstScanInBackground: true } : {}),
      onConflict: (id, kept, dropped) => {
        const n = opened.registry.get(id)?.manifest?.name;
        clashes.add(`${(typeof n === "string" ? n : n?.en) ?? id}`, kept, dropped);
        onConflict?.(id, kept, dropped);
      },
      ...(deps.log ? { log: (l: string) => deps.log!(`plugins sync: ${l}`) } : {}),
    });
  } catch (e) {
    offCopy();
    offLinks();
    throw e;
  }
  list.start(stream);
  const offStore = secrets.watch?.((c) => {
    if ("status" in c && c.status.state !== "locked") void stream.catchUp().catch(() => undefined);
  });
  return {
    list, stream,
    removed: (id) => list.removed(id),
    stop: () => {
      clashes.stop();
      offStore?.();
      list.stop();
      stream.close();
      offCopy();
      offLinks();
    },
  };
}
