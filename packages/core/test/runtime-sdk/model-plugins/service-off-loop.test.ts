// The model plugins' catalog build read off the event loop (`readOffLoop`, the engine's way): the same catalog as the
// synchronous read, a refresh that comes while a build is being read folded into one more run, and a stop that leaves
// nothing built or kept. Recorded fakes only: no network, no account, no real key.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { pluginFromFolder, removeTemps, tempDir } from "../../../src/bots/tests/fixtures";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { FakePluginHost } from "../../../src/contracts/fakes/plugin-host";
import { FakePluginRegistry, type FakePluginInput } from "../../../src/contracts/fakes/plugin-registry";
import { observeNamedSteps } from "../../../src/loop-watch";
import { BUNDLED_CHILDREN_DIR, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { buildInputsOf, finishBuildInputs, planBuildInputs, readPlannedInputsAsync } from "../../../src/runtime-sdk/model-plugins/kept-catalog";
import { planModelPluginReads, readModelPlugins, readModelPluginsAsync } from "../../../src/runtime-sdk/model-plugins/load";
import { ModelPlugins, ModelPluginsStopped } from "../../../src/runtime-sdk/model-plugins/service";

let bundled: FakePluginInput[];
beforeAll(async () => {
  bundled = (await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true })).inputs;
});
afterEach(removeTemps);

