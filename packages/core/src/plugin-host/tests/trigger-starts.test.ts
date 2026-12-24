// A plugin that adds a routine's trigger runs only where an enabled routine uses it (§5.2), over a real plugin registry, a real plugin-host process and
// the routine engine: with none it isn't started; with one it starts with the engine, again after a restart, as the routine's file arrives, and as the
// routine is switched on again. For a type of its own, which is armed through it, and for a schedule and a webhook, which the engine keeps itself.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { RoutineEngine, routineFilePath } from "../../routines/engine";
import { startPluginHost } from "../daemon-host";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

async function until(f: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("not in time");
    await Bun.sleep(20);
  }
}

/** The plugin of each type: a schedule and a webhook are MOSS's own plugins' to add, `ping` anyone's. */
const PLUGIN = { ping: "adds-ping", schedule: "moss/trigger-schedule", webhook: "moss/trigger-webhook" } as const;
type Type = keyof typeof PLUGIN;

/** A plugin per type, each with its OK; `up` starts the plugin host and the routine engine over the home, as MOSS's start does. */
async function world(types: readonly Type[]) {
  const home = mkdtempSync(join(tmpdir(), "moss-trigger-starts-"));
  temps.push(home);
  const src = join(home, "bundled-src");
  const write = (folder: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(folder, "host"), { recursive: true });
    writeFileSync(join(folder, "moss.json"), JSON.stringify({ manifest: 1, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, ...manifest }));
    writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  };
  write(join(src, "moss"), { id: "moss", name: "MOSS" });
  for (const type of types) {
    const folder = type === "ping" ? join(home, "plugins", PLUGIN[type]) : join(src, PLUGIN[type].replace("/", "/plugins/"));
    write(folder, { ...(type === "ping" ? { id: PLUGIN[type] } : {}), name: type, host: { entry: "host/index.js" }, contributes: { triggers: [{ type, title: type, handler: "it" }] } });
    writeFileSync(join(folder, "host", "index.js"), "export const it = { arm(a) { console.log(`armed ${a.routine}`); }, disarm() {} };\n");
  }
  const staged = stageBundledPlugins({ root: src, manifest: measureBundledTree(src), out: stagedBundledDir(home) });
  const broker = new FakeApprovalBroker({ clock: new FakeClock() }), secrets = new MemorySecretStore();
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets, bundledDirs: [staged.dir!], settleMs: 50 });
  if (types.includes("ping")) {
    const { card } = await opened.registry.installed(PLUGIN.ping, "app"), shown = broker.cards().find((c) => c.id === card)!;
    await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
    await until(() => opened.registry.get(PLUGIN.ping)?.state === "running");
  }
  const up = async () => {
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests, log: () => undefined });
    const engine = new RoutineEngine({
      home, computer: "Studio", clock: new FakeClock(), computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC", secrets, webhooksAvailable: () => true,
      bots: { has: (id: string) => id === "alpha", runSideThread: async () => { throw new Error("nothing fires here"); } },
      pluginTriggers: ph.triggers,
    });
    await engine.start();
    return {
      engine, state: (type: Type) => ph.host.status(PLUGIN[type]).state,
      runs: (type: Type) => until(() => ph.host.status(PLUGIN[type]).state === "running"),
      down: async () => { engine.stop(); await ph.close(); },
    };
  };
  const FIELDS: Record<Type, string> = { schedule: "schedule: every 1h", webhook: "webhook: true", ping: "type: ping" };
  const file = (type: Type, name = type) => routineFilePath(home, "alpha", name);
  const routine = (type: Type, paused = false) => {
    mkdirSync(dirname(file(type)), { recursive: true });
    writeFileSync(file(type), `---\nid: r_${type}0001\nname: ${type}\n${paused ? "paused: true\n" : ""}triggers:\n  - ${FIELDS[type]}\n---\nLook.\n`);
  };
  const armed = (type: Type) => { try { return readFileSync(join(home, "logs", "plugins", "adds-ping.log"), "utf8").split(`armed r_${type}0001`).length - 1; } catch { return 0; } };
  return { up, routine, armed, remove: (type: Type) => rmSync(file(type)), close: () => opened.close() };
}

const TYPES = Object.keys(PLUGIN) as Type[];

describe("a plugin that adds a routine's trigger", () => {
  test("isn't started where no routine uses it, a paused one neither; one starts only the plugin of its own type", async () => {
    const w = await world(TYPES);
    const moss = await w.up();
    try {
      await moss.engine.rescan();
      await Bun.sleep(400);
      expect(TYPES.map(moss.state)).toEqual(["idle", "idle", "idle"]);
      w.routine("ping", true);
      w.routine("schedule", true);
      w.routine("webhook");
      await moss.engine.rescan();
      await moss.runs("webhook");
      await Bun.sleep(400);
      expect(TYPES.map(moss.state)).toEqual(["idle", "idle", "running"]);
    } finally { await moss.down(); w.close(); }
  }, 60_000);

  for (const type of TYPES) {
    test(`${type}: starts with the engine where a routine uses it, and again after a restart`, async () => {
      const w = await world([type]);
      w.routine(type);
      let moss = await w.up();
      try {
        await moss.runs(type);
        await moss.down();
        moss = await w.up();
        await moss.runs(type);
        if (type === "ping") await until(() => w.armed(type) === 2);
        // Gone meanwhile: the next start leaves it alone.
        w.remove(type);
        await moss.engine.rescan();
        await moss.down();
        moss = await w.up();
        await Bun.sleep(400);
        expect(moss.state(type)).toBe("idle");
      } finally { await moss.down(); w.close(); }
    }, 60_000);

    test(`${type}: starts as a routine arrives, as from another environment`, async () => {
      const w = await world([type]), moss = await w.up();
      try {
        expect(moss.state(type)).toBe("idle");
        w.routine(type);
        await moss.engine.rescan();
        await moss.runs(type);
        if (type === "ping") await until(() => w.armed(type) === 1);
      } finally { await moss.down(); w.close(); }
    }, 60_000);

    test(`${type}: starts as a routine is switched on again`, async () => {
      const w = await world([type]);
      w.routine(type, true);
      const moss = await w.up();
      try {
        await Bun.sleep(400);
        expect(moss.state(type)).toBe("idle");
        w.routine(type);
        await moss.engine.rescan();
        await moss.runs(type);
        if (type === "ping") await until(() => w.armed(type) === 1);
      } finally { await moss.down(); w.close(); }
    }, 60_000);
  }
});
