// A local plugin's files between the person's computers (spec §8.5 "Installed plugins": "Local ones (wrapped, hand-made,
// bot-written) are copied"): a link-internal method, never a bot's tool call and never the folder tree.
//
// * `link.plugins.files` `{ id, treeHash }` → `{ files: [{ path, size, executable, sha256 }] }`: the files the tree hash
//   covers, in its order.
// * `link.plugins.read` `{ id, treeHash, path, offset }` → `{ data, eof }`: one page (base64, at most `PAGE_BYTES`) of
//   one of those files.
//
// The serving side answers only a computer of the person's (`isSyncComputer`: runs the core, not revoked, never a phone or
// a browser), only for a TOP-LEVEL plugin that is in the synced list and installed here from the plugins folder (not
// bundled, not a development folder), and only while its tree is still the one asked for. It serves only the files the
// tree hash lists, read under the folder's real path, within the install's caps. The receiving side (`linkCopier`)
// writes them into a staging folder, checks each file's size and SHA-256, and the install then checks the whole tree
// hash against the synced record before anything lands; the plugin lands `found`, behind that computer's own OK card
// (or counted OK'd when the record carries the person's OK for that tree, `synced-list.ts`). An update to a tree the
// record carries an OK for is copied the same way and replaces the old tree only after the same check.
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { TopPluginId, TreeHash } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { PluginRecord } from "../contracts/plugin-registry";
import { writeFileInPiecesSync } from "../file-pieces";
import { INSTALL_MAX_BYTES, INSTALL_MAX_FILES } from "../registry/install-folder";
import { safeArchivePath } from "../registry/indexes/unpack";
import { treeEntries } from "../registry/tree";
import { oldManifestFor } from "../old-names";
import { isSyncComputer } from "./record-stream";

export const PLUGIN_COPY_LINK = { files: "link.plugins.files", read: "link.plugins.read" } as const;

/** The most bytes one page carries. */
export const PAGE_BYTES = 512 * 1024;

export interface PluginCopyServeOptions {
  transport: Pick<LinkTransport, "handle">;
  devices: { get(id: string): DeviceRecord | undefined };
  /** The MOSS home: only a folder inside its `plugins/` is served. */
  home: string;
  registry: { get(id: string): PluginRecord | undefined };
  /** Whether the synced plugin list holds this id (`SyncedPluginList.read`). */
  inList(id: string): boolean;
  log?: (line: string) => void;
}

