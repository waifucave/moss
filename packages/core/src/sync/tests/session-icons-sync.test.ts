// Session icons on their own signed record stream (sync/icons.ts: one record per session with an icon), beside the settings stream, on the
// REAL record stream over the in-memory link network, as settings-sync.test.ts runs it. Throwaway folders, dummy ids only.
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
import { ICONS_RECORD_LIMITS, sessionIconsRecordSource, startIconSync, type IconSync } from "../icons";
import { startSettingsSync, type SettingsSync } from "../settings";
import { RECORD_LIMITS } from "../record-stream";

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

/** Computers "Studio" and "Laptop", each with the settings stream and (unless `noIconsOnLaptop`) the icons' stream: the Laptop
 *  without it is a build from before icons. `iconLimits` narrows the icons' stream's cap (a test seam). */
async function world(o: { noIconsOnLaptop?: boolean; iconLimits?: { records: number } } = {}) {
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
    const streamOpts = { home, self: d.id, key: d.key, store: new MemorySecretStore(), transport: d.transport, registry: d.registry, now: () => now, log: (m: string) => log.push(m) };
    const sync: SettingsSync = await startSettingsSync({
      notices: { add: (n) => void notices.push({ kind: n.kind, text: n.text }) }, conflictBurstMs: 100,
      settingsPath: path, registry, pluginSettings: backend, pluginSettingsHost: () => host, stores: new SyncedStores(memorySyncedStores()), log: (m) => log.push(m),
      onSettingsChanged: (fn) => { listeners.add(fn); return () => void listeners.delete(fn); },
      stream: streamOpts,
    });
    stops.push(() => sync.stop());
    let iconSync: IconSync | undefined;
    if (withIcons) {
      iconSync = await startIconSync({ icons, stream: { ...streamOpts, ...(o.iconLimits ? { limits: o.iconLimits } : {}) } });
      stops.push(() => iconSync!.stop());
    }
    return {
      d, home, path, icons, heard, notices, log, sync, iconSync,
      set(id: string, icon: string | undefined) { tick(); icons.set(id, icon); },
      edit(f: (s: Settings) => Settings) { tick(); saveSettings(path, f(loadSettings(path))); for (const fn of [...listeners]) fn(); },
    };
  };
  const a = await computer("Studio", true);
  const b = await computer("Laptop", o.noIconsOnLaptop !== true);
  const link = () => a.d.transport.connect(b.d.id);
  return { a, b, link, tick };
}

