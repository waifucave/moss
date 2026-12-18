// The model plugins' catalog build, kept across engine starts (`ModelPlugins`): the set `buildModelPluginSet` made, before
// the merge with the compiled catalog, in the engine's own run folder (`<home>/run/models/kept-catalog.json`, beside the
// catalog files and `described.json`), signed with the registry's key under a tag of its own (`registry/state.ts`'s
// envelope), so neither kind of record reads as the other.
//
// * The key is everything the build reads: each active `models` entry in the registry's order (the first entry to name a
//   provider keeps it), with its plugin id, ref, the install record's source and trust (`isBundledMoss`, from the record),
//   its folder, its installed tree (the record's tree hash, or its top plugin's) and the entry's value; the SDK catalog's
//   identity; this engine's version; the format number. A record is served only on its exact key.
// * An entry in a development folder, or with no tree hash, is read fresh on every build: the sha256 of its catalog's
//   bytes joins the key of the in-memory memo, and nothing is kept across starts while it is active.
// * A record that fails its signature, its parse, its format or its key is no record: the build runs in full.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { queuedText, queueFileWrite } from "../../file-writes";
import { topPluginIdOf } from "@waifucave/moss-protocol";
import { loadCatalog, type ModelEntry, type ModelPluginInput, type ModelPluginRefusal, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import type { PluginRegistry } from "../../contracts/plugin-registry";
import { envelopeMac, envelopeMacMatches, type Envelope } from "../../registry/state";
import { CORE_VERSION } from "../../version";
import { catalogPathOf, isBundledMoss, type ModelPluginSet, type ReadModelEntry } from "./load";

/** The kept build's file, in `<home>/run/models/`. */
export const KEPT_CATALOG_FILE = "kept-catalog.json";
/** Its envelope's tag: the registry's own files are signed under another. */
export const KEPT_CATALOG_TAG = "moss/model-plugins/kept-catalog/1";
/** The record's format; another is no record. */
export const KEPT_CATALOG_FORMAT = 1;
/** A kept build larger than this is not read (the bundled tree's is a few megabytes). */
const KEPT_CATALOG_MAX = 64 * 1024 * 1024;

let sdkIdentity: string | undefined;

/** The SDK catalog's identity: a digest of its catalog as loaded, once per process. */
/** Whether this process has made the SDK catalog's identity (`sdkCatalogIdentity` is then free). */
export function sdkCatalogIdentityMade(): boolean {
  return sdkIdentity !== undefined;
}

export function sdkCatalogIdentity(): string {
  sdkIdentity ??= createHash("sha256").update(JSON.stringify(loadCatalog())).digest("hex");
  return sdkIdentity;
}

/** What a build reads, as one key, and whether it may be kept across starts. */
export interface BuildInputs {
  key: string;
  /** False while an entry is in a development folder or has no tree hash. */
  keepable: boolean;
  /** Why it isn't keepable. */
  why?: string;
  /** The active entries. */
  count: number;
  /** The catalog files read for the key (the fresh entries'), by path: the build reuses them. */
  reads: Map<string, string>;
}

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
const nonEmpty = (s: unknown): string | undefined => (typeof s === "string" && s !== "" ? s : undefined);

/** What a key is made of before any catalog file is read: the active entries' parts in order, and which of them name a
 *  file the key needs the bytes of (a fresh entry's). Taken in one synchronous step with no file read. */
export interface InputsPlan {
  items: { part: unknown[]; path?: string }[];
  keepable: boolean;
  count: number;
}

/** The plan of the key of a build from `registry` now. Reads no file. */
export function planBuildInputs(registry: PluginRegistry): InputsPlan {
  const items: InputsPlan["items"] = [];
  let keepable = true;
  let count = 0;
  for (const c of registry.entries("models")) {
    if (c.state !== "active") continue;
    const record = registry.get(c.pluginId);
    if (record === undefined) continue;
    count++;
    const topId = topPluginIdOf(record.id);
    const top = topId !== record.id ? registry.get(topId) : undefined;
    const tree = nonEmpty(record.treeHash) ?? nonEmpty(top?.treeHash);
    const fresh = record.dev === true || top?.dev === true || tree === undefined;
    const part: unknown[] = [c.pluginId, c.ref ?? null, record.source, isBundledMoss(record), record.folder, tree ?? null, c.value];
    let path: string | undefined;
    if (fresh) {
      keepable = false;
      const catalog = (c.value as { catalog?: unknown }).catalog;
      path = typeof catalog === "string" ? catalogPathOf(record, catalog) : undefined;
    }
    items.push(path === undefined ? { part } : { part, path });
  }
  return { items, keepable, count };
}

/** The key and the reads of a plan whose files were read: `texts[i]` is item i's file, null when it is unreadable (or the item
 *  names none). The same key as the synchronous one for the same files. */
export function finishBuildInputs(plan: InputsPlan, texts: readonly (string | null)[], o: { engineVersion?: string; sdkIdentity?: string } = {}): BuildInputs {
  const reads = new Map<string, string>();
  const parts: unknown[] = [];
  plan.items.forEach((item, i) => {
    const part = [...item.part];
    if (item.path !== undefined) {
      const text = texts[i];
      if (typeof text === "string") {
        reads.set(item.path, text);
        part.push(hashOf(text));
      } else {
        part.push("unreadable");
      }
    }
    parts.push(part);
  });
  const key = hashOf(JSON.stringify([KEPT_CATALOG_FORMAT, o.engineVersion ?? CORE_VERSION, o.sdkIdentity ?? sdkCatalogIdentity(), parts]));
  return { key, keepable: plan.keepable, ...(plan.keepable ? {} : { why: "a plugin in a development folder or with no tree hash is read fresh" }), count: plan.count, reads };
}

/** The key of a build from `registry` now. Reads no catalog file but a fresh entry's. */
export function buildInputsOf(registry: PluginRegistry, readFile: (path: string) => string, o: { engineVersion?: string; sdkIdentity?: string } = {}): BuildInputs {
  const plan = planBuildInputs(registry);
  const texts = plan.items.map((item) => {
    if (item.path === undefined) return null;
    try {
      return readFile(item.path);
    } catch {
      return null;
    }
  });
  return finishBuildInputs(plan, texts, o);
}

/** Catalog files read at once, and files read between two turns of the event loop, in `readPlannedInputsAsync`. */
const INPUTS_AT_ONCE = 8;
const INPUTS_BATCH = 16;

/** The files a plan names, read asynchronously (a few at once, the loop given a turn after every few): `texts` for
 *  `finishBuildInputs`. */
export async function readPlannedInputsAsync(plan: InputsPlan, readFile: (path: string) => Promise<string>, o: { turn?: () => Promise<void> } = {}): Promise<(string | null)[]> {
  const turn = o.turn ?? (() => new Promise<void>((resolve) => { setImmediate(resolve); }));
  const texts: (string | null)[] = plan.items.map(() => null);
  const wanted = plan.items.flatMap((item, i) => (item.path === undefined ? [] : [i]));
  let next = 0;
  let done = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const at = next++;
      if (at >= wanted.length) return;
      const i = wanted[at]!;
      try {
        texts[i] = await readFile(plan.items[i]!.path!);
      } catch {
        texts[i] = null;
      }
      if (++done % INPUTS_BATCH === 0) await turn();
    }
  };
  await Promise.all(Array.from({ length: Math.min(INPUTS_AT_ONCE, wanted.length) }, () => lane()));
  return texts;
}

