// A plugin's own spawned program (`api.outside.spawn`/`stop`) through the daemon's one plugin host (`startPluginHost`): a real
// plugin-host process (the streams cross its pipe), the real supervisor (`PluginSpawns`) and a real program (`/bin/cat`; on
// Windows the test's own Bun running an echo script). The plugin's host half writes a marker to the program's input and reads it
// back from its output, stops it, and the engine ends it when the plugin is turned off, when its processes are stopped for a
// removal, and when the plugin host closes. Temp homes, the fake approval broker and an in-memory secret store; nothing opens a window.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
import { streamsApi } from "../../streams/api";
import { startPluginHost } from "../daemon-host";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const HOST = [
  "let api;",
  "export async function start(a) { api = a; }",
  "export async function stop() {}",
  "const enc = new TextEncoder();",
  "const dec = new TextDecoder();",
  "let held;",
  "export const talk = async (args) => {",
  "  const p = await api.outside.spawn(args.program, args.args, { name: \"echo\" });",
  "  held = { w: p.stdin.getWriter(), r: p.stdout.getReader(), exited: p.exited };",
  "  await held.w.write(enc.encode(args.marker + \"\\n\"));",
  "  let text = \"\";",
  "  while (!text.includes(args.marker)) { const x = await held.r.read(); if (x.done) break; text += dec.decode(x.value, { stream: true }); }",
  "  return text.includes(args.marker);",
  "};",
  "export const stopIt = async () => { await api.outside.stop(\"echo\"); const e = await held.exited; return { code: e.code, why: e.why ?? null }; };",
  "export const big = async (args) => {",
  "  const p = await api.outside.spawn(args.program, args.args, { name: \"echo\" });",
  "  const data = new Uint8Array(args.size).map((_, i) => (i * 31 + 7) & 255);",
  "  const w = p.stdin.getWriter(); const r = p.stdout.getReader();",
  "  const writing = (async () => { await w.write(data); await w.close(); })();",
  "  let n = 0, ok = true;",
  "  for (;;) { const x = await r.read(); if (x.done) break; for (const b of x.value) { if (b !== ((n * 31 + 7) & 255)) ok = false; n++; } }",
  "  await writing;",
  "  return { n, ok, exited: await p.exited };",
  "};",
  "",
].join("\n");

const USER = { kind: "user", client: "app" } as const;
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const until = async (cond: () => Promise<boolean> | boolean, ms = 10_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await Bun.sleep(25);
  }
  return false;
};

