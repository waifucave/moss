// A plugin's helper (spec §5.2, `registry/plugin-helper.ts`): where it lives, when the engine starts, restarts, gives up on
// and stops it, and that a pid is signalled only while its executable is inside the helper's app. A fake Launch Services
// and a fake process table throughout: nothing is launched and no real process is signalled.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, treeHash, validateTree } from "@waifucave/moss-plugin-sdk";
import type { PluginRecord, RegistryChange } from "../../contracts/plugin-registry";
import { classifyChange, okSnapshot } from "../changes";
import { helperKey, helperPartOf, helperPaths, helperSocketPath, imageInApp, PluginHelpers, readHelperPid, type HelperApp, type HelperLauncher, type HelperWorld } from "../plugin-helper";
import { folderReader, treeEntries } from "../tree";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
/** A home short enough for a socket's path (a test's temp folder can be longer than macOS's 104 bytes allow). */
const shortHome = () => {
  const d = realpathSync(mkdtempSync("/tmp/mh-"));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const until = async (cond: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(5);
  return cond();
};

/** A lease on the helper `id`'s processes may use, and whether it runs: what a process does when it starts. */
const take = (helpers: PluginHelpers, id: string): Promise<boolean> => helpers.access(id)?.acquire().ready ?? Promise.resolve(false);

/** A plugin folder with a helper app (`helper/Echo.app`), as an installed record; or one that uses another's (`of`). */
function pluginWith(id = "luna", o: { helper?: boolean; parent?: string; clients?: string[]; of?: string } = {}): PluginRecord {
  const folder = join(temp("moss-helper-plugin-"), id);
  mkdirSync(join(folder, "helper", "Echo.app", "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(folder, "helper", "Echo.app", "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(folder, "helper", "Echo.app", "Contents", "MacOS", "Echo"), "");
  const helper = o.of !== undefined ? { of: o.of } : o.helper === false ? undefined : { bin: { "darwin-arm64": "helper/Echo.app" }, permissions: ["accessibility"], ...(o.clients !== undefined ? { clients: o.clients } : {}) };
  const manifest = { manifest: 1, id, name: "Luna", ...(helper !== undefined ? { helper } : {}) };
  return { id, folder, manifest, enabled: true, state: "running", treeHash: "tree-1", ...(o.parent !== undefined ? { parent: o.parent } : {}) } as unknown as PluginRecord;
}

/** A registry of a few records that says when one changes. */
function registryOf(...records: PluginRecord[]) {
  const map = new Map(records.map((r) => [r.id, r]));
  const fns = new Set<(c: RegistryChange) => void>();
  return {
    get: (id: string) => map.get(id),
    watch: (fn: (c: RegistryChange) => void) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
    set(id: string, patch: Partial<PluginRecord>) {
      map.set(id, { ...map.get(id)!, ...patch } as PluginRecord);
      for (const fn of fns) fn({ type: "plugin", id, state: map.get(id)!.state });
    },
    remove(id: string) {
      map.delete(id);
      for (const fn of fns) fn({ type: "removed", id });
    },
  };
}

/** A Mac in miniature: Launch Services starts an app by writing its pid and making its socket (or not, `mode`); a
 *  process table of pid to executable; every signal recorded (a signalled process ends). */
class FakeMac {
  readonly procs = new Map<number, string>();
  readonly signals: [number, string][] = [];
  readonly opens: { app: string; args: string[] }[] = [];
  mode: "runs" | "silent" | "foreign" = "runs";
  /** How long a started app takes to write its pid and make its socket. */
  delayMs = 0;
  #next = 41_000;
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
      this.opens.push({ app, args: [...args] });
      const arg = (k: string) => args[args.indexOf(k) + 1]!;
      if (this.mode === "silent") return;
      const pid = this.#next++;
      // `foreign`: the pid file names a process that isn't the helper's app.
      this.procs.set(pid, this.mode === "foreign" ? "/usr/bin/caffeinate" : join(app, "Contents", "MacOS", "Echo"));
      const up = () => {
        writeFileSync(join(arg("--socket"), "..", "helper.pid"), String(pid));
        writeFileSync(arg("--socket"), "");
      };
      if (this.delayMs > 0) setTimeout(up, this.delayMs);
      else up();
    },
  };
  /** The helper process that runs now (the one whose executable is in an app). */
  running(): number[] {
    return [...this.procs].filter(([, image]) => image.includes(".app/")).map(([pid]) => pid);
  }
}

