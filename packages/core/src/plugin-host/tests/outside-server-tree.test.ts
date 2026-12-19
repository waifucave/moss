// Lane CE12: nothing a plugin's server started outlives it. The MOSS Editor's server ended on SIGTERM and left two of its node
// processes running (re-parented to init) after the engine stopped. Here a server that starts a child of its own and exits on
// SIGTERM without ending it, as that one did, is stopped each way a server is: one stop (a panel's idle stop), its plugin's stop
// (the host half going, as when the app quits) and the engine's stop (`close`). After each, its child is gone too, and the
// engine's stop settles only once it is. A child that ignores SIGTERM is ended with the SIGKILL after it.
import { afterAll, describe, expect, test } from "bun:test";
// It imports the darwin-only helper, so the core's macOS job runs this file too (scripts/platform-tests.ts), not only the Linux shards.
import { darwinTest } from "../../../test/helpers/darwin-only";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginRecord, RegistryChange } from "../../contracts/plugin-registry";
import { PluginServers, realServerWorld } from "../api/outside-servers";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
const leftover: number[] = [];
afterAll(() => {
  for (const pid of leftover) try { process.kill(pid, "SIGKILL"); } catch { /* ended */ }
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** A server that starts one child and writes its pid; on SIGTERM it exits and leaves the child (as the editor's server did).
 *  `stubborn`: the child ignores SIGTERM. */
const SERVER = `
import { readFileSync, writeFileSync } from "node:fs";
const [port, tokenFile, pidFile, mode] = process.argv.slice(2);
const token = readFileSync(tokenFile, "utf8");
const body = mode === "stubborn" ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);" : "setInterval(() => {}, 1000);";
const child = Bun.spawn([process.execPath, "-e", body], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
writeFileSync(pidFile, String(child.pid));
process.on("SIGTERM", () => process.exit(0));
Bun.serve({ hostname: "127.0.0.1", port: Number(port), fetch: (req) => new Response(req.headers.get("x-token") === token ? "hello" : "no") });
console.log("tree listening on " + port);
`;
const bun = process.execPath;
const script = join(temp("moss-tree-scripts-"), "tree.js");
writeFileSync(script, SERVER);

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const until = async (cond: () => boolean, ms = 8_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(25);
  return cond();
};

function setup() {
  const folder = temp("moss-tree-plugin-");
  const r = { id: "tree", folder, enabled: true, state: "running", treeHash: "tree-1", granted: [], manifest: { manifest: 1, id: "tree", name: "tree", host: { entry: "host/index.js", process: "own", outside: { servers: [{ name: "web", program: bun }] } } } } as unknown as PluginRecord;
  const fns = new Set<(c: RegistryChange) => void>();
  const registry = { get: (id: string) => (id === r.id ? r : undefined), watch: (fn: (c: RegistryChange) => void) => { fns.add(fn); return () => fns.delete(fn); } };
  const lines: string[] = [];
  const servers = new PluginServers({
    home: temp("moss-tree-home-"), userHome: temp("moss-tree-user-"), registry, log: (l) => lines.push(l), world: realServerWorld,
    notify: () => {}, readyMs: 15_000, restart: { delaysMs: [50, 100], crashLimit: 3, crashWindowMs: 10_000 }, stopGraceMs: 1_000,
  });
  return { r, servers, lines };
}

async function started(s: ReturnType<typeof setup>, mode: "plain" | "stubborn"): Promise<number> {
  const pidFile = join(temp("moss-tree-pid-"), "child.pid");
  await s.servers.serve({ pluginId: s.r.id, record: s.r }, bun, [script, "${port}", "${tokenFile}", pidFile, mode], { env: { HOME: temp("moss-tree-env-") }, readyLine: "tree listening", name: "web" });
  expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").length > 0)).toBe(true);
  const pid = Number(readFileSync(pidFile, "utf8"));
  leftover.push(pid);
  expect(alive(pid)).toBe(true);
  return pid;
}

describe("a server's own children end with it (lane CE12)", () => {
  test("one stop (a panel's idle stop): the server's child is gone too", async () => {
    const s = setup();
    const child = await started(s, "plain");
    s.servers.stop(s.r.id, "web", "its last panel closed");
    expect(await until(() => !alive(child))).toBe(true);
    await s.servers.close();
  }, 30_000);

  test("its plugin's stop (the host half going, as when the app quits): the server's child is gone too", async () => {
    const s = setup();
    const child = await started(s, "plain");
    s.servers.stopPlugin(s.r.id, "its host half stopped");
    expect(await until(() => !alive(child))).toBe(true);
    await s.servers.close();
  }, 30_000);

  darwinTest("on macOS the server's child is in a process group of the server's, not the engine's", async () => {
    const s = setup();
    const child = await started(s, "plain");
    const pgid = (pid: number) => Number(Bun.spawnSync(["ps", "-o", "pgid=", "-p", String(pid)]).stdout.toString().trim());
    const group = pgid(child);
    expect(group).toBeGreaterThan(0);
    expect(group).not.toBe(pgid(process.pid));
    await s.servers.close();
    expect(alive(child)).toBe(false);
  }, 30_000);

  test("the engine's stop: settles only once the server's child is gone, one that ignores SIGTERM included", async () => {
    const s = setup();
    const plain = await started(s, "plain");
    await s.servers.close();
    // Gone already, at the moment the stop settles: no grace poll after it (the editor unit once found its
    // server's node still alive at exactly this point and had to end it).
    expect(alive(plain)).toBe(false);

    const t = setup();
    const stubborn = await started(t, "stubborn");
    await t.servers.close();
    expect(alive(stubborn)).toBe(false);
  }, 30_000);
});
