// The model plugins' catalog build, reused: a refresh with nothing changed reads no catalog file and writes none; a
// restart serves the build kept in the run folder on its exact key; anything else reads in full. At every step the
// published catalog is the bytes, digest, refusals, adapters and served set a cold build from scratch gives.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { pluginFromFolder, removeTemps, tempDir } from "../../../src/bots/tests/fixtures";
import { FakeClock, advanceAndSettle } from "../../../src/contracts/fakes/clock";
import { FakePluginHost } from "../../../src/contracts/fakes/plugin-host";
import { FakePluginRegistry, type FakePluginInput } from "../../../src/contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../../src/contracts/fakes/secret-store";
import type { HostModule } from "../../../src/contracts/sdk-types";
import { modelPluginApiHandlers, secretStoreCredentials } from "../../../src/runtime-sdk/model-plugins/plugin-api";
import { serveApiHandlers } from "./api-handlers-host";
import { envelopeMac, fileRegistryStore, registryWritesSettled } from "../../../src/registry/state";
import { BUNDLED_CHILDREN_DIR, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { KEPT_CATALOG_FILE, KEPT_CATALOG_TAG, readKeptCatalog } from "../../../src/runtime-sdk/model-plugins/kept-catalog";
import { ModelPlugins, type ModelPluginsSnapshot } from "../../../src/runtime-sdk/model-plugins/service";

const sdk = loadCatalog();
let bundled: FakePluginInput[];

beforeAll(async () => {
  bundled = (await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true })).inputs;
});
afterEach(removeTemps);

const KEY = new Uint8Array(randomBytes(32));
const hash = (c: string) => `sha256:${c.repeat(64)}`;

