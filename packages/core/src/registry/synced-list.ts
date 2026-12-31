// The synced plugin list (spec §8.5 "Installed plugins", §9.1; the owner's decision of 2026-12-10): the plugins a person
// has, the same on each of their computers. One record per TOP-LEVEL plugin (the unit), the value a signed record stream
// carries (`sync/record-stream.ts`, last writer wins per record by the shared clock; `sync/plugins.ts` mounts it):
//
// * where it comes from: its source (index, npm, a local folder, a wrapped item, bundled), its version and tree hash, and
//   the index or npm package it was installed from;
// * the user's switches: its own, its children's and its parts' beside its bot (`<id>#app`);
// * the user's scope overrides (`plugin.setScope`), the computers each local server or `chosen` host half runs on
//   (`plugin.setComputers`; Mirror ticks every computer), and the devices that opted out;
// * its place in the list (`rank`, ties by id): the plugin first keeps a clashing entry id or namespace (§5.1).
//
// A removal syncs as a delete; what the plugin keeps of the user's (its data folder) stays under its id on each computer.
//
// The one thing about an OK that travels (the owner's word of 2026-12-12, "carry the OK"): `ok`, "OK'd for <tree hash> on
// <device>", written by a computer that holds the person's OK for the plugin's tree (given on it, or itself carried: they
// are all the person's computers) and kept when another computer rewrites the record. A computer counts it only when the
// files it holds hash HERE (computed from the folder on disk, never read off the record) to that tree and `device` is one
// of the person's computers now (a revoked or unknown device, or a phone, counts for nothing); it then holds the same
// OK a local one writes (`RegistryCore.approveCarried`), no card, and the Plugins page says where it came from.
//
// Never in a record: a refusal, a held card or the OK's snapshot; development folders (`moss plugin dev`), which are this
// computer's; pins (`plugin.pin`, this computer's record); data folders; the adult confirmation (this computer's own,
// and it still holds a plugin off here); a plugin's secrets (the keys' own sync); the paths a wrapped server reads on
// the computer that wrapped it. A refusal given here for a tree stands over a carried OK for it.
//
// Applying a record that arrives (`apply`):
// * from an index or npm: installed here from its source PINNED to the record's tree hash, through the same staging,
//   validation and folder read as `plugin.install`; a hash that doesn't match is refused, nothing is installed, and the
//   reason is kept and shown (`problems`, `show`). It lands `found` and waits for THIS computer's own OK card, unless the
//   record carries an OK for that tree that counts here (above).
// * a local plugin (wrapped, hand-made, bot-written) has no source to fetch: its tree is copied over the link from the
//   computer that wrote the record, else the one that passed it on (`copyFrom`, `sync/plugin-copy.ts`), checked against
//   the record's tree hash the same way; without `copyFrom`, it waits, shown.
// * bundled: already on every computer; only its switches apply.
// * a plugin already here at another tree: when the record carries an OK for the new tree that counts here, the new tree
//   is staged the same way (index and npm pinned to the tree, a local one copied from the computer that wrote the record,
//   else the one that passed it on), its hash computed here and checked before the swap, and put in the old one's place
//   (`replaceStaged`); any failure leaves the old tree in place and working, the reason shown, and a computer that is
//   off is waited for ("updates when <computer> is back", tried again when its link is up). A pinned plugin is not
//   moved (the pin is this computer's). With no OK for the new tree: held, shown, naming the action that works (the
//   update card for an index or npm plugin; for a local one `plugin.update` copies the tree, hash-checked, and asks on
//   this computer's own OK card, `updateHeld`).
// * a device in its `optedOut`: nothing is installed here.
// * a delete: the plugin is removed here as `plugin.remove` removes it, its data folder kept (`remove`).
// What can't be applied is kept (`problems`) and posted as an engine notice (`notices`, kind `plugin-sync`). `apply`
// returns at once: the install or removal runs after it, one at a time per plugin.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { APP_PARTS_SUFFIX, ComputerName, DeviceId, SemverVersion, TopPluginId, topPluginIdOf, type PluginPlace, type PluginProvenance, type Scope } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { PluginRecord } from "../contracts/plugin-registry";
import { parentOf } from "../contracts/plugin-registry-rules";
import { pluginMcpServerKey } from "../runtime-sdk/turn-loop/plugin-mcp";
import { installStaged, installStagingDir, manifestVersion, newStage, replaceStaged, type InstallTarget } from "./install-folder";
import { validatePluginFolder } from "./validate";
import { folderTreeHash } from "./tree";
import { INDEX_MAX_BYTES, IndexClient } from "./indexes/client";
import { stageIndexVersion } from "./indexes/install";
import { npmMetadata, npmVersionOf, stageNpmVersion } from "./indexes/npm";
import type { RegistryCore } from "./core";
import type { PluginFolders } from "./folders";
import type { RecordFrom, RecordSource } from "../sync/record-stream";
import type { NoticeInput } from "../engine-notices/store";
import { SyncedPluginSchema, type SyncedListFile, type SyncedPlugin } from "./synced-schema";

export { SyncedListSchema, SyncedPluginSchema, type SyncedListFile, type SyncedPlugin } from "./synced-schema";

/** `local`'s switches, scopes and the rest, under `record`'s tree: where it comes from, its version and tree hash. */
function withTreeOf(local: SyncedPlugin, record: SyncedPlugin): SyncedPlugin {
  const out: SyncedPlugin = { ...local };
  for (const k of ["source", "version", "treeHash", "index", "npm", "by", "bot", "plugin", "wanted", "wrappedFrom"] as const) {
    if (record[k] === undefined) delete out[k];
    else (out as Record<string, unknown>)[k] = record[k];
  }
  return out;
}

/** A value as the stream compares and signs it: JSON with its keys sorted. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/** What this list tells the stream: a record changed here (written, or deleted when `read` gives undefined). Never
 *  awaited from inside `apply`. */
export interface RecordChanges {
  changed(id: string): void | Promise<void>;
}

