import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { createLoopWatch, loopWatchRunning, observeNamedSteps, startLoopWatch } from "../src/loop-watch";
import { writeJsonFile } from "../src/devices/json-file";
import { syncFile } from "../src/sessions/durable-io";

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
    expect(said[1]).toBe("[loop] the event loop was blocked 6.0 s; this process used 0.5 s of CPU in the time; steps that ran in it: step a 6.0 s");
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
    expect(said[1]).toContain("steps that ran in it: fails 1.5 s");
    expect(said[1]).not.toContain("quick");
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