/** A third party's declarative model plugin, its catalog a file in its own folder. */
function thirdParty(id: string, provider: string, o: { rows?: unknown; text?: string; treeHash?: string; source?: FakePluginInput["source"]; dev?: boolean } = {}): FakePluginInput {
  const folder = tempDir(`moss-kept-${id}-`);
  const rows = o.rows ?? sdk.models.filter((m) => m.providerId === "groq").slice(0, 2).map((m) => ({ ...m, key: m.key.replace(/^groq\//, `${provider}/`), providerId: provider }));
  writeFileSync(join(folder, "catalog.json"), o.text ?? JSON.stringify({ catalog: 1, rows }));
  return {
    id,
    folder,
    source: o.source ?? "local",
    approved: true,
    treeHash: o.treeHash ?? hash("1"),
    ...(o.dev !== undefined ? { dev: o.dev } : {}),
    manifest: { manifest: 1, id, name: id, version: "1.0.0", contributes: { models: [{ provider, name: provider, catalog: "catalog.json", auth: [{ method: "api-key", secret: `${provider}-key` }], endpoint: { protocol: "openai-chat", baseUrl: `https://api.${provider}.example/v1` } }] } } as never,
  };
}

/** The bundled tree's top, a declarative provider and a code one (an adapter in the set), and three third parties: one
 *  that joins, one whose catalog file isn't JSON (refused, unreadable) and one whose rows are invalid (refused). */
function fixture(): FakePluginInput[] {
  const keep = new Set(["moss", modelPluginId("groq"), modelPluginId("google")]);
  return [
    ...bundled.filter((i) => keep.has(i.id)),
    thirdParty("acme-models", "acme"),
    thirdParty("broken-models", "broken", { text: "{ not json" }),
    thirdParty("badrows-models", "badrows", { rows: [{ key: "badrows/x" }] }),
  ];
}

interface Run {
  plugins: ModelPlugins;
  snap: ModelPluginsSnapshot;
  reads: { n: number };
  logs: string[];
}

/** One engine start over `registry` in `home`: its first build, settled, and the kept build written. */
async function start(registry: FakePluginRegistry, home: string, o: { key?: Uint8Array; engineVersion?: string; sdkCatalogIdentity?: string } = {}): Promise<Run> {
  const reads = { n: 0 };
  const logs: string[] = [];
  const plugins = new ModelPlugins({
    registry,
    host: new FakePluginHost({ clock: new FakeClock() }),
    home,
    serveCodeAdapters: false,
    readFile: (p) => { reads.n++; return readFileSync(p, "utf8"); },
    log: (line) => logs.push(line),
    ...(o.key !== undefined ? { keptCatalogKey: o.key } : {}),
    ...(o.engineVersion !== undefined ? { engineVersion: o.engineVersion } : {}),
    ...(o.sdkCatalogIdentity !== undefined ? { sdkCatalogIdentity: o.sdkCatalogIdentity } : {}),
  });
  const snap = await plugins.refresh();
  await plugins.keptWritten();
  return { plugins, snap, reads, logs };
}

/** Everything the sessions and the service read off a published build. */
function view(snap: ModelPluginsSnapshot) {
  return {
    bytes: readFileSync(snap.catalogPath, "utf8"),
    sha256: snap.catalogSha256,
    digest: snap.set.digest,
    catalogVersion: snap.set.catalog.catalogVersion,
    refused: snap.refused,
    setRefused: snap.set.refused,
    adapters: [...snap.set.adapters],
    served: [...snap.served.keys()],
    byProvider: [...snap.set.byProvider].map(([p, e]) => [p, e.input.pluginId, e.input.ref, e.input.trusted, e.record.id]),
    override: snap.override,
  };
}

/** A cold build of `registry` now: a fresh home, nothing kept, nothing in memory. */
async function cold(registry: FakePluginRegistry, o: { engineVersion?: string; sdkCatalogIdentity?: string } = {}) {
  const r = await start(registry, tempDir("moss-kept-cold-"), o);
  r.plugins.stop();
  expect(r.plugins.buildStats.read).toBe(1);
  return view(r.snap);
}

const keptPath = (home: string) => join(home, "run", "models", KEPT_CATALOG_FILE);

describe("in memory: a refresh with nothing changed", () => {
  test("reads no catalog file, runs no digest over the catalogs, and writes no catalog file", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    const a = await start(registry, home);
    try {
      expect(a.plugins.buildStats).toMatchObject({ memo: 0, read: 1, catalogWrites: 1 });
      expect(a.reads.n).toBeGreaterThan(0);
      const before = statSync(a.snap.catalogPath);
      a.reads.n = 0;
      const again = await a.plugins.refresh();
      expect(a.reads.n).toBe(0);
      // `read` counts the full builds, each the one place the catalogs are digested.
      expect(a.plugins.buildStats).toMatchObject({ memo: 1, read: 1, catalogWrites: 1 });
      const after = statSync(again.catalogPath);
      expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
      expect(view(again)).toEqual(view(a.snap));
    } finally {
      a.plugins.stop();
    }
  });

  test("a change after it reads again and publishes the cold build's bytes", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const a = await start(registry, tempDir("moss-kept-home-"));
    try {
      registry.put(thirdParty("zeta-models", "zeta"));
      const snap = await a.plugins.refresh();
      expect(a.plugins.buildStats.read).toBe(2);
      expect(view(snap)).toEqual(await cold(registry));
    } finally {
      a.plugins.stop();
    }
  });
});

describe("across starts: the kept build", () => {
  test("a restart over the same registry reads no catalog and publishes the cold build's bytes; the hit writes nothing", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    const first = await start(registry, home, { key: KEY });
    first.plugins.stop();
    expect(first.plugins.buildStats).toMatchObject({ read: 1, keptWrites: 1 });
    expect(first.logs.some((l) => l.startsWith("[model-plugins] catalog read in full") && l.includes("no kept build"))).toBe(true);
    const kept = statSync(keptPath(home));
    const second = await start(registry, home, { key: KEY });
    second.plugins.stop();
    expect(second.reads.n).toBe(0);
    expect(second.plugins.buildStats).toMatchObject({ kept: 1, read: 0, keptWrites: 0, catalogWrites: 0 });
    expect(second.logs.filter((l) => l.startsWith("[model-plugins] catalog from the kept build"))).toHaveLength(1);
    expect(statSync(keptPath(home)).mtimeMs).toBe(kept.mtimeMs);
    expect(view(second.snap)).toEqual(await cold(registry));
  });

  test("touching an entry's parsed catalog on a hit reads it then, and gives the cold build's value", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    (await start(registry, home, { key: KEY })).plugins.stop();
    const hit = await start(registry, home, { key: KEY });
    hit.plugins.stop();
    const c = await start(registry, tempDir("moss-kept-cold-"));
    c.plugins.stop();
    expect(hit.reads.n).toBe(0);
    for (const provider of ["acme", "groq", "google"]) {
      expect(hit.snap.set.byProvider.get(provider)!.input.catalog).toEqual(c.snap.set.byProvider.get(provider)!.input.catalog);
    }
    expect(hit.reads.n).toBe(3);
  });

  test("without the registry's key nothing is kept; a catalog file already on disk is not written again", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    (await start(registry, home)).plugins.stop();
    expect(existsSync(keptPath(home))).toBe(false);
    const again = await start(registry, home);
    again.plugins.stop();
    expect(again.plugins.buildStats).toMatchObject({ read: 1, catalogWrites: 0 });
    expect(again.logs.some((l) => l.includes("nothing is kept without the registry's key"))).toBe(true);
  });

  // Each part of the key: the restart reads in full (every catalog: the build is kept whole) and gives the cold bytes.
  const misses: [string, (r: FakePluginRegistry) => void, { engineVersion?: string; sdkCatalogIdentity?: string }][] = [
    ["one plugin's tree hash", (r) => r.put({ ...thirdPartyOf(r, "acme-models"), treeHash: hash("2") }), {}],
    ["an added plugin", (r) => r.put(thirdParty("zeta-models", "zeta")), {}],
    ["a removed plugin", (r) => r.remove("acme-models"), {}],
    ["a third party's source", (r) => r.put({ ...thirdPartyOf(r, "acme-models"), source: "index" }), {}],
    ["a bundled child's source, and with it its trust", (r) => r.put({ ...thirdPartyOf(r, modelPluginId("groq")), source: "local" }), {}],
    ["the SDK catalog's identity", () => undefined, { sdkCatalogIdentity: "another-sdk-catalog" }],
    ["this engine's version", () => undefined, { engineVersion: "0.0.0-another" }],
  ];
  const inputs = new Map<FakePluginRegistry, FakePluginInput[]>();
  const thirdPartyOf = (r: FakePluginRegistry, id: string): FakePluginInput => inputs.get(r)!.find((i) => i.id === id)!;
  for (const [what, change, o] of misses) {
    test(`a change of ${what} reads in full and gives the cold build's bytes`, async () => {
      const plugins = fixture();
      const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins });
      inputs.set(registry, plugins);
      const home = tempDir("moss-kept-home-");
      (await start(registry, home, { key: KEY })).plugins.stop();
      change(registry);
      const after = await start(registry, home, { key: KEY, ...o });
      after.plugins.stop();
      expect(after.plugins.buildStats).toMatchObject({ kept: 0, read: 1, keptWrites: 1 });
      expect(after.reads.n).toBeGreaterThan(0);
      expect(after.logs.some((l) => l.includes("the inputs changed since the kept build"))).toBe(true);
      expect(view(after.snap)).toEqual(await cold(registry, o));
      // The next start hits the build this one kept.
      const next = await start(registry, home, { key: KEY, ...o });
      next.plugins.stop();
      expect([next.plugins.buildStats.kept, next.reads.n]).toEqual([1, 0]);
    });
  }
});

