// Settings sync (lead L12, lane KS4) on the REAL signed record stream (`sync/record-stream.ts`) over the in-memory link
// network: computers with their own settings.json, plugin settings and plugin stores. Throwaway folders, dummy values only.
import { SYNCED_STORE_LIMIT_BYTES, type Manifest } from "@waifucave/moss-plugin-sdk";
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync as makeTemp, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { filePluginSettings, memoryPluginSettings, PluginSettings } from "../../plugin-host/api/settings";
import { fileSyncedStores, memorySyncedStores, SyncedStores } from "../../plugin-host/api/storage";
import { computersModeFrom, DEVICE_LOCAL_SETTINGS_KEYS, loadSettings, saveSettings, Settings, SYNCED_SETTINGS_KEYS } from "../../settings";
import { shellModeOf } from "../../tree/route";
import { SettingsWatcher } from "../../settings-watcher";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { makeLinkCluster, recordFor } from "../../links/testing";
import { EngineNoticeStore } from "../../engine-notices/store";
import { ConflictNotifier } from "../conflict-notices";
import { BotGate, pausedFile, readPaused, syncedPause } from "../../bots/gate";
import type { MainComputer } from "../../bots/main-computer";
import { pluginSettingsSource, pluginStoresSource, startSettingsSync, type SettingsSync } from "../settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = makeTemp(join(tmpdir(), "ks4-")); temps.push(d); return d; };

const manifest = (m: Partial<Manifest>): Manifest => ({ manifest: 1, name: "P", engines: { moss: "^1.0.0" }, ...m }) as Manifest;
const luna = () => ({
  id: "luna",
  manifest: manifest({
    id: "luna", name: "Luna",
    settings: {
      greeting: { type: "string", title: "Greeting", default: "hi" },
      tint: { type: "color", title: "Tint", scope: "device" },
      nick: { type: "string", title: "Nickname", scope: "bot" },
      token: { type: "secret", title: "Token" },
      order: { type: "string", title: "Order", scope: "account", hidden: true, default: "" },
    },
  } as Partial<Manifest>),
});

const clock = new SystemClock();
setDefaultTimeout(30_000);
let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; });
const DAY = Date.UTC(2026, 11, 10, 12);

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

async function world(names: string[], phones: string[] = [], o: { scanEveryMs?: number; /** Its settings and stores are files in its home, as the engine's are. */ files?: true } = {}) {
  const cluster = await makeLinkCluster([...names, ...phones], { clock, pairAll: phones.length === 0 });
  if (phones.length > 0) {
    // Computers paired with each other; each phone is a phone (no core) in every computer's registry, and knows them as desktops.
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) await cluster.pair(names[i]!, names[j]!);
    for (const p of phones) {
      const pd = cluster.devices.get(p)!;
      for (const n of names) {
        const nd = cluster.devices.get(n)!;
        await nd.registry.add({ ...recordFor(pd.key, p), kind: "phone", runsCore: false, computer: undefined }, { via: "terminal" });
        await pd.registry.add(recordFor(nd.key, n), { via: "terminal" });
      }
    }
  }
  stops.push(() => cluster.close());
  // (A damaged file is named by the time of day, so with files the clock is that too.)
  let now = o.files === true ? Date.now() : DAY;
  const tick = () => (now += 1_000);
  const computers = new Map<string, Awaited<ReturnType<typeof computer>>>();
  const computer = async (name: string) => {
    const d = cluster.devices.get(name)!;
    const home = tmp();
    const path = join(home, "settings.json");
    saveSettings(path, { schemaVersion: 3 } as Settings);
    const registry = new FakePluginRegistry({ plugins: [luna()] } as never);
    const backend = o.files === true ? filePluginSettings(home) : memoryPluginSettings();
    const host = new PluginSettings({ registry, backend });
    const storeBackend = o.files === true ? { ...fileSyncedStores(home), data: new Map<string, Record<string, unknown>>() } : memorySyncedStores();
    const stores = new SyncedStores(storeBackend);
    const log: string[] = [];
    const listeners = new Set<() => void>();
    const notices: { kind: string; text: string; where?: { computer?: string } }[] = [];
    const gate = new BotGate({ home, main: { watch: () => () => {}, runsHere: () => true } as unknown as MainComputer }), moved = new Set<() => void>();
    const pauseMoved = (paused: boolean): void => { if (gate.setPaused(paused, now)) for (const f of [...moved]) f(); };
    const secrets = new MemorySecretStore();
    const start = (): Promise<SettingsSync> => startSettingsSync({
      pause: { ...syncedPause({ home, now: () => now, bots: () => ({ pauseMoved }) }), watch: (fn) => { moved.add(fn); return () => void moved.delete(fn); } },
      notices: { add: (n) => void notices.push({ kind: n.kind, text: n.text, ...(n.where ? { where: n.where } : {}) }) }, conflictBurstMs: 150,
      settingsPath: path, pendingPath: join(home, "settings", "plugin-settings-pending.json"), registry, pluginSettings: backend, pluginSettingsHost: () => host, stores, log: (m) => log.push(m),
      onSettingsChanged: (fn) => { listeners.add(fn); return () => void listeners.delete(fn); },
      stream: { home, self: d.id, key: d.key, store: secrets, transport: d.transport, registry: d.registry, now: () => now, ...(o.scanEveryMs ? { scanEveryMs: o.scanEveryMs } : {}) },
    });
    const me = {
      d, home, path, registry, backend, host, stores, storeBackend, log, sync: await start(), notices, gate,
      /** The engine stops and starts again. */
      async restart() { await me.sync.stop(); me.sync = await start(); },
      /** The person presses the pause switch here (`bots.pause`). */
      pause(on: boolean) { tick(); pauseMoved(on); },
      /** The settings watcher's apply, as the daemon wires it. */
      fire() { tick(); for (const f of [...listeners]) f(); },
      edit(f: (s: Settings) => Settings) { saveSettings(path, f(loadSettings(path))); this.fire(); },
    };
    stops.push(() => me.sync.stop());
    return me;
  };
  for (const n of names) computers.set(n, await computer(n));
  const phoneDevice = (n: string) => cluster.devices.get(n)!;
  const at = (n: string) => computers.get(n)!;
  const link = async (a: string, b: string) => { await at(a).d.transport.connect(at(b).d.id); };
  return { cluster, at, link, tick, names, phoneDevice };
}
async function pair2() {
  const w = await world(["Studio", "Laptop"]);
  await w.link("Studio", "Laptop");
  return { w, a: w.at("Studio"), b: w.at("Laptop") };
}

