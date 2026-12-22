// Reading the enabled model plugins (spec §3.3, §5.3 `models`): every active `models` entry of the plugin registry
// (lane B's contract; its fake until B-M1 lands a real one), with its catalog read from the plugin's folder, built
// into the one catalog the sessions resolve against (provider-catalog's `catalogFromModelPlugins`). Owner: lane A.
//
// * Only `active` entries count: one waiting for a setting or refused by the registry (a provider id another plugin
//   took first, §5.1 "Entry ids") is not a provider the sessions have.
// * A `catalog` path is read from inside the plugin's folder, never outside it (the manifest validator already
//   refuses a path that leaves it; this re-checks the resolved path, as every folder read does).
// * The bundled `moss` tree is TRUSTED: its code plugins' adapter ids are the ones their catalog files name, which
//   the core's own logic keys on (`TOOLS_GATED_ADAPTER_IDS`). Any other plugin's adapter is namespaced by its id.
// * The model families (the curated slot lineups) stay the SDK's; the builder keeps the slots the plugins serve.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { BUNDLED_ROOT_PLUGIN, topPluginIdOf } from "@waifucave/moss-protocol";
import { adapterIdForEntry, canonicalJson, catalogFromModelPlugins, familiesServedBy, loadCatalog, providerDescriptorForEntry, readModelPluginCatalog, validateCatalog, validateCatalogRows, type CatalogFromModelPluginsResult, type CatalogRow, type ModelEntry, type ModelPluginInput, type ModelPluginRefusal, type WinterProviderDescriptor } from "@waifucave/clover-provider-catalog";
import type { PluginRecord, PluginRegistry } from "../../contracts/plugin-registry";

/** One enabled entry, read: what the builder takes, and where it came from. */
export interface ReadModelEntry {
  input: ModelPluginInput;
  record: PluginRecord;
}

export interface ReadModelPlugins {
  entries: ReadModelEntry[];
  /** Entries whose catalog could not be read at all. */
  unreadable: ModelPluginRefusal[];
}

/** Whether a plugin is of the bundled `moss` tree, by its install record (never by what it says of itself). */
export function isBundledMoss(record: Pick<PluginRecord, "id" | "source">): boolean {
  return record.source === "bundled" && topPluginIdOf(record.id) === BUNDLED_ROOT_PLUGIN;
}

/** Where an entry's `catalog` path points, inside its plugin's folder; undefined when it leaves the folder. */
export function catalogPathOf(record: Pick<PluginRecord, "folder">, catalog: string): string | undefined {
  const folder = resolve(record.folder);
  const path = resolve(folder, catalog);
  const rel = relative(folder, path);
  return rel.startsWith("..") || isAbsolute(rel) ? undefined : path;
}

/** One active `models` entry with its install record, as the registry showed them at one moment. */
export interface PlannedModelEntry {
  c: ReturnType<PluginRegistry["entries"]>[number];
  record: PluginRecord;
}

/** The active `models` entries that have a record, taken at once (no file read): an asynchronous read of them
 *  (`readModelPluginsAsync`) is of the registry as it was when this was called, whatever changes while it waits. */
export function planModelPluginReads(registry: PluginRegistry): PlannedModelEntry[] {
  const plan: PlannedModelEntry[] = [];
  for (const c of registry.entries("models")) {
    if (c.state !== "active") continue;
    const record = registry.get(c.pluginId);
    if (record === undefined) continue;
    plan.push({ c, record });
  }
  return plan;
}

/** Entries parsed between two turns of the event loop in `readModelPluginsAsync`. */
const PARSE_BATCH = 16;
/** Catalog files read at once in `readModelPluginsAsync`. */
const READ_AT_ONCE = 8;

/**
 * `readModelPlugins` over a plan, with the files read asynchronously and the loop given a turn after every few parsed
 * ones: the same entries, in the same order, with the same refusals, and no step of it holds the event loop for long.
 * `readFile` rejects for a file that can't be read, as the synchronous one throws.
 */
