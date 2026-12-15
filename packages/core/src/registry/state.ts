// The registry's own records (spec §5.1, §8.5; review S8), in the fenced `plugins-state/` folder of the MOSS home:
// * `installed.json`: the synced list, in its order (which plugin keeps a clashing entry id or a namespace), with
//   each plugin's switch, source and who installed it, the tree hash last OK'd or refused, and development folders;
// * `oks/<id>.json`: what each OK'd tree held (`OkSnapshot`), so a later change can be told apart (§5.6);
// * `adult.json`: the user's confirmation that they are 18 or older (§5.7);
// * `indexes.json`: the indexes the user added (by URL), the plugins pinned here, updates coming up, and what a plugin
//   whose folder went left (`leftovers.ts`);
// * `synced.json`: the synced plugin list as this computer last wrote or received it (`synced-list.ts`): one record
//   per top-level plugin, the stream's values. Its records can carry the OK another computer gave (`ok`), but that never
//   decides what runs here: a computer counts it only after checking the files it holds (below), and what runs is
//   decided by `installed.json`. The entries also keep, beside each record, where an OK that was carried came from.
// A child's id names a file with `--` for its `/` (§5.1). Writes go through a temporary file and a rename.
//
// The rule a future sync of `installed.json` must keep (lane J's question; nothing syncs it yet): an OK is given on a
// computer for a tree. A record synced in from another computer is never an OK HERE: its `okHash` says what the user
// approved there, not on this computer, so it needs a per-computer "OK'd here" record of its own, and nothing that
// decides what runs (the registry's approval, the MCP ticks migration, `#okd`, `#runsHere`) may treat a synced-in
// record as approved. Only `approved: true` approves an input (`core.ts`): the bundled and development-folder paths,
// and the user's answer on the OK card; anything else, a record with no OK of its own here included, waits.
// The synced list (`synced-list.ts`) keeps this rule with one exception, the owner's word of 2026-12-12 ("carry the OK"): a
// record carries no refusal or held card, and one that arrives installs here as `found`, behind this computer's own OK
// card, UNLESS it carries the person's OK for the tree (`ok`: "OK'd for <tree hash> on <device>") from one of their
// computers now. Then, only if the files here hash (computed here, from the folder) to that tree, this computer writes
// the same OK a local one writes (`RegistryCore.approveCarried`); a different tree, or a revoked or unknown device,
// counts for nothing and the card still asks.
//
// The fence keeps sessions out of `plugins-state/`; past it (#197's review), each file is schema-checked and, with a key
// from the secret store, carries an HMAC-SHA256 over its name, its write counter and its body. The counters live in the
// secret store too (#197's check 2), so an edit made outside the registry, a file copied over another, or an older copy
// put back all fail closed: the records read as empty (every plugin asks for its OK again) and the adult confirmation
// as not given.
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { PluginProvenance as PluginProvenanceSchema, PluginSource as PluginSourceSchema, type PluginProvenance, type PluginSource } from "@waifucave/moss-protocol";
import { Scope as ScopeSchema, type Scope } from "@waifucave/moss-protocol";
import type { OkSnapshot } from "./changes";
import { SyncedListSchema, type SyncedListFile } from "./synced-schema";

export interface PluginState {
  /** The user's switch; absent until they set one. */
  enabled?: boolean;
  source?: PluginSource;
  provenance?: PluginProvenance;
  /** The tree hash the user last OK'd. */
  okHash?: string;
  /** The catalog revision that OK was given at (`GRANT_REVISION`); absent for one from before revisions were kept. */
  okRevision?: number;
  /** The tree hash the user refused; it stays off until its folder changes. */
  refusedHash?: string;
  /** A card-styling change waits for its OK (§5.5). */
  cardHeld?: boolean;
  /** Its parts beside its bot are switched off (§5.5, the owner's rule of November 14); absent, on. */
  appParts?: false;
  /** The user's override of its scope (`plugin.setScope`, §5.1); absent, the manifest's. */
  scope?: Scope;
}

export interface DevFolderState {
  path: string;
  /** Who added it: the user's own terminal, or the app (after its sealed card). */
  by: "cli" | "app";
  addedAt: number;
  /** It turns off after 24 hours unless renewed (§5.6). */
  expiresAt: number;
  /** When its plugin was last loaded again after a save in the folder (its tree changed); never before the first. */
  lastReloadAt?: number;
}