export interface SyncedPluginListOptions {
  registry: RegistryCore;
  folders: Pick<PluginFolders, "installed" | "updated" | "refresh">;
  store: { loadSynced?(): SyncedListFile; saveSynced?(s: SyncedListFile): void };
  /** The MOSS home (the plugins folder and the install staging folder are in it). */
  home: string;
  os?: "macos" | "windows" | "linux";
  /** The index client's fetch (npm's metadata, an index file, a download); absent, nothing is fetched from a source. */
  indexes?: IndexClient;
  /** This computer: its device id (an opt-out names it) and its name in the folder tree (a computers list names it). */
  self: () => { device: string; name: string };
  /** Removes a plugin for a delete that arrived, as `plugin.remove` does with its data kept (`removeForSync`). */
  remove?: (id: string) => Promise<void>;
  /** Stages a local plugin's tree from the computer `from` (a device id) into `into`, giving back the folder
   *  (`treeCopier`); absent, a local plugin waits for it. */
  copyFrom?: (o: { id: string; treeHash: string; from: string; into: string }) => Promise<string>;
  /** This computer's ticks of local MCP servers (`computers/mcp-ticks.ts` through the node's `mcpTicks`). */
  ticks?: { set(server: string, on: boolean): void };
  /** A computer of the person's by device id: its name in the folder tree, and whether it is one now (runs the core, not
   *  revoked, never a phone or a browser: `isSyncComputer`). Absent, a carried OK counts for nothing. */
  computer?: (device: string) => { name: string; paired: boolean } | undefined;
  /** Whether the plugin is pinned here (`plugin.pin`, this computer's own): a pinned plugin is never moved by a record. */
  pinned?: (id: string) => boolean;
  /** Shows the person why a record didn't apply here (a hash that doesn't match, a copy that failed). */
  show?: (pluginId: string, why: string) => void;
  /** The engine's notices (`engine-notices/store.ts`): each refusal is one there, per plugin. */
  notices?: { add(input: NoticeInput): unknown };
  log?: (line: string) => void;
}

/** Whether the plugin's current tree is OK'd on THIS computer (its own OK here, never a record's). */
export const okdHere = (r: Pick<PluginRecord, "okHash" | "treeHash">): boolean => r.okHash !== undefined && r.okHash === r.treeHash;

/** The plugin's name as a line of text (its `en` text for a translated name). */
function nameOf(r: Pick<PluginRecord, "id" | "name">): string {
  const n = r.name as string | { en?: string } | undefined;
  return typeof n === "string" ? n : n?.en ?? r.id;
}

/** The new tree was put in the plugin's folder, but reading it (or what follows) failed: the old tree is gone from there. */
class TreeSwapped extends Error {}

/** Every computer a local plugin's tree could be copied from is off. */
class PeerOffline extends Error {
  constructor(message: string, readonly devices: string[]) {
    super(message);
  }
}

/** A part that waits for this computer's own yes (`helper.asks`: macOS allowed it here, and nowhere else): its switch is this computer's alone. */
const hereAlone = (r: Pick<PluginRecord, "manifest"> | undefined): boolean => (r?.manifest?.helper as { asks?: unknown } | undefined)?.asks !== undefined;

/** The synced plugin list on one computer: the `RecordSource` the stream reads and applies into. */
export class SyncedPluginList implements RecordSource<SyncedPlugin> {
  readonly #o: SyncedPluginListOptions;
  #file: SyncedListFile;
  #stream: RecordChanges | undefined;
  /** Records being applied here: their registry changes are the apply's own, never a local change to send back. */
  readonly #applying = new Set<string>();
  /** For a plugin being applied: each switch and scope of it and its parts as this list last left them (`fields`), and
   *  those found changed since (`theirs`): the person's, made while the apply ran. Those stay as the person set them, and
   *  the apply's last reading sends them. */
  readonly #leftAt = new Map<string, { fields: Map<string, string>; theirs: Set<string> }>();
  /** Records that arrived and aren't in place here yet (an install running or refused): left as they arrived. */
  readonly #pending = new Set<string>();
  readonly #problems = new Map<string, string>();
  /** Each record's work here runs one at a time. */
  readonly #chains = new Map<string, Promise<void>>();
  /** The ticks set here last, by server key, so a change is set once. */
  readonly #ticked = new Map<string, boolean>();
  /** Plugins whose update waits for a computer that is off (`PeerOffline`), by the computers it waits for. */
  readonly #waiting = new Map<string, Set<string>>();
  #offs: (() => void)[] = [];
  /** Set while the first meeting with the other computers is awaited (`start`'s `first`): this computer's own reading of
   *  its plugins writes no record until it ends, so nothing it holds goes out ahead of what the others hold. */
  #awaitingFirst = false;

  constructor(o: SyncedPluginListOptions) {
    this.#o = o;
    this.#file = o.store.loadSynced?.() ?? { v: 1, plugins: {} };
  }