type Adapter = ModelPluginSet["adapters"] extends Map<string, infer A> ? A : never;

interface KeptBody {
  v: number;
  key: string;
  digest: string;
  catalog: WinterCatalog;
  adapters: [string, Adapter][];
  refused: ModelPluginRefusal[];
  /** The entries that made the set, by provider: their plugin id and ref. */
  byProvider: [string, string, string | null][];
}

export type KeptRead = { ok: true; body: KeptBody } | { ok: false; why: string; /** The key the record on disk holds, when it was read. */ onDisk?: string };

/** The kept build, if one is there for `key`. Never throws. */
export function readKeptCatalog(dir: string, macKey: Uint8Array, key: string): KeptRead {
  const path = join(dir, KEPT_CATALOG_FILE);
  let text: string;
  // A build kept in this run and not yet on disk is read from its queued text.
  const queued = queuedText(path);
  if (queued !== undefined) {
    if (queued.text === undefined) return { ok: false, why: "no kept build" };
    text = typeof queued.text === "string" ? queued.text : Buffer.from(queued.text).toString("utf8");
    if (Buffer.byteLength(text) > KEPT_CATALOG_MAX) return { ok: false, why: "the kept build is too large" };
  } else {
    try {
      if (statSync(path).size > KEPT_CATALOG_MAX) return { ok: false, why: "the kept build is too large" };
      text = readFileSync(path, "utf8");
    } catch {
      return { ok: false, why: "no kept build" };
    }
  }
  const failed = { ok: false as const, why: "the kept build failed its check" };
  let env: Envelope;
  try {
    env = JSON.parse(text) as Envelope;
  } catch {
    return failed;
  }
  if (env === null || typeof env !== "object" || !envelopeMacMatches(macKey, KEPT_CATALOG_TAG, KEPT_CATALOG_FILE, env)) return failed;
  let body: KeptBody;
  try {
    body = JSON.parse(env.body) as KeptBody;
  } catch {
    return failed;
  }
  if (body === null || typeof body !== "object" || body.v !== KEPT_CATALOG_FORMAT || typeof body.key !== "string") return failed;
  if (body.key !== key) return { ok: false, why: "the inputs changed since the kept build", onDisk: body.key };
  if (typeof body.digest !== "string" || body.catalog === null || typeof body.catalog !== "object" || !Array.isArray(body.adapters) || !Array.isArray(body.refused) || !Array.isArray(body.byProvider)) return failed;
  return { ok: true, body };
}