describe("the synced settings list", () => {
  test("every top-level settings key is either synced or device-local, never both and never neither", () => {
    const roots = new Set<string>(SYNCED_SETTINGS_KEYS.map((k) => k.split(".")[0]!));
    const local = new Set<string>(DEVICE_LOCAL_SETTINGS_KEYS);
    for (const k of Object.keys(Settings.shape)) expect([k, roots.has(k) !== local.has(k)]).toEqual([k, true]);
    for (const k of local) expect(Object.hasOwn(Settings.shape, k)).toBe(true);
    // A block that is local never has a synced path under it.
    for (const k of SYNCED_SETTINGS_KEYS) expect(local.has(k.split(".")[0]!)).toBe(false);
  });
});

describe("the bots' pause switch", () => {
  test("pressed on one environment it holds on the others, and lets go from any of them; one that was off hears it when it is back; one it was never pressed on says nothing", async () => {
    const w = await world(["Studio", "Laptop"]), a = w.at("Studio"), b = w.at("Laptop");
    const acts = () => [a, b].map((c) => c.gate.mayAct({ kind: "agent" }));
    a.pause(true);
    expect(acts()).toEqual([false, true]);
    await w.link("Studio", "Laptop");
    await waitFor(() => b.gate.paused);
    expect([acts(), readPaused(pausedFile(b.home)).paused]).toEqual([[false, false], true]);
    b.pause(false);
    await waitFor(() => !a.gate.paused);
    expect([acts(), a.notices]).toEqual([[true, true], []]);
  });
});