export interface RegistryStateFile {
  v: 1;
  /** Top-level ids and their children, in the synced list's order. */
  order: string[];
  plugins: Record<string, PluginState>;
  dev: DevFolderState[];
  /** The user's choice for each one-at-a-time point (§5.4 "One at a time"): the entry they picked in Settings. Kept
   *  while its plugin has a record here; absent, the point's default is the active one. */
  active?: Record<string, { pluginId: string; entryId: string }>;
}

/** An index the user added (§5.1): its https URL. */
export interface AddedIndex {
  url: string;
  addedAt: number;
}

export interface IndexesStateFile {
  v: 1;
  added: AddedIndex[];
  /** When each index was last fetched, by URL. */
  checked?: Record<string, number>;
  /** The plugins the user pinned to their version on this computer (`plugin.pin`): not offered updates. Local, never
   *  synced. */
  pinned?: string[];
  /** An update coming up (`indexes/update.ts`), by plugin id: the previous version's folder (a dot-name in the plugins
   *  folder), the tree hash it was OK'd under and its provenance, and the new tree's hash. Kept until the new tree is
   *  OK'd or refused, across restarts. */
  updating?: Record<string, { previous: string; treeHash: string; provenance: Record<string, unknown>; to: string }>;
  /** A plugin whose folder went without `plugin.remove`, by id (`leftovers.ts`): what it was, so what it left (keys,
   *  settings, data) is kept only for the same tree or source. */
  leftBy?: Record<string, LeftByRecord>;
}

export interface LeftByRecord {
  source: string;
  provenance: Record<string, unknown>;
  at: number;
  children: string[];
  treeHash?: string;
  okHash?: string;
}

export interface RegistryStore {
  load(): RegistryStateFile;
  save(state: RegistryStateFile): void;
  loadOk(id: string): OkSnapshot | undefined;
  saveOk(id: string, snapshot: OkSnapshot | undefined): void;
  adultConfirmed(): boolean;
  confirmAdult(at: number): void;
  /** The index records (`indexes.json`); a store without them keeps none (tests). */
  loadIndexes?(): IndexesStateFile;
  saveIndexes?(state: IndexesStateFile): void;
  /** The synced plugin list's values (`synced.json`, `synced-list.ts`); a store without them keeps none. */
  loadSynced?(): SyncedListFile;
  saveSynced?(state: SyncedListFile): void;
  /** Resolves once every write this store queued so far is on disk: a record that an action after it relies on at the
   *  next start (an update's `updating` before its renames, the carry before its file goes) is awaited there. */
  settled?(): Promise<void>;
}

export const emptyIndexesState = (): IndexesStateFile => ({ v: 1, added: [] });

export const emptyState = (): RegistryStateFile => ({ v: 1, order: [], plugins: {}, dev: [] });
const fileId = (id: string) => id.replace("/", "--");

// The records' writes are made off the main thread: a rename over the old file can wait on the disk for seconds (on ext4 it
// first writes the new file's data out, behind whatever else is being written), and it held a starting engine's event loop.
// Each file has one queue: a write lands after every earlier one to the same file, the newest queued text supersedes one
// still waiting (never one already being written), and a removal is queued the same way. Until a file's last queued write
// has landed, this process reads it from that text (`latestQueued`), so a read right after a write sees it. On disk it is
// the same as before: the text written to `<file>.tmp-<pid>` in the same folder, then renamed over the file, so a stop
// between the two leaves the old file whole. The engine's stop waits for them (`registryWritesSettled`).

/** What writes and renames a record's file: node:fs/promises, or a test's own. */
export interface RecordIo {
  mkdir(dir: string): Promise<unknown>;
  writeFile(file: string, text: string): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  remove(file: string): Promise<unknown>;
}
const fsIo: RecordIo = {
  mkdir: (dir) => mkdir(dir, { recursive: true }),
  writeFile: (file, text) => writeFile(file, text, { mode: 0o600 }),
  rename: (from, to) => rename(from, to),
  remove: (file) => rm(file, { force: true }),
};