/** Rewrites the kept body with `edit`, signed with the test's key as the engine signs it (its key fields kept). */
function resign(home: string, edit: (body: Record<string, unknown>) => Record<string, unknown>): void {
  const env = JSON.parse(readFileSync(keptPath(home), "utf8")) as { body: string };
  const body = JSON.stringify(edit(JSON.parse(env.body) as Record<string, unknown>));
  writeFileSync(keptPath(home), JSON.stringify({ body, gen: 1, mac: envelopeMac(KEY, KEPT_CATALOG_TAG, KEPT_CATALOG_FILE, 1, body) }));
}

describe("a kept record that fails its check is never trusted: the build runs in full, no error, one line says why", () => {
  const bad: [string, (home: string) => void][] = [
    ["its signature (another key)", () => undefined],
    ["its parse (truncated)", (home) => writeFileSync(keptPath(home), readFileSync(keptPath(home), "utf8").slice(0, 200))],
    ["its parse (garbage)", (home) => writeFileSync(keptPath(home), "\u0000garbage")],
    ["its format number", (home) => resign(home, (b) => ({ ...b, v: 2 }))],
    ["an adapter element malformed under a good signature and key", (home) => resign(home, (b) => ({ ...b, adapters: [...(b.adapters as unknown[]), ["only-one"]] }))],
    ["an adapter element that isn't a pair under a good signature and key", (home) => resign(home, (b) => ({ ...b, adapters: [...(b.adapters as unknown[]), 7] }))],
    ["an entry element malformed under a good signature and key", (home) => resign(home, (b) => ({ ...b, byProvider: [...(b.byProvider as unknown[]), "acme"] }))],
    ["its signature (the body edited)", (home) => {
      const env = JSON.parse(readFileSync(keptPath(home), "utf8")) as { body: string; gen: number; mac: string };
      writeFileSync(keptPath(home), JSON.stringify({ ...env, body: env.body.replace('"acme"', '"acmf"') }));
    }],
  ];
  for (const [what, spoil] of bad) {
    test(what, async () => {
      const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
      const home = tempDir("moss-kept-home-");
      (await start(registry, home, { key: KEY })).plugins.stop();
      spoil(home);
      const key = what.startsWith("its signature (another key)") ? new Uint8Array(randomBytes(32)) : KEY;
      const after = await start(registry, home, { key });
      after.plugins.stop();
      expect(after.plugins.buildStats).toMatchObject({ kept: 0, read: 1, keptWrites: 1 });
      expect(after.logs.filter((l) => l.startsWith("[model-plugins] catalog"))).toEqual([`[model-plugins] catalog read in full (5 plugins): the kept build failed its check`]);
      expect(after.snap.refused.some((r) => r.code.includes("kept"))).toBe(false);
      expect(view(after.snap)).toEqual(await cold(registry));
    });
  }

  test("a kept record whose key is another's is ignored and rebuilt", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    (await start(registry, home, { key: KEY })).plugins.stop();
    expect(readKeptCatalog(join(home, "run", "models"), KEY, "another-key")).toMatchObject({ ok: false, why: "the inputs changed since the kept build" });
    const after = await start(registry, home, { key: KEY, engineVersion: "0.0.0-another" });
    after.plugins.stop();
    expect(after.plugins.buildStats).toMatchObject({ kept: 0, read: 1 });
    expect(view(after.snap)).toEqual(await cold(registry, { engineVersion: "0.0.0-another" }));
  });

  test("a registry state file is not read as a kept build, and a kept build is not read as a state file", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: fixture() });
    const home = tempDir("moss-kept-home-");
    (await start(registry, home, { key: KEY })).plugins.stop();
    const stateDir = tempDir("moss-kept-state-");
    const tampered: string[] = [];
    const store = fileRegistryStore(stateDir, { macKey: KEY, onTampered: (f) => tampered.push(f) });
    store.save({ v: 1, order: ["acme-models"], plugins: { "acme-models": { enabled: true } }, dev: [] });
    // The registry's records are written off the main thread: read from disk once the write has landed.
    await registryWritesSettled();
    const stateText = readFileSync(join(stateDir, "installed.json"), "utf8");
    const keptText = readFileSync(keptPath(home), "utf8");
    // The state file, signed with the same key, put where the kept build goes.
    writeFileSync(keptPath(home), stateText);
    expect(readKeptCatalog(join(home, "run", "models"), KEY, "any")).toEqual({ ok: false, why: "the kept build failed its check" });
    const after = await start(registry, home, { key: KEY });
    after.plugins.stop();
    expect(after.plugins.buildStats).toMatchObject({ kept: 0, read: 1 });
    expect(view(after.snap)).toEqual(await cold(registry));
    // The kept build put where the state file goes.
    writeFileSync(join(stateDir, "installed.json"), keptText);
    expect(fileRegistryStore(stateDir, { macKey: KEY, onTampered: (f) => tampered.push(f) }).load()).toEqual({ v: 1, order: [], plugins: {}, dev: [] });
    expect(tampered).toEqual([join(stateDir, "installed.json")]);
  });
});

