// Session icons on the signed settings stream (one `i:<session id>` record per session with an icon), on the REAL record stream
// over the in-memory link network, as settings-sync.test.ts runs it. Throwaway folders, dummy ids only.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync as makeTemp, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster } from "../../links/testing";
import { memoryPluginSettings, PluginSettings } from "../../plugin-host/api/settings";
import { memorySyncedStores, SyncedStores } from "../../plugin-host/api/storage";
import { SessionIcons, sessionIconsPath } from "../../sessions/session-icons";
import { loadSettings, saveSettings, type Settings } from "../../settings";
import { SystemClock } from "../../clock/system-clock";
import { sessionIconsSource, settingsRecordSource, settingsSource, startSettingsSync, type SettingsSync } from "../settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = makeTemp(join(tmpdir(), "si-")); temps.push(d); return d; };

const clock = new SystemClock();
setDefaultTimeout(30_000);
let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; });

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

/** Computers "Studio" and "Laptop"; `withIcons: false` makes one an engine from before icons (no icons part). */
async function world(o: { oldLaptop?: boolean } = {}) {
  const cluster = await makeLinkCluster(["Studio", "Laptop"], { clock, pairAll: true });
  stops.push(() => cluster.close());
  let now = Date.UTC(2026, 11, 15, 12);
  const tick = () => (now += 1_000);
  const computer = async (name: string, withIcons: boolean) => {
    const d = cluster.devices.get(name)!;
    const home = tmp();
    const path = join(home, "settings.json");
    saveSettings(path, { schemaVersion: 3 } as Settings);
    const registry = new FakePluginRegistry({ plugins: [] } as never);
    const backend = memoryPluginSettings();
    const host = new PluginSettings({ registry, backend });
    const icons = new SessionIcons(sessionIconsPath(home));
    const heard: string[] = [];
    icons.watch((id) => void heard.push(id));
    const notices: { kind: string; text: string }[] = [];
    const log: string[] = [];
    const listeners = new Set<() => void>();
    const sync: SettingsSync = await startSettingsSync({
      notices: { add: (n) => void notices.push({ kind: n.kind, text: n.text }) }, conflictBurstMs: 100,
      settingsPath: path, registry, pluginSettings: backend, pluginSettingsHost: () => host, stores: new SyncedStores(memorySyncedStores()), log: (m) => log.push(m),
      ...(withIcons ? { icons } : {}),
      onSettingsChanged: (fn) => { listeners.add(fn); return () => void listeners.delete(fn); },
      stream: { home, self: d.id, key: d.key, store: new MemorySecretStore(), transport: d.transport, registry: d.registry, now: () => now, log: (m) => log.push(m) },
    });
    stops.push(() => sync.stop());
    return {
      d, home, path, icons, heard, notices, log, sync,
      set(id: string, icon: string | undefined) { tick(); icons.set(id, icon); },
      edit(f: (s: Settings) => Settings) { tick(); saveSettings(path, f(loadSettings(path))); for (const fn of [...listeners]) fn(); },
    };
  };
  const a = await computer("Studio", true);
  const b = await computer("Laptop", o.oldLaptop !== true);
  const link = () => a.d.transport.connect(b.d.id);
  return { a, b, link, tick };
}

