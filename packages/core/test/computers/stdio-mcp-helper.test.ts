// A stdio server that has a helper (spec §5.2, `stdio-mcp.ts`): the engine starting and listing the server takes no
// lease and starts no helper; the server's FIRST `tools/call` takes it and waits for the helper before the call reaches
// the server; a plugin that is off starts nothing; the lease goes back with the server. A fake Launch Services and a
// fake process table (nothing is launched), a small MCP server on the test's Bun, temp folders only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpChannel } from "../../src/contracts/plugin-host";
import type { PluginRecord, RegistryChange } from "../../src/contracts/plugin-registry";
import { pluginStdioPrepare, StdioMcpLauncher } from "../../src/computers/stdio-mcp";
import { imageInApp, PluginHelpers, type HelperLauncher, type HelperWorld } from "../../src/registry/plugin-helper";
import { ensurePluginRunFiles } from "../../src/registry/plugin-run";
import { PluginSecretFiles } from "../../src/registry/secret-files";

const temps: string[] = [];
const temp = (prefix: string, root = tmpdir()) => {
  const d = realpathSync(mkdtempSync(join(root, prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** `Sock` says what the server saw of its helper when the call reached it: the socket's name and whether it is there. */
const SERVER = `
const { existsSync } = require("node:fs");
let buf = "";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "sky", version: "1" } } });
    else if (m.method === "tools/list") out({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "js", inputSchema: { type: "object" } }, { name: "js_reset", inputSchema: { type: "object" } }] } });
    else if (m.method === "tools/call") out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ named: process.env.HELPER_SOCKET !== undefined, up: existsSync(process.env.HELPER_SOCKET ?? "/none") }) }] } });
  }
});
`;

/** A Mac in miniature: Launch Services starts an app by writing its pid and making its socket after `delayMs`. */
class FakeMac {
  readonly procs = new Map<number, string>();
  readonly signals: [number, string][] = [];
  readonly opens: string[][] = [];
  delayMs = 60;
  #next = 51_000;
  readonly world: HelperWorld = {
    alive: (pid) => this.procs.has(pid),
    image: (pid) => this.procs.get(pid) ?? null,
    signal: (pid, sig) => {
      this.signals.push([pid, sig]);
      this.procs.delete(pid);
    },
    instances: (appReal) => [...this.procs].filter(([, image]) => imageInApp(image, appReal)).map(([pid]) => pid),
  };
  readonly launcher: HelperLauncher = {
    open: async (app, args) => {
      this.opens.push([...args]);
      const arg = (k: string) => args[args.indexOf(k) + 1]!;
      const pid = this.#next++;
      this.procs.set(pid, join(app, "Contents", "MacOS", "Echo"));
      setTimeout(() => {
        writeFileSync(join(arg("--socket"), "..", "helper.pid"), String(pid));
        writeFileSync(arg("--socket"), "");
      }, this.delayMs);
    },
  };
}

function rig(o: { enabled?: boolean } = {}) {
  // A short home: the helper's socket path must fit a socket address.
  const home = temp("mh-", "/tmp");
  const folder = join(temp("moss-sky-plugin-"), "sky");
  mkdirSync(join(folder, "helper", "Echo.app", "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(folder, "helper", "Echo.app", "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(folder, "helper", "Echo.app", "Contents", "MacOS", "Echo"), "");
  writeFileSync(join(folder, "server.js"), SERVER);
  const entry = { type: "stdio", name: "sky", command: process.execPath, args: [join(folder, "server.js")], env: { HELPER_SOCKET: "${helperSocket}" } };
  const record = { id: "sky", folder, manifest: { manifest: 1, id: "sky", name: "Sky", helper: { bin: { "darwin-arm64": "helper/Echo.app" } } }, enabled: o.enabled ?? true, state: "running", treeHash: "t1" } as unknown as PluginRecord;
  const registry = {
    get: (id: string) => (id === "sky" ? record : undefined),
    watch: (_fn: (c: RegistryChange) => void) => () => {},
    entries: () => [{ point: "mcpServers", pluginId: "sky", ref: "mcpServers/sky", entryId: "sky", value: entry, state: "active" as const }],
  };
  const mac = new FakeMac();
  const helpers = new PluginHelpers({ home, registry, launcher: mac.launcher, world: mac.world, platform: "darwin", startWaitMs: 2_000, pollMs: 10, stopGraceMs: 30 });
  const guard = { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: false as const, helper: (id: string) => helpers.access(id) };
  const prepare = pluginStdioPrepare({
    registry: registry as never, guard, secretFiles: new PluginSecretFiles(home), dataDir: (id) => join(home, "plugin-data", id),
    settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }),
  });
  const launcher = new StdioMcpLauncher({ prepare, stopGraceMs: 500, sleep: async () => {} });
  return { home, mac, helpers, launcher };
}

function request(ch: McpChannel, id: number, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const off = ch.onMessage((m) => {
      if (m.id !== id) return;
      off();
      resolve(m);
    });
    ch.send({ jsonrpc: "2.0", id, method, params });
  });
}
const sock = async (ch: McpChannel, id: number): Promise<{ named: boolean; up: boolean }> => {
  const r = await request(ch, id, "tools/call", { name: "js", arguments: {} });
  return JSON.parse(((r.result as { content: { text: string }[] }).content[0]!.text));
};
const until = async (f: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
};

describe("a stdio server's helper starts at its first call", () => {
  test("the server starting and listing its tools takes no lease and starts no helper", async () => {
    const { helpers, mac, launcher } = rig();
    try {
      const ch = await launcher.openMcp("sky", "sky");
      await request(ch, 1, "initialize");
      const listed = (await request(ch, 2, "tools/list")).result as { tools: { name: string }[] };
      expect(listed.tools.map((t) => t.name)).toEqual(["js", "js_reset"]);
      expect(helpers.leasesOf("sky")).toBe(0);
      expect(helpers.pidOf("sky")).toBeUndefined();
      expect(mac.opens).toEqual([]);
      expect(mac.procs.size).toBe(0);
    } finally {
      await launcher.close();
      helpers.close();
    }
  });

  test("the first js call takes the lease and the helper is up before the call reaches the server; later calls start nothing more", async () => {
    const { helpers, mac, launcher } = rig();
    try {
      const ch = await launcher.openMcp("sky", "sky");
      await request(ch, 1, "initialize");
      expect(await sock(ch, 2)).toEqual({ named: true, up: true });
      expect(helpers.leasesOf("sky")).toBe(1);
      expect(mac.opens).toHaveLength(1);
      expect(helpers.pidOf("sky")).toBeDefined();
      expect(await sock(ch, 3)).toEqual({ named: true, up: true });
      expect([helpers.leasesOf("sky"), mac.opens.length]).toEqual([1, 1]);
    } finally {
      await launcher.close();
      helpers.close();
    }
  });

  test("messages sent while the first call waits for the helper reach the server after it, in order", async () => {
    const { launcher, helpers } = rig();
    try {
      const ch = await launcher.openMcp("sky", "sky");
      await request(ch, 1, "initialize");
      const seen: unknown[] = [];
      ch.onMessage((m) => seen.push(m.id));
      ch.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "js", arguments: {} } });
      ch.send({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
      ch.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "js", arguments: {} } });
      await until(() => seen.length === 3);
      expect(seen).toEqual([2, 3, 4]);
    } finally {
      await launcher.close();
      helpers.close();
    }
  });

  test("stopping the server gives the lease back and the helper stops; a server stopped before any call never leased", async () => {
    const { helpers, mac, launcher } = rig();
    try {
      const ch = await launcher.openMcp("sky", "sky");
      await request(ch, 1, "initialize");
      await sock(ch, 2);
      expect(helpers.leasesOf("sky")).toBe(1);
      await launcher.stop("sky", "sky");
      expect(helpers.leasesOf("sky")).toBe(0);
      expect(mac.signals.map(([, s]) => s)).toContain("SIGTERM");
      const before = mac.opens.length;
      const again = await launcher.openMcp("sky", "sky");
      await request(again, 1, "initialize");
      await launcher.stop("sky", "sky");
      expect([helpers.leasesOf("sky"), mac.opens.length]).toEqual([0, before]);
    } finally {
      await launcher.close();
      helpers.close();
    }
  });

  test("with its plugin turned off, a call starts no helper", async () => {
    const { helpers, mac, launcher } = rig({ enabled: false });
    try {
      const ch = await launcher.openMcp("sky", "sky");
      await request(ch, 1, "initialize");
      expect(await sock(ch, 2)).toEqual({ named: true, up: false });
      expect(mac.opens).toEqual([]);
      expect(helpers.pidOf("sky")).toBeUndefined();
    } finally {
      await launcher.close();
      helpers.close();
    }
  });
});