describe("a plugin in a development folder, or with no tree hash, is read fresh every time and never kept", () => {
  for (const [what, o] of [["a development folder", { dev: true }], ["no tree hash", { treeHash: "" }]] as const) {
    test(what, async () => {
      const fresh = thirdParty("fresh-models", "fresh", o);
      const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...fixture(), fresh] });
      const home = tempDir("moss-kept-home-");
      const a = await start(registry, home, { key: KEY });
      try {
        expect(existsSync(keptPath(home))).toBe(false);
        expect(a.plugins.buildStats.keptWrites).toBe(0);
        // A refresh reads its catalog file (only it) and, its bytes the same, reuses the rest.
        a.reads.n = 0;
        await a.plugins.refresh();
        expect(a.reads.n).toBe(1);
        expect(a.plugins.buildStats).toMatchObject({ memo: 1, read: 1 });
        // Its file changes with no tree hash change: the next refresh sees it.
        const rows = sdk.models.filter((m) => m.providerId === "groq").slice(0, 1).map((m) => ({ ...m, key: m.key.replace(/^groq\//, "fresh/"), providerId: "fresh", displayName: "Fresh, edited" }));
        writeFileSync(join(fresh.folder!, "catalog.json"), JSON.stringify({ catalog: 1, rows }));
        const edited = await a.plugins.refresh();
        expect(a.plugins.buildStats.read).toBe(2);
        expect(edited.set.catalog.models.find((m) => m.providerId === "fresh")?.displayName).toBe("Fresh, edited");
        expect(view(edited)).toEqual(await cold(registry));
      } finally {
        a.plugins.stop();
      }
      // A restart reads in full.
      const b = await start(registry, home, { key: KEY });
      b.plugins.stop();
      expect(b.plugins.buildStats).toMatchObject({ kept: 0, read: 1, keptWrites: 0 });
      expect(b.logs.some((l) => l.includes("read fresh"))).toBe(true);
    });
  }
});

test("the byte-identity table: cold, kept, change, kept, remove, add; every step publishes a cold build's bytes", async () => {
  const plugins = fixture();
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins });
  const home = tempDir("moss-kept-home-");
  const acme = plugins.find((i) => i.id === "acme-models")!;
  const steps: [string, () => void, "read" | "kept"][] = [
    ["cold", () => undefined, "read"],
    ["kept", () => undefined, "kept"],
    ["change", () => {
      const rows = sdk.models.filter((m) => m.providerId === "groq").slice(0, 3).map((m) => ({ ...m, key: m.key.replace(/^groq\//, "acme/"), providerId: "acme" }));
      writeFileSync(join(acme.folder!, "catalog.json"), JSON.stringify({ catalog: 1, rows }));
      registry.put({ ...acme, treeHash: hash("3") });
    }, "read"],
    ["kept", () => undefined, "kept"],
    ["remove", () => registry.remove("broken-models"), "read"],
    ["add", () => registry.put(thirdParty("zeta-models", "zeta")), "read"],
    ["kept", () => undefined, "kept"],
  ];
  for (const [i, [name, change, how]] of steps.entries()) {
    change();
    const r = await start(registry, home, { key: KEY });
    r.plugins.stop();
    expect({ name, how: r.plugins.buildStats.kept === 1 ? "kept" : "read" }).toEqual({ name, how });
    const c = await cold(registry);
    expect({ name, view: view(r.snap) }).toEqual({ name, view: c });
    // The fixture holds what it says: a refusal of each kind and a code adapter in the set.
    const removed = steps.slice(0, i + 1).some(([n]) => n === "remove");
    expect(c.setRefused.map((x) => x.code).sort()).toEqual(removed ? ["rows-invalid"] : ["catalog-unreadable", "rows-invalid"]);
    expect(c.adapters.find(([p]) => p === "google")?.[1].handler).toBe("adapter");
  }
});

describe("the kept build with the code adapters served", () => {
  const GOOGLE = "winter.google-generate-content";
  const GOOGLE_PLUGIN = modelPluginId("google");

  /** One start with google's code adapter served through the plugin host; settled (its describe answered). */
  async function servedStart(registry: FakePluginRegistry, home: string, key?: Uint8Array): Promise<Run> {
    const clock = new FakeClock();
    const host = new FakePluginHost({ clock });
    const record = registry.get(GOOGLE_PLUGIN)!;
    host.define(record.id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: "bun" });
    serveApiHandlers(host, registry).addApiHandlers(modelPluginApiHandlers({ registry, ...secretStoreCredentials(new MemorySecretStore()) }));
    const reads = { n: 0 };
    const logs: string[] = [];
    const plugins = new ModelPlugins({
      registry, host, home, clock,
      readFile: (p) => { reads.n++; return readFileSync(p, "utf8"); },
      log: (line) => logs.push(line),
      ...(key !== undefined ? { keptCatalogKey: key } : {}),
    });
    const done = plugins.refresh();
    await advanceAndSettle(clock, 1_000, 500);
    const snap = await done;
    await plugins.keptWritten();
    plugins.stop();
    return { plugins, snap, reads, logs };
  }

  test("a restart on the kept build serves the code adapter as a cold build does, with no catalog read", async () => {
    const keep = new Set(["moss", modelPluginId("groq"), GOOGLE_PLUGIN]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled.filter((i) => keep.has(i.id)), thirdParty("acme-models", "acme")] });
    const home = tempDir("moss-kept-served-");
    const first = await servedStart(registry, home, KEY);
    expect(first.snap.served.has(GOOGLE)).toBe(true);
    expect(first.plugins.buildStats.keptWrites).toBe(1);
    const second = await servedStart(registry, home, KEY);
    expect(second.plugins.buildStats).toMatchObject({ kept: 1, read: 0 });
    expect(second.reads.n).toBe(0);
    expect(second.snap.served.get(GOOGLE)).toMatchObject({ pluginId: GOOGLE_PLUGIN, provider: "google", handler: "adapter" });
    const c = await servedStart(registry, tempDir("moss-kept-served-cold-"));
    expect(view(second.snap)).toEqual(view(c.snap));
  });
});