/** One queued change to a file: its new text, or its removal (`undefined`); `landed` runs once it is on disk. */
interface QueuedWrite { text: string | undefined; landed: Array<() => void> }
interface FileQueue { running: Promise<void>; next: QueuedWrite | undefined; latest: QueuedWrite }
/** Every file with a write not yet landed, in this process (one map, so every store on the same folder reads the same). */
const queues = new Map<string, FileQueue>();

/** A file's newest queued change not yet landed: `{ text }` (undefined for a removal), or undefined when none is queued. */
export function latestQueued(path: string): { text: string | undefined } | undefined {
  const q = queues.get(path);
  return q === undefined ? undefined : { text: q.latest.text };
}

/** Puts `text` (or the file's removal) in its file's queue; `landed` runs once it, or a newer one that superseded it, is on disk. */
export function queueWrite(path: string, text: string | undefined, landed?: () => void, io: RecordIo = fsIo): void {
  const change: QueuedWrite = { text, landed: landed === undefined ? [] : [landed] };
  const q = queues.get(path);
  if (q !== undefined) {
    // A change still waiting is superseded: its `landed` runs when the newer one lands.
    if (q.next !== undefined) change.landed.unshift(...q.next.landed);
    q.next = change;
    q.latest = change;
    return;
  }
  const queue: FileQueue = { running: Promise.resolve(), next: undefined, latest: change };
  queues.set(path, queue);
  queue.running = (async () => {
    let current: QueuedWrite | undefined = change;
    while (current !== undefined) {
      try {
        if (current.text === undefined) await io.remove(path);
        else {
          await io.mkdir(dirname(path));
          const tmp = `${path}.tmp-${process.pid}`;
          await io.writeFile(tmp, current.text);
          await io.rename(tmp, path);
        }
        for (const fn of current.landed) try { fn(); } catch { /* a listener never stops the queue */ }
      } catch (err) {
        console.error(`plugins: a record couldn't be written (${(err as Error)?.message ?? String(err)}); the next write to it tries again`);
      }
      current = queue.next;
      queue.next = undefined;
    }
    queues.delete(path);
  })();
}

/** Resolves when every record write queued so far in this process has landed (the engine's stop; a test's read of the disk). */
export async function registryWritesSettled(): Promise<void> {
  while (queues.size > 0) await Promise.all([...queues.values()].map((q) => q.running));
}

