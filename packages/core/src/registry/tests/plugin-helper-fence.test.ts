// What a plugin's processes are given of its helper (spec §5.2): its fenced processes connect to its socket and read its
// data folder, no other plugin's profile names either, and every other wall stays as it was; a stdio server's
// `${helperSocket}` and `${helperData}` resolve to them. Profiles are built as text; nothing is launched.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvedPluginStdioMcpServer, pluginStdioMcpServer } from "../../runtime-sdk/external-mcp";
import { pluginFenceProfile, toolFence } from "../plugin-fence";
import { helperPaths, PluginHelpers } from "../plugin-helper";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { ensurePluginRunFiles } from "../plugin-run";
import { PluginSecretFiles } from "../secret-files";
import { darwinTest } from "../../../test/helpers/darwin-only";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function world() {
  const home = temp("moss-hf-home-");
  const userHome = temp("moss-hf-user-");
  const files = { guard: join(home, "run", "plugin-host", "guard.mjs"), bin: join(home, "run", "plugin-host", "bin"), mossHome: home };
  const plugin = (id: string) => {
    const root = join(home, "plugins", id);
    mkdirSync(root, { recursive: true });
    return root;
  };
  const helper = helperPaths(home, "luna");
  mkdirSync(helper.data, { recursive: true });
  return { home, userHome, files, plugin, helper };
}

describe("the fence of a plugin that brings a helper", () => {
  test("its stdio server's profile lets it connect to the helper's socket and read the helper's data folder; another plugin's names neither", () => {
    const w = world();
    const reach = { socket: w.helper.socket, data: w.helper.data };
    const a = pluginFenceProfile(toolFence({ files: w.files, shared: [], pluginRoot: w.plugin("luna"), pluginId: "luna", userHome: w.userHome, name: "mcp-luna", helper: reach }).fence);
    const b = pluginFenceProfile(toolFence({ files: w.files, shared: [], pluginRoot: w.plugin("sol"), pluginId: "sol", userHome: w.userHome, name: "mcp-sol" }).fence);
    expect(a).toContain(`(allow network-outbound (remote unix-socket (path-literal "${w.helper.socket}")))`);
    const readLine = a.split("\n").find((l) => l.startsWith("(allow file-read* (subpath"))!;
    expect(readLine).toContain(`(subpath "${w.helper.data}")`);
    // Read, never written: the data folder isn't in the write rule.
    const writeLine = a.split("\n").find((l) => l.startsWith("(allow file-read* file-write* (subpath"))!;
    expect(writeLine.includes(w.helper.data)).toBe(false);
    // The helper's own folder (its pid file) is opened only as a folder on the way: its metadata, and its names where the
    // socket's path is too long for a socket address (a temp home), never a file in it.
    const ownFolder = a.split("\n").filter((l) => l.includes(w.helper.dir) && !l.includes(w.helper.data) && !l.includes(w.helper.socket));
    expect(ownFolder).toContain(`(allow file-read-metadata (literal "${w.helper.dir}"))`);
    for (const l of ownFolder) expect([`(allow file-read-metadata (literal "${w.helper.dir}"))`, `(allow file-read-data (literal "${w.helper.dir}"))`]).toContain(l);
    // Another plugin's profile names nothing of it.
    expect(b.includes(w.helper.dir)).toBe(false);
  });

  test("everything else is as it was: the same profile but the helper's lines, its denies (the window server, screen capture, the pasteboard) unchanged", () => {
    const w = world();
    const root = w.plugin("luna");
    const base = { files: w.files, shared: [], pluginRoot: root, pluginId: "luna", userHome: w.userHome, name: "mcp-luna" };
    const without = pluginFenceProfile(toolFence(base).fence).split("\n");
    const withHelper = pluginFenceProfile(toolFence({ ...base, helper: { socket: w.helper.socket, data: w.helper.data } }).fence).split("\n");
    const denies = (lines: string[]) => lines.filter((l) => l.startsWith("(deny"));
    expect(denies(withHelper)).toEqual(denies(without));
    for (const service of ["com.apple.windowserver", "com.apple.pasteboard.1", "com.apple.screencapture"]) expect(denies(withHelper).some((l) => l.includes(service))).toBe(true);
    // What differs names the helper's folder and nothing else: lines added for it, and the read rule, which grew by its
    // data folder alone.
    const added = withHelper.filter((l) => !without.includes(l));
    const removed = without.filter((l) => !withHelper.includes(l));
    expect(removed.length).toBe(1);
    const grown = added.filter((l) => l.startsWith("(allow file-read* (subpath"));
    expect(grown.map((l) => l.replace(` (subpath "${w.helper.data}")`, ""))).toEqual(removed);
    for (const l of added) expect([l, l.includes(join(w.home, "run", "plugin-helpers"))]).toEqual([l, true]);
  });
});