const fast = { startWaitMs: 400, pollMs: 10, restartDelaysMs: [10, 20], crashLimit: 3, crashWindowMs: 10_000, stopGraceMs: 30, platform: "darwin" as const };

function setup(o: { records?: PluginRecord[]; home?: string; platform?: NodeJS.Platform; opts?: Partial<ConstructorParameters<typeof PluginHelpers>[0]> } = {}) {
  const records = o.records ?? [pluginWith()];
  const registry = registryOf(...records);
  const mac = new FakeMac();
  const lines: string[] = [];
  const home = o.home ?? shortHome();
  const helpers = new PluginHelpers({ home, registry, launcher: mac.launcher, world: mac.world, log: (l) => lines.push(l), ...fast, ...(o.platform !== undefined ? { platform: o.platform } : {}), ...(o.opts ?? {}) });
  return { registry, mac, lines, home, helpers };
}

describe("where a helper lives", () => {
  test("a folder of the engine's under the run folder, by a short key; the socket, the data folder and the pid file in it", () => {
    const home = temp("moss-helper-paths-");
    const a = helperPaths(home, "luna");
    expect(a.dir).toBe(join(home, "run", "plugin-helpers", helperKey("luna")));
    expect([a.socket, a.data, a.pidFile]).toEqual([join(a.dir, "h.sock"), join(a.dir, "data"), join(a.dir, "helper.pid")]);
    expect(helperKey("luna")).toMatch(/^[0-9a-f]{12}$/);
    expect(helperKey("luna")).not.toBe(helperKey("sol"));
    // A plugin id as long as an id may be gives a path no longer than a short one's.
    expect(helperPaths(home, "a".repeat(64)).socket.length).toBe(a.socket.length);
  });

  test("its plugin's processes are given the socket and the data folder, made the user's alone; none for a plugin without one or a child", () => {
    const { helpers, home } = setup({ records: [pluginWith(), pluginWith("sol", { helper: false }), pluginWith("luna/kid", { parent: "luna" })] });
    const access = helpers.access("luna")!;
    expect([access.socket, access.data]).toEqual([helperPaths(home, "luna").socket, helperPaths(home, "luna").data]);
    if (process.platform !== "win32") {
      expect(statSync(helperPaths(home, "luna").dir).mode & 0o777).toBe(0o700);
      expect(statSync(access.data).mode & 0o777).toBe(0o700);
    }
    expect([helpers.access("sol"), helpers.access("luna/kid"), helpers.access("nobody")]).toEqual([undefined, undefined, undefined]);
    helpers.close();
  });

  test("a pid file is read with a cap, and a pid only counts inside the app's Contents/MacOS", () => {
    const dir = temp("moss-helper-pid-");
    const f = join(dir, "helper.pid");
    writeFileSync(f, "4242\n");
    expect(readHelperPid(f)).toBe(4242);
    for (const bad of ["", "1", "-5", "12x", "9".repeat(40), "0"]) {
      writeFileSync(f, bad);
      expect([bad, readHelperPid(f)]).toEqual([bad, undefined]);
    }
    expect(readHelperPid(join(dir, "none"))).toBeUndefined();
    expect(imageInApp("/p/Echo.app/Contents/MacOS/Echo", "/p/Echo.app")).toBe(true);
    for (const image of ["/p/Echo.app/Contents/Resources/x", "/p/Echo.app.evil/Contents/MacOS/Echo", "/usr/bin/caffeinate", null, undefined]) {
      expect([image, imageInApp(image, "/p/Echo.app")]).toEqual([image, false]);
    }
  });
});

