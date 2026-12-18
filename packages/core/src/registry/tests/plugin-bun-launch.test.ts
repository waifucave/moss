// A launch's check of the plugin Bun (Windows' rules: the file's SHA-256 at every launch) streams its whole-file reads:
// the same answers and refusals as `checkPluginBun`, the loop turning while it reads, launches that ask together sharing
// one read, and every launch path (the plugin host, a supervised host, a client build) waiting for one.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyFile as copyFileP } from "node:fs/promises";
import { PLUGIN_BUN_IDENTIFIER } from "../../bundled-identities";
import { checkPluginBun, ensurePluginRunFiles, guardedMcpServer, pluginBunForLaunch, setPluginBunOptionsForTests, setWholeFileReader, verifyPluginBun, type PluginBunOptions, type PluginRunFiles } from "../plugin-run";
import { hostProcessLaunch } from "../../plugin-host/launch";
import { PluginSupervisor, type SpawnFn } from "../../plugins/supervisor";
import { childRunner } from "../client-builds";
import { HookRunner } from "../../plugins/hook-runner";

const dirs: string[] = [];
afterEach(() => {
  setWholeFileReader();
  setPluginBunOptionsForTests();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const requirement = `identifier "${PLUGIN_BUN_IDENTIFIER.dist}"`;
const tiny = Bun.which("true") ?? "/usr/bin/true";

/** A packaged layout judged by Windows' rules: the core and its plugin Bun beside it (a trailing byte keeps the two apart). */
function layout(o: { plugin?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-bun-launch-")));
  dirs.push(base);
  const daemon = join(base, "daemon");
  mkdirSync(daemon, { recursive: true });
  const core = join(daemon, "moss-core");
  writeFileSync(core, readFileSync(tiny));
  chmodSync(core, 0o755);
  const home = join(base, "home");
  mkdirSync(join(home, "run"), { recursive: true });
  const plugin = join(daemon, "moss-plugin-bun.exe");
  if (o.plugin !== false) {
    writeFileSync(plugin, Buffer.concat([readFileSync(tiny), Buffer.from([0])]));
    chmodSync(plugin, 0o755);
  }
  const options: PluginBunOptions = { compiled: true, execPath: core, profile: "dist", mossHome: home, requirement, platform: "win32" };
  return { base, daemon, core, home, plugin, options };
}

/** The plugin Bun changed in place, its times put back (as NTFS lets a user do with its ChangeTime). */
function changeInPlace(path: string): void {
  const { atime, mtime } = statSync(path);
  const bytes = readFileSync(path);
  bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
  writeFileSync(path, bytes);
  utimesSync(path, atime, mtime);
}

const syncAnswer = (l: ReturnType<typeof layout>): string => {
  try {
    checkPluginBun({ path: l.plugin, folder: l.daemon, core: l.core, platform: "win32", kind: "shipped", requirement });
    return "accepted";
  } catch (e) {
    return (e as Error).message;
  }
};
const launchAnswer = async (l: ReturnType<typeof layout>): Promise<string> => {
  try {
    await pluginBunForLaunch(l.options);
    return "accepted";
  } catch (e) {
    return (e as Error).message;
  }
};

/** Counts the reads, by path, through the file's own stream. */
function countingReader(): Map<string, number> {
  const reads = new Map<string, number>();
  setWholeFileReader((path) => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return Bun.file(path).stream();
  });
  return reads;
}

describe("a launch's check of the plugin Bun, streamed", () => {
  test("the same answers and refusals as the check before: accepted, changed since first accepted, missing", async () => {
    // Accepted: one layout judged by each.
    const a = layout();
    const b = layout();
    expect(await launchAnswer(a)).toBe("accepted");
    expect(syncAnswer(b)).toBe("accepted");
    // Changed after it was first accepted: the same refusal, word for word but the path.
    changeInPlace(a.plugin);
    changeInPlace(b.plugin);
    const changed = [await launchAnswer(a), syncAnswer(b)];
    expect(changed[0]).toMatch(/changed since this process first accepted it/);
    expect(changed[0]!.replace(a.plugin, "<bun>")).toBe(changed[1]!.replace(b.plugin, "<bun>"));
    // Missing.
    const c = layout({ plugin: false });
    const d = layout({ plugin: false });
    const missing = [await launchAnswer(c), syncAnswer(d)];
    expect(missing[0]).toMatch(/is missing/);
    expect(missing[0]!.replace(c.plugin, "<bun>")).toBe(missing[1]!.replace(d.plugin, "<bun>"));
    // A byte copy of the core: refused the same.
    const e = layout();
    const f = layout();
    writeFileSync(e.plugin, readFileSync(e.core));
    writeFileSync(f.plugin, readFileSync(f.core));
    const copy = [await launchAnswer(e), syncAnswer(f)];
    expect(copy[0]).toMatch(/copy of the core/);
    expect(copy[0]!.replace(e.plugin, "<bun>")).toBe(copy[1]!.replace(f.plugin, "<bun>"));
  });

  test("the loop turns while the file is read", async () => {
    const l = layout();
    const bytes = readFileSync(l.plugin);
    setWholeFileReader(async function* () {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 15));
        yield bytes.subarray(Math.floor((i * bytes.length) / 10), Math.floor(((i + 1) * bytes.length) / 10));
      }
    });
    let turns = 0;
    let on = true;
    const tick = (): void => { turns += 1; if (on) setImmediate(tick); };
    setImmediate(tick);
    const got = await pluginBunForLaunch(l.options);
    on = false;
    expect(got.path).toBe(l.plugin);
    expect(got.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    expect(turns).toBeGreaterThan(10);
  });

  test("launches that ask together share one read; a launch after it ends reads again", async () => {
    const l = layout();
    const reads = countingReader();
    await Promise.all([pluginBunForLaunch(l.options), pluginBunForLaunch(l.options)]);
    expect(reads.get(l.plugin)).toBe(1);
    await pluginBunForLaunch(l.options);
    expect(reads.get(l.plugin)).toBe(2);
  });
});