describe("a helper several plugins use", () => {
  test("its owner's and its listed client's processes get its socket and data folder in their fences; a plugin it doesn't list gets neither", () => {
    const w = world();
    const record = (id: string, helper: Record<string, unknown> | undefined) => ({ id, folder: w.plugin(id), enabled: true, state: "running", treeHash: "t", manifest: { manifest: 1, id, name: id, ...(helper !== undefined ? { helper } : {}) } }) as unknown as PluginRecord;
    const records = new Map([
      ["luna", record("luna", { bin: { "darwin-arm64": "helper/Echo.app" }, clients: ["sol"] })],
      ["sol", record("sol", { of: "luna" })],
      ["star", record("star", { of: "luna" })],
      ["comet", record("comet", undefined)],
    ]);
    const helpers = new PluginHelpers({ home: w.home, registry: { get: (id) => records.get(id), watch: () => () => {} }, platform: "linux" });
    const profileOf = (id: string) => {
      const a = helpers.access(id);
      return pluginFenceProfile(toolFence({ files: w.files, shared: [], pluginRoot: records.get(id)!.folder, pluginId: id, userHome: w.userHome, name: `mcp-${id}`, ...(a !== undefined ? { helper: { socket: a.socket, data: a.data } } : {}) }).fence);
    };
    const socketLine = `(allow network-outbound (remote unix-socket (path-literal "${w.helper.socket}")))`;
    for (const id of ["luna", "sol"]) {
      const p = profileOf(id);
      expect([id, p.includes(socketLine), p.includes(`(subpath "${w.helper.data}")`)]).toEqual([id, true, true]);
    }
    for (const id of ["star", "comet"]) expect([id, profileOf(id).includes(w.helper.dir)]).toEqual([id, false]);
    helpers.close();
  });
});

describe("a stdio server's `${helperSocket}` and `${helperData}`", () => {
  test("resolve to the helper's socket and data folder, in its args and env; a plugin without one can't start a server that names them", () => {
    const w = world();
    const run = ensurePluginRunFiles(join(w.home, "run", "plugin-host"), { mossHome: w.home });
    const root = w.plugin("luna");
    writeFileSync(join(root, "server.ts"), "");
    const guard = { files: run, shared: [], fence: false as const };
    const entry = { command: "bun", args: ["server.ts", "--socket", "${helperSocket}"], env: { HELPER_DATA: "${helperData}/out", HELPER_NAME: "${helperName}" } };
    const values = { pluginId: "luna", server: "cu", dataDir: join(w.home, "plugin-data", "luna"), setting: () => undefined, secret: () => undefined, secretFiles: new PluginSecretFiles(w.home) };
    const { config, release } = resolvedPluginStdioMcpServer(entry, root, guard, { ...values, helper: { socket: w.helper.socket, data: w.helper.data, name: "Echo Dev" } });
    const c = config as { args: string[]; env: Record<string, string> };
    expect(c.args.slice(-2)).toEqual(["--socket", w.helper.socket]);
    expect([c.env.HELPER_DATA, c.env.HELPER_NAME]).toEqual([`${w.helper.data}/out`, "Echo Dev"]);
    release();
    expect(() => resolvedPluginStdioMcpServer(entry, root, guard, values)).toThrow("names a helper");
  });

  darwinTest("under the fence, the server's profile holds its own plugin's helper and no other plugin's", () => {
    const w = world();
    const run = ensurePluginRunFiles(join(w.home, "run", "plugin-host"), { mossHome: w.home });
    const helper = (id: string) => (id === "luna" ? { owner: "luna", socket: w.helper.socket, data: w.helper.data, name: "Echo", acquire: () => ({ ready: Promise.resolve(true), release: () => {} }) } : undefined);
    const guard = { files: run, shared: [], fence: { userHome: w.userHome }, helper };
    const luna = JSON.stringify(pluginStdioMcpServer({ command: "bun", args: ["server.ts"] }, w.plugin("luna"), guard, "luna"));
    const sol = JSON.stringify(pluginStdioMcpServer({ command: "bun", args: ["server.ts"] }, w.plugin("sol"), guard, "sol"));
    expect(luna.includes(`(remote unix-socket (path-literal \\"${w.helper.socket}\\"))`)).toBe(true);
    expect(luna.includes(`(subpath \\"${w.helper.data}\\")`)).toBe(true);
    expect(sol.includes(w.helper.dir)).toBe(false);
  });
});