describe("when the engine starts it", () => {
  test("the first process that could use it starts it, once, through Launch Services with the start contract", async () => {
    const { helpers, mac, lines, home, registry } = setup();
    const p = helperPaths(home, "luna");
    const [a, b] = await Promise.all([take(helpers, "luna"), take(helpers, "luna")]);
    expect([a, b, mac.opens.length]).toEqual([true, true, 1]);
    expect(mac.opens[0]!.app).toBe(realpathSync(join(registry.get("luna")!.folder, "helper", "Echo.app")));
    expect(mac.opens[0]!.args).toEqual(["--socket", p.socket, "--data", p.data]);
    // Running: asked again, it isn't started again.
    expect(await take(helpers, "luna")).toBe(true);
    expect(mac.opens.length).toBe(1);
    expect(lines.filter((l) => l.includes("started"))).toEqual([`[plugins] luna: helper Echo.app started (pid ${helpers.pidOf("luna")}), socket ${p.socket}`]);
    helpers.close();
  });

  test("off macOS nothing is started (said once); the paths still resolve", async () => {
    const { helpers, mac, lines } = setup({ platform: "linux" });
    expect([await take(helpers, "luna"), await take(helpers, "luna"), mac.opens.length]).toEqual([false, false, 0]);
    expect(lines).toEqual(["[plugins] luna: a helper runs on macOS only; it isn't started here"]);
    expect(helpers.access("luna")?.socket.endsWith("h.sock")).toBe(true);
    helpers.close();
  });

  test("a home whose socket path would pass macOS's 104 bytes isn't started, with one line saying so", async () => {
    const home = join(temp("moss-helper-long-"), "h".repeat(90));
    mkdirSync(home, { recursive: true });
    const { helpers, mac, lines } = setup({ home });
    expect([await take(helpers, "luna"), mac.opens.length]).toEqual([false, 0]);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("longer than macOS allows");
    helpers.close();
  });

  test("a plugin that is off or not running, or whose app isn't in its folder, isn't started", async () => {
    const off = setup();
    off.registry.set("luna", { enabled: false });
    expect([await take(off.helpers, "luna"), off.mac.opens.length]).toEqual([false, 0]);
    off.helpers.close();
    const gone = setup();
    rmSync(join(gone.registry.get("luna")!.folder, "helper", "Echo.app"), { recursive: true });
    expect([await take(gone.helpers, "luna"), gone.mac.opens.length]).toEqual([false, 0]);
    expect(gone.lines[0]).toContain("its helper can't start");
    gone.helpers.close();
  });

  test("one a previous engine left running, still the app's, is stopped before the new one starts", async () => {
    const { helpers, mac, home, registry } = setup();
    const p = helperPaths(home, "luna");
    mkdirSync(p.dir, { recursive: true });
    const app = realpathSync(join(registry.get("luna")!.folder, "helper", "Echo.app"));
    mac.procs.set(39_999, join(app, "Contents", "MacOS", "Echo"));
    writeFileSync(p.pidFile, "39999");
    expect(await take(helpers, "luna")).toBe(true);
    expect(mac.signals[0]).toEqual([39_999, "SIGTERM"]);
    expect(helpers.pidOf("luna")).not.toBe(39_999);
    helpers.close();
  });
});

describe("a helper that is slow to come up", () => {
  test("a first start waits longer than a later one: a pid that appears after the short wait is taken, with no second launch", async () => {
    const { helpers, mac } = setup({ opts: { startWaitMs: 100, firstStartWaitMs: 800 } });
    mac.delayMs = 300;
    expect(await take(helpers, "luna")).toBe(true);
    expect(mac.opens.length).toBe(1);
    helpers.close();
  });

  test("one that is still coming up when the wait ends is waited for and adopted, never launched over", async () => {
    const { helpers, mac, lines } = setup({ opts: { startWaitMs: 800, firstStartWaitMs: 100 } });
    mac.delayMs = 300;
    expect(await take(helpers, "luna")).toBe(false);
    for (let i = 0; i < 100 && helpers.pidOf("luna") === undefined; i++) await Bun.sleep(20);
    expect(helpers.pidOf("luna")).toBeDefined();
    expect(mac.opens.length).toBe(1);
    expect(lines.some((l) => l.includes("still coming up"))).toBe(true);
    expect(mac.running().length).toBe(1);
    helpers.close();
  });

  test("stopping it signals every instance of its app, and a process outside the app is never signalled", async () => {
    const { helpers, mac, registry } = setup();
    expect(await take(helpers, "luna")).toBe(true);
    const tracked = helpers.pidOf("luna")!;
    const app = realpathSync(join(registry.get("luna")!.folder, "helper", "Echo.app"));
    mac.procs.set(50_000, join(app, "Contents", "MacOS", "Echo"));
    mac.procs.set(50_001, "/usr/bin/caffeinate");
    mac.procs.set(50_002, join(app, "Contents", "Resources", "other"));
    registry.set("luna", { enabled: false });
    helpers.close();
    expect(mac.signals.map(([p]) => p).sort()).toEqual([tracked, 50_000].sort());
    expect(mac.procs.has(50_001) && mac.procs.has(50_002)).toBe(true);
  });
});