async function boot() {
  const home = temp("moss-spawns-wired-");
  const bin = temp("moss-spawns-wired-bin-");
  const windows = process.platform === "win32";
  const script = join(bin, "echo.js");
  writeFileSync(script, "process.stdin.pipe(process.stdout);\n");
  const program = windows ? process.execPath : "/bin/cat";
  const args = windows ? [script] : [];
  const folder = join(home, "plugins", "talker");
  mkdirSync(join(folder, "host"), { recursive: true });
  writeFileSync(join(folder, "moss.json"), JSON.stringify({
    manifest: 1, id: "talker", name: "Talker", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` },
    host: { entry: "host/index.js", process: "own", outside: { spawns: [{ name: "echo", program }] } },
  }));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(folder, "host", "index.js"), HOST);
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const secrets = new MemorySecretStore();
  const lines: string[] = [];
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets, settleMs: 50 });
  const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome: temp("moss-spawns-wired-user-"), log: (l) => lines.push(l) });
  const { card } = await opened.registry.installed("talker", "app");
  const shown = broker.cards().find((c) => c.id === card)!;
  await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
  expect(await until(() => opened.registry.get("talker")?.state === "running")).toBe(true);
  const call = <R>(handler: string, a?: unknown) => ph.host.invoke<R>({ pluginId: "talker", handler, args: a ?? null, caller: USER, timeoutMs: 60_000 });
  const talk = () => call<boolean>("talk", { program, args, marker: "MARKER-" + Math.random().toString(36).slice(2) });
  return { home, opened, ph, lines, call, talk, program, args, close: async () => { await ph.close(); opened.close(); } };
}

describe("a plugin's spawned program, through the daemon's plugin host", () => {
  test("a marker written to the program's input comes back on its output through the real link, and outside.stop ends it with why", async () => {
    const t = await boot();
    try {
      expect(await t.talk()).toBe(true);
      expect(t.lines.some((l) => l.includes("spawn echo started"))).toBe(true);
      const ended = await t.call<{ code: number | null; why: string | null }>("stopIt");
      expect(ended.code).toBeNull();
      expect(ended.why).toContain("outside.stop");
    } finally {
      await t.close();
    }
  }, 60_000);

  test("300 KB goes through the program and back whole and in order, and its end carries its exit code", async () => {
    const t = await boot();
    try {
      const r = await t.call<{ n: number; ok: boolean; exited: { code: number | null; signal: string | null } }>("big", { program: t.program, args: t.args, size: 300_000 });
      expect(r).toEqual({ n: 300_000, ok: true, exited: { code: 0, signal: null } });
    } finally {
      await t.close();
    }
  }, 60_000);

  test("a plugin turned off loses its program", async () => {
    const t = await boot();
    try {
      expect(await t.talk()).toBe(true);
      await t.opened.registry.setEnabled("talker", false);
      expect(await until(() => t.lines.some((l) => l.includes("spawn echo stopped") && l.includes("its plugin is off")))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("stopping a plugin's processes (a removal) names the program's pid and ends it", async () => {
    const t = await boot();
    try {
      expect(await t.talk()).toBe(true);
      const pids = t.ph.stopOwn("talker");
      expect(pids.length).toBeGreaterThanOrEqual(2);
      expect(await until(() => pids.every((p) => !alive(p)))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  const spawnPid = (lines: string[]): number | undefined => {
    const m = lines.map((l) => /spawn echo started \(pid (\d+)\)/.exec(l)).find((x) => x !== null);
    return m === undefined || m === null ? undefined : Number(m[1]);
  };

  test("a host half that stopped (the plugin stays on) ends its program: the daemon's hook on the host's stopped state", async () => {
    const t = await boot();
    try {
      expect(await t.talk()).toBe(true);
      const pid = spawnPid(t.lines)!;
      expect(alive(pid)).toBe(true);
      await t.ph.host.stop("talker", "stopped by the test");
      expect(t.opened.registry.get("talker")?.enabled).toBe(true);
      expect(await until(() => !alive(pid))).toBe(true);
      expect(t.lines.some((l) => l.includes("spawn echo stopped") && l.includes("its host half stopped"))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("a host half that restarts keeps its program: the same pid, and its next spawn attaches to it", async () => {
    const t = await boot();
    try {
      expect(await t.talk()).toBe(true);
      const pid = spawnPid(t.lines)!;
      await t.ph.host.restart("talker");
      await Bun.sleep(300);
      expect(alive(pid)).toBe(true);
      expect(t.lines.some((l) => l.includes("spawn echo stopped"))).toBe(false);
      // The new host half attaches to the program that kept running (a second `started` line would mean a second program).
      expect(await t.talk()).toBe(true);
      expect(t.lines.filter((l) => /spawn echo started/.test(l)).length).toBe(1);
      expect(alive(pid)).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("after the plugin host closes, the outside/ offer is withdrawn: opening one of its streams is not found", async () => {
    const t = await boot();
    expect(await t.talk()).toBe(true);
    const hub = t.ph.streams;
    expect(hub.offerFor("outside/abc/out")).toBeDefined();
    await t.close();
    expect(hub.offerFor("outside/abc/out")).toBeUndefined();
    const api = streamsApi({ hub });
    const ctx = { pluginId: "talker", process: "own", caller: { kind: "user", client: "app" }, record: { granted: [] }, path: "streams.fromEngine" } as never;
    let code = "";
    try { api["streams.fromEngine"]!(ctx, ["outside/abc/out", {}, () => {}]); } catch (e) { code = (e as { code?: string }).code ?? String(e); }
    expect(code).toBe("not_found");
  }, 60_000);

  test("closing the plugin host ends every program", async () => {
    const t = await boot();
    expect(await t.talk()).toBe(true);
    await t.close();
    expect(t.lines.some((l) => l.includes("spawn echo stopped") && l.includes("MOSS is stopping"))).toBe(true);
  }, 60_000);
});
