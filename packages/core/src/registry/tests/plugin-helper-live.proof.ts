// The plugin helper end to end (spec §5.2), ON A CI MAC ONLY: a tiny helper app (`fixtures/echo-helper`, compiled and
// ad-hoc signed by the `macos` job) inside a test plugin's folder is started through Launch Services by the real
// supervisor (`PluginHelpers`), and the plugin's Bun stdio MCP server, under the real plugin fence, connects to
// `${helperSocket}`, gets the helper's echo, and reads the helper's log in `${helperData}`; the plugin stopping sends the
// helper SIGTERM. It is not a `*.test.ts` file (no suite picks it up), and it refuses to run unless
// MOSS_TEST_PLUGIN_HELPER_APP names the built app, which only that CI step sets:
//   cd packages/core && MOSS_TEST_PLUGIN_HELPER_APP=<EchoHelper.app> bun test ./src/registry/tests/plugin-helper-live.proof.ts
// Its home is a short temp folder (a socket's path has 104 bytes on macOS), and the user's home a temp stand-in.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpChannel } from "../../contracts/plugin-host";
import type { PluginRecord, RegistryChange } from "../../contracts/plugin-registry";
import { processImage } from "../../platform/caller-probe";
import { pluginStdioPrepare, StdioMcpLauncher } from "../../computers/stdio-mcp";
import { helperPaths, PluginHelpers } from "../plugin-helper";
import { ensurePluginRunFiles } from "../plugin-run";
import { pluginFenceAvailable } from "../plugin-fence";
import { PluginSecretFiles } from "../secret-files";

const APP = process.env["MOSS_TEST_PLUGIN_HELPER_APP"];
if (process.platform !== "darwin" || APP === undefined || APP === "") throw new Error("this proof starts a real app through Launch Services: it runs on a CI Mac only (MOSS_TEST_PLUGIN_HELPER_APP, set by the `macos` job's plugin helper step)");
if (!pluginFenceAvailable()) throw new Error("this proof needs the plugin fence (sandbox-exec)");
setDefaultTimeout(120_000);

const evidence = (line: string) => console.log(`[plugin-helper evidence] ${line}`);

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** The stdio server: `Echo` sends its text to the helper's socket (argv[2]) and answers the helper's reply; `Log` reads
 *  the helper's log in its data folder (argv[3]). */
const SERVER = `
const net = require("node:net");
const fs = require("node:fs");
const [socketPath, dataPath] = process.argv.slice(2);
let buf = "";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const text = (id, v) => out({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: v }] } });
const echo = (line) => new Promise((resolve) => {
  const c = net.createConnection(socketPath);
  let got = "";
  c.on("connect", () => c.write(line + "\\n"));
  c.on("data", (d) => { got += d; if (got.includes("\\n")) { c.end(); resolve(got.trim()); } });
  c.on("error", (e) => resolve("error: " + e.code));
});
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } } });
    else if (m.method === "tools/call" && m.params.name === "Echo") text(m.id, await echo(m.params.arguments.text));
    else if (m.method === "tools/call" && m.params.name === "Log") {
      try { text(m.id, fs.readFileSync(dataPath + "/helper.log", "utf8")); } catch (e) { text(m.id, "denied: " + e.code); }
    }
  }
});
`;

let nextId = 1;
function request(ch: McpChannel, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const id = nextId++;
  return new Promise((resolve) => {
    const off = ch.onMessage((m) => {
      if (m.id !== id) return;
      off();
      resolve(m);
    });
    ch.send({ jsonrpc: "2.0", id, method, params });
  });
}
const textOf = (r: Record<string, unknown>) => (r.result as { content: { text: string }[] }).content[0]!.text;