describe("when the engine stops it", () => {
  test("its plugin turned off, stopped or removed, or its folder changed: SIGTERM to its pid, one line each", async () => {
    for (const [why, change] of [
      ["its plugin is off", (r: ReturnType<typeof registryOf>) => r.set("luna", { enabled: false })],
      ["its plugin is stopped", (r: ReturnType<typeof registryOf>) => r.set("luna", { state: "stopped" })],
      ["its plugin was removed", (r: ReturnType<typeof registryOf>) => r.remove("luna")],
      ["its plugin's folder changed", (r: ReturnType<typeof registryOf>) => r.set("luna", { treeHash: "tree-2" })],
    ] as const) {
      const { helpers, mac, lines, registry } = setup();
      expect(await take(helpers, "luna")).toBe(true);
      const pid = helpers.pidOf("luna")!;
      change(registry);
      expect([why, mac.signals]).toEqual([why, [[pid, "SIGTERM"]]]);
      expect(lines.at(-1)).toBe(`[plugins] luna: helper Echo.app stopped (pid ${pid}): ${why}`);
      expect(helpers.pidOf("luna")).toBeUndefined();
      helpers.close();
    }
  });

  test("stopped while it starts, it ends what it started before the next start begins: two starts never share its pid file", async () => {
    const { helpers, mac, registry } = setup();
    mac.delayMs = 100;
    const first = take(helpers, "luna");
    await until(() => mac.opens.length === 1);
    const oldPid = [...mac.procs.keys()][0]!;
    // Its folder changes mid-start: the next use starts the new one, after the old start has ended its own.
    registry.set("luna", { treeHash: "tree-2" });
    const second = take(helpers, "luna");
    expect([await first, await second]).toEqual([false, true]);
    expect(mac.signals).toEqual([[oldPid, "SIGTERM"]]);
    expect(mac.opens.length).toBe(2);
    expect([helpers.pidOf("luna") !== undefined, helpers.pidOf("luna") !== oldPid]).toEqual([true, true]);
    helpers.close();
  });

  test("it runs while any process holds a lease, and stops when the last is given back; a lease given back twice counts once", async () => {
    const { helpers, mac, lines } = setup();
    const access = helpers.access("luna")!;
    const a = access.acquire();
    const b = access.acquire();
    expect([await a.ready, await b.ready, mac.opens.length, helpers.leasesOf("luna")]).toEqual([true, true, 1, 2]);
    const pid = helpers.pidOf("luna")!;
    a.release();
    a.release();
    expect([helpers.leasesOf("luna"), mac.signals, helpers.pidOf("luna")]).toEqual([1, [], pid]);
    b.release();
    expect([helpers.leasesOf("luna"), mac.signals, helpers.pidOf("luna")]).toEqual([0, [[pid, "SIGTERM"]], undefined]);
    expect(lines.at(-1)).toBe(`[plugins] luna: helper Echo.app stopped (pid ${pid}): no process of its plugins runs`);
    // The next process starts it again.
    const c = access.acquire();
    expect([await c.ready, mac.opens.length]).toEqual([true, 2]);
    c.release();
    helpers.close();
  });

  test("the last lease given back while it starts: the start ends what it started", async () => {
    const { helpers, mac } = setup();
    mac.delayMs = 50;
    const lease = helpers.access("luna")!.acquire();
    await until(() => mac.opens.length === 1);
    const pid = [...mac.procs.keys()][0]!;
    lease.release();
    expect(await lease.ready).toBe(false);
    expect(mac.signals).toEqual([[pid, "SIGTERM"]]);
    expect(helpers.pidOf("luna")).toBeUndefined();
    helpers.close();
  });

  test("the engine stopping stops every helper, and none starts after", async () => {
    const { helpers, mac } = setup({ records: [pluginWith(), pluginWith("sol")] });
    await Promise.all([take(helpers, "luna"), take(helpers, "sol")]);
    const pids = mac.running().sort();
    helpers.close();
    expect(mac.signals.map(([pid, sig]) => [pid, sig]).sort()).toEqual(pids.map((pid) => [pid, "SIGTERM"]));
    expect([await take(helpers, "luna"), helpers.access("luna"), mac.opens.length]).toEqual([false, undefined, 2]);
  });

  test("SIGKILL follows after the grace only while the pid is still the helper's", async () => {
    const { helpers, mac, registry } = setup();
    await take(helpers, "luna");
    const pid = helpers.pidOf("luna")!;
    const image = mac.procs.get(pid)!;
    // It ignores SIGTERM: still there after the signal.
    const signal = mac.world.signal;
    (mac.world as { signal: HelperWorld["signal"] }).signal = (p, sig) => mac.signals.push([p, sig]);
    registry.set("luna", { enabled: false });
    expect(await until(() => mac.signals.length === 2, 1_000)).toBe(true);
    expect(mac.signals).toEqual([[pid, "SIGTERM"], [pid, "SIGKILL"]]);
    (mac.world as { signal: HelperWorld["signal"] }).signal = signal;
    expect(image.endsWith("/Contents/MacOS/Echo")).toBe(true);
    helpers.close();
  });
});

