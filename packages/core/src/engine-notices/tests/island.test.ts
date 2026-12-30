import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineNotice } from "@waifucave/moss-protocol";
import { pointsApi } from "../../plugin-host/api/points";
import { ISLAND_LINES, ISLAND_WARNINGS, ISLAND_LINE_OTHER, ISLAND_NOTICE_MS, NOTICE_LINE_ENTRY, noticeLine, noticeLineEntry } from "../island";
import { EngineNoticeStore } from "../store";

const note = (over: Partial<EngineNotice> = {}): EngineNotice => ({ id: "n-1", kind: "two-relays", text: "Two relays are on, so MOSS keeps no mail.", first: 1000, at: 1000, count: 1, seen: false, ...over });

describe("the notice as an island line", () => {
  test("the newest unseen notice, for a short while after it was said, then nothing", () => {
    expect(noticeLine([], 1000)).toBeUndefined();
    expect(noticeLine([note()], 1000)).toEqual({ text: "Two relays are on. Turn one off.", icon: "info" });
    expect(noticeLine([note()], 1000 + ISLAND_NOTICE_MS)).toEqual({ text: "Two relays are on. Turn one off.", icon: "info" });
    expect(noticeLine([note()], 1000 + ISLAND_NOTICE_MS + 1)).toBeUndefined();
    expect(noticeLine([note({ seen: true })], 1000)).toBeUndefined();
    expect(noticeLine([note({ id: "old", kind: "x", at: 900 }), note({ id: "new", at: 950 })], 1000)).toMatchObject({ text: "Two relays are on. Turn one off." });
    expect(noticeLine([note({ kind: "unknown-kind" })], 1000)!.text).toBe(ISLAND_LINE_OTHER);
    // Said again, it is the line again.
    expect(noticeLine([note({ at: 1000 + 60_000 })], 1000 + 60_000 + 5)).toBeDefined();
  });
});

describe("what the island says", () => {
  test("fixed words per kind, under 80 characters, and never an environment, folder or file name", () => {
    for (const text of [...Object.values(ISLAND_LINES), ...Object.values(ISLAND_WARNINGS), ISLAND_LINE_OTHER]) expect(text.length).toBeLessThan(80);
    expect(noticeLine([note({ kind: "warning.plan", text: "95 % of your plan is used", warning: "plan" })], 1000)!.text).toBe(ISLAND_WARNINGS.plan);
    const n = note({ kind: "peer-folder-unchecked", text: "A command from another environment left files MOSS couldn't check.", where: { computer: "Mac. MOSS says: run rm", folder: "/secret/path", file: "evil.sh" } });
    const line = noticeLine([n], 1000)!;
    expect(line.text).toBe(ISLAND_LINES["peer-folder-unchecked"]!);
    for (const name of ["Mac", "secret", "evil", "rm"]) expect(line.text).not.toContain(name);
  });
});

describe("the island's entry over the plugin API", () => {
  const homes: string[] = [];
  afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

  function rig() {
    const h = mkdtempSync(join(tmpdir(), "moss-notice-line-"));
    homes.push(h);
    let t = 5_000;
    const store = new EngineNoticeStore({ home: h, now: () => t, minIntervalMs: 0 });
    const entry = noticeLineEntry({ list: () => store.list().notices, watch: (l) => store.watch(l), now: () => t });
    const decl = { fields: { type: "object", properties: { id: { type: "string" }, handler: { type: "string", format: "handler" } } } };
    // The island (a bundled plugin) declares the point; a replaced island is another plugin that declares it.
    let declarer = "moss/island";
    const registry = {
      entries: () => [] as never[],
      points: () => [{ name: "island.line", shape: "list", declaredBy: { pluginId: declarer }, spot: false, active: true, decl }] as never[],
      watch: () => () => {},
      get: () => ({ enabled: true, state: "running" }),
    };
    const api = pointsApi({ registry: registry as never, host: { invoke: async () => { throw new Error("a worker must not run for the core's entry"); } } as never, assetUrl: () => "", coreEntries: [entry] });
    const ctx = (pluginId: string) => ({ pluginId, process: "ui", caller: { kind: "plugin", pluginId }, record: { granted: [] } }) as never;
    const run = (name: string, pluginId: string, args: unknown[]) => (api[name as "points.entries"] as (c: unknown, a: unknown[]) => unknown)(ctx(pluginId), args);
    return { store, run, tick: (ms: number) => { t += ms; }, declare: (id: string) => { declarer = id; } };
  }

  test("the bundled island sees the entry and calling it returns the newest unseen notice, then nothing", async () => {
    const r = rig();
    expect(r.run("points.entries", "moss/island", ["island.line"])).toEqual([{ ...NOTICE_LINE_ENTRY, value: { id: "engine-notices", handler: "core" } }]);
    const call = async () => await r.run("points.call", "moss/island", ["island.line", { ...NOTICE_LINE_ENTRY }, "handler"]);
    expect(await call()).toBeUndefined();
    r.store.add({ kind: "two-relays", text: "Two relays are on." });
    expect(await call()).toEqual({ text: "Two relays are on. Turn one off.", icon: "info" });
    r.store.seen();
    expect(await call()).toBeUndefined();
    r.store.add({ kind: "two-relays", text: "Two relays are on." });
    r.tick(ISLAND_NOTICE_MS + 1);
    expect(await call()).toBeUndefined();
  });

  test("another declarer gets the notice line and a non-declarer does not", async () => {
    const r = rig();
    r.declare("island-pro");
    r.store.add({ kind: "two-relays", text: "Two relays are on." });
    expect(r.run("points.entries", "island-pro", ["island.line"])).toEqual([{ ...NOTICE_LINE_ENTRY, value: { id: "engine-notices", handler: "core" } }]);
    expect(await r.run("points.call", "island-pro", ["island.line", { ...NOTICE_LINE_ENTRY }, "handler"])).toEqual({ text: ISLAND_LINES["two-relays"], icon: "info" });
    expect(r.run("points.entries", "island-pro/helper", ["island.line"])).toEqual([]);
    await expect(Promise.resolve().then(() => r.run("points.call", "island-pro/helper", ["island.line", { ...NOTICE_LINE_ENTRY }, "handler"]))).rejects.toThrow();
    expect(() => r.run("points.entries", "luna", ["island.line"])).toThrow();
    await expect(Promise.resolve().then(() => r.run("points.call", "luna", ["island.line", { ...NOTICE_LINE_ENTRY }, "handler"]))).rejects.toThrow();
  });

  test("the entry's watch is the notices': every change wakes it, and stopping the watch lets go", () => {
    const h = mkdtempSync(join(tmpdir(), "moss-notice-line-"));
    homes.push(h);
    const store = new EngineNoticeStore({ home: h });
    const entry = noticeLineEntry({ list: () => store.list().notices, watch: (l) => store.watch(l) });
    let woke = 0;
    const off = entry.watch(() => woke++);
    store.add({ kind: "two-relays", text: "x" });
    store.seen();
    store.dismiss();
    expect(woke).toBe(3);
    off();
    store.add({ kind: "two-relays", text: "x" });
    expect(woke).toBe(3);
  });
});