function readJson<T>(path: string): T | undefined {
  // A write not yet landed is read from its text: this process sees its own writes at once.
  const queued = latestQueued(path);
  if (queued !== undefined) {
    if (queued.text === undefined) return undefined;
    try { return JSON.parse(queued.text) as T; } catch { return undefined; }
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

const StoredPlugin = z.object({
  enabled: z.boolean().optional(),
  source: PluginSourceSchema.optional(),
  provenance: PluginProvenanceSchema.optional(),
  okHash: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional(),
  okRevision: z.number().int().nonnegative().optional(),
  refusedHash: z.string().optional(),
  cardHeld: z.boolean().optional(),
  appParts: z.literal(false).optional(),
  scope: ScopeSchema.optional(),
});
const StateSchema = z.object({
  v: z.literal(1),
  order: z.array(z.string()),
  plugins: z.record(z.string(), StoredPlugin),
  dev: z.array(z.object({ path: z.string().min(1), by: z.enum(["cli", "app"]), addedAt: z.number(), expiresAt: z.number() })),
  active: z.record(z.string().max(256), z.object({ pluginId: z.string().min(1).max(200), entryId: z.string().min(1).max(256) })).optional(),
});
const Fingerprint = z.object({
  class: z.enum(["data", "web", "code"]), capabilities: z.array(z.string()), networkHosts: z.array(z.string()), helperPermissions: z.array(z.string()), botCode: z.array(z.string()).optional(),
  hookEvents: z.array(z.string()), fetchesCode: z.array(z.string()), addons: z.boolean(), adult: z.boolean(), runs: z.string(), defaults: z.string(),
  reaches: z.string(), dynamicHosts: z.boolean(), label: z.string().optional(), agentBackends: z.string().optional(), agentDefinitions: z.string().optional(),
  fillsDecl: z.string().optional(),
});
const OkSchema = z.object({
  okHash: z.string(),
  files: z.array(z.object({ path: z.string(), executable: z.boolean(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
  plugins: z.record(z.string(), Fingerprint),
  cards: z.string(),
  codePaths: z.array(z.string()), okLines: z.array(z.string().max(8000)).max(2000).optional(),
  fills: z.array(z.string().max(1000)).max(256).optional(),
});
const AdultSchema = z.object({ confirmedAt: z.number() });
// Not strict: a file an earlier build wrote (with its signed-index records: keys, accepted, overrides, removedBlocks)
// reads, those records dropped.
const IndexesSchema = z.object({
  v: z.literal(1),
  added: z.array(z.object({ url: z.string().url(), addedAt: z.number() })).max(64),
  checked: z.record(z.string(), z.number()).optional(),
  pinned: z.array(z.string().max(40)).max(10_000).optional(),
  leftBy: z.record(z.string(), z.object({
    source: z.string().max(32), provenance: z.record(z.string(), z.unknown()), at: z.number(), children: z.array(z.string().max(81)).max(1024),
    treeHash: z.string().max(80).optional(), okHash: z.string().max(80).optional(),
  })).optional(),
  updating: z.record(z.string(), z.object({
    previous: z.string().regex(/^\.[a-z0-9-]+\.previous-[0-9a-f]+$/), treeHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    provenance: z.record(z.string(), z.unknown()), to: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  })).optional(),
});

/** The file envelope: its body as written, and with a key, its write counter and the HMAC over both and its name. */
export interface Envelope {
  body: string;
  gen?: number;
  mac?: string;
}

/** The registry's own envelope tag: every file under `plugins-state/` is signed under it. */
const REGISTRY_ENVELOPE_TAG = "clover/plugin-registry/1";

/** The HMAC-SHA256 of one envelope: its tag (which kind of record it is), its file name, its write counter and its body.
 *  Exported for the engine's other signed records, each under a tag of its own, so one kind is never read as another. */
export function envelopeMac(macKey: Uint8Array, tag: string, name: string, gen: number, body: string): string {
  return createHmac("sha256", macKey).update(`${tag}\0${name}\0${gen}\0${body}`).digest("hex");
}

/** Whether `env`'s MAC is the one `envelopeMac` gives for it (a constant-time compare). */
export function envelopeMacMatches(macKey: Uint8Array, tag: string, name: string, env: Envelope): boolean {
  if (typeof env.body !== "string" || typeof env.gen !== "number") return false;
  const want = Buffer.from(envelopeMac(macKey, tag, name, env.gen, env.body), "hex");
  const got = Buffer.from(typeof env.mac === "string" ? env.mac : "", "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The records on disk, under `<mossHome>/plugins-state/`. With `macKey` (32 bytes from the secret store) every file
 *  is signed, and one whose MAC doesn't verify, or that fails its schema, reads as absent (`onTampered` says which). */
export interface RegistryStoreOptions {
  /** 32 bytes from the secret store; required where the daemon opens the registry (`openPluginRegistry`). */
  macKey?: Uint8Array;
  /** Each file's write counter, by its name under `plugins-state/`, as the secret store last kept them. */
  counters?: Record<string, number>;
  /** The counters after a write, for the secret store: said once the write is on disk, with only the counters of files
   *  whose writes landed, so the secret store's counter is never ahead of its file. */
  onCounters?: (counters: Record<string, number>) => void;
  /** The records' file writes; node:fs/promises unless a test gives its own. */
  io?: RecordIo;
  onTampered?: (file: string) => void;
}

// Keeps its old spelling on purpose: signed or derived state on disk carries this value over from the old install.
export function fileRegistryStore(stateDir: string, opts: RegistryStoreOptions = {}): RegistryStore {
  const installed = join(stateDir, "installed.json");
  const ok = (id: string) => join(stateDir, "oks", `${fileId(id)}.json`);
  const adult = join(stateDir, "adult.json");
  const indexes = join(stateDir, "indexes.json");
  const synced = join(stateDir, "synced.json");
  const counters: Record<string, number> = { ...(opts.counters ?? {}) };
  // The counters whose files are on disk: what the secret store is told.
  const landedCounters: Record<string, number> = { ...(opts.counters ?? {}) };
  const nameOf = (file: string) => relative(stateDir, file).split(sep).join("/");
  const mac = (name: string, gen: number, body: string) => envelopeMac(opts.macKey!, REGISTRY_ENVELOPE_TAG, name, gen, body);
  const write = (file: string, value: unknown) => {
    const body = JSON.stringify(value);
    let env: Envelope = { body };
    if (opts.macKey) {
      const name = nameOf(file);
      const gen = (counters[name] ?? 0) + 1;
      counters[name] = gen;
      env = { body, gen, mac: mac(name, gen, body) };
      queueWrite(file, `${JSON.stringify(env)}\n`, () => {
        if ((landedCounters[name] ?? 0) >= gen) return;
        landedCounters[name] = gen;
        opts.onCounters?.({ ...landedCounters });
      }, opts.io);
      return;
    }
    queueWrite(file, `${JSON.stringify(env)}\n`, undefined, opts.io);
  };
  const read = <T>(file: string, schema: z.ZodType<T>): T | undefined => {
    const env = readJson<Envelope>(file);
    if (env === undefined) return undefined;
    const bad = () => (opts.onTampered?.(file), undefined);
    if (typeof env !== "object" || env === null || typeof env.body !== "string") return bad();
    if (opts.macKey) {
      const name = nameOf(file);
      // The counter the secret store kept for this name: an older copy put back has an older one, and is refused. A
      // newer one is MOSS's own last write whose counter didn't reach the secret store before the core stopped (the
      // counter is kept after the file, `onCounters`): its MAC (below) says MOSS wrote it, so it is taken and its
      // counter adopted. No one without the key can write one ahead.
      const held = counters[name] ?? 0;
      if (typeof env.gen !== "number" || !Number.isSafeInteger(env.gen) || env.gen < 1 || env.gen < held) return bad();
      if (!envelopeMacMatches(opts.macKey, REGISTRY_ENVELOPE_TAG, name, env)) return bad();
      if (env.gen > held) {
        counters[name] = env.gen;
        landedCounters[name] = Math.max(landedCounters[name] ?? 0, env.gen);
        opts.onCounters?.({ ...landedCounters });
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(env.body);
    } catch {
      return bad();
    }
    const r = schema.safeParse(parsed);
    return r.success ? r.data : bad();
  };
  return {
    load() {
      return (read(installed, StateSchema) as RegistryStateFile | undefined) ?? emptyState();
    },
    save(state) {
      write(installed, state);
    },
    loadOk(id) {
      return read(ok(id), OkSchema) as OkSnapshot | undefined;
    },
    saveOk(id, snapshot) {
      if (snapshot === undefined) queueWrite(ok(id), undefined, undefined, opts.io);
      else write(ok(id), snapshot);
    },
    adultConfirmed() {
      return read(adult, AdultSchema) !== undefined;
    },
    confirmAdult(at) {
      write(adult, { confirmedAt: at });
    },
    loadIndexes() {
      return (read(indexes, IndexesSchema) as IndexesStateFile | undefined) ?? emptyIndexesState();
    },
    saveIndexes(state) {
      write(indexes, state);
    },
    loadSynced() {
      return (read(synced, SyncedListSchema) as SyncedListFile | undefined) ?? { v: 1, plugins: {} };
    },
    saveSynced(state) {
      write(synced, state);
    },
    settled: () => registryWritesSettled(),
  };
}

/** The records in memory, for tests. */
export function memoryRegistryStore(init: { adult?: boolean } = {}): RegistryStore & { state: RegistryStateFile; oks: Map<string, OkSnapshot> } {
  let adult = init.adult ?? false;
  let indexes = emptyIndexesState();
  let synced: SyncedListFile = { v: 1, plugins: {} };
  const store = {
    state: emptyState(),
    loadIndexes: () => structuredClone(indexes),
    saveIndexes: (s: IndexesStateFile) => void (indexes = structuredClone(s)),
    loadSynced: () => structuredClone(synced),
    saveSynced: (s: SyncedListFile) => void (synced = structuredClone(s)),
    oks: new Map<string, OkSnapshot>(),
    load: () => structuredClone(store.state),
    save: (s: RegistryStateFile) => void (store.state = structuredClone(s)),
    loadOk: (id: string) => store.oks.get(id),
    saveOk: (id: string, snap: OkSnapshot | undefined) => void (snap === undefined ? store.oks.delete(id) : store.oks.set(id, snap)),
    adultConfirmed: () => adult,
    confirmAdult: () => void (adult = true),
  };
  return store;
}
