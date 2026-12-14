import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { realpathSync, mkdirSync, writeFileSync } from "node:fs";
import { FakeApprovalBroker } from "../src/contracts/fakes/approval-broker";
import { FakeClock } from "../src/contracts/fakes/clock";
import { MemorySecretStore } from "../src/contracts/fakes/secret-store";
import { openPluginRegistry } from "../src/registry/open";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { MossFence } from "../src/fence/fence";
import { botSandboxSettings } from "../src/fence/sandbox-settings";
import { createLoopWatch, loopWatchRunning, observeNamedSteps, startLoopWatch } from "../src/loop-watch";
import { writeJsonFile } from "../src/devices/json-file";
import { syncFile } from "../src/sessions/durable-io";
import { processStartSecondsViaPs } from "../src/auth/credential-migration-lock";

const clock = () => {
  const c = { t: 1_000_000, cpu: 0 };
  return { c, now: () => c.t, cpu: () => c.cpu };
};

describe("loop watch", () => {
  test("a wrapped sync wait is named in the [loop] line", () => {
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    const dir = mkdtempSync(join(tmpdir(), "loop-named-"));
    try {
      writeJsonFile(join(dir, "a.json"), { a: 1 });
      const fd = openSync(join(dir, "b.txt"), "w");
      try { syncFile(fd); } finally { closeSync(fd); }
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
    expect(names).toContain("device file flush");
    expect(names).toContain("file flush to disk");
  });


  test("a process-list child is named in the [loop] line", () => {
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    try { processStartSecondsViaPs(process.pid); } finally { stop(); }
    expect(names).toContain("process start time (child process)");
  });

  test("a gap over a second names the steps that ran in it, with the CPU used", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 250;
    w.tick();
    expect(said).toEqual([]);
    expect(w.blocking("step a", () => { k.c.t += 6_000; k.c.cpu += 500; return 7; })).toBe(7);
    // The step's own line, because it took a second or more.
    expect(said).toEqual(["[loop] step a held this engine's event loop for 6.0 s"]);
    k.c.t += 250;
    w.tick();
    expect(said[1]).toBe("[loop] the event loop was blocked 6.0 s; this process used 0.5 s of CPU in the time; steps that ran in it: step a 6.0 s (0.5 s CPU)");
  });

  test("a gap with no named step says so, and a short gap says nothing", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    k.c.t += 700;
    w.tick();
    expect(said).toEqual([]);
    k.c.t += 3_250;
    w.tick();
    expect(said).toEqual(["[loop] the event loop was blocked 3.0 s; this process used 0.0 s of CPU in the time; no named step ran in it"]);
  });

  test("a step that throws is noted and the error goes on; a quick step is not noted", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    expect(() => w.blocking("fails", () => { k.c.t += 1_500; throw new Error("no"); })).toThrow("no");
    expect(said).toEqual(["[loop] fails held this engine's event loop for 1.5 s"]);
    w.blocking("quick", () => { k.c.t += 50; });
    k.c.t += 2_000;
    w.tick();
    expect(said[1]).toContain("steps that ran in it: fails 1.5 s (0.0 s CPU)");
    expect(said[1]).not.toContain("quick");
  });

  test("an async span of 200 ms or more that overlaps a gap is listed under way, with its CPU; a shorter one is not", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    await w.during("slow read", async () => { await Promise.resolve(); k.c.t += 3_000; k.c.cpu += 1_200; });
    await w.during("quick read", async () => { await Promise.resolve(); k.c.t += 100; k.c.cpu += 90; });
    // A span of a second or more says so itself when it ends.
    expect(said).toEqual(["[loop] slow read was under way 3.0 s (1.2 s of CPU)"]);
    k.c.t += 250;
    w.tick();
    expect(said[1]).toBe("[loop] the event loop was blocked 3.1 s; this process used 1.3 s of CPU in the time; no named step ran in it; under way in it: slow read 3.0 s (1.2 s CPU)");
  });

  test("a span still open when the tick comes is listed with what it has used so far; one outside the gap is not", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    await w.during("before", async () => { k.c.t += 400; });
    w.tick();
    let release: () => void = () => {};
    const open = w.during("long", () => new Promise<void>((r) => { release = r; }));
    k.c.t += 2_000;
    k.c.cpu += 700;
    w.tick();
    expect(said).toEqual(["[loop] the event loop was blocked 1.8 s; this process used 0.7 s of CPU in the time; no named step ran in it; under way in it: long 2.0 s (0.7 s CPU)"]);
    release();
    await open;
  });

  test("a sync step beside an async span: each in its own list", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    await w.during("outer", async () => { w.blocking("inner", () => { k.c.t += 300; k.c.cpu += 250; }); k.c.t += 2_000; });
    k.c.t += 250;
    w.tick();
    expect(said.at(-1)).toContain("steps that ran in it: inner 0.3 s (0.3 s CPU); under way in it: outer 2.3 s (0.3 s CPU)");
  });

  test("the start summary prints once, with the spans of 200 ms or more, or none", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.blocking("quick", () => { k.c.t += 50; });
    w.startSummary();
    w.startSummary();
    expect(said).toEqual(["[loop] the start's named steps of 200 ms or more: none"]);
    const w2 = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w2.blocking("step a", () => { k.c.t += 400; k.c.cpu += 300; });
    await w2.during("read b", async () => { k.c.t += 600; k.c.cpu += 100; });
    w2.startSummary();
    w2.startSummary();
    expect(said.slice(1)).toEqual(["[loop] the start's named steps of 200 ms or more: step a 0.4 s (0.3 s CPU), read b 0.6 s (0.1 s CPU)"]);
  });

  test("every step adds to its name's tally whatever its length, and count adds plain events; one totals line says them at the stop, then the tallies start again", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.blocking("quick", () => { k.c.t += 10; k.c.cpu += 5; });
    w.blocking("quick", () => { k.c.t += 30; k.c.cpu += 20; });
    w.blocking("slow", () => { k.c.t += 400; k.c.cpu += 300; });
    await w.during("waits", async () => { await Promise.resolve(); k.c.t += 600; k.c.cpu += 100; });
    w.count("folders");
    w.count("folders", 4);
    w.count("turns");
    expect(said.filter((l) => l.includes("totals"))).toEqual([]);
    w.stopSummary();
    const totals = said.filter((l) => l.includes("named step totals"));
    expect(totals).toEqual(["[loop] named step totals: waits ×1 (0.60 s, max 0.60 s, 0.10 s CPU), slow ×1 (0.40 s, max 0.40 s, 0.30 s CPU), quick ×2 (0.04 s, max 0.03 s, 0.03 s CPU); counts: folders ×5, turns ×1"]);
    w.stopSummary();
    expect(said.filter((l) => l.includes("named step totals")).length).toBe(1);
  });

  test("the tallies stay bounded: a thousand names keep a few hundred, and the totals line says at most 40", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    for (let i = 0; i < 1_000; i++) { w.blocking(`step ${i}`, () => { k.c.t += 1; }); w.count(`event ${i}`); }
    w.stopSummary();
    const line = said.at(-1)!;
    const [steps, counts] = line.split("; counts: ") as [string, string];
    expect(steps.split(" ×").length - 1).toBe(40);
    expect(counts.split(" ×").length - 1).toBe(40);
  });

  test("the summary comes 60 s after the watch started when nothing asked for it, and only once", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.blocking("step a", () => { k.c.t += 300; });
    for (let i = 0; i < 300; i++) { k.c.t += 250; w.tick(); }
    expect(said).toEqual(["[loop] the start's named steps of 200 ms or more: step a 0.3 s (0.0 s CPU)"]);
  });
});