describe("session icons on the settings stream", () => {
  test("an icon set on A shows on B, and B hears the change (so its views are sent again)", async () => {
    const { a, b, link } = await world();
    await link();
    a.set("c_one", "rocket");
    await waitFor(() => b.icons.get("c_one") === "rocket");
    expect(b.heard).toEqual(["c_one"]);
    expect(b.sync.stream.meta("i:c_one")?.by).toBe(a.d.id);
  });

  test("the later write wins on both computers", async () => {
    const { a, b, link } = await world();
    await link();
    a.set("c_one", "rocket");
    await waitFor(() => b.icons.get("c_one") === "rocket");
    b.set("c_one", "star");
    await waitFor(() => a.icons.get("c_one") === "star");
    a.set("c_one", "moon");
    await waitFor(() => b.icons.get("c_one") === "moon");
    for (const c of [a, b]) expect([c.icons.get("c_one"), c.sync.stream.meta("i:c_one")?.deleted]).toEqual(["moon", false]);
  });

  test("a clash while apart keeps the later one on both, and raises no settings-sync-conflict notice", async () => {
    const { a, b, link } = await world();
    a.set("c_one", "rocket");
    await a.sync.stream.changed("i:c_one");
    b.set("c_one", "star");
    await b.sync.stream.changed("i:c_one");
    await link();
    await waitFor(() => a.icons.get("c_one") === "star" && b.icons.get("c_one") === "star");
    await Bun.sleep(400);
    expect([a.notices, b.notices]).toEqual([[], []]);
  });

  test("deleting the session on A clears its icon on B", async () => {
    const { a, b, link } = await world();
    await link();
    a.set("c_one", "rocket");
    a.set("c_two", "star");
    await waitFor(() => b.icons.get("c_one") === "rocket" && b.icons.get("c_two") === "star");
    // What `session.delete` does once the session is gone.
    a.set("c_one", undefined);
    await waitFor(() => b.icons.get("c_one") === undefined);
    expect(b.icons.get("c_two")).toBe("star");
    expect(b.sync.stream.meta("i:c_one")).toMatchObject({ deleted: true });
  });

  test("a computer that was off catches up when its link comes up", async () => {
    const { a, b, link } = await world();
    a.set("c_one", "rocket");
    await a.sync.stream.changed("i:c_one");
    await link();
    await waitFor(() => b.icons.get("c_one") === "rocket");
  });

  test("an engine from before icons skips just the icon record: its other records are taken and nothing is refused", async () => {
    const { a, b, link } = await world({ oldLaptop: true });
    await link();
    a.set("c_one", "rocket");
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    await waitFor(() => b.log.some((l) => l.includes("i:c_one from") && l.endsWith("skipped: not_accepted")));
    expect(b.icons.get("c_one")).toBeUndefined();
    expect(b.log.some((l) => l.includes("refused"))).toBe(false);
  });
});

describe("the icon records' shape", () => {
  const settingsFile = (): string => {
    const path = join(tmp(), "settings.json");
    saveSettings(path, { schemaVersion: 3 } as Settings);
    return path;
  };
  const source = (icons: SessionIcons) => settingsRecordSource({
    settings: settingsSource({ settingsPath: settingsFile() }),
    plugin: { list: () => [], read: () => undefined, apply() {} }, stores: { list: () => [], read: () => undefined, apply() {} },
    icons: sessionIconsSource(icons),
  });

  test("only a valid session id is taken, and only a valid icon name is a value", () => {
    const src = source(new SessionIcons(sessionIconsPath(tmp())));
    expect(src.accepts("i:c_one")).toBe(true);
    expect(src.accepts("i:b_alpha")).toBe(true);
    expect(src.accepts("i:")).toBe(false);
    expect(src.accepts("i:has space")).toBe(false);
    expect(src.accepts(`i:${"x".repeat(129)}`)).toBe(false);
    expect(src.decode(JSON.stringify("rocket"), "i:c_one")).toBe("rocket");
    for (const bad of [JSON.stringify("Rocket"), JSON.stringify(""), JSON.stringify("a".repeat(33)), "5", "{}", "[]", "null", "not json"]) expect([bad, src.decode(bad, "i:c_one")]).toEqual([bad, undefined]);
  });

  test("a source without the icons part takes and offers none", () => {
    const src = settingsRecordSource({ settings: settingsSource({ settingsPath: settingsFile() }), plugin: { list: () => [], read: () => undefined, apply() {} }, stores: { list: () => [], read: () => undefined, apply() {} } });
    expect(src.accepts("i:c_one")).toBe(false);
    expect(src.read("i:c_one")).toBeUndefined();
  });

  test("applying a value writes it, applying nothing clears it", () => {
    const icons = new SessionIcons(sessionIconsPath(tmp()));
    const src = source(icons);
    src.apply("i:c_one", "rocket", { writer: "w", via: "w" });
    expect(src.list()).toEqual(["i:c_one"]);
    expect(src.read("i:c_one")).toBe("rocket");
    src.apply("i:c_one", undefined, { writer: "w", via: "w" });
    expect(src.list()).toEqual([]);
  });
});