const eperm = (): never => { throw Object.assign(new Error("not permitted"), { code: "EPERM" }); };

describe("verifyPluginBun on Windows: the plugin Bun and bin\\bun.exe judged for the launch", () => {
  const files = (l: ReturnType<typeof layout>): PluginRunFiles => {
    const bin = join(l.base, "bin");
    mkdirSync(bin, { recursive: true });
    return { bunfig: "", guard: "", hostGuard: "", bin, mossHome: l.home };
  };
  const noLinks = { symlink: eperm as never, link: eperm as never };

  test("with no link possible the copy is made and judged by the one read of the plugin Bun; a changed copy is replaced", async () => {
    const l = layout();
    const f = files(l);
    const reads = countingReader();
    expect(await verifyPluginBun(f, { options: l.options, ops: noLinks })).toBe(l.plugin);
    const copy = join(f.bin, "bun.exe");
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(true);
    // The plugin Bun read once, for the check and the copy both; the copy read once after it was written (at its own
    // name, before it was renamed into place).
    const copyReads = [...reads.entries()].filter(([p]) => p.startsWith(`${copy}.`)).reduce((n, [, c]) => n + c, 0);
    expect([reads.get(l.plugin), copyReads]).toEqual([1, 1]);
    // Changed in place, same size and times: the next launch replaces it.
    changeInPlace(copy);
    await verifyPluginBun(f, { options: l.options, ops: noLinks });
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(true);
  });

  test("while a stale copy is replaced, bin\\bun.exe is the old file whole until the new one, whole, takes its place", async () => {
    const l = layout();
    const f = files(l);
    await verifyPluginBun(f, { options: l.options, ops: noLinks });
    const copy = join(f.bin, "bun.exe");
    changeInPlace(copy);
    const stale = readFileSync(copy);
    const seen: { at: string; same: boolean }[] = [];
    const copying = async (from: string, to: string): Promise<void> => {
      // What a start by the PATH finds while the new copy is written: the old file, whole.
      seen.push({ at: to, same: readFileSync(copy).equals(stale) });
      await copyFileP(from, to);
      seen.push({ at: to, same: readFileSync(copy).equals(stale) });
    };
    await verifyPluginBun(f, { options: l.options, ops: { ...noLinks, copy: copying } });
    expect(seen.map((x) => x.same)).toEqual([true, true]);
    expect(seen.every((x) => x.at !== copy && dirname(x.at) === f.bin)).toBe(true);
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(true);
    expect(readdirSync(f.bin)).toEqual(["bun.exe"]);
  });

  test("a refusal at the launch says what it said before", async () => {
    const l = layout();
    const twin = layout();
    const f = files(l);
    await verifyPluginBun(f, { options: l.options, ops: noLinks });
    syncAnswer(twin);
    changeInPlace(l.plugin);
    changeInPlace(twin.plugin);
    const said = await verifyPluginBun(f, { options: l.options, ops: noLinks }).then(() => "accepted", (e: Error) => e.message);
    expect(said.replace(l.plugin, "<bun>")).toBe(syncAnswer(twin).replace(twin.plugin, "<bun>"));
  });
});