test("a child with no tree hash of its own is kept on its top plugin's; the top's change is a miss", async () => {
  const keep = new Set(["moss", modelPluginId("groq")]);
  const plugins = bundled.filter((i) => keep.has(i.id)).map((i) => (i.id === "moss" ? { ...i, treeHash: hash("a") } : i));
  // The fake's children carry their top's hash; this registry's child record carries none of its own.
  class NoChildHash extends FakePluginRegistry {
    override get(id: string) {
      const r = super.get(id);
      if (r === undefined || id === "moss") return r;
      const { treeHash: _drop, ...rest } = r;
      return rest as typeof r;
    }
  }
  const registry = new NoChildHash({ catalog: catalogPointDecl, plugins });
  expect(registry.get(modelPluginId("groq"))!.treeHash).toBeUndefined();
  expect(registry.get("moss")!.treeHash).toBe(hash("a"));
  const home = tempDir("moss-kept-top-");
  const first = await start(registry, home, { key: KEY });
  first.plugins.stop();
  expect(first.plugins.buildStats).toMatchObject({ read: 1, keptWrites: 1 });
  const hit = await start(registry, home, { key: KEY });
  hit.plugins.stop();
  expect([hit.plugins.buildStats.kept, hit.reads.n]).toEqual([1, 0]);
  registry.put({ ...plugins.find((i) => i.id === "moss")!, treeHash: hash("b") });
  const miss = await start(registry, home, { key: KEY });
  miss.plugins.stop();
  expect(miss.plugins.buildStats).toMatchObject({ kept: 0, read: 1 });
  expect(view(miss.snap)).toEqual(await cold(registry));
});
