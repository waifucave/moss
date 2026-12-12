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
// Never in a record: an OK, a refusal or a held card (the rule in `state.ts`'s header: an OK is given on a computer for a
// tree, so a record from another computer is never an OK here); development folders (`moss plugin dev`), which are this
// computer's; pins (`plugin.pin`, this computer's record); data folders; OK snapshots; the adult confirmation; a
// plugin's secrets (the keys' own sync); the paths a wrapped server reads on the computer that wrapped it.
//
// Applying a record that arrives (`apply`):
// * from an index or npm: installed here from its source PINNED to the record's tree hash, through the same staging,
//   validation and folder read as `plugin.install`; a hash that doesn't match is refused, nothing is installed, and the
//   reason is kept and shown (`problems`, `show`). It lands `found`: it waits for THIS computer's own OK card.
// * a local plugin (wrapped, hand-made, bot-written) has no source to fetch: its tree is copied over the link from the
//   computer that wrote the record, else the one that passed it on (`copyFrom`, `sync/plugin-copy.ts`), checked against
//   the record's tree hash the same way; without `copyFrom`, it waits, shown.
// * bundled: already on every computer; only its switches apply.
// * a plugin already here at another tree: held, shown (an update is the user's click on this computer, §5.1).
// * a device in its `optedOut`: nothing is installed here.
// * a delete: the plugin is removed here as `plugin.remove` removes it, its data folder kept (`remove`).
// What can't be applied is kept (`problems`) and posted as an engine notice (`notices`, kind `plugin-sync`). `apply`
// returns at once: the install or removal runs after it, one at a time per plugin.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { APP_PARTS_SUFFIX, DeviceId, SemverVersion, TopPluginId, topPluginIdOf, type PluginProvenance, type Scope } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { PluginRecord } from "../contracts/plugin-registry";
import { parentOf } from "../contracts/plugin-registry-rules";
import { pluginMcpServerKey } from "../runtime-sdk/turn-loop/plugin-mcp";
import { installStaged, installStagingDir, newStage, type InstallTarget } from "./install-folder";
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
  for (const k of ["source", "version", "treeHash", "index", "npm", "by", "bot", "plugin", "wrappedFrom"] as const) {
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
  folders: Pick<PluginFolders, "installed">;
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
  /** Shows the person why a record didn't apply here (a hash that doesn't match, a copy that failed). */
  show?: (pluginId: string, why: string) => void;
  /** The engine's notices (`engine-notices/store.ts`): each refusal is one there, per plugin. */
  notices?: { add(input: NoticeInput): unknown };
  log?: (line: string) => void;
}

/** Whether the plugin's current tree is OK'd on THIS computer (its own OK here, never a record's). */
export const okdHere = (r: Pick<PluginRecord, "okHash" | "treeHash">): boolean => r.okHash !== undefined && r.okHash === r.treeHash;

/** The synced plugin list on one computer: the `RecordSource` the stream reads and applies into. */
export class SyncedPluginList implements RecordSource<SyncedPlugin> {
  readonly #o: SyncedPluginListOptions;
  #file: SyncedListFile;
  #stream: RecordChanges | undefined;
  /** Records being applied here: their registry changes are the apply's own, never a local change to send back. */
  readonly #applying = new Set<string>();
  /** Records that arrived and aren't in place here yet (an install running or refused): left as they arrived. */
  readonly #pending = new Set<string>();
  readonly #problems = new Map<string, string>();
  /** Each record's work here runs one at a time. */
  readonly #chains = new Map<string, Promise<void>>();
  /** The ticks set here last, by server key, so a change is set once. */
  readonly #ticked = new Map<string, boolean>();
  #offs: (() => void)[] = [];

  constructor(o: SyncedPluginListOptions) {
    this.#o = o;
    this.#file = o.store.loadSynced?.() ?? { v: 1, plugins: {} };
  }