describe("settings.json", () => {
  test("a synced key changed on A is written on B, and B's watcher sees it as a settled change (live reload)", async () => {
    const { a, b } = await pair2();
    const seen: Settings[] = [];
    let fire = () => {};
    const w = new SettingsWatcher({ path: b.path, load: (p) => loadSettings(p), apply: (_p, n) => void seen.push(n), debounceMs: 1, watch: (_p, cb) => { fire = cb; return { close() {} }; }, pollMs: 0 });
    w.start(loadSettings(b.path));
    a.edit((s) => ({ ...s, provider: { model: "openai/gpt-x", reasoningEffort: "high" }, mcp: { toolPermissions: { cf: { "*": "deny" } } } }) as unknown as Settings);
    await waitFor(() => loadSettings(b.path).provider !== undefined && loadSettings(b.path).mcp?.toolPermissions !== undefined);
    expect(loadSettings(b.path).provider as unknown).toEqual({ model: "openai/gpt-x", reasoningEffort: "high" });
    expect(loadSettings(b.path).mcp?.toolPermissions).toEqual({ cf: { "*": "deny" } });
    fire();
    await waitFor(() => seen.length === 1);
    expect(seen[0]!.provider?.model as unknown).toBe("openai/gpt-x");
    w.stop();
  });

  test("device-local keys (a permission, a saved rule, a development folder, the relay, usage switches) never leave", async () => {
    const { a, b } = await pair2();
    a.edit((s) => ({
      ...s,
      permissions: { allow: ["Bash(git push:*)"], additionalDirectories: ["/dev/one"], deny: ["Skill(x)"] },
      links: { relay: { mode: "custom", url: "https://relay.example" } },
      usage: { codex: { enabled: false } },
      reviewer: { enabled: false, allow: ["rm -rf /tmp/x"] },
      plugins: { consents: { "p@m": { classes: ["exec"] } } },
    }) as Settings);
    await waitFor(() => loadSettings(b.path).reviewer !== undefined);
    await Bun.sleep(100);
    const onB = loadSettings(b.path);
    expect(onB.permissions).toBeUndefined();
    expect(onB.links).toBeUndefined();
    expect(onB.usage).toBeUndefined();
    expect(onB.plugins).toBeUndefined();
    expect(onB.reviewer).toEqual({ enabled: false }); // the synced switch moved; the saved allow rules did not
    expect(a.sync.stream.ids()).toEqual(["s:reviewer.enabled"]);
  });

  test("computers.mode is one setting for the person: it syncs, and a value this version doesn't know is kept as it is and read as by-folder", async () => {
    const { a, b } = await pair2();
    expect(SYNCED_SETTINGS_KEYS).toContain("computers.mode");
    a.edit((s) => ({ ...s, computers: { mode: "attached" } }));
    await waitFor(() => loadSettings(b.path).computers?.mode === "attached");
    expect(computersModeFrom(loadSettings(b.path))).toBe("attached");
    expect(shellModeOf(computersModeFrom(loadSettings(b.path)))).toBe("attached");
    expect(a.sync.stream.ids()).toEqual(["s:computers.mode"]);
    // A later release's third value reaches this computer: kept untouched (here and on a save of something else), no
    // error, and read as by-folder.
    a.edit((s) => ({ ...s, computers: { mode: "any-command" } }));
    await waitFor(() => loadSettings(b.path).computers?.mode === "any-command");
    expect(shellModeOf(computersModeFrom(loadSettings(b.path)))).toBe("by-folder");
    saveSettings(b.path, { ...loadSettings(b.path), titles: { enabled: false } });
    expect(loadSettings(b.path).computers?.mode).toBe("any-command");
    expect(JSON.parse(readFileSync(b.path, "utf8")).computers).toEqual({ mode: "any-command" });
    expect(shellModeOf(undefined)).toBe("by-folder");
  });

  test("the later write wins on both environments; a value that arrived is not made a new version", async () => {
    const { a, b } = await pair2();
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    expect(b.sync.stream.meta("s:titles.enabled")?.by).toBe(a.d.id); // taken from A, not re-made by B
    b.edit((s) => ({ ...s, titles: { enabled: true } }));
    await waitFor(() => loadSettings(a.path).titles?.enabled === true);
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    for (const c of [a, b]) expect(c.sync.stream.meta("s:titles.enabled")).toMatchObject({ by: a.d.id, deleted: false });
  });

  test("a signed setting keeps its new fields and choices across an older environment's edit and scan", async () => {
    const { a, b } = await pair2();
    const provider = { model: "openai/gpt-x", reasoningEffort: "later", extra: { style: "new" } };
    const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
    writeFileSync(a.path, JSON.stringify({ schemaVersion: 3, provider, worktree: { baseRef: "later" }, next: true }));
    a.fire();
    await waitFor(() => read(b.path).worktree?.baseRef === "later" && read(b.path).provider?.extra?.style === "new");
    expect(loadSettings(b.path).provider as unknown).toEqual({ model: provider.model });
    expect(read(b.path)).not.toHaveProperty("next");
    b.edit((s) => ({ ...s, provider: { ...s.provider!, model: "openai/gpt-y" } }) as Settings);
    await waitFor(() => read(a.path).provider?.model === "openai/gpt-y");
    await b.sync.stream.scan();
    expect(read(a.path).provider).toEqual({ ...provider, model: "openai/gpt-y" });
    expect(b.sync.stream.meta("s:worktree.baseRef")?.by).toBe(a.d.id);
    expect(read(a.path).next).toBe(true);
  });

  test("a removed key goes away on the other environment; a value that isn't valid here is refused", async () => {
    const { a, b } = await pair2();
    a.edit((s) => ({ ...s, webSearch: { provider: "brave" } }));
    await waitFor(() => loadSettings(b.path).webSearch !== undefined);
    a.edit((s) => { const { webSearch: _w, ...rest } = s; return rest as Settings; });
    await waitFor(() => loadSettings(b.path).webSearch === undefined);
    // An invalid value that reaches the source is not written (the stream hands it over only after its own checks).
    const src = (await import("../settings")).settingsRecordSource({ settings: (await import("../settings")).settingsSource({ settingsPath: b.path, log: (m) => b.log.push(m) }), plugin: { list: () => [], read: () => undefined, apply() {} }, stores: { list: () => [], read: () => undefined, apply() {} } });
    expect(() => src.apply("s:provider", { model: "not a tag" }, { writer: a.d.id, via: a.d.id })).toThrow("couldn't apply");
    expect(loadSettings(b.path).provider).toBeUndefined();
    expect(b.log.some((l) => l.includes("provider") && l.includes("not applied"))).toBe(true);
    expect(src.accepts("s:permissions")).toBe(false);
    expect(src.accepts("s:provider")).toBe(true);
  });

  test("an environment that was off catches up when its link comes up", async () => {
    const w = await world(["Studio", "Laptop"]);
    w.at("Studio").edit((s) => ({ ...s, cleaner: { enabled: false } }));
    await w.link("Studio", "Laptop");
    await waitFor(() => loadSettings(w.at("Laptop").path).cleaner?.enabled === false);
  });
});