export async function readModelPluginsAsync(plan: readonly PlannedModelEntry[], readFile: (path: string) => Promise<string>, o: { turn?: () => Promise<void> } = {}): Promise<ReadModelPlugins> {
  const turn = o.turn ?? (() => new Promise<void>((resolve) => { setImmediate(resolve); }));
  const done: ({ entry: ReadModelEntry } | { refusal: ModelPluginRefusal })[] = new Array(plan.length);
  let next = 0;
  let parsed = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= plan.length) return;
      const { c, record } = plan[i]!;
      const entry = c.value as unknown as ModelEntry & { catalog: string | unknown[] };
      let catalog: unknown = entry.catalog;
      if (typeof entry.catalog === "string") {
        const path = catalogPathOf(record, entry.catalog);
        if (path === undefined) {
          done[i] = { refusal: { pluginId: c.pluginId, ref: c.ref, provider: entry.provider, code: "catalog-outside", message: "the catalog path leaves the plugin's folder" } };
          continue;
        }
        try {
          const text = await readFile(path);
          catalog = JSON.parse(text);
        } catch (err) {
          done[i] = { refusal: { pluginId: c.pluginId, ref: c.ref, provider: entry.provider, code: "catalog-unreadable", message: `the catalog file could not be read as JSON (${err instanceof Error ? err.name : "error"})` } };
          continue;
        }
        if (++parsed % PARSE_BATCH === 0) await turn();
      }
      done[i] = { entry: { record, input: { pluginId: c.pluginId, ref: c.ref, entry, catalog, trusted: isBundledMoss(record) } } };
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_AT_ONCE, plan.length) }, () => lane()));
  const entries: ReadModelEntry[] = [];
  const unreadable: ModelPluginRefusal[] = [];
  for (const d of done) {
    if ("entry" in d) entries.push(d.entry);
    else unreadable.push(d.refusal);
  }
  return { entries, unreadable };
}

/** Reads every active `models` entry and its catalog. `readFile` is a test seam. */
export function readModelPlugins(registry: PluginRegistry, readFile: (path: string) => string = (p) => readFileSync(p, "utf8")): ReadModelPlugins {
  const entries: ReadModelEntry[] = [];
  const unreadable: ModelPluginRefusal[] = [];
  for (const c of registry.entries("models")) {
    if (c.state !== "active") continue;
    const record = registry.get(c.pluginId);
    if (record === undefined) continue;
    const entry = c.value as unknown as ModelEntry & { catalog: string | unknown[] };
    let catalog: unknown = entry.catalog;
    if (typeof entry.catalog === "string") {
      const path = catalogPathOf(record, entry.catalog);
      if (path === undefined) {
        unreadable.push({ pluginId: c.pluginId, ref: c.ref, provider: entry.provider, code: "catalog-outside", message: "the catalog path leaves the plugin's folder" });
        continue;
      }
      try {
        catalog = JSON.parse(readFile(path));
      } catch (err) {
        unreadable.push({ pluginId: c.pluginId, ref: c.ref, provider: entry.provider, code: "catalog-unreadable", message: `the catalog file could not be read as JSON (${err instanceof Error ? err.name : "error"})` });
        continue;
      }
    }
    entries.push({ record, input: { pluginId: c.pluginId, ref: c.ref, entry, catalog, trusted: isBundledMoss(record) } });
  }
  return { entries, unreadable };
}

export interface ModelPluginSet extends CatalogFromModelPluginsResult {
  /** The read entries that made it, by provider id. */
  byProvider: Map<string, ReadModelEntry>;
  /** A digest of everything the catalog was built from. */
  digest: string;
}