/** Keeps `set` as the build of `key` (signed, written through a temporary file and a rename, off the main thread:
 *  `file-writes.ts`). Resolves once it is on disk; rejects with a try's error (it stays queued and is tried again). */
export function writeKeptCatalog(dir: string, macKey: Uint8Array, key: string, set: ModelPluginSet): Promise<void> {
  const body: KeptBody = {
    v: KEPT_CATALOG_FORMAT,
    key,
    digest: set.digest,
    catalog: set.catalog,
    adapters: [...set.adapters],
    refused: set.refused,
    byProvider: [...set.byProvider].map(([provider, e]) => [provider, e.input.pluginId, e.input.ref ?? null]),
  };
  const text = JSON.stringify(body);
  const env: Envelope = { body: text, gen: 1, mac: envelopeMac(macKey, KEPT_CATALOG_TAG, KEPT_CATALOG_FILE, 1, text) };
  const path = join(dir, KEPT_CATALOG_FILE);
  return queueFileWrite(path, JSON.stringify(env), { tmp: (p) => `${p}.${process.pid}.tmp`, mode: 0o600, dirMode: 0o700, what: "model plugins: the kept catalog build" });
}

/** The set a kept build stands for, its entries taken from the registry now. An entry's parsed catalog (`input.catalog`)
 *  is read only when something touches it. */
export function setFromKept(body: KeptBody, registry: PluginRegistry, readFile: (path: string) => string): ModelPluginSet {
  // Each element as written, or the record is no record (the caller builds in full).
  for (const a of body.adapters as unknown[]) {
    const pair = a as [unknown, { adapterId?: unknown; pluginId?: unknown } | null];
    if (!Array.isArray(a) || a.length !== 2 || typeof pair[0] !== "string" || pair[1] === null || typeof pair[1] !== "object" || typeof pair[1].adapterId !== "string" || typeof pair[1].pluginId !== "string") throw new TypeError("a kept adapter is malformed");
  }
  for (const e of body.byProvider as unknown[]) {
    if (!Array.isArray(e) || e.length !== 3 || typeof e[0] !== "string" || typeof e[1] !== "string" || (e[2] !== null && typeof e[2] !== "string")) throw new TypeError("a kept entry is malformed");
  }
  // In the kept order (the full build's map order), each from the registry's entry now.
  const live = new Map<string, ReturnType<PluginRegistry["entries"]>[number]>();
  for (const c of registry.entries("models")) if (c.state === "active") live.set(`${c.pluginId}\0${c.ref ?? ""}`, c);
  const byProvider = new Map<string, ReadModelEntry>();
  for (const [provider, pluginId, ref] of body.byProvider) {
    const c = live.get(`${pluginId}\0${ref ?? ""}`);
    if (c === undefined) continue;
    const record = registry.get(c.pluginId);
    if (record === undefined) continue;
    const entry = c.value as unknown as ModelEntry & { catalog: string | unknown[] };
    const input: ModelPluginInput = { pluginId: c.pluginId, ref: c.ref, entry, catalog: entry.catalog, trusted: isBundledMoss(record) };
    if (typeof entry.catalog === "string") {
      const file = entry.catalog;
      let parsed: unknown;
      let read = false;
      Object.defineProperty(input, "catalog", {
        enumerable: true,
        configurable: true,
        get() {
          if (!read) {
            read = true;
            const path = catalogPathOf(record, file);
            try {
              parsed = path === undefined ? undefined : JSON.parse(readFile(path));
            } catch {
              parsed = undefined;
            }
          }
          return parsed;
        },
      });
    }
    byProvider.set(provider, { record, input });
  }
  return { catalog: body.catalog, adapters: new Map(body.adapters), refused: body.refused, byProvider, digest: body.digest };
}