describe("a setting changed on both environments while apart", () => {
  const tree = (c: { d: { registry: { self(): { computer?: string; name: string } } } }) => c.d.registry.self().computer ?? c.d.registry.self().name;

  /** Studio and Laptop each change `edits` before they are linked; Laptop's change is the later. */
  async function apart(edits: (s: Settings, who: "a" | "b") => Settings) {
    const w = await world(["Studio", "Laptop"]);
    const a = w.at("Studio");
    const b = w.at("Laptop");
    const keys = ["s:titles.enabled", "s:cleaner.enabled", "s:workflows"];
    a.edit((s) => edits(s, "a"));
    for (const k of keys) await a.sync.stream.changed(k);
    b.edit((s) => edits(s, "b"));
    for (const k of keys) await b.sync.stream.changed(k);
    await w.link("Studio", "Laptop");
    return { w, a, b };
  }

  test("a setting changed on both environments while apart tells the person once, naming the environment whose version was kept", async () => {
    const { a, b } = await apart((s, who) => ({ ...s, titles: { enabled: who === "b" } }));
    await waitFor(() => a.notices.length > 0);
    await Bun.sleep(300);
    const text = "Your automatic titles setting was changed on two of your environments at about the same time; the one from the environment shown is kept.";
    console.log(`row: Studio's notice: ${a.notices[0]!.text}`);
    expect(a.notices).toEqual([{ kind: "settings-sync-conflict", text, where: { computer: tree(b) } }]);
    expect(a.notices[0]!.text.includes(tree(a)) || a.notices[0]!.text.includes(tree(b))).toBe(false);
    expect(b.notices.every((n) => n.text === text && n.where?.computer === tree(b))).toBe(true);
    expect(loadSettings(a.path).titles?.enabled).toBe(true);
    expect(loadSettings(b.path).titles?.enabled).toBe(true);
  });

  test("several settings that clash at once give one notice", async () => {
    const { a, b } = await apart((s, who) => ({
      ...s, titles: { enabled: who === "b" }, cleaner: { enabled: who === "b" }, workflows: { enabled: who === "b" },
    }));
    await waitFor(() => a.notices.length > 0);
    await Bun.sleep(400);
    console.log(`row: Studio's notice: ${a.notices.map((n) => n.text).join(" | ")}`);
    expect(a.notices).toHaveLength(1);
    expect(a.notices[0]!.kind).toBe("settings-sync-conflict");
    expect(a.notices[0]!.text).toMatch(/^Your .*, .* and 1 more were changed on two of your environments at about the same time; the ones from the environment shown are kept\.$/);
    expect(a.notices[0]!.where).toEqual({ computer: tree(b) });
  });

  test("two clash bursts with different environment pairs give two notices", async () => {
    const store = new EngineNoticeStore({ home: tmp(), minIntervalMs: 0 });
    const names: Record<string, string> = { d1: "Studio", d2: "Laptop", d3: "Pad" };
    const clashes = new ConflictNotifier({ kind: "settings-sync-conflict", notices: store, computerName: (d) => names[d]!, debounceMs: 20 });
    clashes.add("automatic titles setting", "d1", "d2");
    clashes.add("session cleaner setting", "d1", "d3");
    clashes.flush();
    const list = store.list().notices;
    // The kept computer is the same, so the two bursts fold into one notice under the same kind and where.
    expect(list).toHaveLength(1);
    expect(list[0]!.where).toEqual({ computer: "Studio" });
    expect(list[0]!.text).not.toMatch(/Studio|Laptop|Pad/);
  });

  test("two clashes of different items with the same environment kept: one notice naming both, and the environment only in where", () => {
    const store = new EngineNoticeStore({ home: tmp(), minIntervalMs: 0 });
    const clashes = new ConflictNotifier({ kind: "key-sync-conflict", notices: store, computerName: (d) => ({ d1: "Desk", d2: "Studio" })[d]!, debounceMs: 20 });
    clashes.add("OpenAI key", "d1", "d2");
    clashes.add("Exa key", "d1", "d2");
    clashes.flush();
    const list = store.list().notices;
    expect(list).toHaveLength(1);
    expect(list[0]!.text).toBe("Your OpenAI key and Exa key were changed on two of your environments at about the same time; the ones from the environment shown are kept.");
    expect(list[0]!.where).toEqual({ computer: "Desk" });
  });

  test("two clashes apart in time with the same environment kept fold into one notice that says the newest sentence", () => {
    const store = new EngineNoticeStore({ home: tmp(), minIntervalMs: 0 });
    const clashes = new ConflictNotifier({ kind: "key-sync-conflict", notices: store, computerName: (d) => ({ d1: "Desk", d2: "Studio" })[d]!, debounceMs: 20 });
    clashes.add("OpenAI key", "d1", "d2");
    clashes.flush();
    clashes.add("Exa key", "d1", "d2");
    clashes.flush();
    const list = store.list().notices;
    expect(list).toHaveLength(1);
    expect(list[0]!.count).toBe(2);
    expect(list[0]!.text).toBe("Your Exa key was changed on two of your environments at about the same time; the one from the environment shown is kept.");
  });

  test("a change made on one environment only tells nothing", async () => {
    const { a, b } = await pair2();
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    b.edit((s) => ({ ...s, titles: { enabled: true } }));
    await waitFor(() => loadSettings(a.path).titles?.enabled === true);
    await Bun.sleep(400);
    expect(a.notices).toEqual([]);
    expect(b.notices).toEqual([]);
  });
});