describe("a plugin's helper on a real Mac", () => {
  test("started through Launch Services, reached from the plugin's fenced stdio server, stopped with its plugin", async () => {
    // A short home: `/private/tmp/mh-XXXXXX/run/plugin-helpers/<key>/h.sock` is well under 104 bytes.
    const home = realpathSync(mkdtempSync("/tmp/mh-"));
    const userHome = realpathSync(mkdtempSync(join(tmpdir(), "moss-helper-user-")));
    temps.push(home, userHome);
    const root = join(home, "plugins", "echo");
    mkdirSync(join(root, "helper"), { recursive: true });
    cpSync(APP, join(root, "helper", "EchoHelper.app"), { recursive: true });
    writeFileSync(join(root, "server.js"), SERVER);
    const signed = spawnSync("/usr/bin/codesign", ["--verify", join(root, "helper", "EchoHelper.app")]);
    evidence(`the copied app's signature verifies: ${signed.status === 0}`);
    expect(signed.status).toBe(0);

    let record = { id: "echo", folder: root, enabled: true, state: "running", treeHash: "tree-1", manifest: { manifest: 1, id: "echo", name: "Echo", helper: { bin: { "darwin-arm64": "helper/EchoHelper.app" }, permissions: [] } } } as unknown as PluginRecord;
    const fns = new Set<(c: RegistryChange) => void>();
    const entries = [{ point: "mcpServers", pluginId: "echo", ref: "mcpServers/echo", entryId: "echo", state: "active" as const, value: { type: "stdio", name: "echo", command: process.execPath, args: [join(root, "server.js"), "${helperSocket}", "${helperData}"] } }];
    const registry = {
      get: (id: string) => (id === "echo" ? record : undefined),
      entries: () => entries,
      watch: (fn: (c: RegistryChange) => void) => { fns.add(fn); return () => fns.delete(fn); },
    };
    const lines: string[] = [];
    const helpers = new PluginHelpers({ home, registry, log: (l) => { lines.push(l); evidence(`engine log: ${l}`); } });
    const guard = { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome }, helper: (id: string) => helpers.access(id) };
    const prepare = pluginStdioPrepare({
      registry: registry as never, guard, secretFiles: new PluginSecretFiles(home), dataDir: (id) => join(home, "plugin-data", id),
      settings: () => ({ account: {}, device: {} }), secrets: () => ({ get: async () => null }),
    });
    const launcher = new StdioMcpLauncher({ prepare, stopGraceMs: 500 });
    const paths = helperPaths(home, "echo");
    try {
      const ch = await launcher.openMcp("echo", "echo");
      await request(ch, "initialize");
      // The helper starts at the server's first call, not before it.
      evidence(`before the first call: helper pid ${helpers.pidOf("echo")}, leases ${helpers.leasesOf("echo")}`);
      expect(helpers.pidOf("echo")).toBeUndefined();
      // How the launcher starts the server: the same preparation once more, released at once.
      const prepared = await prepare("echo", "echo");
      const fenced = JSON.stringify(prepared.config).includes("/usr/bin/sandbox-exec");
      prepared.release?.();
      evidence(`stdio server pid ${launcher.running().find((r) => r.server === "echo")?.pid}, started under the plugin fence (sandbox-exec): ${fenced}`);
      expect(fenced).toBe(true);
      const reply = textOf(await request(ch, "tools/call", { name: "Echo", arguments: { text: "hello from the fence" } }));
      evidence(`echo through the helper's socket: ${reply}`);
      expect(reply).toBe('{"ok":true,"echo":"hello from the fence"}');
      const pid = helpers.pidOf("echo");
      evidence(`helper pid ${pid}, its executable ${pid === undefined ? "none" : processImage(pid)}`);
      evidence(`helper socket ${paths.socket} (${Buffer.byteLength(paths.socket)} bytes) exists: ${existsSync(paths.socket)}`);
      const log = textOf(await request(ch, "tools/call", { name: "Log", arguments: {} }));
      evidence(`the helper's log read from the fence: ${JSON.stringify(log.split("\n")[0])}`);
      expect(log.startsWith(`listening pid=${pid}`)).toBe(true);
      expect(pid !== undefined && processImage(pid)?.startsWith(join(realpathSync(join(root, "helper", "EchoHelper.app")), "Contents", "MacOS"))).toBe(true);

      // The plugin is turned off: SIGTERM, and the helper exits.
      record = { ...record, enabled: false } as PluginRecord;
      for (const fn of fns) fn({ type: "plugin", id: "echo", state: "off" });
      const gone = await (async () => {
        for (let i = 0; i < 100; i++) {
          try { process.kill(pid!, 0); } catch { return true; }
          await Bun.sleep(50);
        }
        return false;
      })();
      const helperLog = readFileSync(join(paths.data, "helper.log"), "utf8");
      evidence(`after its plugin was turned off, the helper exited: ${gone}; its log ends ${JSON.stringify(helperLog.trim().split("\n").at(-1))}`);
      expect(gone).toBe(true);
      expect(helperLog.trim().endsWith("SIGTERM")).toBe(true);
      expect(lines.some((l) => l.includes("helper EchoHelper.app started"))).toBe(true);
      expect(lines.some((l) => l.includes("helper EchoHelper.app stopped") && l.includes("its plugin is off"))).toBe(true);
    } finally {
      await launcher.close();
      helpers.close();
      // What the helper itself said (Launch Services keeps no output of it), for a failure's reading.
      const helperLog = join(paths.data, "helper.log");
      evidence(`helper.log: ${existsSync(helperLog) ? JSON.stringify(readFileSync(helperLog, "utf8").slice(0, 2000)) : "none"}`);
      evidence(`engine lines: ${JSON.stringify(lines)}`);
    }
  });
});