/** The catalog of the enabled model plugins. Its version names the digest of what it was built from. */
export function buildModelPluginSet(read: ReadModelPlugins): ModelPluginSet {
  const sdk = loadCatalog();
  // The A-M2 review: a bundled provider's id (every provider of the SDK's catalog, which the bundled plugins are
  // generated from) is the bundled tree's alone, whether or not its plugin is on. The core keeps a provider's key in
  // a slot named by the provider (`groq:default`), so a third party taking the id would be handed the user's key for
  // its own endpoint. Such an entry is refused alone, with the reason.
  const bundledIds = new Set(sdk.providers.map((p) => p.id));
  const reserved: ModelPluginRefusal[] = [];
  const entries = read.entries.filter((e) => {
    if (e.input.trusted === true || !bundledIds.has(e.input.entry.provider)) return true;
    reserved.push({ pluginId: e.input.pluginId, ...(e.input.ref !== undefined ? { ref: e.input.ref } : {}), provider: e.input.entry.provider, code: "provider-reserved", message: `the provider id ${JSON.stringify(e.input.entry.provider)} is a bundled provider's; another plugin can't take it` });
    return false;
  });
  const digest = createHash("sha256").update(canonicalJson(entries.map((e) => e.input))).digest("hex");
  const built = catalogFromModelPlugins(entries.map((e) => e.input), { families: sdk.families, catalogVersion: `plugins.${digest.slice(0, 16)}`, upstream: sdk.upstream });
  const byProvider = new Map<string, ReadModelEntry>();
  for (const e of entries) if (built.adapters.get(e.input.entry.provider)?.pluginId === e.input.pluginId) byProvider.set(e.input.entry.provider, e);
  return { ...built, refused: [...read.unreadable, ...reserved, ...built.refused], byProvider, digest };
}

/** What `buildModelPluginSetSliced` rejects with when `aborted` turned true between two slices. */
export class SliceAborted extends Error {
  constructor() {
    super("the catalog build was given up between two slices");
  }
}

export interface SliceOptions {
  /** Asked before each slice: true gives the build up (it computes nothing more) and it rejects `SliceAborted`. */
  aborted?: () => boolean;
  /** Work done between two turns of the event loop, in milliseconds. Default 50. */
  sliceMs?: number;
  /** A test's clock (milliseconds). */
  now?: () => number;
  /** Gives the event loop a turn. Default: the next check phase. */
  turn?: () => Promise<void>;
  /** Runs one stretch of work with no `await` in it (the engine names each for the loop watch): a `slice` of the build, or
   *  its `finish`, the one step over the whole catalog that can't be cut. */
  step?: <T>(name: "slice" | "finish", fn: () => T) => T;
}

/**
 * `buildModelPluginSet`, with the work done in slices of about `sliceMs` of the event loop each, and the loop given a turn
 * between them: the same set (the same digest, the same catalog down to its bytes, the same refusals), made one entry at a
 * time instead of in one step. Its digest is the hash of `canonicalJson` of the entries' inputs, fed one entry at a time;
 * its catalog is `catalogFromModelPlugins`'s own per-entry loop (the same checks, in the same order, on the same pieces of
 * the provider catalog package), with the check of the whole catalog at the end as one step.
 */