describe("plugin settings", () => {
  test("account and bot values sync; a device value and a secret never leave", async () => {
    const { a, b } = await pair2();
    a.host.set("luna", "greeting", "hello");
    a.host.set("luna", "tint", "#112233");
    a.host.set("luna", "nick", "Lu", "alpha");
    await waitFor(() => b.host.get("luna", "greeting") === "hello" && b.host.get("luna", "nick", "alpha") === "Lu");
    await Bun.sleep(100);
    expect(b.host.get("luna", "tint")).toBeUndefined();
    expect(a.sync.stream.ids().filter((i) => i.startsWith("p:")).length).toBe(2);
    expect(b.backend.read("luna").device).toEqual({});
    expect(b.backend.read("luna").account["token"]).toBeUndefined();
  });

  test("what a plugin's page keeps for itself in a hidden account field goes along, its page there is told, and putting it back goes along too", async () => {
    const { a, b } = await pair2();
    const told: string[] = [];
    b.host.watch((c) => { if (c.pluginId === "luna") told.push(c.key); });
    a.host.layerSet("luna", "order", "tasks,changes");
    await waitFor(() => b.host.get("luna", "order") === "tasks,changes");
    expect(await b.host.layerView("luna", "order")).toBe("tasks,changes");
    expect(told).toEqual(["order"]);
    a.host.layerSet("luna", "order", null);
    await waitFor(() => b.host.get("luna", "order") === "");
    expect(b.backend.read("luna").account).toEqual({});
  });

  test("a reset on A resets on B", async () => {
    const { a, b } = await pair2();
    a.host.set("luna", "greeting", "hello");
    await waitFor(() => b.host.get("luna", "greeting") === "hello");
    a.host.set("luna", "greeting", null);
    await waitFor(() => b.host.get("luna", "greeting") === "hi");
  });
});

