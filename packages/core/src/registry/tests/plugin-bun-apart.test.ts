// The plugin Bun's check on macOS where a start waits for it: `codesign` runs with the engine's loop turning, the answers and refusals are
// `checkPluginBun`'s, and nothing of the run files is made before it has accepted the file.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_BUN_IDENTIFIER } from "../../bundled-identities";
import { observeNamedSteps } from "../../loop-watch";
import { hostProcessLaunch } from "../../plugin-host/launch";
import { HookRunner } from "../../plugins/hook-runner";
import { PluginSupervisor, type SpawnFn } from "../../plugins/supervisor";
import { screenHelperFor } from "../../screen/binary";
import type { ScreenHelperStart } from "../../screen/helper";
import { HELPER_RUNTIME_MISSING } from "../../screen/permissions";
import { childRunner } from "../client-builds";
import { ensurePluginRunFiles, pluginBunDigest, pluginBunFor, pluginBunForLaunch, pluginRunFilesReady, setCodesignForTests, setPluginBunOptionsForTests, type CodesignAnswer, type PluginBunOptions } from "../plugin-run";
import { darwinTest } from "../../../test/helpers/darwin-only";

const dirs: string[] = [];
const undo: (() => void)[] = [];
afterEach(() => {
  setCodesignForTests();
  setPluginBunOptionsForTests();
  for (const f of undo.splice(0)) f();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const requirement = `identifier "${PLUGIN_BUN_IDENTIFIER.dist}"`;
const tiny = Bun.which("true") ?? "/usr/bin/true";

/** A packaged layout judged by macOS's rules, and a dev one in the same home. */
function layout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-bun-apart-")));
  dirs.push(base);
  const daemon = join(base, "daemon"), home = join(base, "home");
  for (const d of [daemon, join(home, "run"), join(home, "bin")]) mkdirSync(d, { recursive: true });
  const put = (path: string, extra: number[]): string => { writeFileSync(path, Buffer.concat([readFileSync(tiny), Buffer.from(extra)])); chmodSync(path, 0o755); return path; };
  const core = put(join(daemon, "moss-core"), []);
  const plugin = put(join(daemon, "moss-plugin-bun"), [0]);
  const devPlugin = put(join(home, "bin", "moss-plugin-bun"), [0, 1]);
  const shipped: PluginBunOptions = { compiled: true, execPath: core, profile: "dist", mossHome: home, requirement, platform: "darwin" };
  return { base, core, home, run: join(home, "run"), plugin, devPlugin, shipped, dev: { ...shipped, profile: "dev" as const } };
}

/** `codesign`'s stand-in: what it was asked, and its answer (after `ms`). */
function codesign(answer: (args: readonly string[]) => CodesignAnswer, ms = 0): (readonly string[])[] {
  const asked: (readonly string[])[] = [];
  setCodesignForTests(async (args) => {
    asked.push(args);
    if (ms > 0) await Bun.sleep(ms);
    return answer(args);
  });
  return asked;
}
const yes = (): CodesignAnswer => ({ code: 0, said: "" });
const no = (): CodesignAnswer => ({ code: 3, said: "" });
const said = (p: Promise<unknown>): Promise<string> => p.then(() => "accepted", (e: Error) => e.message);
/** The programs the loop was held for since. */
function held(): string[] {
  const names: string[] = [];
  undo.push(observeNamedSteps((name) => { if (name.includes("(child process)")) names.push(name); }));
  return names;
}

describe.skipIf(process.platform === "win32")("the plugin Bun's check on macOS, waited for", () => {
  test("a signed copy is accepted once: the run files are made, and no later start asks codesign again", async () => {
    const l = layout();
    setPluginBunOptionsForTests(l.shipped);
    const asked = codesign(yes), programs = held();
    const files = await pluginRunFilesReady(l.run, { mossHome: l.home });
    expect(asked).toEqual([["--verify", "--strict", `-R=${requirement}`, l.plugin]]);
    expect(readlinkSync(join(files.bin, "bun"))).toBe(l.plugin);
    expect([existsSync(files.guard), existsSync(files.bunfig), existsSync(files.hostGuard)]).toEqual([true, true, true]);
    ensurePluginRunFiles(l.run, { mossHome: l.home });
    expect(pluginBunFor(l.shipped)).toBe(l.plugin);
    await pluginBunForLaunch(l.shipped);
    expect([asked.length, programs]).toEqual([1, []]);
    // The file changed: asked anew.
    utimesSync(l.plugin, new Date(), new Date(Date.now() - 60_000));
    await pluginBunForLaunch(l.shipped);
    expect(asked.length).toBe(2);
  });

  test("the loop turns while codesign runs, nothing of the run files is there before it answers, and starts that ask together share one", async () => {
    const l = layout();
    setPluginBunOptionsForTests(l.shipped);
    const asked = codesign(yes, 60);
    let turns = 0, early = false, on = true;
    const tick = (): void => {
      turns++;
      early ||= ["guard.mjs", "host-guard.mjs", "bunfig.toml", join("bin", "bun")].some((f) => existsSync(join(l.run, "plugin-run", f)));
      if (on) setImmediate(tick);
    };
    setImmediate(tick);
    const both = await Promise.all([pluginBunForLaunch(l.shipped).then(() => { on = false; }), pluginRunFilesReady(l.run, { mossHome: l.home })]);
    expect(both[1].bin).toBe(join(l.run, "plugin-run", "bin"));
    expect([asked.length, early]).toEqual([1, false]);
    expect(turns).toBeGreaterThan(10);
  });

  test("a copy codesign doesn't accept, or a codesign that can't run, is refused with the same words, makes no run file, and is asked again next time", async () => {
    const l = layout();
    setPluginBunOptionsForTests(l.shipped);
    const asked = codesign(no);
    const why = `moss-plugin-bun at ${l.plugin} isn't signed by MOSS's team as the plugin Bun; plugin code can't run`;
    expect(await said(pluginRunFilesReady(l.run, { mossHome: l.home }))).toBe(why);
    expect(["guard.mjs", join("bin", "bun")].map((f) => existsSync(join(l.run, "plugin-run", f)))).toEqual([false, false]);
    expect(await said(pluginBunForLaunch(l.shipped))).toBe(why);
    expect(asked.length).toBe(2);
    codesign(() => ({ code: null, said: "" }));
    expect(await said(pluginBunForLaunch(l.shipped))).toBe(why);
  });

  test("a byte copy of the core is refused before codesign is asked", async () => {
    const l = layout();
    writeFileSync(l.plugin, readFileSync(l.core));
    const asked = codesign(yes);
    expect(await said(pluginBunForLaunch(l.shipped))).toMatch(/is a copy of the core's own binary; plugin code can't run/);
    expect(asked).toEqual([]);
  });

  test("the dev copy: its recorded digest is asked for and compared, and without one codesign isn't asked", async () => {
    const l = layout();
    const hash = "ab".repeat(20);
    let verifies = true;
    const asked = codesign((args) => (args[0] === "--verify" ? { code: verifies ? 0 : 1, said: "" } : { code: 0, said: `Executable=x\nCDHash=${hash}\n` }));
    expect(await said(pluginBunForLaunch(l.dev))).toMatch(/has no digest recorded beside it/);
    expect(asked).toEqual([]);
    writeFileSync(`${l.devPlugin}.digest`, `cdhash:${"cd".repeat(20)}\n`);
    expect(await said(pluginBunForLaunch(l.dev))).toMatch(/its digest doesn't match the one recorded/);
    writeFileSync(`${l.devPlugin}.digest`, `cdhash:${hash}\n`);
    verifies = false;
    expect(await said(pluginBunForLaunch(l.dev))).toMatch(/its digest doesn't match the one recorded/);
    verifies = true;
    expect((await pluginBunForLaunch(l.dev)).path).toBe(l.devPlugin);
    expect(asked.slice(-2)).toEqual([["--verify", "--strict", l.devPlugin], ["-dvvv", l.devPlugin]]);
  });

  darwinTest("with the system's codesign: the same answer as the check before it, for a good copy and for one under another name", async () => {
    const sign = (path: string, id: string): void => { expect(Bun.spawnSync(["/usr/bin/codesign", "--force", "--sign", "-", "--identifier", id, path], { stdout: "ignore", stderr: "ignore" }).exitCode).toBe(0); };
    const answers = async (id: string, dev: boolean): Promise<string[]> => {
      const out: string[] = [];
      for (const waited of [true, false]) {
        const l = layout();
        const path = dev ? l.devPlugin : l.plugin, options = dev ? l.dev : l.shipped;
        writeFileSync(path, readFileSync(tiny));
        sign(path, PLUGIN_BUN_IDENTIFIER.dist);
        if (dev) writeFileSync(`${path}.digest`, `${pluginBunDigest(path, "darwin")}\n`);
        sign(path, id);
        const answer = await said((async () => (waited ? await pluginBunForLaunch(options) : pluginBunFor(options)))());
        out.push(answer.replace(path, "<bun>"));
      }
      return out;
    };
    const wrong = "moss-plugin-bun at <bun> isn't signed by MOSS's team as the plugin Bun; plugin code can't run";
    expect(await answers(PLUGIN_BUN_IDENTIFIER.dist, false)).toEqual(["accepted", "accepted"]);
    expect(await answers("com.example.other", false)).toEqual([wrong, wrong]);
    expect(await answers(PLUGIN_BUN_IDENTIFIER.dist, true)).toEqual(["accepted", "accepted"]);
    const [later, before] = await answers("com.example.other", true);
    expect(later).toMatch(/its digest doesn't match the one recorded/);
    expect(later).toBe(before!);
  }, 30_000);
});

describe.skipIf(process.platform === "win32")("every start waits for it, holds the loop for no program, and starts nothing when it is refused", () => {
  const refused = () => {
    const l = layout();
    setPluginBunOptionsForTests(l.shipped);
    const asked = codesign(no, 5);
    return { l, asked, programs: held() };
  };
  const why = /isn't signed by MOSS's team as the plugin Bun; plugin code can't run/;

  test("the plugin host", async () => {
    const { l, asked, programs } = refused();
    expect(await said(hostProcessLaunch({ runDir: l.run, computer: "test", base: {}, mossHome: l.home, shared: [] }))).toMatch(why);
    expect([asked.length, programs]).toEqual([1, []]);
  });

  test("a supervised plugin host", async () => {
    const { l, asked, programs } = refused();
    const spawned: string[][] = [], logs: string[] = [];
    const spawn: SpawnFn = (cmd) => { spawned.push(cmd); return { pid: 1, exited: new Promise<number>(() => {}), kill: () => {} }; };
    const supervisor = new PluginSupervisor({
      runDir: l.run, socketPath: "/tmp/moss-test.sock", mintToken: () => "tok", spawn, now: () => Date.now(),
      settings: { registrationTimeoutMs: 5000, backoffCapMs: 60_000, circuitFailures: 5, circuitWindowMs: 600_000, invokeTimeoutMs: 5000, killGraceMs: 10 },
      onLog: (m) => logs.push(m), isAlivePid: () => false, signalPid: () => {}, processStartedAt: () => "x",
    });
    supervisor.startAll([{ id: "demo", dir: l.base, entry: { command: "bun", args: ["index.ts"] } }]);
    for (let i = 0; i < 200 && !logs.some((m) => /spawn failed/.test(m)); i++) await Bun.sleep(10);
    expect(logs.find((m) => /spawn failed/.test(m))).toMatch(why);
    expect([spawned, asked.length, programs]).toEqual([[], 1, []]);
    supervisor.stopAll();
  });

  test("a client build", async () => {
    const { l, asked, programs } = refused();
    const run = childRunner({ mossHome: l.home, fence: false });
    expect(await said(run({ root: l.base, outDir: join(l.base, "out") } as never, new AbortController().signal))).toMatch(why);
    expect([asked.length, programs]).toEqual([1, []]);
  });

  test("a hook with no run files given to it", async () => {
    const { l, asked, programs } = refused();
    const mark = join(l.base, "hook-ran");
    const result = await new HookRunner().run({ pluginId: "demo", command: `touch ${JSON.stringify(mark)}`, cwd: l.base } as never, { event: "PreToolUse", sessionId: "s" } as never);
    expect(String(result.reason)).toMatch(why);
    expect([existsSync(mark), asked.length, programs]).toEqual([false, 1, []]);
  });

  test("the screen helper, whose start and question about permissions each say it in their own words", async () => {
    const { l, asked, programs } = refused();
    const helper = screenHelperFor({ platform: "darwin", execPath: l.core, realpath: (p) => p, exists: () => true, mossHome: l.home }) as ScreenHelperStart;
    expect(await said(helper.ready!())).toBe(HELPER_RUNTIME_MISSING);
    expect(await said(helper.grants!())).toBe("the screen helper didn't say what is allowed");
    expect([asked.length, programs]).toEqual([2, []]);
  });
});