describe("an exit nobody asked for", () => {
  test("is restarted after a delay, one line each; after the limit inside the window the engine gives up, saying so", async () => {
    const { helpers, mac, lines } = setup();
    expect(await take(helpers, "luna")).toBe(true);
    // It exits on its own (no signal): restarted.
    const first = helpers.pidOf("luna")!;
    mac.procs.delete(first);
    expect(await until(() => helpers.pidOf("luna") !== undefined && helpers.pidOf("luna") !== first)).toBe(true);
    expect(lines.some((l) => l === `[plugins] luna: helper Echo.app restarting in 10 ms: it exited (pid ${first})`)).toBe(true);
    // And again, and again: the third exit inside the window is the limit (3 here).
    for (let i = 0; i < 2; i++) {
      const pid = helpers.pidOf("luna")!;
      mac.procs.delete(pid);
      await until(() => helpers.pidOf("luna") !== pid && (helpers.pidOf("luna") !== undefined || lines.some((l) => l.includes("gave up"))));
    }
    expect(await until(() => lines.some((l) => l.includes("gave up")))).toBe(true);
    expect(lines.filter((l) => l.includes("gave up"))).toEqual([expect.stringMatching(/^\[plugins\] luna: helper Echo\.app gave up: it stopped 3 times in 10 s \(last: it exited \(pid \d+\)\); it starts again after every process that uses it has stopped and one starts, after its plugin is turned off and on, or after MOSS restarts$/)]);
    const opens = mac.opens.length;
    expect([opens, await take(helpers, "luna"), mac.opens.length]).toEqual([3, false, 3]);
    // No signal was ever sent: it was never asked to stop.
    expect(mac.signals).toEqual([]);
    helpers.close();
  });

  test("a start that writes no pid counts as one, and so does a pid file naming a process outside the app, which is never signalled", async () => {
    const silent = setup();
    silent.mac.mode = "silent";
    expect(await take(silent.helpers, "luna")).toBe(false);
    expect(silent.lines[0]).toContain("restarting in 10 ms: it didn't start: no running Echo.app wrote its pid");
    silent.helpers.close();

    const foreign = setup();
    foreign.mac.mode = "foreign";
    expect(await take(foreign.helpers, "luna")).toBe(false);
    expect(foreign.lines[0]).toContain("it didn't start: no running Echo.app wrote its pid");
    // Stopping its plugin, or the engine, sends those processes nothing.
    foreign.registry.set("luna", { enabled: false });
    foreign.helpers.close();
    await Bun.sleep(50);
    expect(foreign.mac.procs.size).toBeGreaterThan(0);
    expect(foreign.mac.signals).toEqual([]);
  });

  test("a pid that is no longer the helper's (its executable elsewhere) is taken as an exit and never signalled", async () => {
    const { helpers, mac, registry } = setup();
    await take(helpers, "luna");
    const pid = helpers.pidOf("luna")!;
    mac.procs.set(pid, "/usr/bin/caffeinate");
    registry.set("luna", { enabled: false });
    helpers.close();
    expect(mac.signals.filter(([p]) => p === pid)).toEqual([]);
  });
});