  /** Starts reading local changes into the list (`stream.changed` for each). At start, a plugin that was in place here
   *  and whose folder is gone was removed while MOSS was stopped: its delete is sent.
   *
   *  Given `first` (the caller gives it for a list with no entry at all, its file lost or restored from older), a promise
   *  that settles when the other computers' records have been taken or the wait for them ended: this computer's plugins
   *  are read into the list only then, so a record or a removal the others hold is never overwritten by a fresh one made
   *  here. `start` never waits: it returns at once with the promise of that reading. Without `first` it reads at once. */
  start(stream: RecordChanges, first?: Promise<unknown>): Promise<void> {
    this.#stream = stream;
    for (const [id, e] of Object.entries(this.#file.plugins)) {
      if (e.here !== true || e.value.source === "bundled" || this.#o.registry.get(id) !== undefined) continue;
      if (existsSync(join(this.#o.home, "plugins", id))) continue;
      this.#forget(id);
    }
    this.#offs.push(this.#o.registry.watchRecords(() => this.refreshLocal()));
    if (first !== undefined) {
      this.#awaitingFirst = true;
      return first.then(() => undefined, () => undefined).then(() => {
        // Stopped meanwhile: nothing is read. What arrived in the meantime was queued by `apply` itself.
        if (this.#stream !== stream) return;
        this.#awaitingFirst = false;
        // Before, a throw here was synchronous inside `start`; nobody awaits this promise, so it is said once instead.
        try {
          this.refreshLocal();
        } catch (err) {
          this.#o.log?.(`plugins sync: reading this environment's plugins failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      });
    }
    this.refreshLocal();
    // What arrived before and isn't in place yet (an install cut short by a stop) is tried again.
    for (const id of Object.keys(this.#file.plugins)) if (this.#file.plugins[id]!.here !== true) void this.#queue(id, () => this.#reconcile(id));
    return Promise.resolve();
  }

  stop(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#stream = undefined;
  }

  list(): string[] {
    return Object.keys(this.#file.plugins);
  }

  read(id: string): SyncedPlugin | undefined {
    const e = this.#file.plugins[id];
    return e === undefined ? undefined : structuredClone(e.value);
  }

  encode(value: SyncedPlugin): string {
    return canonicalJson(value);
  }

  /** Why records didn't apply here, by plugin id. */
  problems(): { id: string; why: string }[] {
    return [...this.#problems].map(([id, why]) => ({ id, why }));
  }

  /** Waits for the work queued on a record (tests). */
  async settled(id?: string): Promise<void> {
    const ids = id === undefined ? [...this.#chains.keys()] : [id];
    for (const k of ids) await this.#chains.get(k);
  }

  /** A record arrived from another computer (`from`, its device id): kept as it came, then applied here. */
  apply(id: string, value: SyncedPlugin | undefined, from: RecordFrom): void {
    if (!this.accepts(id)) throw new ContractError("invalid", `${JSON.stringify(id.slice(0, 80))} isn't a top-level plugin id`);
    if (value !== undefined) value = SyncedPluginSchema.parse(value);
    if (value === undefined) {
      if (this.#file.plugins[id] === undefined && this.#o.registry.get(id) === undefined) return;
      const plugins = { ...this.#file.plugins };
      delete plugins[id];
      this.#save({ ...this.#file, plugins });
      this.#problems.delete(id);
      this.#pending.delete(id);
      // The removal here runs after: the stream's `apply` never waits on it.
      void this.#queue(id, () => this.#removeHere(id));
      return;
    }
    const was = this.#file.plugins[id];
    this.#save({
      ...this.#file,
      plugins: {
        ...this.#file.plugins,
        [id]: {
          value, ...(was?.here === true ? { here: true as const } : {}), ...(was?.heldAt !== undefined ? { heldAt: was.heldAt } : {}),
          from: from.via, writer: from.writer, ...(was?.okFrom !== undefined ? { okFrom: was.okFrom } : {}),
        },
      },
    });
    // Until its reconcile runs, this computer's own reading of the plugin is never sent over the record that arrived.
    this.#pending.add(id);
    // The install here (a download, a copy) runs after: the stream's `apply` never waits on it.
    void this.#queue(id, () => this.#reconcile(id, from));
  }

  decode(text: string): SyncedPlugin | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    const r = SyncedPluginSchema.safeParse(parsed);
    return r.success && canonicalJson(r.data) === text ? r.data : undefined;
  }

  accepts(id: string): boolean {
    return TopPluginId.safeParse(id).success;
  }

  /** The user's computers for a local server, or `*` for the host half's `chosen` computers (`plugin.setComputers`). */
  setComputers(pluginId: string, target: string, computers: readonly string[]): void {
    const top = topPluginIdOf(pluginId);
    this.refreshLocal();
    const e = this.#file.plugins[top];
    if (e === undefined) throw new ContractError("not_found", `${top} isn't in the synced plugin list`);
    const all = { ...(e.value.computers ?? {}) };
    all[pluginId] = { ...(all[pluginId] ?? {}), [target]: [...new Set(computers)].sort() };
    this.#write(top, { ...e.value, computers: all });
    this.#applyTicks(top);
  }

  /** The person opts a device out of a plugin, or back in (spec §8.5: "A device can opt a plugin out"): synced, and an
   *  opted-out computer doesn't install it (one that has it removes it, its data kept). A bundled plugin isn't opted out.
   *  The protocol's door for it comes later; this is the core's. */
  setOptedOut(id: string, device: string, out: boolean): void {
    if (!DeviceId.safeParse(device).success) throw new ContractError("invalid", "that isn't a device id");
    this.refreshLocal();
    const e = this.#file.plugins[id];
    if (e === undefined) throw new ContractError("not_found", `${id} isn't in the synced plugin list`);
    if (e.value.source === "bundled") throw new ContractError("refused", `${id} comes with MOSS; switch it off instead`);
    const now = new Set(e.value.optedOut ?? []);
    if (now.has(device) === out) return;
    if (out) now.add(device);
    else now.delete(device);
    const { optedOut: _drop, ...rest } = e.value;
    const value: SyncedPlugin = now.size > 0 ? { ...rest, optedOut: [...now].sort() } : rest;
    this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: { ...e, value } } });
    void this.#stream?.changed(id);
    // Applied here too: this computer opted out removes it here; opted back in installs it.
    // A local plugin opted back in here is copied from the computer that sent its record here last.
    const sender = this.#file.plugins[id]?.from;
    if (device === this.#o.self().device) void this.#queue(id, () => this.#reconcile(id, sender !== undefined ? { writer: sender, via: sender } : undefined));
  }

  /** The computers ticked for a plugin's local servers and host half, by target (`plugin.get`'s `computers`). */
  computersOf(pluginId: string): Record<string, string[]> | undefined {
    const c = this.#file.plugins[topPluginIdOf(pluginId)]?.value.computers?.[pluginId];
    return c === undefined ? undefined : structuredClone(c);
  }

  /** A plugin was removed here by the person (`plugin.remove`): its record goes, which every computer applies. */
  removed(id: string): void {
    if (this.#applying.has(id)) return;
    this.#forget(id);
  }

  /** Reads this computer's plugins into the list: a record whose value changed here is written and sent. */
  refreshLocal(): void {
    if (this.#awaitingFirst) return;
    const recs = this.#o.registry.list();
    const tops = recs.filter((r) => r.parent === undefined);
    let next = Math.max(-1, ...Object.values(this.#file.plugins).map((e) => e.value.rank)) + 1;
    for (const r of tops) {
      if (r.dev || r.source === "dev") continue;
      if (this.#applying.has(r.id) || this.#pending.has(r.id)) continue;
      const entry = this.#file.plugins[r.id];
      const prev = entry?.value;
      // The OK carried here counts only while the OK here is still for its tree, and never over a refusal given here.
      if (entry?.okFrom !== undefined && (r.state === "refused" || r.okHash !== entry.okFrom.treeHash)) this.#setOkFrom(r.id, undefined);
      if (entry?.heldAt !== undefined && r.treeHash === prev?.treeHash) {
        // The tree held back is here now (updated to the record's): the record applies again, its switches included.
        this.#pending.add(r.id);
        void this.#queue(r.id, () => this.#reconcile(r.id));
        continue;
      }
      // While the record's other tree is held back and this computer's tree hasn't moved since, its switches and scopes
      // go out under the record's tree: its own older tree is never sent over the newer one.
      const held = entry?.heldAt !== undefined && entry.heldAt === r.treeHash && prev !== undefined;
      // The record's own tree here: where it came from is the record's (each computer records its own install a little
      // differently: who, a found folder, a wrapped item), so only what the person changes here is read back. A tree
      // that moved on here is this computer's to send whole.
      const same = prev !== undefined && prev.source !== "bundled" && prev.treeHash === r.treeHash;
      const base = held || same ? withTreeOf(this.#derive(r, recs, prev, prev!.rank), prev!) : this.#derive(r, recs, prev, prev?.rank ?? next);
      const ok = this.#okOf(r, entry, prev, held);
      const v: SyncedPlugin = ok === undefined ? base : { ...base, ok };
      if (prev === undefined) next += 1;
      const here = entry?.here === true;
      if (prev !== undefined && canonicalJson(prev) === canonicalJson(v)) {
        if (!here && !held) this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [r.id]: this.#keep(r.id, { value: prev, here: true }) } });
        this.#applyTicks(r.id);
        continue;
      }
      this.#write(r.id, v, held ? entry!.heldAt : undefined);
      this.#applyTicks(r.id);
    }
  }

  /** The OK the record carries, as this computer writes it: the record's own while it is for the record's tree (a switch
   *  flipped here never rewrites who OK'd it, and two computers never trade the device back and forth); this computer's
   *  OK for its tree when the record has none (its device the computer a carried OK came from, else this one). A tree
   *  held back here carries only the record's: this computer's OK for its older tree is never sent over the newer one.
   *  A refusal or a waiting card here strips nothing. */
  #okOf(r: PluginRecord, entry: SyncedListFile["plugins"][string] | undefined, prev: SyncedPlugin | undefined, held: boolean): SyncedPlugin["ok"] {
    if (held) return prev?.ok;
    const t = r.treeHash;
    if (t === undefined || r.source === "bundled") return undefined;
    if (prev?.ok?.treeHash === t) return prev.ok;
    if (!okdHere(r) || r.state === "refused") return undefined;
    const from = entry?.okFrom;
    return { treeHash: t, device: from !== undefined && from.treeHash === t ? from.device : this.#o.self().device };
  }

  /** The record of a plugin held here, as its folder and the user's switches show it now. */
  #derive(r: PluginRecord, recs: readonly PluginRecord[], prev: SyncedPlugin | undefined, rank: number): SyncedPlugin {
    const kids = recs.filter((c) => c.parent === r.id);
    const switches: Record<string, boolean> = {};
    for (const c of kids) if (!hereAlone(c)) switches[c.id] = c.enabled;
    for (const x of [r, ...kids]) if (x.parts !== undefined) switches[`${x.id}${APP_PARTS_SUFFIX}`] = x.parts.app.enabled;
    const scopes: Record<string, Scope> = {};
    for (const x of [r, ...kids]) {
      const s = this.#o.registry.scopeOverride(x.id);
      if (s !== undefined) scopes[x.id] = s;
    }
    const places: Record<string, PluginPlace> = {};
    for (const x of [r, ...kids]) {
      const p = this.#o.registry.placeChoice(x.id);
      if (p !== undefined) places[x.id] = p;
    }
    const p: PluginProvenance = r.provenance;
    const ownVersion = (r.manifest as { version?: unknown } | undefined)?.version;
    const source = r.source === "bundled" || r.source === "index" || r.source === "npm" || r.source === "wrapped" ? r.source : "local";
    const by = p.by === "user-app" || p.by === "user-terminal" || p.by === "bot" || p.by === "plugin" ? p.by : undefined;
    return {
      // Rebuild every known field, especially approvals. Only additions this build
      // doesn't interpret ride through a switch change or a new tree verbatim.
      ...Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => !Object.hasOwn(SyncedPluginSchema.shape, k))),
      v: 1, source, enabled: r.enabled, rank,
      // The manifest's own version, never the registry's stand-in for one it leaves out (an install checks it).
      ...(source !== "bundled" && typeof ownVersion === "string" && SemverVersion.safeParse(ownVersion).success ? { version: ownVersion } : {}),
      ...(source !== "bundled" && r.treeHash !== undefined ? { treeHash: r.treeHash } : {}),
      ...(p.index !== undefined ? { index: { url: p.index.url, version: p.index.version } } : {}),
      ...(p.npm !== undefined ? { npm: { name: p.npm.name, version: p.npm.version } } : {}),
      ...(by !== undefined ? { by } : {}),
      ...(p.bot !== undefined ? { bot: p.bot } : {}),
      ...(p.plugin !== undefined ? { plugin: p.plugin } : {}),
      ...(p.wanted !== undefined ? { wanted: p.wanted } : {}),
      ...(p.wrapped !== undefined ? { wrappedFrom: p.wrapped.from } : {}),
      ...(Object.keys(switches).length > 0 ? { switches } : {}),
      ...(Object.keys(scopes).length > 0 ? { scopes } : {}),
      ...(Object.keys(places).length > 0 ? { places } : {}),
      ...(prev?.computers !== undefined ? { computers: prev.computers } : {}),
      ...(prev?.optedOut !== undefined ? { optedOut: prev.optedOut } : {}),
    };
  }

  /** An entry as written, keeping the computer that sent the record here last. */
  #keep(id: string, e: SyncedListFile["plugins"][string]): SyncedListFile["plugins"][string] {
    const was = this.#file.plugins[id];
    return {
      ...Object.fromEntries(Object.entries(was ?? {}).filter(([k]) => !["value", "here", "heldAt", "from", "writer", "okFrom"].includes(k))),
      ...e,
      ...(was?.from !== undefined ? { from: was.from } : {}),
      ...(was?.writer !== undefined ? { writer: was.writer } : {}),
      ...(e.okFrom === undefined && was?.okFrom !== undefined ? { okFrom: was.okFrom } : {}),
    };
  }

  /** Where a record that arrived came from, as `apply` kept it: for a retry that has no arrival in hand. */
  #storedFrom(id: string): RecordFrom | undefined {
    const e = this.#file.plugins[id];
    const writer = e?.writer ?? e?.from;
    const via = e?.from ?? e?.writer;
    return writer !== undefined && via !== undefined ? { writer, via } : undefined;
  }

  /** The OK this computer holds for the plugin's tree because a record carried it, and the computer it came from (the
   *  Plugins page's "OK'd on <computer>"): only while the OK here is still for that tree, and never for a local OK. */
  okFromOf(id: string): string | undefined {
    const f = this.#file.plugins[id]?.okFrom;
    const r = this.#o.registry.get(id);
    if (f === undefined || r === undefined || !okdHere(r) || r.state === "refused" || r.okHash !== f.treeHash) return undefined;
    const name = this.#o.computer?.(f.device)?.name;
    // A line the page shows never breaks the plugin's detail: a computer this one no longer knows, or a name the protocol
    // doesn't take, leaves it out.
    return name !== undefined && ComputerName.safeParse(name).success ? name : undefined;
  }

  #setOkFrom(id: string, okFrom: { treeHash: string; device: string } | undefined): void {
    const e = this.#file.plugins[id];
    if (e === undefined || JSON.stringify(e.okFrom) === JSON.stringify(okFrom)) return;
    const { okFrom: _drop, ...rest } = e;
    this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: okFrom === undefined ? rest : { ...rest, okFrom } } });
  }

  #save(file: SyncedListFile): void {
    this.#file = file;
    this.#o.store.saveSynced?.(file);
  }

  /** A local change: kept and sent. `heldAt`: the record's tree is still held back here. */
  #write(id: string, value: SyncedPlugin, heldAt?: string): void {
    const v = SyncedPluginSchema.parse(value);
    this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, heldAt === undefined ? { value: v, here: true } : { value: v, heldAt }) } });
    void this.#stream?.changed(id);
  }

  /** A local removal: the record goes, and its delete is sent. */
  #forget(id: string): void {
    if (this.#file.plugins[id] === undefined) return;
    const plugins = { ...this.#file.plugins };
    delete plugins[id];
    this.#save({ ...this.#file, plugins });
    this.#problems.delete(id);
    this.#pending.delete(id);
    void this.#stream?.changed(id);
  }

  #queue(id: string, fn: () => Promise<void>): Promise<void> {
    const run = (this.#chains.get(id) ?? Promise.resolve()).then(fn, fn).catch((err: unknown) => {
      this.#o.log?.(`plugins sync: ${id}: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.#chains.set(id, run);
    void run.then(() => { if (this.#chains.get(id) === run) this.#chains.delete(id); });
    return run;
  }

  #problem(id: string, why: string): void {
    this.#problems.set(id, why);
    this.#o.log?.(`plugins sync: ${id} wasn't applied here: ${why}`);
    this.#o.show?.(id, why);
    try {
      const here = this.#o.registry.get(id) !== undefined;
      this.#o.notices?.add({ kind: "plugin-sync", text: `The plugin ${id} from your other environment wasn't ${here ? "updated" : "added"} here: ${why}`, where: { folder: `plugins/${id}` } });
    } catch {
      // A notice that can't be kept never stops the list.
    }
  }

  /** Brings this computer in line with the record (an install pinned to its tree, its switches, its place). */
  async #reconcile(id: string, arrived?: RecordFrom): Promise<void> {
    const e = this.#file.plugins[id];
    if (e === undefined) {
      this.#pending.delete(id);
      return;
    }
    const from = arrived ?? this.#storedFrom(id);
    this.#waiting.delete(id);
    const v = e.value;
    const r0 = this.#o.registry.get(id);
    this.#applying.add(id);
    this.#leftAt.delete(id);
    try {
      if (v.optedOut?.includes(this.#o.self().device) === true) {
        // Opted out here: nothing of it is installed on this computer, and one that is goes (its data kept). The record
        // stays in the list, not in place here, so this removal is never sent as the plugin's.
        this.#problems.delete(id);
        if (!this.#stale(id, v)) this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v }) } });
        if (r0 !== undefined && r0.source !== "bundled" && !r0.dev) await this.#removeHere(id);
        return;
      }
      let r = this.#o.registry.get(id);
      if (r?.dev === true) {
        // A development folder stands over the id here: it never syncs, and the record waits until it goes.
        this.#problem(id, "a development folder of this environment stands in for it here; it applies once that folder is removed");
        return;
      }
      if (v.source === "bundled") {
        if (r === undefined || r.source !== "bundled") {
          this.#problem(id, "it comes with a newer MOSS than this environment's; it applies once MOSS here is updated");
          return;
        }
      } else if (r === undefined) {
        r = await this.#install(id, v, from);
        if (r === undefined) return;
      } else if (r.treeHash !== v.treeHash) {
        // Another tree than this computer's (an update made on another computer): put in place when the record carries an
        // OK for it that counts here; else, or when that can't be done now, held back with this computer's tree as it is.
        // Its switches and scopes still apply.
        if (!(await this.#follow(id, r, v, from))) return;
        r = this.#o.registry.get(id);
      }
      // A newer record arrived while this one was being applied: its own apply (queued behind this) settles it; this
      // one's values are never written over it. The record's switches go in before its OK counts, so a plugin the person
      // switched off elsewhere never turns on here for a moment.
      if (this.#stale(id, v)) return;
      this.#applySwitches(id, v);
      await this.#countOk(id, v);
      if (this.#stale(id, v)) return;
      this.#problems.delete(id);
      this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v, here: true }) } });
    } finally {
      this.#pending.delete(id);
      this.#applying.delete(id);
      this.#leftAt.delete(id);
      this.#applyOrder();
    }
    this.#applyTicks(id);
    // What can't take the record's values here (a switch MOSS's own plugin keeps) is read back and sent as it is.
    this.refreshLocal();
  }

  /** The entry holds a newer record than `v` (one arrived while `v` was being applied). */
  #stale(id: string, v: SyncedPlugin): boolean {
    return this.#file.plugins[id]?.value !== v;
  }

  #applySwitches(id: string, v: SyncedPlugin): void {
    const reg = this.#o.registry;
    const theirs = this.#noteTheirs(id);
    const mine = (x: string, what: string) => !theirs.has(`${x}\0${what}`);
    if (mine(id, "on")) reg.setSwitches(id, { enabled: v.enabled });
    for (const [k, on] of Object.entries(v.switches ?? {})) {
      if (k.endsWith(APP_PARTS_SUFFIX)) {
        const owner = k.slice(0, -APP_PARTS_SUFFIX.length);
        if ((owner === id || parentOf(owner) === id) && mine(owner, "app")) reg.setSwitches(owner, { appParts: on });
      } else if (parentOf(k) === id && mine(k, "on") && !hereAlone(reg.get(k))) reg.setSwitches(k, { enabled: on });
    }
    for (const x of [id, ...reg.list().filter((c) => c.parent === id).map((c) => c.id)]) {
      const want = v.scopes?.[x] ?? null;
      if (mine(x, "scope") && (reg.scopeOverride(x) ?? null) !== want) reg.setScopeOverride(x, want);
      const place = v.places?.[x] ?? null;
      if (mine(x, "place") && (reg.placeChoice(x) ?? null) !== place) reg.setPlaceChoice(x, place);
    }
    this.#leftAt.set(id, { fields: this.#switchesHere(id), theirs });
  }

  /** While `id` is applied: the switches and scopes changed since this list last left them, added to the person's. A part
   *  that wasn't there then (one an update adds) is none of them. */
  #noteTheirs(id: string): Set<string> {
    const left = this.#leftAt.get(id);
    if (left === undefined) return new Set();
    for (const [k, now] of this.#switchesHere(id)) if (left.fields.has(k) && left.fields.get(k) !== now) left.theirs.add(k);
    return left.theirs;
  }

  /** A plugin's switches and scopes here, its parts' included, each by `<id>\0on|app|scope|place`. */
  #switchesHere(id: string): Map<string, string> {
    const reg = this.#o.registry;
    const out = new Map<string, string>();
    for (const x of [id, ...reg.list().filter((c) => c.parent === id).map((c) => c.id)]) {
      const r = reg.get(x);
      out.set(`${x}\0on`, JSON.stringify(r?.enabled));
      out.set(`${x}\0app`, JSON.stringify(r?.parts?.app?.enabled));
      out.set(`${x}\0scope`, JSON.stringify(reg.scopeOverride(x) ?? null));
      out.set(`${x}\0place`, JSON.stringify(reg.placeChoice(x) ?? null));
    }
    return out;
  }

  /** The list's order, by rank then id, as the registry's. */
  #applyOrder(): void {
    const ids = Object.entries(this.#file.plugins).sort(([a, x], [b, y]) => x.value.rank - y.value.rank || (a < b ? -1 : a > b ? 1 : 0)).map(([id]) => id);
    this.#o.registry.reorder(ids);
  }

  /** The record's computers for this computer's local servers: a server named for this computer is ticked here only once
   *  the plugin's tree is OK'd HERE; one not named is unticked here. */
  #applyTicks(id: string): void {
    const ticks = this.#o.ticks;
    const v = this.#file.plugins[id]?.value;
    if (ticks === undefined || v?.computers === undefined) return;
    const self = this.#o.self().name;
    for (const [pid, targets] of Object.entries(v.computers)) {
      const r = this.#o.registry.get(pid);
      if (r === undefined) continue;
      const okd = okdHere(r);
      for (const [target, names] of Object.entries(targets)) {
        if (target === "*") continue;
        const key = pluginMcpServerKey(pid, target, r.source === "bundled");
        if (key === undefined) continue;
        const on = names.includes(self);
        if (on && !okd) continue;
        if (this.#ticked.get(key) === on) continue;
        try {
          ticks.set(key, on);
          this.#ticked.set(key, on);
        } catch (err) {
          this.#o.log?.(`plugins sync: ${key} couldn't be ${on ? "ticked" : "unticked"} here: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  async #removeHere(id: string): Promise<void> {
    const r = this.#o.registry.get(id);
    if (r === undefined || r.source === "bundled" || r.dev) return;
    if (this.#o.remove === undefined) {
      this.#problem(id, "it was removed on another environment, and removing it here isn't wired on this environment");
      return;
    }
    this.#applying.add(id);
    try {
      await this.#o.remove(id);
    } catch (err) {
      this.#problem(id, `it was removed on another environment but couldn't be removed here: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.#applying.delete(id);
    }
  }

  /** The OK a record carries, if it counts here: for the record's own tree, named by one of the person's computers now
   *  that isn't this one, in a record written by one of them (this computer's own OK is the registry's state, never a record's). */
  #carried(id: string, v: SyncedPlugin): { device: string; name: string } | undefined {
    const ok = v.ok;
    if (ok === undefined || v.source === "bundled" || v.treeHash === undefined || ok.treeHash !== v.treeHash) return undefined;
    if (ok.device === this.#o.self().device) return undefined;
    // Both the computer the OK names and the computer that wrote the record must be the person's computers NOW: a record a
    // computer wrote before it was revoked counts for nothing on a retry (a start, a computer coming back, an update asked for).
    const writer = this.#file.plugins[id]?.writer;
    if (writer === undefined || this.#o.computer?.(writer)?.paired !== true) return undefined;
    const c = this.#o.computer?.(ok.device);
    return c !== undefined && c.paired ? { device: ok.device, name: c.name } : undefined;
  }

  /** Counts a carried OK here: this computer holds the OK for the tree when the record carries one that counts
   *  (`#carried`) and the files here, hashed now from the folder on disk, are that tree and the registry reads the same.
   *  The same state a local OK writes (`approveCarried`), with no card, and where it came from kept for the Plugins page.
   *  A refusal given here for the tree stands. */
  async #countOk(id: string, v: SyncedPlugin): Promise<void> {
    const carried = this.#carried(id, v);
    const reg = this.#o.registry;
    const r = reg.get(id);
    if (carried === undefined || r === undefined || r.dev || r.source === "bundled" || r.parent !== undefined) return;
    if (okdHere(r) || r.state === "refused" || r.treeHash !== v.treeHash) return;
    let here: string;
    try {
      here = await folderTreeHash(r.folder);
    } catch {
      return;
    }
    if (here !== v.ok!.treeHash || here !== r.treeHash) return;
    const theirs = this.#noteTheirs(id);
    const answer = reg.approveCarried(id, here);
    // What the OK itself changes here is this list's doing, not the person's.
    if (this.#leftAt.has(id)) this.#leftAt.set(id, { fields: this.#switchesHere(id), theirs });
    if ((await answer) === "approved") this.#setOkFrom(id, { treeHash: here, device: carried.device });
  }

  /** Holds the record's tree back: this computer's tree stays, its switches and scopes still apply, and why is shown. */
  #holdBack(id: string, r: PluginRecord, v: SyncedPlugin, why: string): false {
    if (this.#stale(id, v)) return false;
    this.#applySwitches(id, v);
    this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v, heldAt: r.treeHash }) } });
    this.#problem(id, why);
    return false;
  }

  /** The plugin here is at another tree than the record's. True: the record's tree is in place now. False: held back (the
   *  reason shown), this computer's tree untouched and working. */
  async #follow(id: string, r: PluginRecord, v: SyncedPlugin, from?: RecordFrom): Promise<boolean> {
    const carried = this.#carried(id, v);
    const changed = `another environment has changed it${v.version !== undefined && v.version !== r.version ? ` (version ${v.version})` : ""}`;
    const mine = `this environment keeps ${r.version}`;
    if (carried === undefined) {
      // Nobody's OK for the new tree counts here: this computer's tree stays, and the message names the action that works.
      const how = v.source === "index" || v.source === "npm"
        ? "Update it here from Plugins › Updates"
        : "Update it here from Plugins › Updates: this environment copies the new version from the environment that changed it, and asks for your OK here";
      return this.#holdBack(id, r, v, `${changed}, and no OK for that change counts here yet; ${mine}. ${how}`);
    }
    if (this.#o.pinned?.(id) === true) {
      return this.#holdBack(id, r, v, `${changed}, and you OK'd that on ${carried.name}; it is pinned here, so ${mine} until you let it update`);
    }
    try {
      await this.#replaceTree(id, r, v, from);
    } catch (err) {
      const name = nameOf(r);
      if (err instanceof PeerOffline) {
        this.#waiting.set(id, new Set(err.devices));
        const who = this.#o.computer?.(err.devices[0]!)?.name ?? carried.name;
        return this.#holdBack(id, r, v, `${name} updates when ${who} is back`);
      }
      if (err instanceof TreeSwapped) {
        return this.#holdBack(id, r, v, `${changed}, and you OK'd that on ${carried.name}; its files are in place here, but reading them failed (${err.message}), so it may not run until that is fixed`);
      }
      return this.#holdBack(id, r, v, `${changed}, and you OK'd that on ${carried.name}, but it couldn't be put in place here, so ${mine}, which keeps working: ${err instanceof Error ? err.message : String(err)}`);
    }
    return true;
  }