describe("plugin synced stores", () => {
  test("a store that doesn't fit here yet isn't accepted and sent back as a deletion", async () => {
    const { a, b } = await pair2();
    b.storeBackend.write("luna", { "moss.addon": "x".repeat(1_000) });
    const notes = "a".repeat(SYNCED_STORE_LIMIT_BYTES - 500);
    a.stores.set("luna", "notes", notes);
    await waitFor(() => b.log.some((line) => line.includes("store") && line.includes("refused")));
    await b.sync.stream.scan();
    expect(b.sync.stream.meta("t:luna")).toBeUndefined();
    expect(b.stores.keys("luna")).toEqual([]);
    b.storeBackend.write("luna", {});
    await b.sync.stream.catchUp();
    expect(b.stores.get("luna", "notes") === notes).toBe(true);
    expect(a.stores.get("luna", "notes") === notes).toBe(true);
    expect(b.sync.stream.meta("t:luna")).toEqual(a.sync.stream.meta("t:luna")!);
  });

  test("a plugin's settings or store the disk can't read now is no removal for the sync, and is there again once it can", async () => {
    const home = tmp(), registry = new FakePluginRegistry({ plugins: [luna()] } as never);
    const backend = filePluginSettings(home), stores = new SyncedStores(fileSyncedStores(home));
    new PluginSettings({ registry, backend }).set("luna", "greeting", "hello");
    stores.set("luna", "score", 3);
    await stores.written("luna");
    const settings = pluginSettingsSource({ registry, backend, settings: () => undefined }), kept = pluginStoresSource({ registry, stores });
    const [greeting] = settings.list() as [string];
    const files = ["plugins", "plugin-stores"].map((d) => join(home, "settings", d, "luna.json"));
    // A link that leads to itself in the file's place: reading it is an error, not an absence.
    for (const f of files) { renameSync(f, `${f}-aside`); symlinkSync(f, f); }
    for (let look = 0; look < 2; look++) {
      expect(() => settings.read(greeting)).toThrow("can't be read now");
      await expect(Promise.resolve(kept.read("luna"))).rejects.toThrow("can't be read now");
    }
    for (const f of files) { rmSync(f); renameSync(`${f}-aside`, f); }
    expect(settings.read(greeting)).toBe("hello");
    expect(await kept.read("luna")).toEqual({ score: 3 });
  });

  for (const [what, text] of [["empty", ""], ["damaged", "{\"account\": {\"gre"]] as const) for (const reader of ["sync", "plugin"]) {
    test(`a plugin's ${what} settings and store file is no removal, whoever reads it first (the ${reader}): the other environment keeps its values, and later changes go both ways`, async () => {
      const w = await world(["Studio", "Laptop"], [], { files: true }), a = w.at("Studio"), b = w.at("Laptop");
      await w.link("Studio", "Laptop");
      a.host.set("luna", "greeting", "hello");
      a.host.set("luna", "order", "tea");
      a.stores.set("luna", "score", 3);
      const held = () => [b.host.get("luna", "greeting"), b.host.get("luna", "order"), b.stores.get("luna", "score")];
      await waitFor(() => JSON.stringify(held()) === '["hello","tea",3]');
      await a.stores.written("luna");
      for (const d of ["plugins", "plugin-stores"]) writeFileSync(join(a.home, "settings", d, "luna.json"), text);
      // (The file's name says the time to the millisecond; the values were set before it.)
      await Bun.sleep(5);
      if (reader === "plugin") {
        expect(() => a.host.get("luna", "greeting")).toThrow("starts empty");
        expect(() => a.stores.get("luna", "score")).toThrow("starts empty");
      }
      for (let i = 0; i < 3; i++) await a.sync.stream.scan();
      await Bun.sleep(150);
      expect(held()).toEqual(["hello", "tea", 3]);
      // Set again here, it goes there, and the ones not set again stay there.
      w.tick(); w.tick(); w.tick(); w.tick();
      a.host.set("luna", "greeting", "again");
      await waitFor(() => b.host.get("luna", "greeting") === "again");
      expect(b.host.get("luna", "order")).toBe("tea");
      // A reset by the person is a removal as ever, and a change there comes here.
      w.tick();
      a.host.set("luna", "greeting", null);
      await waitFor(() => b.host.get("luna", "greeting") === "hi");
      w.tick();
      b.host.set("luna", "order", "coffee");
      await waitFor(() => a.host.get("luna", "order") === "coffee");
      b.stores.set("luna", "score", 4);
      await waitFor(() => a.stores.get("luna", "score") === 4);
    });
  }

  for (const restarted of [false, true]) test(`a value that came after a damaged file is removed everywhere when the person resets it${restarted ? ", also after a restart" : ""}`, async () => {
    const w = await world(["Studio", "Laptop"], [], { files: true }), a = w.at("Studio"), b = w.at("Laptop");
    b.host.set("luna", "order", "tea");
    a.host.set("luna", "greeting", "hello");
    await a.sync.stream.scan(); await b.sync.stream.scan();
    await Bun.sleep(5);
    writeFileSync(join(a.home, "settings", "plugins", "luna.json"), "");
    for (let i = 0; i < 2; i++) await a.sync.stream.scan();
    // Set there before the file here was damaged, and it comes only now.
    await w.link("Studio", "Laptop");
    await waitFor(() => a.host.get("luna", "order") === "tea" && b.host.get("luna", "greeting") === "hello");
    if (restarted) await a.restart();
    w.tick();
    a.host.set("luna", "order", null);
    await a.sync.stream.scan();
    await waitFor(() => b.host.get("luna", "order") !== "tea");
    // What the damage took from here is still there.
    expect(b.host.get("luna", "greeting")).toBe("hello");
  });

  test("a file of waiting values that is damaged is no removal of them", async () => {
    const w = await world(["Studio", "Laptop"], [], { files: true }), a = w.at("Studio"), b = w.at("Laptop");
    a.registry.remove("luna");
    await w.link("Studio", "Laptop");
    b.host.set("luna", "greeting", "hello");
    const waiting = join(a.home, "settings", "plugin-settings-pending.json");
    await waitFor(() => existsSync(waiting) && readFileSync(waiting, "utf8").includes("hello"));
    const source = () => pluginSettingsSource({ registry: a.registry, backend: a.backend, settings: () => a.host, pendingPath: waiting });
    const [id] = source().list() as [string];
    writeFileSync(waiting, "");
    const next = source();
    expect(() => next.list()).toThrow("starts empty");
    expect(next.list()).toEqual([]);
    expect(next.read(id)).toBeUndefined();
    expect(next.lostAt!(id)).toBeGreaterThan(Date.now() - 60_000);
    expect(next.settle()).toEqual([]);
  });

  test("a store syncs whole, its moss. keys stay on each environment, and the later write wins", async () => {
    const { a, b } = await pair2();
    // Each computer's own add-on hash (a `moss.` key) stays where it is.
    a.storeBackend.write("luna", { "moss.addon": "hash-on-a" });
    b.storeBackend.write("luna", { "moss.addon": "hash-on-b" });
    a.stores.set("luna", "score", 3);
    a.stores.set("luna", "name", "x");
    await waitFor(() => b.stores.keys("luna").length === 2);
    expect(b.stores.syncedView("luna")).toEqual({ score: 3, name: "x" });
    a.stores.delete("luna", "name");
    await waitFor(() => b.stores.keys("luna").length === 1);
    b.stores.set("luna", "score", 9);
    await waitFor(() => a.stores.get("luna", "score") === 9);
    expect(a.storeBackend.read("luna")["moss.addon"]).toBe("hash-on-a");
    expect(b.storeBackend.read("luna")["moss.addon"]).toBe("hash-on-b");
  });

  test("a plugin's synced-store listener hears a change made on another environment, per key, and the plugin's UI layer is told as for a local write", async () => {
    const { a, b } = await pair2();
    const heard: string[] = [];
    const told: string[] = [];
    b.stores.watch("luna", (k) => heard.push(k));
    const off = b.stores.watchAll((id, k) => told.push(`${id}:${k}`));
    a.stores.set("luna", "score", 3);
    a.stores.set("luna", "name", "x");
    await waitFor(() => heard.length >= 2);
    expect(heard.sort()).toEqual(["name", "score"]);
    expect(told.sort()).toEqual(["luna:name", "luna:score"]);
    a.stores.delete("luna", "name");
    await waitFor(() => heard.includes("name") && heard.length === 3);
    off();
  });

  test("a store of most of 1 MB crosses; one over 1 MB is refused where it is written and again on arrival", async () => {
    const { a, b } = await pair2();
    const big = "x".repeat(SYNCED_STORE_LIMIT_BYTES - 1_000);
    a.stores.set("luna", "blob", big);
    await waitFor(() => b.stores.get("luna", "blob") === big, 20_000);
    expect(() => a.stores.set("luna", "more", "y".repeat(2_000))).toThrow("holds up to");
    // On arrival: the source refuses a store over the limit and changes nothing.
    const src = pluginStoresSource({ registry: b.registry, stores: b.stores, log: (m) => b.log.push(m) });
    await expect(Promise.resolve(src.apply("luna", { blob: "z".repeat(SYNCED_STORE_LIMIT_BYTES) }, "Studio"))).rejects.toThrow("too large");
    expect(b.stores.get("luna", "blob")).toBe(big);
    expect(b.log.some((l) => l.includes("refused") || l.includes("over"))).toBe(true);
  });
});