describe("one helper for several plugins", () => {
  test("its owner's listed clients get its socket and data folder and hold it running; an unlisted one or another plugin gets nothing", () => {
    const { helpers, home } = setup({ records: [pluginWith("luna", { clients: ["sol", "ghost"] }), pluginWith("sol", { of: "luna" }), pluginWith("star", { of: "luna" }), pluginWith("comet", { helper: false })] });
    const owner = helpers.access("luna")!;
    const client = helpers.access("sol")!;
    expect([client.owner, client.socket, client.data]).toEqual(["luna", owner.socket, owner.data]);
    expect(owner.socket).toBe(helperSocketPath(home, "luna"));
    // Naming the owner isn't enough: the owner lists who may use it.
    expect([helpers.access("star"), helpers.access("comet")]).toEqual([undefined, undefined]);
    helpers.close();
  });

  test("a client's process starts the owner's helper, and owner and client leases count together; a listed client not installed is said once", async () => {
    const { helpers, mac, lines } = setup({ records: [pluginWith("luna", { clients: ["sol", "ghost"] }), pluginWith("sol", { of: "luna" })] });
    const fromClient = helpers.access("sol")!.acquire();
    expect([await fromClient.ready, mac.opens.length]).toEqual([true, 1]);
    expect(mac.opens[0]!.app.endsWith("/luna/helper/Echo.app")).toBe(true);
    expect(lines).toContain("[plugins] luna: its helper lists ghost among the plugins that use it, and ghost isn't installed here");
    const fromOwner = helpers.access("luna")!.acquire();
    expect([await fromOwner.ready, mac.opens.length, helpers.leasesOf("luna")]).toEqual([true, 1, 2]);
    fromClient.release();
    expect(mac.signals).toEqual([]);
    fromOwner.release();
    expect(mac.signals.length).toBe(1);
    helpers.close();
  });

  test("a child of MOSS's own tree may own one; another plugin's child may not", () => {
    const { helpers } = setup({ records: [pluginWith("moss/cu", { parent: "moss" }), pluginWith("luna/cu", { parent: "luna" })] });
    expect(helpers.access("moss/cu")?.owner).toBe("moss/cu");
    expect(helpers.access("luna/cu")).toBeUndefined();
    helpers.close();
  });
});

describe("a file error never throws", () => {
  test("a run folder that can't hold the helper's folder: no access, one line", () => {
    const home = shortHome();
    writeFileSync(join(home, "run"), "a file where the run folder goes");
    const { helpers, lines } = setup({ home });
    expect([helpers.access("luna"), helpers.access("luna")]).toEqual([undefined, undefined]);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("its helper's folder");
    helpers.close();
  });

  test("a folder where its pid file goes: the start answers false with one line, and nothing is started", async () => {
    const { helpers, mac, lines, home } = setup();
    mkdirSync(join(helperPaths(home, "luna").pidFile, "x"), { recursive: true });
    const lease = helpers.access("luna")!.acquire();
    expect([await lease.ready, mac.opens.length]).toEqual([false, 0]);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("can't be started");
    lease.release();
    helpers.close();
  });
});