  /** Puts the record's tree in the place of this computer's: staged as an install is (an index or npm plugin pinned to the
   *  tree, a local one copied over the link), its hash computed HERE from the staged files and checked against the record
   *  before anything moves; then swapped in (`replaceStaged`: the old folder comes back if the new one can't go in), and
   *  read. Any failure leaves the old tree in place. A development folder never gets here. Throws `PeerOffline` when the
   *  computers a local tree is copied from are all off. */
  async #replaceTree(id: string, r: PluginRecord, v: SyncedPlugin, from?: RecordFrom): Promise<void> {
    const want = v.treeHash!;
    const reg = this.#o.registry;
    const pluginsDir = join(this.#o.home, "plugins");
    const os = this.#o.os;
    const stage = newStage(installStagingDir(this.#o.home));
    try {
      const { root, prov } = await this.#fetchTree(id, v, from, stage.dir, pluginsDir);
      const checked = await validatePluginFolder(root, ...(os ? [{ os }] : []));
      if (!checked.ok || checked.plugin === undefined || checked.treeHash === undefined) {
        throw new ContractError("invalid", "the new version isn't a valid plugin");
      }
      if (checked.plugin.id !== id) throw new ContractError("invalid", `the new version is ${JSON.stringify(checked.plugin.id)}, not ${id}`);
      if (checked.treeHash !== want) throw new ContractError("invalid", `its tree hash here (${checked.treeHash}) isn't the one the synced list names (${want}), so it wasn't put in place`);
      if (v.version !== undefined && manifestVersion(root) !== v.version) throw new ContractError("invalid", `the copy says it is version ${JSON.stringify(manifestVersion(root) ?? null)}, not ${v.version}`);
      if (reg.get(id)?.dev === true) throw new ContractError("conflict", "a development folder of this environment stands in for it");
      // The record's switches go in before the new tree does, so a plugin switched off elsewhere never runs the new tree.
      this.#applySwitches(id, v);
      await replaceStaged(root, { pluginsDir, ...(os ? { os } : {}) }, id);
    } finally {
      stage.done();
    }
    // The new tree is in the plugin's folder now: whatever fails from here, the old tree is no longer what is there.
    try {
      // Read as the new tree: an index or npm update moves the plugin's provenance with it.
      if (v.source === "index" || v.source === "npm") {
        const { index: _i, npm: _n, ...kept } = r.provenance;
        await this.#o.folders.updated(id, want, { ...kept, ...(v.source === "index" && v.index !== undefined ? { index: { url: v.index.url, version: v.index.version } } : {}), ...(v.source === "npm" && v.npm !== undefined ? { npm: { name: v.npm.name, version: v.npm.version } } : {}) });
      } else {
        await this.#o.folders.refresh(join(pluginsDir, id));
      }
      // A part this update adds that has code or asks for something new isn't OK'd by the read (it asks again): its switch goes on
      // here, before `#countOk` grants the carried OK, so it never runs on its default. A data-only part the read OK'd with its
      // parent may sit on its default until this line; nothing runs in it, and it ends off.
      this.#applySwitches(id, v);
      await this.#countOk(id, v);
      const now = reg.get(id);
      const carried = this.#carried(id, v);
      // The new tree went in on a carried OK: it is OK'd here (by the registry's carry-over or by `#countOk`) because of it.
      if (carried !== undefined && now !== undefined && okdHere(now) && now.treeHash === want) this.#setOkFrom(id, { treeHash: want, device: carried.device });
      // Not OK'd (no OK for it counts here): its own OK card, as a new install's.
      if (now?.state === "found") await reg.installed(id, "app");
    } catch (err) {
      throw new TreeSwapped(err instanceof Error ? err.message : String(err));
    }
  }

  /** The record's tree staged under `stageDir`: an index or npm plugin fetched from its source (the index entry's hash or
   *  the package's own, then the caller's check of the tree hash), a local one copied from the computer that wrote the
   *  record, else the one that passed it on. Throws with the reason. */
  async #fetchTree(id: string, v: SyncedPlugin, from: RecordFrom | undefined, stageDir: string, _pluginsDir: string): Promise<{ root: string; prov: { index?: NonNullable<PluginProvenance["index"]>; npm?: NonNullable<PluginProvenance["npm"]> } }> {
    const want = v.treeHash!;
    if (v.source === "index" || v.source === "npm") {
      const client = this.#o.indexes;
      if (client === undefined) throw new Error("this environment has no index client, so it can't be fetched");
      if (v.source === "index") {
        if (v.index === undefined) throw new Error("its record names no index");
        // The index the record names, read once for this install: it isn't added to this computer's indexes.
        let entry: { version: string; hash: string; url: string } | undefined;
        try {
          const file = IndexClient.parse(await client.fetchBytes(v.index.url, INDEX_MAX_BYTES));
          entry = file.plugins.find((p) => p.id === id)?.versions.find((x) => x.version === v.index!.version);
        } catch (err) {
          throw new Error(`its index (${v.index.url}) couldn't be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
        }
        if (entry === undefined) throw new Error(`its index no longer lists version ${v.index.version}`);
        if (entry.hash !== want) throw new Error(`its index lists another tree for version ${v.index.version} (${entry.hash}) than the synced list names (${want}), so it wasn't installed`);
        return { root: await stageIndexVersion(client, id, entry, stageDir), prov: { index: { url: v.index.url, version: v.index.version } } };
      }
      if (v.npm === undefined) throw new Error("its record names no npm package");
      const meta = npmVersionOf(await npmMetadata(client, v.npm.name), v.npm.name, v.npm.version);
      return { root: await stageNpmVersion(client, v.npm.name, meta, stageDir), prov: { npm: { name: v.npm.name, version: v.npm.version } } };
    }
    if (this.#o.copyFrom === undefined || from === undefined) throw new Error("it is a local plugin, and copying it from your other environment isn't available on this one yet");
    // From the computer that wrote the record, else the one that passed it on.
    const peers = [...new Set([from.writer, from.via])];
    let copied: string | undefined;
    let last: unknown;
    let offline = 0;
    const offlinePeers: string[] = [];
    for (const peer of peers) {
      try {
        copied = await this.#o.copyFrom({ id, treeHash: want, from: peer, into: join(stageDir, peer) });
        break;
      } catch (err) {
        last = err;
        if ((err as { code?: unknown } | null)?.code === "offline") {
          offline += 1;
          offlinePeers.push(peer);
        }
      }
    }
    if (copied === undefined) {
      const why = last instanceof Error ? last.message : "it couldn't be copied from your other environment";
      if (offline === peers.length) throw new PeerOffline(why, peers);
      // Another computer answered (the tree isn't there, another tree): what is wrong is shown; a computer that was off is
      // still waited for, so its return tries again.
      if (offline > 0) this.#waiting.set(id, new Set(offlinePeers));
      throw last instanceof Error ? last : new Error(why);
    }
    return { root: copied, prov: {} };
  }

  /** A local (not index or npm) plugin held back from another computer's tree, which `updateHeld` brings in. */
  #heldLocal(id: string, e: SyncedListFile["plugins"][string], r: PluginRecord): boolean {
    return e.heldAt !== undefined && e.heldAt === r.treeHash && e.value.treeHash !== undefined && e.value.treeHash !== r.treeHash
      && e.value.source !== "index" && e.value.source !== "npm" && e.value.source !== "bundled" && !r.dev && r.parent === undefined && id === r.id;
  }

  /** The local plugins held back from another computer's version (what `plugin.update` offers for them). */
  heldLocal(): { id: string; from: string; to: string }[] {
    const out: { id: string; from: string; to: string }[] = [];
    for (const [id, e] of Object.entries(this.#file.plugins)) {
      const r = this.#o.registry.get(id);
      if (r !== undefined && this.#heldLocal(id, e, r)) out.push({ id, from: r.version, to: e.value.version ?? "?" });
    }
    return out;
  }

  /** The person's update of a plugin held back here (`plugin.update` on a local plugin): the record's tree is copied from
   *  the computer that wrote it (else the one that passed it on), hash-checked here, and put in place; its OK is this
   *  computer's own, on its own card, unless the record carries one that counts. Throws the reason. */
  async updateHeld(id: string): Promise<{ from: string; to: string }> {
    const e = this.#file.plugins[id];
    const r = this.#o.registry.get(id);
    if (e === undefined || r === undefined || !this.#heldLocal(id, e, r)) throw new ContractError("refused", `${id} isn't held back from another environment's version`);
    const v = e.value;
    const from = this.#storedFrom(id);
    let failed: unknown;
    await this.#queue(id, async () => {
      this.#applying.add(id);
      try {
        await this.#replaceTree(id, r, v, from);
      } catch (err) {
        failed = err;
      } finally {
        this.#applying.delete(id);
      }
    });
    if (failed !== undefined) {
      if (failed instanceof PeerOffline) throw new ContractError("offline", `${nameOf(r)} updates when ${this.#o.computer?.(failed.devices[0]!)?.name ?? "the environment that changed it"} is back`);
      // The new files went in before the failure: the old tree is gone from there, and the message says so.
      if (failed instanceof TreeSwapped) throw new ContractError("failed", `the new files are already in place here, but reading them failed (${failed.message}), so ${nameOf(r)} may not run until that is fixed`);
      throw new ContractError("failed", failed instanceof Error ? failed.message : String(failed));
    }
    // The tree is here now: the record applies as it does when a held tree is updated by hand (its switches, its place).
    void this.#queue(id, () => this.#reconcile(id));
    return { from: r.version, to: v.version ?? "?" };
  }

  /** A link to `device` came up: a plugin that waits for that computer (an update it couldn't copy while it was off) is
   *  tried again. */
  peerBack(device: string): void {
    for (const [id, on] of this.#waiting) if (on.has(device)) void this.#queue(id, () => this.#reconcile(id));
  }

  /** Installs a record's plugin here from its source, pinned to its tree hash; it lands found, waiting for this
   *  computer's OK card unless the record carries an OK that counts here. Undefined (and the reason shown) when it can't be. */
  async #install(id: string, v: SyncedPlugin, from?: RecordFrom): Promise<PluginRecord | undefined> {
    if (v.treeHash === undefined) {
      this.#problem(id, "its record names no tree hash, so what to install can't be checked");
      return undefined;
    }
    const want = v.treeHash;
    const reg = this.#o.registry;
    const target: InstallTarget = {
      pluginsDir: join(this.#o.home, "plugins"), stagingDir: installStagingDir(this.#o.home),
      ...(this.#o.os ? { os: this.#o.os } : {}),
      taken: (pid) => reg.get(pid) !== undefined,
    };
    const pinned = {
      id,
      check: (_got: string, treeHash: string) => {
        if (treeHash !== want) throw new ContractError("invalid", `its tree hash here (${treeHash}) isn't the one the synced list names (${want}), so it wasn't installed`);
      },
    };
    const by = v.by ?? "user-app";
    const asker = {
      ...(v.bot !== undefined ? { bot: v.bot } : {}), ...(v.plugin !== undefined ? { plugin: v.plugin } : {}), ...(v.wanted !== undefined ? { wanted: v.wanted } : {}),
      // A wrapped plugin's OK card here says what it was made from, as on the computer that wrapped it.
      ...(v.wrappedFrom !== undefined ? { wrapped: { from: v.wrappedFrom } } : {}),
    };
    // A bot's or a plugin's install names who asked; without the name, it is the person's.
    const who: "user-app" | "user-terminal" | "bot" | "plugin" = (by === "bot" && v.bot === undefined) || (by === "plugin" && v.plugin === undefined) ? "user-app" : by;
    const stage = newStage(target.stagingDir);
    try {
      const { root, prov } = await this.#fetchTree(id, v, from, stage.dir, target.pluginsDir);
      await installStaged(root, target, { ...pinned, ...(v.version === undefined ? {} : { version: v.version }), from: { ...prov } });
      await this.#o.folders.installed(id, who, { ...asker, ...prov });
    } catch (err) {
      return this.#refuse(id, err instanceof Error ? err.message : String(err));
    } finally {
      stage.done();
    }
    if (reg.get(id) === undefined) return this.#refuse(id, "it was copied in but isn't found");
    // The record's OK counts here when it names this very tree and one of the person's computers; else this computer's
    // own OK card (a record's OK on a computer that isn't one of theirs is never one here).
    this.#applySwitches(id, v);
    await this.#countOk(id, v);
    if (reg.get(id)?.state === "found") await reg.installed(id, "app");
    return reg.get(id);
  }

  #refuse(id: string, why: string): undefined {
    this.#problem(id, why);
    return undefined;
  }
}