describe("the start's wiring", () => {
  test.skipIf(process.platform === "win32")("drawing a bot's sandbox over a folder with a repository names the run-later denies and the repository walk", () => {
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-loopdraw-")));
    try {
      const moss = join(home, ".moss");
      const proj = join(home, "proj");
      mkdirSync(moss);
      mkdirSync(join(proj, "r", ".git"), { recursive: true });
      writeFileSync(join(proj, "r", ".git", "config"), "[core]\n\tbare = false\n");
      const fence = new MossFence({ os: "linux", home, mossHome: moss, temp: join(home, "tmp") });
      const policy = fence.forCaller({ kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" } as never).policy();
      botSandboxSettings(policy, { mossHome: moss, userHome: home, os: "linux", level: "automatic", grantedWrite: [proj], ownFolders: [], pathFolders: [] });
    } finally {
      stop();
      rmSync(home, { recursive: true, force: true });
    }
    expect(names).toContain("bot sandbox: MOSS home settings");
    expect(names).toContain("bot sandbox: run-later denies");
    expect(names).toContain("bot sandbox: repository look");
    expect(names).toContain("bot sandbox: repository walk");
    expect(names).toContain("bot sandbox: link chains");
  });
  test("opening a registry names its reads and its put in the engine's watch", async () => {
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-loopnames-")));
    const dir = join(home, "plugins", "luna");
    mkdirSync(join(dir, "host"), { recursive: true });
    writeFileSync(join(dir, "host", "index.js"), "export const watch = async () => undefined;\n");
    writeFileSync(join(dir, "moss.json"), JSON.stringify({ manifest: 1, id: "luna", name: "Luna", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js" } }));
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: new MemorySecretStore(), settleMs: 50, sandboxed: true });
    try {
      expect(names).toContain("registry: read luna");
      expect(names).toContain("registry: hash luna");
      expect(names).toContain("registry: put the plugins");
    } finally {
      opened.close();
      stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// The engine's own watch belongs to whoever started it: a daemon that started it stops it with its own stop, so a test
// process that ran a daemon prints no [loop] line for its own waits afterwards. Each row compares with the state before
// it, as another file of the same test process may run a watch of its own; the daemon's row runs first, while nothing in
// this file has started one.
describe("the engine's own watch", () => {
  let daemon: RunningDaemon | undefined;
  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
  });

  test.skipIf(process.platform === "win32")("runs while a daemon runs and stops with its stop", async () => {
    const before = loopWatchRunning();
    const home = mkdtempSync(join(tmpdir(), "moss-loopwatch-"));
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
      links: { binary: null, handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: { userHome: mkdtempSync(join(tmpdir(), "moss-loopwatch-user-")) },
    });
    expect(loopWatchRunning()).toBe(true);
    const d = daemon;
    daemon = undefined;
    await d.stop();
    expect(loopWatchRunning()).toBe(before);
  }, 60_000);

  test("stops when the call that started it stops it; a second start is not its owner", () => {
    const before = loopWatchRunning();
    const first = startLoopWatch();
    const second = startLoopWatch();
    expect(loopWatchRunning()).toBe(true);
    second();
    expect(loopWatchRunning()).toBe(true);
    first();
    expect(loopWatchRunning()).toBe(before);
    first();
    expect(loopWatchRunning()).toBe(before);
  });
});
