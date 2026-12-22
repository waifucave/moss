// A plugin's own servers (`api.outside.serve`/`stop`) through the daemon's one plugin host (`startPluginHost`): a real
// plugin-host process, the real supervisor (`PluginServers`) and a fake program (a tiny page server run by this test's own
// Bun on a script outside every folder of MOSS's). The plugin's host half serves it, stops it, and the engine ends it when
// the plugin is turned off, when its processes are stopped for a removal, and when the plugin host closes. Temp homes, the
// fake approval broker and an in-memory secret store; nothing opens a window.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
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

const SERVER = [
  "import { readFileSync } from \"node:fs\";",
  "const [port, tokenFile] = process.argv.slice(2);",
  "const token = readFileSync(tokenFile, \"utf8\").trim();",
  "Bun.serve({ hostname: \"127.0.0.1\", port: Number(port), fetch(req) { return new URL(req.url).searchParams.get(\"tkn\") === token ? new Response(\"editor page\") : new Response(\"no\", { status: 401 }); } });",
  "console.log(\"fake editor listening\");",
  "",
].join("\n");

const HOST = [
  "let api;",
  "export async function start(a) { api = a; }",
  "export async function stop() {}",
  "export const serve = async (args) => {",
  "  const r = await api.outside.serve(args.program, [args.script, \"${port}\", \"${tokenFile}\"], { readyLine: \"fake editor listening\", name: \"web\" });",
  "  return { url: r.url, token: r.token };",
  "};",
  "export const stopIt = async () => { await api.outside.stop(\"web\"); return true; };",
  "export const dataFolder = async () => api.storage.dataFolder;",
  "",
].join("\n");

const USER = { kind: "user", client: "app" } as const;
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const answers = async (url: string, token: string): Promise<boolean> => {
  try {
    const r = await fetch(`${url}?tkn=${token}`, { signal: AbortSignal.timeout(1_000) });
    return r.status === 200 && (await r.text()) === "editor page";
  } catch {
    return false;
  }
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
  const home = temp("moss-servers-wired-");
  const bin = temp("moss-servers-wired-bin-");
  const script = join(bin, "fake-editor.js");
  writeFileSync(script, SERVER);
  const folder = join(home, "plugins", "editor");
  mkdirSync(join(folder, "host"), { recursive: true });
  const program = process.execPath;
  writeFileSync(join(folder, "moss.json"), JSON.stringify({
    manifest: 1, id: "editor", name: "Editor", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` },
    host: { entry: "host/index.js", process: "own", outside: { servers: [{ name: "web", program }] } },
  }));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(folder, "host", "index.js"), HOST);
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const secrets = new MemorySecretStore();
  const lines: string[] = [];
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets, settleMs: 50 });
  const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome: temp("moss-servers-wired-user-"), log: (l) => lines.push(l) });
  const { card } = await opened.registry.installed("editor", "app");
  const shown = broker.cards().find((c) => c.id === card)!;
  await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
  expect(await until(() => opened.registry.get("editor")?.state === "running")).toBe(true);
  const call = <R>(handler: string, args?: unknown) => ph.host.invoke<R>({ pluginId: "editor", handler, args: args ?? null, caller: USER });
  const serve = () => call<{ url: string; token: string }>("serve", { program, script });
  return { home, opened, ph, lines, call, serve, close: async () => { await ph.close(); opened.close(); } };
}

describe("a plugin's servers, through the daemon's plugin host", () => {
  test("serve answers its url and token and the page answers with it; a second serve answers the same; stop ends it", async () => {
    const t = await boot();
    try {
      const a = await t.serve();
      expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      expect(a.token).toMatch(/^[0-9a-f]{64}$/);
      expect(await answers(a.url, a.token)).toBe(true);
      expect(await t.serve()).toEqual(a);
      expect(await t.call("dataFolder")).toBe(join(t.home, "plugin-data", "editor"));
      expect(await t.call("stopIt")).toBe(true);
      expect(await until(async () => !(await answers(a.url, a.token)))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("a plugin turned off loses its server", async () => {
    const t = await boot();
    try {
      const a = await t.serve();
      expect(await answers(a.url, a.token)).toBe(true);
      await t.opened.registry.setEnabled("editor", false);
      expect(await until(async () => !(await answers(a.url, a.token)))).toBe(true);
      expect(t.lines.some((l) => l.includes("server web stopped") && l.includes("its plugin is off"))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("stopping a plugin's processes (a removal) names the server's pid and ends it", async () => {
    const t = await boot();
    try {
      const a = await t.serve();
      expect(await answers(a.url, a.token)).toBe(true);
      const pids = t.ph.stopOwn("editor");
      expect(pids.length).toBeGreaterThanOrEqual(2);
      expect(await until(async () => !(await answers(a.url, a.token)))).toBe(true);
      expect(await until(() => pids.every((p) => !alive(p)))).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("a host half that stopped took its server with it, and its next call serves a new one on a fresh token", async () => {
    const t = await boot();
    try {
      const a = await t.serve();
      expect(await answers(a.url, a.token)).toBe(true);
      const pids = t.ph.stopOwn("editor");
      expect(await until(() => pids.every((p) => !alive(p)))).toBe(true);
      expect(await until(async () => !(await answers(a.url, a.token)))).toBe(true);
      const b = await t.serve();
      expect(b.token).not.toBe(a.token);
      expect(await answers(b.url, b.token)).toBe(true);
    } finally {
      await t.close();
    }
  }, 60_000);

  test("closing the plugin host ends every server", async () => {
    const t = await boot();
    const a = await t.serve();
    expect(await answers(a.url, a.token)).toBe(true);
    await t.close();
    expect(await until(async () => !(await answers(a.url, a.token)))).toBe(true);
  }, 60_000);
});