/** One inline row for a third party's provider. */
const rowsFor = (provider: string): unknown[] => loadCatalog().models.filter((m) => m.providerId === "groq").slice(0, 1).map((m) => ({ ...m, key: m.key.replace(/^groq\//, `${provider}/`), providerId: provider }));

const model = (id: string, provider: string, body: Record<string, unknown>): FakePluginInput => ({
  id,
  manifest: { manifest: 1, id, name: id, contributes: { models: [{ provider, name: provider, auth: [{ method: "api-key", secret: "k" }], endpoint: { protocol: "openai-chat", baseUrl: `https://api.${provider}.example/v1` }, ...body }] } } as never,
  source: "local",
});

/** A third party's provider with its rows inline, one claiming a bundled provider's id, and one whose catalog file isn't there. */
function third(): FakePluginInput[] {
  return [
    model("acme-models", "acme", { catalog: rowsFor("acme") }),
    model("groq-too", "groq", { catalog: [] }),
    { ...model("lost-models", "lost", { catalog: "missing-catalog.json" }), folder: tempDir("moss-off-loop-lost-") },
  ];
}

/** A development folder's plugin (its catalog is read fresh, and its bytes join the key), and one whose catalog file isn't there. */
function devPlugins(): FakePluginInput[] {
  const folder = tempDir("moss-off-loop-dev-");
  writeFileSync(join(folder, "catalog.json"), JSON.stringify(rowsFor("devprov")));
  return [
    { ...model("dev-models", "devprov", { catalog: "catalog.json" }), folder, dev: true },
    { ...model("dev-lost", "devlost", { catalog: "missing.json" }), folder, dev: true },
  ];
}

async function registryOf(extra: FakePluginInput[] = third()): Promise<FakePluginRegistry> {
  const keep = new Set(["moss", modelPluginId("groq"), modelPluginId("openai")]);
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled.filter((i) => keep.has(i.id)), ...extra] });
  // With the bundled groq plugin off, a third party's claim on its id is a refusal of its own.
  await registry.setEnabled(modelPluginId("groq"), false);
  return registry;
}

function service(registry: FakePluginRegistry, o: { offLoop: boolean; keep?: boolean; home?: string; changed?: () => void }): { plugins: ModelPlugins; home: string; log: string[] } {
  const home = o.home ?? tempDir("moss-off-loop-");
  const log: string[] = [];
  const plugins = new ModelPlugins({
    registry, host: new FakePluginHost({ clock: new FakeClock() }), home, serveCodeAdapters: false, log: (l) => log.push(l),
    ...(o.offLoop ? { readOffLoop: true } : {}),
    ...(o.changed !== undefined ? { changed: o.changed } : {}),
    ...(o.keep === true ? { keptCatalogKey: new Uint8Array(randomBytes(32)) } : {}),
  });
  return { plugins, home, log };
}

/** What a catalog build is, to compare two of them. */
const shape = (p: ModelPlugins) => {
  const snap = p.snapshot!;
  return {
    digest: snap.set.digest,
    catalog: snap.set.catalog,
    adapters: [...snap.set.adapters],
    refused: snap.set.refused,
    byProvider: [...snap.set.byProvider].map(([provider, e]) => [provider, e.input.pluginId, e.input.ref ?? null]),
    catalogSha256: snap.catalogSha256,
    sessionKey: p.sessionKey(),
    snapshotRefused: snap.refused,
  };
};

describe("the catalog read off the event loop", () => {
  test("it equals the one read on it: the same set, refusals and key, for several plugins with a refused one", async () => {
    const registry = await registryOf();
    const on = service(registry, { offLoop: false, keep: true });
    const off = service(registry, { offLoop: true, keep: true });
    await on.plugins.start();
    await off.plugins.start();
    try {
      // Not a vacuous pair: the claim on a bundled id and the missing catalog file are both refused.
      const refused = off.plugins.snapshot!.set.refused.map((r) => `${r.pluginId}:${r.code}`).sort();
      expect(refused).toContain("groq-too:provider-reserved");
      expect(refused).toContain("lost-models:catalog-unreadable");
      expect(off.plugins.snapshot!.set.byProvider.has("acme")).toBe(true);
      expect(shape(off.plugins)).toEqual(shape(on.plugins));
      expect(off.plugins.buildStats.read).toBe(1);
      expect(on.plugins.buildStats.read).toBe(1);
      // The key the build is kept under is the same.
      await on.plugins.keptWritten();
      await off.plugins.keptWritten();
      const keyOf = (home: string): string => JSON.parse((JSON.parse(readFileSync(join(home, "run", "models", "kept-catalog.json"), "utf8")) as { body: string }).body).key as string;
      expect(keyOf(off.home)).toBe(keyOf(on.home));
    } finally {
      on.plugins.stop();
      off.plugins.stop();
    }
  });

  test("the asynchronous read of the entries is the synchronous read's: the same entries in the same order, the same refusals", async () => {
    const registry = await registryOf();
    const sync = readModelPlugins(registry);
    const async_ = await readModelPluginsAsync(planModelPluginReads(registry), async (path) => readFileSync(path, "utf8"));
    expect(async_.entries.map((e) => `${e.input.pluginId}:${e.input.ref}`)).toEqual(sync.entries.map((e) => `${e.input.pluginId}:${e.input.ref}`));
    expect(async_).toEqual(sync);
    expect(async_.unreadable.map((r) => r.code)).toEqual(["catalog-unreadable"]);
  });

  test("a build that has to read in full has not published when refresh returns; the synchronous one has", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true });
    const on = service(registry, { offLoop: false });
    try {
      const built = off.plugins.refresh();
      expect(off.plugins.snapshot).toBeUndefined();
      expect(off.plugins.rebuilding).toBe(true);
      const snap = await built;
      expect(off.plugins.snapshot).toBe(snap);
      expect(off.plugins.rebuilding).toBe(false);
      const sync = on.plugins.refresh();
      expect(on.plugins.snapshot).toBeDefined();
      await sync;
    } finally {
      off.plugins.stop();
      on.plugins.stop();
    }
  });

  test("its steps keep their names: the read is a step with an await in it, the build of the set one without", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true });
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    try {
      await off.plugins.refresh();
    } finally {
      stop();
      off.plugins.stop();
    }
    expect(names).toContain("model plugins: build the catalog");
    // A cold build's parts, named in the order they run.
    const parts = ["model plugins: sdk catalog identity", "model plugins: inputs key", "model plugins: catalog read", "model plugins: set build", "model plugins: described read", "model plugins: snapshot", "model plugins: write the catalog"];
    const at = parts.map((n) => names.indexOf(n));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  test("a build started while one is being read is folded into one more, and the latest wins", async () => {
    const registry = await registryOf([]);
    const off = service(registry, { offLoop: true });
    try {
      const first = off.plugins.refresh();
      expect(off.plugins.rebuilding).toBe(true);
      // The registry moves while the first build reads; the calls that follow are one more run, not three.
      registry.put({ ...model("acme-models", "acme", { catalog: rowsFor("acme") }), approved: true });
      const second = off.plugins.refresh();
      const third_ = off.plugins.refresh();
      const fourth = off.plugins.refresh();
      const snaps = await Promise.all([first, second, third_, fourth]);
      expect(new Set(snaps).size).toBe(1);
      expect(snaps[0]!.set.byProvider.has("acme")).toBe(true);
      expect(off.plugins.snapshot).toBe(snaps[0]);
      expect(off.plugins.buildStats.read).toBe(2);
      expect(off.plugins.rebuilding).toBe(false);
    } finally {
      off.plugins.stop();
    }
  });

  test("a refresh asked during a read publishes only the rerun's catalog", async () => {
    const registry = await registryOf([]);
    const seen: boolean[] = [];
    let plugins: ModelPlugins | undefined;
    const off = service(registry, { offLoop: true, changed: () => { seen.push(plugins!.snapshot!.set.byProvider.has("acme")); } });
    plugins = off.plugins;
    try {
      const first = off.plugins.refresh();
      registry.put({ ...model("acme-models", "acme", { catalog: rowsFor("acme") }), approved: true });
      const second = off.plugins.refresh();
      // The first publish, which the start waits for, is the rerun's.
      expect((await off.plugins.whenPublished()).set.byProvider.has("acme")).toBe(true);
      await Promise.all([first, second]);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((hasAcme) => hasAcme)).toBe(true);
      expect(off.plugins.buildStats.read).toBe(2);
    } finally {
      off.plugins.stop();
    }
  });

  test("a throw from the catalog's listener on a build read off the loop settles its callers with the error", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true, changed: () => { throw new Error("a listener failed"); } });
    try {
      await expect(off.plugins.refresh()).rejects.toThrow("a listener failed");
      expect(off.plugins.rebuilding).toBe(false);
    } finally {
      off.plugins.stop();
    }
  });

  test("a refresh whose inputs didn't move reuses the build in memory, as before, with no read", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true });
    try {
      await off.plugins.refresh();
      await off.plugins.refresh();
      expect(off.plugins.buildStats.read).toBe(1);
      expect(off.plugins.buildStats.memo).toBe(1);
    } finally {
      off.plugins.stop();
    }
  });

  test("a stop while the files are being read leaves nothing built, published or kept; its callers are told, and a new start works", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true, keep: true });
    const built = off.plugins.refresh();
    const folded = off.plugins.refresh();
    expect(off.plugins.rebuilding).toBe(true);
    off.plugins.stop();
    const told = await Promise.allSettled([built, folded]);
    expect(told.map((t) => t.status)).toEqual(["rejected", "rejected"]);
    expect(told.every((t) => t.status === "rejected" && t.reason instanceof ModelPluginsStopped)).toBe(true);
    expect(off.plugins.rebuilding).toBe(false);
    await new Promise<void>((resolve) => { setTimeout(resolve, 60); });
    expect(off.plugins.snapshot).toBeUndefined();
    expect(off.plugins.buildStats).toEqual({ memo: 0, kept: 0, read: 0, keptWrites: 0, catalogWrites: 0 });
    expect(existsSync(join(off.home, "run", "models"))).toBe(false);
    // A refresh after the stop builds nothing either; a start does.
    await expect(off.plugins.refresh()).rejects.toBeInstanceOf(ModelPluginsStopped);
    try {
      const snap = await off.plugins.start();
      expect(snap.set.byProvider.has("acme")).toBe(true);
      expect(off.plugins.buildStats.read).toBe(1);
    } finally {
      off.plugins.stop();
    }
  });

  test("stopping the engine while the catalog is being read leaves nothing under the home", async () => {
    const registry = await registryOf();
    const home = tempDir("moss-off-loop-gone-");
    let gone = false;
    const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home, serveCodeAdapters: false, readOffLoop: true, keptCatalogKey: new Uint8Array(randomBytes(32)), stopping: () => gone });
    const built = plugins.refresh();
    // The engine's own flag turns while the files are read; the service's `stop()` is never reached.
    gone = true;
    await expect(built).rejects.toBeInstanceOf(ModelPluginsStopped);
    await new Promise<void>((resolve) => { setTimeout(resolve, 60); });
    expect(plugins.snapshot).toBeUndefined();
    expect(plugins.buildStats).toEqual({ memo: 0, kept: 0, read: 0, keptWrites: 0, catalogWrites: 0 });
    expect(existsSync(join(home, "run"))).toBe(false);
    await expect(plugins.refresh()).rejects.toBeInstanceOf(ModelPluginsStopped);
    plugins.stop();
  });

  test("a build read in full and published is kept, as before", async () => {
    const registry = await registryOf();
    const off = service(registry, { offLoop: true, keep: true });
    try {
      await off.plugins.refresh();
      await off.plugins.keptWritten();
      expect(off.plugins.buildStats.keptWrites).toBe(1);
      expect(existsSync(join(off.home, "run", "models", "kept-catalog.json"))).toBe(true);
    } finally {
      off.plugins.stop();
    }
  });

  describe("a key that needs files read (a development folder)", () => {
    test("the inputs key read off the loop equals the one read on it: the same key and the same reads", async () => {
      const registry = await registryOf([...third(), ...devPlugins()]);
      const on = buildInputsOf(registry, (path) => readFileSync(path, "utf8"));
      const plan = planBuildInputs(registry);
      const off = finishBuildInputs(plan, await readPlannedInputsAsync(plan, async (path) => readFileSync(path, "utf8")));
      expect(on.keepable).toBe(false);
      expect(on.reads.size).toBe(1);
      expect(off).toEqual(on);
    });

    test("the catalog built from them off the loop is the one built on it", async () => {
      const registry = await registryOf([...third(), ...devPlugins()]);
      const on = service(registry, { offLoop: false });
      const off = service(registry, { offLoop: true });
      await on.plugins.start();
      await off.plugins.start();
      try {
        expect(off.plugins.snapshot!.set.byProvider.has("devprov")).toBe(true);
        expect(off.plugins.snapshot!.set.refused.map((r) => r.pluginId)).toContain("dev-lost");
        expect(shape(off.plugins)).toEqual(shape(on.plugins));
        expect(off.plugins.buildStats.read).toBe(1);
      } finally {
        on.plugins.stop();
        off.plugins.stop();
      }
    });

    test("the inputs read is a step with an await in it, named apart from the build of the set", async () => {
      const registry = await registryOf([...third(), ...devPlugins()]);
      const off = service(registry, { offLoop: true });
      const names: string[] = [];
      const stop = observeNamedSteps((n) => names.push(n));
      try {
        await off.plugins.refresh();
      } finally {
        stop();
        off.plugins.stop();
      }
      expect(names).toContain("model plugins: catalog inputs");
      expect(names).toContain("model plugins: catalog read");
    });

    test("stopping while the inputs are being read leaves nothing under the home", async () => {
      const registry = await registryOf([...third(), ...devPlugins()]);
      const home = tempDir("moss-off-loop-inputs-gone-");
      let gone = false;
      const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home, serveCodeAdapters: false, readOffLoop: true, keptCatalogKey: new Uint8Array(randomBytes(32)), stopping: () => gone });
      const built = plugins.refresh();
      expect(plugins.snapshot).toBeUndefined();
      gone = true;
      await expect(built).rejects.toBeInstanceOf(ModelPluginsStopped);
      await new Promise<void>((resolve) => { setTimeout(resolve, 60); });
      expect(plugins.snapshot).toBeUndefined();
      expect(plugins.buildStats).toEqual({ memo: 0, kept: 0, read: 0, keptWrites: 0, catalogWrites: 0 });
      expect(existsSync(join(home, "run"))).toBe(false);
      // The service's own stop, mid-read, does the same.
      const other = service(registry, { offLoop: true, keep: true });
      const folded = other.plugins.refresh();
      other.plugins.stop();
      await expect(folded).rejects.toBeInstanceOf(ModelPluginsStopped);
      await new Promise<void>((resolve) => { setTimeout(resolve, 60); });
      expect(existsSync(join(other.home, "run"))).toBe(false);
      plugins.stop();
    });

    test("a plugin put during the inputs read is in the rerun", async () => {
      const registry = await registryOf([...devPlugins()]);
      const off = service(registry, { offLoop: true });
      try {
        const first = off.plugins.refresh();
        registry.put({ ...model("acme-models", "acme", { catalog: rowsFor("acme") }), approved: true });
        const second = off.plugins.refresh();
        const snaps = await Promise.all([first, second]);
        expect(snaps[0]).toBe(snaps[1]);
        expect(snaps[0]!.set.byProvider.has("acme")).toBe(true);
        expect(snaps[0]!.set.byProvider.has("devprov")).toBe(true);
        expect((await off.plugins.whenPublished()).set.byProvider.has("acme")).toBe(true);
        expect(off.plugins.buildStats.read).toBe(2);
      } finally {
        off.plugins.stop();
      }
    });
  });
});