describe("session icons on their own stream", () => {
  test("an icon set on A shows on B, and B hears the change (so its views are sent again)", async () => {
    const { a, b, link } = await world();
    await link();
    a.set("c_one", "rocket");
    await waitFor(() => b.icons.get("c_one") === "rocket");
    expect(b.heard).toEqual(["c_one"]);
    expect(b.iconSync!.stream.meta("c_one")?.by).toBe(a.d.id);
    // The settings stream holds none of it.
    expect([a.sync.stream.ids(), b.sync.stream.ids()]).toEqual([[], []]);
  });

  test("the later write wins on both environments", async () => {
    const { a, b, link } = await world();
    await link();
    a.set("c_one", "rocket");
    await waitFor(() => b.icons.get("c_one") === "rocket");
    b.set("c_one", "star");
    await waitFor(() => a.icons.get("c_one") === "star");
    a.set("c_one", "moon");
    await waitFor(() => b.icons.get("c_one") === "moon");
    for (const c of [a, b]) expect([c.icons.get("c_one"), c.iconSync!.stream.meta("c_one")?.deleted]).toEqual(["moon", false]);
  });

  test("a clash while apart keeps the later one on both, and raises no settings-sync-conflict notice", async () => {
    const { a, b, link } = await world();
    a.set("c_one", "rocket");
    await a.iconSync!.stream.changed("c_one");
    b.set("c_one", "star");
    await b.iconSync!.stream.changed("c_one");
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
    expect(b.iconSync!.stream.meta("c_one")).toMatchObject({ deleted: true });
  });

  test("an environment that was off catches up when its link comes up", async () => {
    const { a, b, link } = await world();
    a.set("c_one", "rocket");
    await a.iconSync!.stream.changed("c_one");
    await link();
    await waitFor(() => b.icons.get("c_one") === "rocket");
  });

  test("settings still sync while icons are present, and the icons never use the settings stream's records", async () => {
    const { a, b, link } = await world();
    await link();
    for (let i = 0; i < 40; i++) a.set(`c_${i}`, "rocket");
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false && b.icons.get("c_39") === "rocket");
    expect(a.sync.stream.ids()).toEqual(["s:titles.enabled"]);
    expect(a.iconSync!.stream.ids()).toHaveLength(40);
  });

  test("icons filling their own stream's cap stop only icons: a setting still syncs", async () => {
    const { a, b, link } = await world({ iconLimits: { records: 5 } });
    await link();
    for (let i = 0; i < 8; i++) a.set(`c_${i}`, "rocket");
    await waitFor(() => a.iconSync!.stream.ids().length === 5);
    await Bun.sleep(300);
    expect(a.iconSync!.stream.ids().length).toBe(5);
    expect(a.log.some((l) => l.includes("icons:") && l.includes("more than 5 records"))).toBe(true);
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    expect(b.log.some((l) => l.includes("[settings: sync]") && l.includes("refused"))).toBe(false);
    // The icons' own cap is wider than the settings' own.
    expect(ICONS_RECORD_LIMITS.records).toBeGreaterThan(RECORD_LIMITS.records);
  });

  test("a build from before icons: its settings sync as ever, it answers the icons' stream with an error and nothing else, and the sender says little", async () => {
    const { a, b, link } = await world({ noIconsOnLaptop: true });
    await link();
    a.set("c_one", "rocket");
    a.edit((s) => ({ ...s, titles: { enabled: false } }));
    await waitFor(() => loadSettings(b.path).titles?.enabled === false);
    // The icon never lands there; a push for it is answered with an error the sender drops silently.
    await Bun.sleep(500);
    expect(b.icons.get("c_one")).toBeUndefined();
    // No refused link, nothing on the settings stream disturbed: the setting arrived, and neither side logged a refusal of it.
    expect([a.log, b.log].flat().some((l) => l.includes("[settings: sync]") && /refused|failed/.test(l))).toBe(false);
    // A's heads request for the stream (a catch-up) is answered with nothing, so it asks for no pull; the one ask-to-pull the
    // old build answers with an error is said once for the computer, never again.
    expect(a.log.filter((l) => l.includes("asking") && l.includes("to pull failed")).length).toBeLessThanOrEqual(1);
    // More icons later: still no line per change.
    const before = a.log.length;
    for (let i = 0; i < 5; i++) a.set(`c_x${i}`, "star");
    await Bun.sleep(300);
    expect(a.log.length).toBe(before);
    expect(a.sync.stream.meta("s:titles.enabled")).toMatchObject({ deleted: false });
  });
});

describe("the icon records' shape", () => {
  const source = () => sessionIconsRecordSource(new SessionIcons(sessionIconsPath(tmp())));

  test("only a valid session id is taken, and only a valid icon name is a value", () => {
    const src = source();
    expect(src.accepts("c_one")).toBe(true);
    expect(src.accepts("b_alpha")).toBe(true);
    expect(src.accepts("")).toBe(false);
    expect(src.accepts("has space")).toBe(false);
    expect(src.accepts("x".repeat(129))).toBe(false);
    expect(src.decode(JSON.stringify("rocket"), "c_one")).toBe("rocket");
    for (const bad of [JSON.stringify("Rocket"), JSON.stringify(""), JSON.stringify("a".repeat(33)), "5", "{}", "[]", "null", "not json"]) expect([bad, src.decode(bad, "c_one")]).toEqual([bad, undefined]);
    expect(src.encode("rocket")).toBe('"rocket"');
  });

  test("applying a value writes it, applying nothing clears it", () => {
    const icons = new SessionIcons(sessionIconsPath(tmp()));
    const src = sessionIconsRecordSource(icons);
    src.apply("c_one", "rocket", { writer: "w", via: "w" });
    expect(src.list()).toEqual(["c_one"]);
    expect(src.read("c_one")).toBe("rocket");
    src.apply("c_one", undefined, { writer: "w", via: "w" });
    expect(src.list()).toEqual([]);
  });
});