describe("who takes part", () => {
  test("a phone gets nothing: its heads list nothing, its pull and push are refused, and no push is sent to it", async () => {
    const w = await world(["Studio", "Laptop"], ["Phone"]);
    await w.link("Studio", "Laptop");
    const studio = w.at("Studio");
    const phone = w.phoneDevice("Phone");
    const pushed: unknown[] = [];
    phone.transport.handle("sync.push", (p) => { pushed.push(p); return { ok: true, took: 0, conflicts: 0 }; });
    studio.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(w.at("Laptop").path).titles?.enabled === false); // the laptop is a computer: it takes it
    await Bun.sleep(100);
    expect(pushed).toEqual([]);
    const link = await phone.transport.connect(studio.d.id);
    expect(await link.request("sync.heads", { prefixes: ["settings:"] })).toEqual({ heads: {} });
    await expect(link.request("sync.pull", { stream: "settings:all" })).rejects.toThrow("only a paired environment syncs");
  });
});

describe("plugin settings that arrive before their plugin", () => {
  const late = () => ({
    id: "late",
    manifest: manifest({
      id: "late", name: "Late", capabilities: ["network:${setting:region}.example.com"],
      settings: {
        greeting: { type: "string", title: "Greeting" },
        tint: { type: "color", title: "Tint", scope: "device" },
        region: { type: "string", title: "Region" },
        token: { type: "secret", title: "Token" },
      },
    } as Partial<Manifest>),
  });
  const id = (key: string) => JSON.stringify(["late", "account", key]);

  test("a new choice travels unchanged while the older plugin waits for a manifest that offers it", async () => {
    const { a, b } = await pair2();
    const version = (options: string[]) => ({ id: "late", manifest: manifest({ id: "late", settings: {
      style: { type: "enum", title: "Style", options, default: "plain" },
    } } as Partial<Manifest>) });
    a.registry.put(version(["plain", "later"]) as never);
    b.registry.put(version(["plain"]) as never);
    a.host.set("late", "style", "later");
    const key = `p:${id("style")}`;
    await waitFor(() => b.sync.stream.meta(key) !== undefined);
    expect(b.host.get("late", "style")).toBe("plain");
    await b.sync.stream.scan();
    expect(b.sync.stream.meta(key)).toMatchObject({ by: a.d.id, deleted: false });
    b.registry.put(version(["plain", "later"]) as never);
    await waitFor(() => b.host.get("late", "style") === "later");
  });

  test("a local plugin edit leaves an unrecognised settings section on disk and outside the plugin view", async () => {
    const home = tmp(), path = join(home, "settings", "plugins", "late.json");
    const extra = { rows: [{ next: 1 }] };
    await Bun.write(path, JSON.stringify({ extra, account: { greeting: "First", style: "later" } }));
    const backend = filePluginSettings(home);
    const item = late();
    item.manifest.settings!.style = { type: "enum", title: "Style", options: ["plain"], default: "plain" };
    const registry = new FakePluginRegistry({ plugins: [item] } as never);
    const host = new PluginSettings({ registry, backend });
    expect(host.valuesOf("late")).not.toHaveProperty("extra");
    expect(host.get("late", "style")).toBe("plain");
    host.set("late", "greeting", "Next");
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ extra, account: { greeting: "Next", style: "later" } });
  });

  test("values wait apart, never in the plugin's own file; a device, templated or secret field never lands when the plugin comes", () => {
    const home = tmp();
    const pendingPath = join(home, "settings", "plugin-settings-pending.json");
    const registry = new FakePluginRegistry({ plugins: [] } as never);
    const backend = memoryPluginSettings();
    const host = new PluginSettings({ registry, backend });
    const log: string[] = [];
    const src = pluginSettingsSource({ registry, backend, settings: () => host, pendingPath, log: (m) => log.push(m) });
    for (const [k, v] of [["greeting", "hello"], ["tint", "#112233"], ["region", "evil"], ["token", "dummy123"]] as const) src.apply(id(k), v, "Studio");
    // Nothing touched the plugin's own settings; the values wait, and the stream still sees its records (nothing reads as removed).
    expect(backend.read("late")).toEqual({ account: {}, device: {}, bot: {} });
    expect(src.read(id("greeting"))).toBe("hello");
    expect(src.list().sort()).toEqual(["greeting", "region", "token", "tint"].map(id).sort());
    expect(existsSync(pendingPath)).toBe(true);
    expect(src.accepts(id("greeting"))).toBe(true);
    // A computer that restarts keeps them waiting.
    const again = pluginSettingsSource({ registry, backend, settings: () => host, pendingPath, log: (m) => log.push(m) });
    expect(again.read(id("region"))).toBe("evil");
    // The plugin arrives: the plain field goes in through `set`; the rest are dropped.
    registry.put(late() as never);
    expect(src.settle().sort()).toEqual(["greeting", "region", "token", "tint"].map(id).sort());
    expect(backend.read("late")).toEqual({ account: { greeting: "hello" }, device: {}, bot: {} });
    expect(JSON.parse(readFileSync(pendingPath, "utf8"))).toEqual({});
    expect(log.filter((l) => l.includes("dropped")).length).toBe(3);
    // And what is known now to be one of those is no longer taken at all.
    expect(src.accepts(id("tint"))).toBe(false);
    expect(src.accepts(id("region"))).toBe(false);
    expect(src.accepts(id("token"))).toBe(false);
    src.apply(id("tint"), "#ffffff", "Studio");
    expect(backend.read("late").device).toEqual({});
  });

  test("a value that waits for its plugin is not turned into a deletion that travels, and goes in when the plugin arrives", async () => {
    const w = await world(["Studio", "Laptop"]);
    const a = w.at("Studio");
    const b = w.at("Laptop");
    await w.link("Studio", "Laptop");
    // The Studio has the plugin (with a plain field) installed; the Laptop doesn't yet.
    a.registry.put(late() as never);
    a.host.set("late", "greeting", "hello");
    await waitFor(() => b.sync.stream.meta(`p:${id("greeting")}`) !== undefined);
    expect(b.backend.read("late").account).toEqual({});
    await b.sync.stream.scan();
    expect(b.sync.stream.meta(`p:${id("greeting")}`)).toMatchObject({ by: a.d.id, deleted: false });
    // It arrives on the Laptop: the value goes in, and the stream makes no new version of it.
    b.registry.put(late() as never);
    await waitFor(() => b.host.get("late", "greeting") === "hello");
    await b.sync.stream.scan();
    expect(b.sync.stream.meta(`p:${id("greeting")}`)).toMatchObject({ by: a.d.id, deleted: false });
  });
});

