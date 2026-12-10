// A plugin's helper from its host half (spec §5.2): a host half in a process of its own gets the helper's socket and data
// folder in its environment (`MOSS_HELPER_SOCKET`, `MOSS_HELPER_DATA`), reads them from its own code, and its fence lets
// it connect to that socket and read that folder; so does a plugin the owner lists that uses it (`helper.of`), from a host
// process of its own; another plugin's host process, and a listed plugin's host half in its tree's shared process, get
// neither. The real plugin host and
// the real fence, on temp homes; Launch Services is a stand-in that opens the socket in this test's own process (nothing
// is launched, and no process but the plugin host's own is started).
import { afterAll, expect } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { startPluginHost } from "../../plugin-host/daemon-host";
import { openPluginRegistry } from "../open";
import { helperPaths, type HelperLauncher, type HelperWorld } from "../plugin-helper";
import { darwinTest } from "../../../test/helpers/darwin-only";

const USER: Caller = { kind: "user", client: "app" };
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** The registry has applied the OK card's answer (the plugin left "found"). */
function approved(registry: { get(id: string): { state: string } | undefined; watch(fn: () => void): () => void }, id: string): Promise<void> {
  return new Promise((resolve) => {
    const off = registry.watch(() => {
      if (registry.get(id)?.state !== "found") {
        off();
        resolve();
      }
    });
    if (registry.get(id)?.state !== "found") {
      off();
      resolve();
    }
  });
}

/** What a host half sees of a helper: the environment names, and whether its socket answers and its data folder reads. */
const PROBE = (socket: string, data: string) => `
import { connect } from "node:net";
import { readFileSync } from "node:fs";
export const probe = async () => {
  const s = process.env.MOSS_HELPER_SOCKET, d = process.env.MOSS_HELPER_DATA;
  let read; try { read = readFileSync(${JSON.stringify(data)} + "/note.txt", "utf8"); } catch (e) { read = e.code ?? "error"; }
  const conn = await new Promise((resolve) => { const c = connect(${JSON.stringify(socket)}); c.on("connect", () => { c.destroy(); resolve("ok"); }); c.on("error", (e) => resolve(e.code ?? "error")); });
  return { socket: s ?? null, data: d ?? null, read, conn };
};
`;

darwinTest("a host half of its own gets its helper's socket and data folder, in its environment and its fence, and so does a listed client's; another plugin's host, or a host in a shared process, gets neither", async () => {
  // A short home: the socket's path must fit a socket address.
  const home = realpathSync(mkdtempSync("/tmp/mh-"));
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), "moss-hh-user-")));
  temps.push(home, userHome);
  const paths = helperPaths(home, "luna");
  const plugin = (id: string, manifest: Record<string, unknown>, process: "own" | "shared" = "own") => {
    const root = join(home, "plugins", id);
    mkdirSync(join(root, "host"), { recursive: true });
    writeFileSync(join(root, "moss.json"), JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js", ...(process === "own" ? { process: "own" } : {}) }, ...manifest }));
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(root, "host", "index.js"), PROBE(paths.socket, paths.data));
    return root;
  };
  const luna = plugin("luna", { helper: { bin: { "darwin-arm64": "helper/Echo.app" }, clients: ["star", "comet"] } });
  mkdirSync(join(luna, "helper", "Echo.app", "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(luna, "helper", "Echo.app", "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(luna, "helper", "Echo.app", "Contents", "MacOS", "Echo"), "");
  plugin("sol", {});
  // Two plugins the owner lists: one with a host process of its own, one whose host half runs in its tree's shared one.
  plugin("star", { helper: { of: "luna" } });
  plugin("comet", { helper: { of: "luna" } }, "shared");

  // Launch Services' stand-in: the "helper" is this test's own socket, its pid a stand-in the fake process table knows.
  const app = realpathSync(join(luna, "helper", "Echo.app"));
  let server: { stop(force?: boolean): void } | undefined;
  const launcher: HelperLauncher = {
    open: async (_app, args) => {
      const socket = args[args.indexOf("--socket") + 1]!;
      const data = args[args.indexOf("--data") + 1]!;
      writeFileSync(join(data, "note.txt"), "from the helper");
      server = Bun.listen({ unix: socket, socket: { data() {} } });
      writeFileSync(join(socket, "..", "helper.pid"), "424242");
    },
  };
  const running = new Set([424242]);
  const world: HelperWorld = {
    alive: (pid) => running.has(pid),
    image: (pid) => (running.has(pid) ? join(app, "Contents", "MacOS", "Echo") : null),
    signal: (pid) => { running.delete(pid); },
  };

  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const secrets = new MemorySecretStore();
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
  const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome, helperLauncher: launcher, helperWorld: world });
  try {
    for (const id of ["luna", "sol", "star", "comet"]) {
      const { card } = await opened.registry.installed(id, "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() } }, { role: "app" });
      await approved(opened.registry, id);
    }
    const own = (await ph.host.invoke({ pluginId: "luna", handler: "probe", args: null, caller: USER })) as Record<string, string | null>;
    expect(own).toEqual({ socket: paths.socket, data: paths.data, read: "from the helper", conn: "ok" });
    // A listed client, from a host process of its own: the owner's helper, as the owner gets it.
    const client = (await ph.host.invoke({ pluginId: "star", handler: "probe", args: null, caller: USER })) as Record<string, string | null>;
    expect(client).toEqual({ socket: paths.socket, data: paths.data, read: "from the helper", conn: "ok" });
    // Another plugin, and a listed client's host half in a shared process: neither the names nor the reach.
    for (const id of ["sol", "comet"]) {
      const other = (await ph.host.invoke({ pluginId: id, handler: "probe", args: null, caller: USER })) as Record<string, string | null>;
      expect([id, other.socket, other.data, other.read === "from the helper", other.conn === "ok"]).toEqual([id, null, null, false, false]);
    }
  } finally {
    await ph.close();
    opened.close();
    server?.stop(true);
  }
  // The engine stopping gives the helper SIGTERM.
  expect(running.has(424242)).toBe(false);
});
