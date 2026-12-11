// The synced plugin list on the link (spec §8.5 "Installed plugins"; the owner's decision of 2026-12-10): the list's
// records (`registry/synced-list.ts`) ride a signed record stream between the person's computers (lane KS1's
// `record-stream.ts`: last writer wins per record by the shared clock, writers checked against this computer's device
// registry, computers only, never a phone). This file starts it and gives the wiring what it calls:
//
// * `startPluginListSync(deps)`: the list over the opened registry, mounted on the stream (`deps.stream`), reading this
//   computer's changes into it from then on; `removed(id)` for `plugin.remove`'s `onRemoved`, `list` for
//   `plugin.setComputers` and `plugin.get` (`pluginRegistryMethods`' `pluginList`), `stop()`.
// * `treeCopier(...)`: a local plugin's tree (wrapped, hand-made, bot-written: nothing to fetch) read from a computer that
//   holds it through the folder tree (`home/<Computer>/.moss/plugins/<id>/`), file by file, within the install's caps;
//   what lands is checked against the record's tree hash by the install, as a download is.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller, FileStat } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { CoreTree } from "../tree/tree";
import { INSTALL_MAX_BYTES, INSTALL_MAX_FILES } from "../registry/install-folder";
import type { OpenedRegistry } from "../registry/open";
import { safeArchivePath } from "../registry/indexes/unpack";
import { SyncedPluginList, type RecordSource, type SyncedPlugin, type SyncedPluginListOptions } from "../registry/synced-list";

/** The stream's name for the plugin list. */
export const PLUGIN_LIST_STREAM = "plugins:list";

/** What the record stream gives back once the list is mounted on it: where a local change goes, and its end. */
export interface MountedRecordStream {
  changed(id: string): void;
  stop(): void;
}

export interface PluginListSyncDeps extends Omit<SyncedPluginListOptions, "registry" | "folders" | "store" | "indexes"> {
  opened: Pick<OpenedRegistry, "registry" | "folders" | "store" | "indexes">;
  /** Mounts the list on lane KS1's record stream under `PLUGIN_LIST_STREAM` (heads and pull when a computer's link comes
   *  up, push on `changed`, the device registry's writer check, tombstones). */
  stream: (name: string, source: RecordSource<SyncedPlugin>) => MountedRecordStream;
}

export interface PluginListSync {
  list: SyncedPluginList;
  /** `plugin.remove`'s `onRemoved`: the removal goes to the other computers as a delete. */
  removed(id: string): void;
  stop(): void;
}

/** Starts the synced plugin list on this computer. */
export function startPluginListSync(deps: PluginListSyncDeps): PluginListSync {
  const { opened, stream, ...rest } = deps;
  const list = new SyncedPluginList({
    ...rest,
    registry: opened.registry, folders: opened.folders, store: opened.store,
    ...(opened.indexes !== undefined ? { indexes: opened.indexes } : {}),
  });
  const mounted = stream(PLUGIN_LIST_STREAM, list);
  list.start(mounted);
  return {
    list,
    removed: (id) => list.removed(id),
    stop: () => {
      list.stop();
      mounted.stop();
    },
  };
}

/** The largest part read in one call. */
const PART_BYTES = 4 * 1024 * 1024;

/** Copies a plugin's folder from another computer through the folder tree: `home/<computer>/.moss/plugins/<id>/`, as
 *  `as` (the core's own call), regular files and folders only (a link or anything else refuses the copy), each name
 *  checked as a download's, at most `INSTALL_MAX_FILES` files and `INSTALL_MAX_BYTES` bytes. Gives `SyncedPluginList`'s
 *  `copyFrom`; `computerOf` names the computer a device id is, in the tree. */
export function treeCopier(o: {
  tree: Pick<CoreTree, "list" | "readPart">;
  as: Caller;
  computerOf: (device: string) => string | undefined;
}): NonNullable<SyncedPluginListOptions["copyFrom"]> {
  return async ({ id, from, into }) => {
    const computer = o.computerOf(from);
    if (computer === undefined) throw new ContractError("not_found", "the computer it came from isn't one of your computers now");
    const base = `home/${computer}/.moss/plugins/${id}`;
    const root = join(into, id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    let files = 0;
    let bytes = 0;
    const walk = async (rel: string, depth: number): Promise<void> => {
      if (depth > 32) throw new ContractError("invalid", "the plugin's folder is too deep to copy");
      const entries: FileStat[] = await o.tree.list(rel === "" ? base : `${base}/${rel}`, { as: o.as });
      for (const e of entries) {
        const name = e.path.split("/").pop() ?? "";
        const path = safeArchivePath(rel === "" ? name : `${rel}/${name}`);
        if (e.type === "dir") {
          mkdirSync(join(root, ...path.split("/")), { recursive: true });
          await walk(path, depth + 1);
          continue;
        }
        if (e.type !== "file") throw new ContractError("invalid", `${path} isn't a regular file or a folder, so the plugin isn't copied`);
        files += 1;
        bytes += e.size;
        if (files > INSTALL_MAX_FILES || bytes > INSTALL_MAX_BYTES) throw new ContractError("invalid", "the plugin's folder is larger than an install takes");
        const chunks: Buffer[] = [];
        for (let at = 0; at < e.size || (at === 0 && e.size === 0); at += PART_BYTES) {
          const d = await o.tree.readPart(`${base}/${path}`, { as: o.as, encoding: "base64", offset: at, length: Math.min(PART_BYTES, e.size - at), noFollow: true });
          if (d.encoding !== "base64") throw new ContractError("failed", `${path} came back as text`);
          chunks.push(Buffer.from(d.data, "base64"));
          if (e.size === 0) break;
        }
        const data = Buffer.concat(chunks);
        if (data.length !== e.size) throw new ContractError("failed", `${path} changed while it was copied`);
        const to = join(root, ...path.split("/"));
        mkdirSync(join(to, ".."), { recursive: true });
        writeFileSync(to, data, { flag: "wx" });
        chmodSync(to, e.executable ? 0o755 : 0o644);
      }
    };
    await walk("", 0);
    return root;
  };
}