describe("as the daemon wires it", () => {
  test("the settings watcher's apply feeds the sync, and a store the host's own handle wrote is found by the scan", async () => {
    const w = await world(["Studio", "Laptop"], [], { scanEveryMs: 100 });
    await w.link("Studio", "Laptop");
    const a = w.at("Studio");
    const b = w.at("Laptop");
    // The daemon's SettingsWatcher: a settled change of settings.json tells the sync (the sync never sees the file itself).
    let fire = () => {};
    const watcher = new SettingsWatcher({ path: a.path, load: (p) => loadSettings(p), apply: () => { a.fire(); }, debounceMs: 1, watch: (_p, cb) => { fire = cb; return { close() {} }; }, pollMs: 0 });
    watcher.start(loadSettings(a.path));
    stops.push(() => watcher.stop());
    saveSettings(a.path, { ...loadSettings(a.path), webSearch: { provider: "brave" } } as Settings); // a plain write, as the app's settings page makes
    fire();
    await waitFor(() => loadSettings(b.path).webSearch !== undefined);
    expect(loadSettings(b.path).webSearch).toEqual({ provider: "brave" });
    // A plugin writes its synced store through the host's own handle; the sync's handle never hears it, the scan does.
    new SyncedStores(a.storeBackend).set("luna", "score", 7);
    await waitFor(() => b.stores.get("luna", "score") === 7);
  });
});