/** Mounts the two methods on the link (the wiring calls it with the other link handlers). */
export function servePluginCopy(o: PluginCopyServeOptions): Unsubscribe {
  /** `disk`: where the file is in the folder (an old-named manifest is listed under the new name, as the tree hash lists it). */
  type Listing = { folder: string; files: Map<string, { executable: boolean; sha256: string; disk: string }>; order: string[] };
  /** The last listing of each tree, so a page doesn't hash the whole folder again; the registry's tree hash (which
   *  follows every change of the folder) is checked on every call. */
  const listings = new Map<string, Listing>();
  const folderOf = (raw: unknown, from: string): Listing => {
    if (!isSyncComputer(o.devices.get(from))) throw new ContractError("refused", "only a paired environment copies a plugin");
    const p = (raw ?? {}) as { id?: unknown; treeHash?: unknown };
    if (typeof p.id !== "string" || !TopPluginId.safeParse(p.id).success || typeof p.treeHash !== "string" || !TreeHash.safeParse(p.treeHash).success) {
      throw new ContractError("invalid", "link.plugins: bad params");
    }
    const r = o.registry.get(p.id);
    if (r === undefined || !o.inList(p.id)) throw new ContractError("not_found", `${p.id} isn't in the synced plugin list here`);
    if (r.source === "bundled" || r.dev || r.parent !== undefined) throw new ContractError("refused", `${p.id} isn't a plugin that is copied`);
    if (r.treeHash !== p.treeHash) throw new ContractError("conflict", `${p.id} here is another tree than the one asked for`);
    const plugins = resolve(join(o.home, "plugins"));
    let folder: string;
    try {
      folder = realpathSync(r.folder);
    } catch {
      throw new ContractError("not_found", `${p.id}'s folder isn't here`);
    }
    if (!folder.startsWith(realpathSync(plugins) + sep)) throw new ContractError("refused", `${p.id}'s folder isn't in the plugins directory`);
    const key = `${p.id}\0${p.treeHash}\0${folder}`;
    const had = listings.get(key);
    if (had !== undefined) return had;
    const entries = treeEntries(folder, { maxFiles: INSTALL_MAX_FILES, maxBytes: INSTALL_MAX_BYTES });
    const disk = (path: string): string => (existsSync(join(folder, ...path.split("/"))) ? path : (oldManifestFor(path) ?? path));
    const listing = { folder, files: new Map(entries.map((e) => [e.path, { executable: e.executable, sha256: e.sha256, disk: disk(e.path) }])), order: entries.map((e) => e.path) };
    for (const k of listings.keys()) if (k.startsWith(`${p.id}\0`)) listings.delete(k);
    listings.set(key, listing);
    return listing;
  };
  /** A listed file, opened at its real path, which must still be inside the folder (a link swapped in since the listing
   *  that leaves it is never followed out). */
  const openListed = (t: Listing, path: string): number => {
    const f = t.files.get(path);
    if (f === undefined) throw new ContractError("not_found", "that file isn't in the plugin's tree");
    let real: string;
    try {
      real = realpathSync(join(t.folder, ...f.disk.split("/")));
    } catch {
      throw new ContractError("not_found", `${path} isn't there any more`);
    }
    if (!real.startsWith(t.folder + sep)) throw new ContractError("refused", `${path} leaves the plugin's folder`);
    return openSync(real, "r");
  };
  const offs = [
    o.transport.handle(PLUGIN_COPY_LINK.files, (raw, from) => {
      const t = folderOf(raw, from);
      return {
        files: t.order.map((path) => {
          const f = t.files.get(path)!;
          let size = 0;
          const fd = openListed(t, path);
          try {
            size = fstatSync(fd).size;
          } finally {
            closeSync(fd);
          }
          return { path, size, executable: f.executable, sha256: f.sha256 };
        }),
      };
    }),
    o.transport.handle(PLUGIN_COPY_LINK.read, (raw, from) => {
      const t = folderOf(raw, from);
      const p = raw as { path?: unknown; offset?: unknown };
      if (typeof p.path !== "string" || !t.files.has(p.path)) throw new ContractError("not_found", "that file isn't in the plugin's tree");
      const offset = typeof p.offset === "number" && Number.isSafeInteger(p.offset) && p.offset >= 0 ? p.offset : 0;
      const buf = Buffer.alloc(PAGE_BYTES);
      const fd = openListed(t, p.path);
      try {
        const n = readSync(fd, buf, 0, PAGE_BYTES, offset);
        return { data: buf.subarray(0, n).toString("base64"), eof: n < PAGE_BYTES };
      } finally {
        closeSync(fd);
      }
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

/** The receiving side: copies a plugin's tree from computer `from` over the link into `into/<id>`, each file's size and
 *  SHA-256 checked as it lands, within the install's caps. Gives `SyncedPluginList`'s `copyFrom`. */
export function linkCopier(o: {
  transport: Pick<LinkTransport, "connect">;
  devices: { get(id: string): DeviceRecord | undefined };
}): (a: { id: string; treeHash: string; from: string; into: string }) => Promise<string> {
  return async ({ id, treeHash, from, into }) => {
    if (!isSyncComputer(o.devices.get(from))) throw new ContractError("refused", "it can only be copied from one of your environments");
    // The transport keeps one link per peer (`connect` dials only when there is none), so nothing is closed here.
    const link = await o.transport.connect(from);
    const listed = await link.request<{ files?: unknown }>(PLUGIN_COPY_LINK.files, { id, treeHash });
    if (!Array.isArray(listed.files) || listed.files.length > INSTALL_MAX_FILES) throw new ContractError("invalid", "the other environment's file list isn't one MOSS takes");
    const root = join(into, id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    let total = 0;
    for (const raw of listed.files as unknown[]) {
      const f = raw as { path?: unknown; size?: unknown; executable?: unknown; sha256?: unknown };
      if (typeof f.path !== "string" || typeof f.size !== "number" || !Number.isSafeInteger(f.size) || f.size < 0 || typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) {
        throw new ContractError("invalid", "the other environment's file list isn't one MOSS takes");
      }
      const path = safeArchivePath(f.path);
      total += f.size;
      if (total > INSTALL_MAX_BYTES) throw new ContractError("invalid", "the plugin is larger than an install takes");
      const chunks: Buffer[] = [];
      let got = 0;
      for (;;) {
        const page = await link.request<{ data?: unknown; eof?: unknown }>(PLUGIN_COPY_LINK.read, { id, treeHash, path, offset: got });
        if (typeof page.data !== "string") throw new ContractError("invalid", `${path} came back in a form MOSS doesn't take`);
        const bytes = Buffer.from(page.data, "base64");
        if (bytes.length > PAGE_BYTES || got + bytes.length > f.size) throw new ContractError("invalid", `${path} is larger than listed`);
        chunks.push(bytes);
        got += bytes.length;
        if (page.eof === true || bytes.length === 0) break;
      }
      const data = Buffer.concat(chunks);
      if (data.length !== f.size || createHash("sha256").update(data).digest("hex") !== f.sha256) throw new ContractError("invalid", `${path} changed while it was copied`);
      const to = join(root, ...path.split("/"));
      mkdirSync(join(to, ".."), { recursive: true });
      writeFileInPiecesSync(to, data, { flag: "wx" });
      chmodSync(to, f.executable === true ? 0o755 : 0o644);
    }
    return root;
  };
}