export async function buildModelPluginSetSliced(read: ReadModelPlugins, o: SliceOptions = {}): Promise<ModelPluginSet> {
  const sliceMs = o.sliceMs ?? 50;
  const now = o.now ?? (() => performance.now());
  const turn = o.turn ?? (() => new Promise<void>((resolve) => { setImmediate(resolve); }));
  const step = o.step ?? (<T>(_name: "slice" | "finish", fn: () => T): T => fn());
  /** `unit(i)` for every i below `n`, in slices; at least one unit to a slice. */
  const each = async (n: number, unit: (i: number) => void): Promise<void> => {
    let i = 0;
    while (i < n) {
      if (o.aborted?.() === true) throw new SliceAborted();
      step("slice", () => {
        const until = now() + sliceMs;
        do unit(i++); while (i < n && now() < until);
      });
      // After the last slice too: what follows is the next stretch of work, and it gets a turn before it like every other.
      await turn();
    }
  };
  const { sdk, entries, reserved } = step("slice", () => {
    const sdk = loadCatalog();
    const bundledIds = new Set(sdk.providers.map((p) => p.id));
    const reserved: ModelPluginRefusal[] = [];
    const entries = read.entries.filter((e) => {
      if (e.input.trusted === true || !bundledIds.has(e.input.entry.provider)) return true;
      reserved.push({ pluginId: e.input.pluginId, ...(e.input.ref !== undefined ? { ref: e.input.ref } : {}), provider: e.input.entry.provider, code: "provider-reserved", message: `the provider id ${JSON.stringify(e.input.entry.provider)} is a bundled provider's; another plugin can't take it` });
      return false;
    });
    return { sdk, entries, reserved };
  });
  await turn();
  // `canonicalJson` of the array is "[" + each element's `canonicalJson`, joined by "," + "]".
  const hash = createHash("sha256");
  hash.update("[");
  await each(entries.length, (i) => {
    if (i > 0) hash.update(",");
    hash.update(canonicalJson(entries[i]!.input));
  });
  hash.update("]");
  const digest = hash.digest("hex");
  const catalogVersion = `plugins.${digest.slice(0, 16)}`;
  const upstream = sdk.upstream ?? { tag: "", tagObject: "", commit: "", extractorVersion: "", overlayVersion: "" };
  const refused: ModelPluginRefusal[] = [];
  const providers: WinterProviderDescriptor[] = [];
  const rows: CatalogRow[] = [];
  const adapters: CatalogFromModelPluginsResult["adapters"] = new Map();
  const seenKeys = new Set<string>();
  const refuse = (input: ModelPluginInput, code: string, message: string): void => {
    refused.push({ pluginId: input.pluginId, ...(input.ref !== undefined ? { ref: input.ref } : {}), provider: input.entry.provider, code, message });
  };
  // The loop of `catalogFromModelPlugins` (provider-catalog's model-plugins.ts), one entry to a unit.
  await each(entries.length, (i) => {
    const input = entries[i]!.input;
    if (adapters.has(input.entry.provider)) {
      refuse(input, "provider-taken", `the provider id ${JSON.stringify(input.entry.provider)} is taken by ${adapters.get(input.entry.provider)!.pluginId}`);
      return;
    }
    const got = readModelPluginCatalog(input.catalog);
    if (!got.ok) {
      refuse(input, got.code, got.message);
      return;
    }
    const checked = validateCatalogRows(got.rows, { providerId: input.entry.provider });
    if (!checked.ok) {
      refuse(input, "rows-invalid", `${checked.errors.length} row error(s): ${checked.errors.slice(0, 3).map((e: { message: string }) => e.message).join("; ")}`);
      return;
    }
    const clash = checked.rows.find((r) => seenKeys.has(r.key));
    if (clash !== undefined) {
      refuse(input, "row-key-taken", `the model key ${JSON.stringify(clash.key)} is another provider's`);
      return;
    }
    const adapter = adapterIdForEntry(input, got.meta);
    if (!adapter.ok) {
      refuse(input, adapter.code, adapter.message);
      return;
    }
    const descriptor = providerDescriptorForEntry(input, got.meta, adapter.adapterId);
    const own = familiesServedBy(sdk.families, [descriptor], checked.rows);
    const alone = validateCatalog({ schemaVersion: 2, catalogVersion, upstream, providers: [descriptor], models: own.rows, families: own.families });
    if (!alone.ok) {
      refuse(input, "provider-invalid", `${alone.errors.length} provider error(s): ${alone.errors.slice(0, 3).map((e: { message: string }) => e.message).join("; ")}`);
      return;
    }
    providers.push(descriptor);
    for (const row of checked.rows) {
      seenKeys.add(row.key);
      rows.push(row);
    }
    adapters.set(input.entry.provider, { adapterId: adapter.adapterId, pluginId: input.pluginId, ...(input.entry.adapter !== undefined ? { handler: input.entry.adapter } : {}), ...(input.ref !== undefined ? { ref: input.ref } : {}) });
  });
  if (o.aborted?.() === true) throw new SliceAborted();
  const built = step("finish", (): CatalogFromModelPluginsResult => {
    const served = familiesServedBy(sdk.families, providers, rows);
    const validated = validateCatalog({ schemaVersion: 2 as const, catalogVersion, upstream, providers, models: served.rows, families: served.families });
    if (!validated.ok) {
      throw new Error(`catalogFromModelPlugins: the catalog built from ${providers.length} provider(s) is invalid (${validated.errors.length} error(s)) -- a defect in the builder, not a plugin:\n  ${validated.errors.slice(0, 10).map((e: { message: string }) => e.message).join("\n  ")}`);
    }
    return { catalog: validated.catalog, adapters, refused };
  });
  const byProvider = new Map<string, ReadModelEntry>();
  for (const e of entries) if (built.adapters.get(e.input.entry.provider)?.pluginId === e.input.pluginId) byProvider.set(e.input.entry.provider, e);
  return { ...built, refused: [...read.unreadable, ...reserved, ...built.refused], byProvider, digest };
}
