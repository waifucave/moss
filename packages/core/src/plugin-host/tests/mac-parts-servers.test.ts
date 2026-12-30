// Each of the person's own apps on a Mac (moss/mac-*), as it ships and runs: built, read by the registry, its server started under the plugin fence. Every one lists its
// tools and reaches the socket of MOSS Connect, which is a stand-in of the test's here: the real one isn't started, and nothing of anybody's is read.
import { afterAll, expect } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginStdioPrepare, StdioMcpLauncher } from "../../computers/stdio-mcp";
import type { McpChannel } from "../../contracts/plugin-host";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { buildDevBundledPlugins, devBundledSource, stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { PluginHelpers, type HelperLauncher, type HelperWorld } from "../../registry/plugin-helper";
import { ensurePluginRunFiles } from "../../registry/plugin-run";
import { PluginSecretFiles } from "../../registry/secret-files";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { writeParentPlugin } from "../../../test/helpers/parent-plugin";

const CONNECT = join(import.meta.dir, "../../../../../plugins/moss/plugins/mac-connect"), PLUGINS = join(CONNECT, "../.."), temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

let nextId = 1;
const request = (ch: McpChannel, method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> => {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`no answer to ${method}`)), 15_000);
    const off = ch.onMessage((m) => { if (m.id !== id) return; off(); clearTimeout(late); resolve(m as Record<string, any>); });
    ch.send({ jsonrpc: "2.0", id, method, params });
  });
};

darwinTest("each lists its tools from a process under the fence, and a call of it reaches MOSS Connect", async () => {
  // A short home: the socket's path must fit a socket address.
  const home = realpathSync(mkdtempSync("/tmp/mp-")), sources = realpathSync(mkdtempSync(join(tmpdir(), "moss-mac-parts-"))), userHome = realpathSync(mkdtempSync(join(tmpdir(), "moss-mac-parts-user-")));
  temps.push(home, sources, userHome);
  const parts = (JSON.parse(readFileSync(join(CONNECT, "moss.json"), "utf8")) as { helper: { clients: string[] } }).helper.clients;
  writeParentPlugin(join(sources, "moss"));
  for (const id of [...parts.map((p) => p.slice("moss/".length)), "mac-connect"]) cpSync(join(PLUGINS, "plugins", id), join(sources, "moss", "plugins", id), { recursive: true, filter: (from) => !/node_modules|\/test$|\/helper$|moss\.build\.json$/.test(from) });
  symlinkSync(realpathSync(join(CONNECT, "node_modules")), join(sources, "node_modules"), "junction");
  const app = join(sources, "moss", "plugins", "mac-connect", "helper", "MOSS Connect.app", "Contents");
  mkdirSync(join(app, "MacOS"), { recursive: true });
  writeFileSync(join(app, "Info.plist"), "<plist/>");
  writeFileSync(join(app, "MacOS", "MOSS Connect"), "");
  await buildDevBundledPlugins({ sources, ids: ["moss"], mossHome: home });
  const staged = stageBundledPlugins({ ...devBundledSource(home)!, out: stagedBundledDir(home) });
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), bundledDirs: [staged.dir!], settleMs: 50 });

  const asked: string[] = [];
  let connect: ReturnType<typeof createServer> | undefined, at = "", runs = false;
  const launcher: HelperLauncher = { open: async (where, args) => {
    at = where; runs = true;
    const socket = args[args.indexOf("--socket") + 1]!;
    connect = createServer((c) => { c.on("error", () => {}); c.on("data", (d) => { asked.push((JSON.parse(String(d)) as { call: string }).call); c.end('{"ok":true,"result":{"made":"up"}}\n'); }); });
    await new Promise<void>((done) => connect!.listen(socket, done));
    writeFileSync(join(socket, "..", "helper.pid"), "424242");
  } };
  const world: HelperWorld = { alive: () => runs, image: () => (runs ? join(realpathSync(at), "Contents", "MacOS", "MOSS Connect") : null), signal: () => { runs = false; } };
  const helpers = new PluginHelpers({ home, registry: opened.registry, launcher, world });
  const stdio = new StdioMcpLauncher({ stopGraceMs: 500, prepare: pluginStdioPrepare({
    registry: opened.registry, guard: { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome }, helper: (id: string) => helpers.access(id) },
    secretFiles: new PluginSecretFiles(home), dataDir: (id) => join(home, "plugin-data", id), settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }),
  }) });
  try {
    for (const id of parts) {
      await opened.registry.setEnabled(id, true);
      const entry = opened.registry.entries("mcpServers").find((e) => e.pluginId === id && e.state === "active"), said = (entry?.value as { readOnly?: string[] } | undefined)?.readOnly ?? [];
      expect([id, entry !== undefined]).toEqual([id, true]);
      const ch = await stdio.openMcp(id, entry!.entryId!);
      await request(ch, "initialize", { protocolVersion: "2025-06-18" });
      const tools = ((await request(ch, "tools/list")).result.tools as { name: string }[]).map((t) => t.name);
      expect([id, tools.length > 0, said.filter((t) => !tools.includes(t))]).toEqual([id, true, []]);
      const before = asked.length, answer = await request(ch, "tools/call", { name: tools[0], arguments: {} });
      expect([id, asked.length - before, answer.result.isError ?? false, String(answer.result.content[0].text).includes('{"made":"up"}')]).toEqual([id, 1, false, true]);
    }
  } finally {
    await stdio.close();
    helpers.close();
    opened.close();
    await new Promise((done) => (connect === undefined ? done(undefined) : connect.close(done)));
  }
}, 90_000);