  /** Starts reading local changes into the list (`stream.changed` for each). At start, a plugin that was in place here
   *  and whose folder is gone was removed while MOSS was stopped: its delete is sent. */
  start(stream: RecordChanges): void {
    this.#stream = stream;
    for (const [id, e] of Object.entries(this.#file.plugins)) {
      if (e.here !== true || e.value.source === "bundled" || this.#o.registry.get(id) !== undefined) continue;
      if (existsSync(join(this.#o.home, "plugins", id))) continue;
      this.#forget(id);
    }
    this.#offs.push(this.#o.registry.watchRecords(() => this.refreshLocal()));
    this.refreshLocal();
    // What arrived before and isn't in place yet (an install cut short by a stop) is tried again.
    for (const id of Object.keys(this.#file.plugins)) if (this.#file.plugins[id]!.here !== true) void this.#queue(id, () => this.#reconcile(id));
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
    this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: { value, ...(was?.here === true ? { here: true as const } : {}), ...(was?.heldAt !== undefined ? { heldAt: was.heldAt } : {}), from: from.via } } });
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
    const recs = this.#o.registry.list();
    const tops = recs.filter((r) => r.parent === undefined);
    let next = Math.max(-1, ...Object.values(this.#file.plugins).map((e) => e.value.rank)) + 1;
    for (const r of tops) {
      if (r.dev || r.source === "dev") continue;
      if (this.#applying.has(r.id) || this.#pending.has(r.id)) continue;
      const entry = this.#file.plugins[r.id];
      const prev = entry?.value;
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
      const v = held || same ? withTreeOf(this.#derive(r, recs, prev, prev!.rank), prev!) : this.#derive(r, recs, prev, prev?.rank ?? next);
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

  /** The record of a plugin held here, as its folder and the user's switches show it now. */
  #derive(r: PluginRecord, recs: readonly PluginRecord[], prev: SyncedPlugin | undefined, rank: number): SyncedPlugin {
    const kids = recs.filter((c) => c.parent === r.id);
    const switches: Record<string, boolean> = {};
    for (const c of kids) switches[c.id] = c.enabled;
    for (const x of [r, ...kids]) if (x.parts !== undefined) switches[`${x.id}${APP_PARTS_SUFFIX}`] = x.parts.app.enabled;
    const scopes: Record<string, Scope> = {};
    for (const x of [r, ...kids]) {
      const s = this.#o.registry.scopeOverride(x.id);
      if (s !== undefined) scopes[x.id] = s;
    }
    const p: PluginProvenance = r.provenance;
    const ownVersion = (r.manifest as { version?: unknown } | undefined)?.version;
    const source = r.source === "bundled" || r.source === "index" || r.source === "npm" || r.source === "wrapped" ? r.source : "local";
    const by = p.by === "user-app" || p.by === "user-terminal" || p.by === "bot" || p.by === "plugin" ? p.by : undefined;
    return {
      v: 1, source, enabled: r.enabled, rank,
      // The manifest's own version, never the registry's stand-in for one it leaves out (an install checks it).
      ...(source !== "bundled" && typeof ownVersion === "string" && SemverVersion.safeParse(ownVersion).success ? { version: ownVersion } : {}),
      ...(source !== "bundled" && r.treeHash !== undefined ? { treeHash: r.treeHash } : {}),
      ...(p.index !== undefined ? { index: { url: p.index.url, version: p.index.version } } : {}),
      ...(p.npm !== undefined ? { npm: { name: p.npm.name, version: p.npm.version } } : {}),
      ...(by !== undefined ? { by } : {}),
      ...(p.bot !== undefined ? { bot: p.bot } : {}),
      ...(p.plugin !== undefined ? { plugin: p.plugin } : {}),
      ...(p.wrapped !== undefined ? { wrappedFrom: p.wrapped.from } : {}),
      ...(Object.keys(switches).length > 0 ? { switches } : {}),
      ...(Object.keys(scopes).length > 0 ? { scopes } : {}),
      ...(prev?.computers !== undefined ? { computers: prev.computers } : {}),
      ...(prev?.optedOut !== undefined ? { optedOut: prev.optedOut } : {}),
    };
  }

  /** An entry as written, keeping the computer that sent the record here last. */
  #keep(id: string, e: SyncedListFile["plugins"][string]): SyncedListFile["plugins"][string] {
    const from = this.#file.plugins[id]?.from;
    return from === undefined ? e : { ...e, from };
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
      this.#o.notices?.add({ kind: "plugin-sync", text: `The plugin ${id} from your other computer wasn't added here: ${why}`, where: { folder: `plugins/${id}` } });
    } catch {
      // A notice that can't be kept never stops the list.
    }
  }

  /** Brings this computer in line with the record (an install pinned to its tree, its switches, its place). */
  async #reconcile(id: string, from?: RecordFrom): Promise<void> {
    const e = this.#file.plugins[id];
    if (e === undefined) {
      this.#pending.delete(id);
      return;
    }
    const v = e.value;
    const r0 = this.#o.registry.get(id);
    this.#applying.add(id);
    try {
      if (v.optedOut?.includes(this.#o.self().device) === true) {
        // Opted out here: nothing of it is installed on this computer, and one that is goes (its data kept). The record
        // stays in the list, not in place here, so this removal is never sent as the plugin's.
        this.#problems.delete(id);
        this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v }) } });
        if (r0 !== undefined && r0.source !== "bundled" && !r0.dev) await this.#removeHere(id);
        return;
      }
      let r = this.#o.registry.get(id);
      if (r?.dev === true) {
        // A development folder stands over the id here: it never syncs, and the record waits until it goes.
        this.#problem(id, "a development folder of this computer stands in for it here; it applies once that folder is removed");
        return;
      }
      if (v.source === "bundled") {
        if (r === undefined || r.source !== "bundled") {
          this.#problem(id, "it comes with a newer MOSS than this computer's; it applies once MOSS here is updated");
          return;
        }
      } else if (r === undefined) {
        r = await this.#install(id, v, from);
        if (r === undefined) return;
      } else if (r.treeHash !== v.treeHash) {
        // Another tree than this computer's (an update made on another computer): held back until the person updates it
        // here. Its switches and scopes still apply; this computer's tree stays as it is.
        this.#applySwitches(id, v);
        this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v, heldAt: r.treeHash }) } });
        this.#problem(id, `another computer has version ${v.version ?? "?"} of it; this computer has ${r.version}. Update it here from Plugins`);
        return;
      }
      this.#applySwitches(id, v);
      this.#problems.delete(id);
      this.#save({ ...this.#file, plugins: { ...this.#file.plugins, [id]: this.#keep(id, { value: v, here: true }) } });
    } finally {
      this.#pending.delete(id);
      this.#applying.delete(id);
      this.#applyOrder();
    }
    this.#applyTicks(id);
    // What can't take the record's values here (a switch MOSS's own plugin keeps) is read back and sent as it is.
    this.refreshLocal();
  }

  #applySwitches(id: string, v: SyncedPlugin): void {
    const reg = this.#o.registry;
    reg.setSwitches(id, { enabled: v.enabled });
    for (const [k, on] of Object.entries(v.switches ?? {})) {
      if (k.endsWith(APP_PARTS_SUFFIX)) {
        const owner = k.slice(0, -APP_PARTS_SUFFIX.length);
        if (owner === id || parentOf(owner) === id) reg.setSwitches(owner, { appParts: on });
      } else if (parentOf(k) === id) reg.setSwitches(k, { enabled: on });
    }
    for (const x of [id, ...reg.list().filter((c) => c.parent === id).map((c) => c.id)]) {
      const want = v.scopes?.[x] ?? null;
      if ((reg.scopeOverride(x) ?? null) !== want) reg.setScopeOverride(x, want);
    }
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
      this.#problem(id, "it was removed on another computer, and removing it here isn't wired on this computer");
      return;
    }
    this.#applying.add(id);
    try {
      await this.#o.remove(id);
    } catch (err) {
      this.#problem(id, `it was removed on another computer but couldn't be removed here: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.#applying.delete(id);
    }
  }

  /** Installs a record's plugin here from its source, pinned to its tree hash; it lands found, waiting for this
   *  computer's OK card. Undefined (and the reason shown) when it can't be. */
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
      ...(v.bot !== undefined ? { bot: v.bot } : {}), ...(v.plugin !== undefined ? { plugin: v.plugin } : {}),
      // A wrapped plugin's OK card here says what it was made from, as on the computer that wrapped it.
      ...(v.wrappedFrom !== undefined ? { wrapped: { from: v.wrappedFrom } } : {}),
    };
    // A bot's or a plugin's install names who asked; without the name, it is the person's.
    const who: "user-app" | "user-terminal" | "bot" | "plugin" = (by === "bot" && v.bot === undefined) || (by === "plugin" && v.plugin === undefined) ? "user-app" : by;
    const stage = newStage(target.stagingDir);
    try {
      let root: string;
      let prov: { index?: NonNullable<PluginProvenance["index"]>; npm?: NonNullable<PluginProvenance["npm"]> } = {};
      if (v.source === "index" || v.source === "npm") {
        const client = this.#o.indexes;
        if (client === undefined) {
          this.#problem(id, "this computer has no index client, so it can't be fetched");
          return undefined;
        }
        if (v.source === "index") {
          if (v.index === undefined) return this.#refuse(id, "its record names no index");
          // The index the record names, read once for this install: it isn't added to this computer's indexes.
          let entry: { version: string; hash: string; url: string } | undefined;
          try {
            const file = IndexClient.parse(await client.fetchBytes(v.index.url, INDEX_MAX_BYTES));
            entry = file.plugins.find((p) => p.id === id)?.versions.find((x) => x.version === v.index!.version);
          } catch (err) {
            return this.#refuse(id, `its index (${v.index.url}) couldn't be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
          }
          if (entry === undefined) return this.#refuse(id, `its index no longer lists version ${v.index.version}`);
          if (entry.hash !== want) return this.#refuse(id, `its index lists another tree for version ${v.index.version} (${entry.hash}) than the synced list names (${want}), so it wasn't installed`);
          root = await stageIndexVersion(client, id, entry, stage.dir);
          prov = { index: { url: v.index.url, version: v.index.version } };
        } else {
          if (v.npm === undefined) return this.#refuse(id, "its record names no npm package");
          const meta = npmVersionOf(await npmMetadata(client, v.npm.name), v.npm.name, v.npm.version);
          root = await stageNpmVersion(client, v.npm.name, meta, stage.dir);
          prov = { npm: { name: v.npm.name, version: v.npm.version } };
        }
      } else {
        if (this.#o.copyFrom === undefined || from === undefined) {
          this.#problem(id, "it is a local plugin, and copying it from your other computer isn't available on this one yet");
          return undefined;
        }
        // From the computer that wrote the record, else the one that passed it on.
        let copied: string | undefined;
        let last: unknown;
        for (const peer of [...new Set([from.writer, from.via])]) {
          try {
            copied = await this.#o.copyFrom({ id, treeHash: want, from: peer, into: join(stage.dir, peer) });
            break;
          } catch (err) {
            last = err;
          }
        }
        if (copied === undefined) throw last instanceof Error ? last : new Error(`it couldn't be copied from your other computer`);
        root = copied;
      }
      await installStaged(root, target, { ...pinned, ...(v.version === undefined ? {} : { version: v.version }), from: { ...prov } });
      await this.#o.folders.installed(id, who, { ...asker, ...prov });
    } catch (err) {
      return this.#refuse(id, err instanceof Error ? err.message : String(err));
    } finally {
      stage.done();
    }
    const r = reg.get(id);
    if (r === undefined) return this.#refuse(id, "it was copied in but isn't found");
    // This computer's own OK card: the record's OK on another computer is never one here.
    if (r.state === "found") await reg.installed(id, "app");
    return reg.get(id);
  }

  #refuse(id: string, why: string): undefined {
    this.#problem(id, why);
    return undefined;
  }
}
