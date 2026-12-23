// What one look at the settings list costs the engine's main thread, with every plugin MOSS ships, 2,400 tools, forty themes, twelve bots and the real settings
// store: a build past its limit fails here, and so does one that waits in line once per plugin or is made for an event that changed nothing.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { BotRecordView } from "@waifucave/moss-protocol";
import type { PluginRecord } from "../../src/contracts/plugin-registry";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeComputerRegistry } from "../../src/contracts/fakes/computer-registry";
import { memoryPluginSettings, PluginSettings } from "../../src/plugin-host/api/settings";
import { remembered, settingsListWiring } from "../../src/settings-list/wiring";

/** The most a look may use of the main thread, with everything read again. */
const LIMIT_MS = 50;
const SHIPPED = join(import.meta.dir, "../../../../plugins/moss/plugins");
const app = { kind: "app" } as const;

let home: string;
beforeAll(() => { home = mkdtempSync(join(tmpdir(), "settings-cost-")); });
afterAll(() => { rmSync(home, { recursive: true, force: true }); });

function shipped() {
  const records = readdirSync(SHIPPED).flatMap((d) => {
    try { return [{ id: `moss/${d}`, name: d, enabled: true, state: "running", manifest: JSON.parse(readFileSync(join(SHIPPED, d, "moss.json"), "utf8")) as unknown } as unknown as PluginRecord]; } catch { return []; }
  });
  const byId = new Map(records.map((r) => [r.id, r]));
  const settings = new PluginSettings({ registry: { get: (id: string) => structuredClone(byId.get(id)) } as never, backend: memoryPluginSettings() });
  const bots = Array.from({ length: 12 }, (_, i) => ({ id: `bot-${i}`, name: `Bot ${i}`, madeBy: { kind: "user" }, createdAt: 1, mainSession: `s_${i}`, instructionsBytes: 10 }) as unknown as BotRecordView);
  const did = { copies: 0, published: 0, fields: 0 };
  const registry = new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Studio", device: "a".repeat(32) } });
  let attach: string | undefined;
  const wire = settingsListWiring({
    home, node: () => ({ registry }), now: Date.now, log() {}, emit(e) { if ((e as { type: string }).type === "settings_changed") did.published++; },
    plugins: () => { did.copies++; return records.map((r) => structuredClone(r)); },
    // As many tools as three full servers a plugin with tools brings, and a theme and a language from forty plugins.
    toolRows: () => records.slice(0, 60).map((r, i) => ({ pluginId: r.id, name: String(r.name), server: `server-${i}`, tools: Array.from({ length: 40 }, (_, t) => ({ name: `tool-${t}`, permission: t % 3 === 0 ? "allow" : "ask" })) })),
    appearance: () => records.slice(0, 40).map((r) => ({ pluginId: r.id, name: String(r.name), themes: [{ id: "dark" }, { id: "light" }], locales: [{ lang: "de" }] })),
    attach: () => attach, setAttach: async (m: string) => { attach = m; },
    dispatch: async (method, params) => {
      const p = params as { id: string; bot?: string };
      switch (method) {
        case "ui.settings": return { picks: [], lists: [], appearance: "system" };
        case "plugin.settings.get": did.fields++; return { settings: await settings.views(p.id, p.bot) };
        case "plugin.auth.list": return { auth: [{ index: 0, method: "api-key", state: "signed-out" }] };
        case "bot.records": return { bots };
        case "tool.permissions": return { plugins: [] };
        case "plugin.ui": return { plugins: [] };
        default: return {};
      }
    },
  } as Parameters<typeof settingsListWiring>[0]);
  return { wire, did, bots, records };
}
const median = (n: number[]) => [...n].sort((a, b) => a - b)[n.length >> 1]!;

test("one build with everything read again stays under its limit", async () => {
  const { wire, records } = shipped();
  expect(records.length).toBeGreaterThan(200);
  try {
    expect((await wire.list.list(app))[0]!.entries.length).toBeGreaterThan(100);
    const used: number[] = [];
    for (let i = 0; i < 15; i++) {
      wire.heard("plugin_changed");
      const from = process.cpuUsage();
      await wire.list.list(app);
      const u = process.cpuUsage(from);
      used.push((u.user + u.system) / 1000);
    }
    console.error(`settings list: one build with everything read again uses ${median(used).toFixed(1)} ms (limit ${LIMIT_MS})`);
    expect(median(used)).toBeLessThan(LIMIT_MS);
  } finally { wire.stop(); }
}, 30_000);

test("on a busy engine a look waits in line a few times, never once per plugin and bot", async () => {
  const { wire } = shipped();
  await wire.list.list(app);
  let busy = true, turns = 0;
  const other = () => { if (!busy) return; turns++; const until = performance.now() + 20; while (performance.now() < until) { /* another part's work */ } setTimeout(other, 0); };
  try {
    setTimeout(other, 0);
    await Bun.sleep(30);
    wire.heard("plugin_changed");
    const before = turns;
    await wire.list.list(app);
    const waited = turns - before;
    console.error(`settings list: a look on a busy engine waited in line ${waited} times`);
    expect(waited).toBeLessThan(12);
  } finally { busy = false; wire.stop(); }
}, 30_000);

test("an event after which the list says the same builds and publishes nothing, and no plugin is read for a bot's own change", async () => {
  const { wire, did, bots } = shipped();
  try {
    await wire.list.list(app);
    const first = { ...did };
    for (let i = 0; i < 20; i++) { bots[1] = { ...bots[1]!, instructionsBytes: 100 + i }; wire.heard("bot_record_changed"); await wire.list.list(app); }
    expect(did).toEqual(first);
    bots[1] = { ...bots[1]!, name: "Juniper" };
    wire.heard("bot_record_changed");
    expect((await wire.list.list(app))[0]!.entries.find((e) => e.id === "bot:bot-1.name")?.value).toBe("Juniper");
    expect(did).toEqual({ ...first, published: first.published + 1 });
  } finally { wire.stop(); }
}, 30_000);

test("an answer from outside the engine is waited for once; later looks show the last one at once and hear of a new one, and a change made here is never shown as before", async () => {
  let value = "first", takes = 0, told = 0;
  const read = remembered(async () => { const v = value; await Bun.sleep(takes); return v; }, () => { told++; }, 20);
  takes = 60;
  expect(await read()).toBe("first");
  value = "second"; takes = 120;
  const from = performance.now();
  expect(await read()).toBe("first");
  expect(performance.now() - from).toBeLessThan(100);
  await Bun.sleep(150);
  expect(told).toBe(1);
  value = "third";
  read.forget();
  expect(await read()).toBe("third");
  expect(told).toBe(1);
});