describe("a change to the helper asks for the OK again (§5.6)", () => {
  const manifest = (helper: Record<string, unknown>) =>
    JSON.stringify({ manifest: 1, id: "luna", name: "Luna", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, helper });
  const files = (over: Record<string, string> = {}, helper: Record<string, unknown> = { bin: { "darwin-arm64": "helper/Echo.app" }, permissions: ["accessibility"] }) => ({
    "moss.json": manifest(helper),
    "helper/Echo.app/Contents/Info.plist": "<plist/>",
    "helper/Echo.app/Contents/MacOS/Echo": "binary",
    "helper/Echo.app/Contents/Resources/strings.txt": "hello",
    "README.md": "hi",
    ...over,
  });
  const snap = async (f: Record<string, string>) => {
    const root = join(temp("moss-helper-tree-"), "luna");
    for (const [path, text] of Object.entries(f)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const entries = treeEntries(root);
    const tree = await validateTree(folderReader(root), { folderName: "luna" });
    expect(tree.top.issues.filter((i) => i.severity === "error")).toEqual([]);
    return okSnapshot(await treeHash(entries), entries, tree, () => []);
  };

  test("any file of its app, a new permission or another app asks again; a data edit elsewhere applies", async () => {
    const ok = await snap(files());
    expect(classifyChange(ok, await snap(files({ "README.md": "hello" })))).toBe("applies");
    expect(classifyChange(ok, await snap(files({ "helper/Echo.app/Contents/MacOS/Echo": "rebuilt" })))).toBe("asks-again");
    expect(classifyChange(ok, await snap(files({ "helper/Echo.app/Contents/Resources/strings.txt": "changed" })))).toBe("asks-again");
    expect(classifyChange(ok, await snap(files({ "helper/Echo.app/Contents/Info.plist": "<plist>2</plist>" })))).toBe("asks-again");
    expect(classifyChange(ok, await snap(files({}, { bin: { "darwin-arm64": "helper/Echo.app" }, permissions: ["accessibility", "screen-recording"] })))).toBe("asks-again");
    expect(classifyChange(ok, await snap(files({ "helper/Other.app/Contents/Info.plist": "<plist/>" }, { bin: { "darwin-arm64": "helper/Other.app" }, permissions: ["accessibility"] })))).toBe("asks-again");
  });
});

describe("a helper that is a part of MOSS's own app", () => {
  const PART = "moss/sky";
  /** MOSS Screen: where it is, what macOS allows it, and its permission window. */
  function screenApp() {
    const app = join(temp("moss-screen-app-"), "MOSS Screen.app");
    mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
    const fns = new Set<(open: boolean) => void>();
    const m = { ok: true, asked: [] as (string | undefined)[], window: (open: boolean) => { for (const fn of [...fns]) fn(open); } };
    const helperApp: HelperApp = { path: () => app, allowed: async (before) => { m.asked.push(before); return m.ok; }, watch: (fn) => { fns.add(fn); return () => fns.delete(fn); } };
    return { m, app: realpathSync(app), helperApp };
  }
  function sky(patch: Partial<PluginRecord> = {}): PluginRecord {
    const r = pluginWith(PART, { helper: false, parent: "moss" });
    return { ...r, source: "bundled", manifest: { ...r.manifest, helper: { part: "sky", before: "helper/Sky Helper.app", permissions: ["accessibility"] } }, ...patch } as PluginRecord;
  }
  /** A process of the same app that is not the part: the engine's own screen helper, or one of its short ones. */
  const screenHelper = (mac: FakeMac, app: string, pid = 500) => { mac.procs.set(pid, join(app, "Contents", "MacOS", "moss-screen")); return pid; };

  test("the app is opened with the part's name before the helper's own arguments, and only a plugin of MOSS's own may be one", async () => {
    const { helperApp, app } = screenApp();
    const { mac, home, helpers } = setup({ records: [sky()], opts: { app: helperApp } });
    expect(await take(helpers, PART)).toBe(true);
    const p = helperPaths(home, PART);
    expect(mac.opens).toEqual([{ app, args: ["--part", "sky", "--socket", p.socket, "--data", p.data] }]);
    expect(helperPartOf(sky())).toBe("sky");
    for (const other of [{ source: "folder" as const }, { parent: "acme" }, { parent: undefined }]) expect([other, helperPartOf(sky(other as Partial<PluginRecord>))]).toEqual([other, undefined]);
    helpers.close();
  });

  test("its processes are given the name macOS lists the app under, which MOSS Dev's has of its own", () => {
    const named = (plist?: string) => {
      const { helperApp, app } = screenApp();
      if (plist !== undefined) writeFileSync(join(app, "Contents", "Info.plist"), plist);
      const { helpers } = setup({ records: [sky()], opts: { app: helperApp } });
      const name = helpers.access(PART)!.name;
      helpers.close();
      return name;
    };
    expect(named("<dict>\n  <key>CFBundleName</key><string>x</string>\n  <key>CFBundleDisplayName</key>\n  <string>MOSS Screen Dev</string>\n</dict>")).toBe("MOSS Screen Dev");
    expect([named(), named("<dict/>")]).toEqual(["MOSS Screen", "MOSS Screen"]);
    const { helpers } = setup({ records: [sky()] });
    expect(helpers.access(PART)!.name).toBe("MOSS Screen");
    helpers.close();
  });

  test("the part stops and the screen helper, which runs from the same app, stays", async () => {
    const { helperApp, app } = screenApp();
    const { mac, home, helpers } = setup({ records: [sky()], opts: { app: helperApp } });
    screenHelper(mac, app);
    const lease = helpers.access(PART)!.acquire();
    expect(await lease.ready).toBe(true);
    const pid = readHelperPid(helperPaths(home, PART).pidFile)!;
    lease.release();
    await Bun.sleep(60);
    expect(mac.signals).toEqual([[pid, "SIGTERM"]]);
    expect(mac.procs.has(500)).toBe(true);
    helpers.close();
    expect(mac.procs.has(500)).toBe(true);
  });

  test("a part that never came up is given up on without a signal to the screen helper", async () => {
    const { helperApp, app } = screenApp();
    const { mac, helpers } = setup({ records: [sky()], opts: { app: helperApp, startWaitMs: 60 } });
    mac.mode = "silent";
    screenHelper(mac, app);
    expect(await take(helpers, PART)).toBe(false);
    helpers.close();
    expect(mac.signals).toEqual([]);
  });

  test("while macOS doesn't allow the app what it needs nothing starts; once the window has closed it starts for who still uses it", async () => {
    const { helperApp, m } = screenApp();
    const { mac, lines, helpers } = setup({ records: [sky()], opts: { app: helperApp } });
    m.ok = false;
    const lease = helpers.access(PART)!.acquire();
    expect(await lease.ready).toBe(false);
    expect([mac.opens.length, lines.filter((l) => l.includes("macOS doesn't allow"))].map((x) => Array.isArray(x) ? x.length : x)).toEqual([0, 1]);
    m.window(true);
    m.ok = true;
    m.window(false);
    expect(await until(() => mac.running().length === 1)).toBe(true);
    // Opened again from Settings: the running one stops meanwhile, and that is no crash.
    m.window(true);
    expect(await until(() => mac.running().length === 0)).toBe(true);
    m.window(false);
    expect(await until(() => mac.running().length === 1)).toBe(true);
    expect(lines.some((l) => l.includes("restarting") || l.includes("gave up"))).toBe(false);
    lease.release();
    helpers.close();
  });

  test("a window that closes starts nothing no process uses", async () => {
    const { helperApp, m } = screenApp();
    const { mac, helpers } = setup({ records: [sky()], opts: { app: helperApp } });
    m.window(true);
    m.window(false);
    await Bun.sleep(30);
    expect(mac.opens).toEqual([]);
    helpers.close();
  });

  test("the plugin's own app from before, still running, is ended; its name goes to the window once", async () => {
    const { helperApp, m } = screenApp();
    const record = sky();
    const { mac, home, helpers } = setup({ records: [record], opts: { app: helperApp } });
    const p = helperPaths(home, PART);
    const access = helpers.access(PART)!;
    writeFileSync(p.pidFile, "900");
    mac.procs.set(900, join(realpathSync(record.folder), "helper", "Sky Helper.app", "Contents", "MacOS", "sky"));
    mac.procs.set(901, "/Applications/Sky Helper.app/Contents/MacOS/sky");
    let lease = access.acquire();
    expect(await lease.ready).toBe(true);
    expect(mac.signals).toEqual([[900, "SIGTERM"]]);
    expect(m.asked).toEqual(["Sky Helper"]);
    lease.release();
    lease = access.acquire();
    expect(await lease.ready).toBe(true);
    expect(m.asked).toEqual(["Sky Helper", undefined]);
    lease.release();
    helpers.close();
  });

  test("without the app beside the engine it says so once and starts nothing", async () => {
    const { helperApp } = screenApp();
    const { mac, lines, helpers } = setup({ records: [sky()], opts: { app: { ...helperApp, path: () => undefined } } });
    expect(await take(helpers, PART)).toBe(false);
    expect(await take(helpers, PART)).toBe(false);
    expect([mac.opens.length, lines.length]).toEqual([0, 1]);
    helpers.close();
  });
});