describe("every launch path waits for the check: the plugin Bun changed after the previous launch is refused", () => {
  /** A layout every launch uses, accepted once, then changed in place. */
  const changedAfterALaunch = async () => {
    const l = layout();
    setPluginBunOptionsForTests(l.options);
    expect((await pluginBunForLaunch(l.options)).path).toBe(l.plugin);
    changeInPlace(l.plugin);
    return l;
  };

  test("the plugin host", async () => {
    const l = await changedAfterALaunch();
    const said = await hostProcessLaunch({ runDir: join(l.home, "run"), computer: "test", base: {}, mossHome: l.home, shared: [] }).then(() => "started", (e: Error) => e.message);
    expect(said).toMatch(/changed since this process first accepted it; plugin code can't run/);
  });

  test("a supervised plugin host", async () => {
    const l = await changedAfterALaunch();
    const spawned: string[][] = [];
    const logs: string[] = [];
    const spawn: SpawnFn = (cmd) => {
      spawned.push(cmd);
      return { pid: 1, exited: new Promise<number>(() => {}), kill: () => {} };
    };
    const supervisor = new PluginSupervisor({
      runDir: join(l.home, "run"), socketPath: "/tmp/moss-test.sock", mintToken: () => "tok", spawn, now: () => Date.now(),
      settings: { registrationTimeoutMs: 5000, backoffCapMs: 60_000, circuitFailures: 5, circuitWindowMs: 600_000, invokeTimeoutMs: 5000, killGraceMs: 10 },
      onLog: (m) => logs.push(m), isAlivePid: () => false, signalPid: () => {}, processStartedAt: () => "x",
      pluginRun: { files: ensurePluginRunFiles(join(l.home, "run"), { mossHome: l.home, verifyAtLaunch: true }), fence: false },
    });
    supervisor.startAll([{ id: "demo", dir: l.base, entry: { command: "bun", args: ["index.ts"] } }]);
    for (let i = 0; i < 100 && !logs.some((m) => /spawn failed/.test(m)); i++) await new Promise((r) => setTimeout(r, 10));
    expect(spawned).toEqual([]);
    expect(logs.find((m) => /spawn failed/.test(m))).toMatch(/changed since this process first accepted it; plugin code can't run/);
    supervisor.stopAll();
  });

  test("a client build", async () => {
    const l = await changedAfterALaunch();
    const run = childRunner({ mossHome: l.home, fence: false });
    const said = await run({ root: l.base, outDir: join(l.base, "out") } as never, new AbortController().signal).then((r) => JSON.stringify(r), (e: Error) => e.message);
    expect(said).toMatch(/changed since this process first accepted it; plugin code can't run/);
  });
});

describe("on Windows, what reaches bun from the run folder's PATH is judged before ensurePluginRunFiles returns", () => {
  /** A dev layout judged by Windows' rules: the plugin Bun in the MOSS home's bin, with the digest dev:daemon records. */
  const devLayout = (o: { digest: "right" | "wrong" }) => {
    const l = layout();
    const plugin = join(l.home, "bin", "moss-plugin-bun.exe");
    mkdirSync(join(l.home, "bin"), { recursive: true });
    writeFileSync(plugin, Buffer.concat([readFileSync(tiny), Buffer.from([0, 1])]));
    const right = new Bun.CryptoHasher("sha256").update(readFileSync(plugin)).digest("hex");
    writeFileSync(`${plugin}.digest`, `sha256:${o.digest === "right" ? right : "0".repeat(64)}\n`);
    const options: PluginBunOptions = { compiled: true, execPath: l.core, profile: "dev", mossHome: l.home, requirement, platform: "win32" };
    return { ...l, plugin, options };
  };

  test("a hook whose plugin Bun has the wrong digest is refused before anything is spawned", async () => {
    const l = devLayout({ digest: "wrong" });
    setPluginBunOptionsForTests(l.options);
    const mark = join(l.base, "hook-ran");
    const result = await new HookRunner().run(
      { pluginId: "demo", command: `touch ${JSON.stringify(mark)}`, cwd: l.base } as never,
      { event: "PreToolUse", sessionId: "s" } as never,
    );
    expect(result.status).not.toBe("ok");
    expect(String(result.reason)).toMatch(/digest doesn't match the one recorded/);
    expect(existsSync(mark)).toBe(false);
  });

  test("a stale bin\\bun.exe copy of the same size is replaced before it returns", () => {
    const l = layout();
    setPluginBunOptionsForTests(l.options);
    const run = join(l.home, "run");
    // Made once (a copy: no link can be made), then changed in place, same size and times.
    const files = ensurePluginRunFiles(run, { mossHome: l.home, bunOps: { symlink: eperm as never, link: eperm as never } });
    const copy = join(files.bin, "bun.exe");
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(true);
    changeInPlace(copy);
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(false);
    ensurePluginRunFiles(run, { mossHome: l.home, bunOps: { symlink: eperm as never, link: eperm as never } });
    expect(readFileSync(copy).equals(readFileSync(l.plugin))).toBe(true);
  });

  test("a stdio MCP server whose plugin Bun has the wrong digest is refused when its config is built", () => {
    const l = devLayout({ digest: "right" });
    setPluginBunOptionsForTests(l.options);
    const files = ensurePluginRunFiles(join(l.home, "run"), { mossHome: l.home });
    writeFileSync(`${l.plugin}.digest`, `sha256:${"0".repeat(64)}\n`);
    expect(() => guardedMcpServer({ command: "bun", args: ["server.ts"] }, l.base, { files, fence: false })).toThrow(/digest doesn't match the one recorded/);
  });
});
