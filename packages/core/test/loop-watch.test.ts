import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { realpathSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { FakeApprovalBroker } from "../src/contracts/fakes/approval-broker";
import { FakeClock } from "../src/contracts/fakes/clock";
import { MemorySecretStore } from "../src/contracts/fakes/secret-store";
import { openPluginRegistry } from "../src/registry/open";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { MossFence } from "../src/fence/fence";
import { botSandboxSettings } from "../src/fence/sandbox-settings";
import { createLoopWatch, loopWatchRunning, observeCounts, observeNamedSteps, startLoopWatch } from "../src/loop-watch";
import { windowsShellTools } from "../src/fence/win-shell-tools";
import { writeJsonFile } from "../src/devices/json-file";
import { syncFile } from "../src/sessions/durable-io";
import { processStartSecondsViaPs } from "../src/auth/credential-migration-lock";

const clock = () => {
  const c = { t: 1_000_000, cpu: 0 };
  return { c, now: () => c.t, cpu: () => c.cpu };
};

describe("loop watch", () => {
  test("a wrapped sync wait is named in the [loop] line", async () => {
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    const dir = mkdtempSync(join(tmpdir(), "loop-named-"));
    try {
      const kept = writeJsonFile(join(dir, "a.json"), { a: 1 });
      const fd = openSync(join(dir, "b.txt"), "w");
      try { syncFile(fd); } finally { closeSync(fd); }
      stop();
      await kept;
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
    // (A device file's write isn't waited for there.)
    expect(names).toEqual(["file flush to disk"]);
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
    expect(said[1]).toBe("[loop] the event loop was blocked 6.0 s from 1970-01-01T00:16:40.500Z; this process used 0.5 s of CPU in the time; steps that ran in it: step a 6.0 s (0.5 s CPU); unnamed in it: 0.0 s");
  });

  test("with the main thread's own readings a block says how long it worked and waited, and a step its own part", () => {
    const k = clock();
    const main = { cpu: 0, diskPages: 10, takenOff: 5 };
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, main: () => main.cpu, waits: () => ({ diskPages: main.diskPages, takenOff: main.takenOff }), say: (l) => said.push(l) });
    w.blocking("step a", () => { k.c.t += 500; k.c.cpu += 900; main.cpu += 400; });
    k.c.t += 5_750; k.c.cpu += 1_000; main.cpu += 600; main.diskPages += 812; main.takenOff += 340;
    w.tick();
    expect(said[0]).toContain("steps that ran in it: step a 0.5 s (0.9 s CPU, the main thread 0.4 s); unnamed in it: 5.5 s");
    expect(said[1]).toBe("[loop] in it the main thread worked 1.0 s and waited 5.3 s; this process read 812 pages from the disk and was taken off a processor 340 times");
    // The records line, which a red run quotes, says it too.
    expect(said.at(-1)).toContain("its longest named step step a 0.5 s, the main thread worked 1.0 s and waited 5.3 s; the most a block had with no named step: 5.5 s");
    // The next block's readings start from there.
    said.length = 0;
    k.c.t += 2_250; main.cpu += 2_200;
    w.tick();
    expect(said).toContain("[loop] in it the main thread worked 2.2 s and waited 0.1 s; this process read 0 pages from the disk and was taken off a processor 0 times");
  });

  test("where the system counts page faults and not the rest (Windows), a block says them and what the process held before and after", () => {
    const k = clock();
    const now = { cpu: 0, faults: 100, memory: 847_000_000 };
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, main: () => now.cpu, waits: () => ({ diskPages: now.faults, takenOff: 0, memory: now.memory }), say: (l) => said.push(l) });
    k.c.t += 7_250; k.c.cpu += 200; now.faults += 21_000; now.memory = 763_000_000;
    w.tick();
    expect(said).toContain("[loop] in it the main thread worked 0.0 s and waited 7.3 s; this process took 21000 page faults and its memory went from 847 to 763 MB");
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
    expect(said).toEqual([
      "[loop] the event loop was blocked 3.0 s from 1970-01-01T00:16:40.950Z; this process used 0.0 s of CPU in the time; no named step ran in it",
      "[loop] the longest block so far: 3.0 s (0.0 s CPU), no named step, no point passed before it; the most a block had with no named step: 3.0 s; the longest named step: none",
    ]);
  });

  test("a gap the named steps don't account for lists the points passed in it and the longest stretch between them", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.point("a before");
    k.c.t += 250;
    w.tick();
    k.c.t += 100;
    w.point("b");
    k.c.t += 40_000;
    w.point("c");
    k.c.t += 400;
    w.tick();
    expect(said).toEqual([
      "[loop] the event loop was blocked 40.3 s from 1970-01-01T00:16:40.500Z; this process used 0.0 s of CPU in the time; no named step ran in it",
      "[loop] points passed in it: b +0.1 s, c +40.1 s; the longest stretch 40.0 s, from b to c; the last point before it: a before (0.3 s before it)",
      "[loop] the longest block so far: 40.3 s (0.0 s CPU), no named step; points passed in it: b, c; the most a block had with no named step: 40.3 s; the longest named step: none",
    ]);
  });

  test("a gap with no point in it names the last point before it; a gap a named step accounts for has no points line", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    w.point("x");
    k.c.t += 3_250;
    w.tick();
    expect(said[1]).toBe("[loop] no point was passed in it; the last point before it: x (0.0 s before it)");
    said.length = 0;
    w.point("y");
    w.blocking("long step", () => { k.c.t += 5_000; });
    k.c.t += 250;
    w.tick();
    expect(said.filter((l) => l.includes("point"))).toEqual([]);
  });

  test("the run's records: the longest block and what held it, the most a block had with no named step, the longest named step", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    // A 6 s block a 5 s named step mostly accounts for: the longest block, 1 s with no named step.
    w.blocking("look", () => { k.c.t += 5_000; k.c.cpu += 4_500; });
    k.c.t += 1_250;
    w.tick();
    // With the CPU the block used (4.5 s of its 6: work in this process, not a wait).
    expect(said.at(-1)).toBe("[loop] the longest block so far: 6.0 s (4.5 s CPU), its longest named step look 5.0 s; the most a block had with no named step: 1.0 s; the longest named step: 5.0 s (look)");
    // A shorter block with no named step at all sets only that record.
    w.point("asked");
    k.c.t += 3_250;
    w.tick();
    expect(said.at(-1)).toBe("[loop] the longest block so far: 6.0 s (4.5 s CPU), its longest named step look 5.0 s; the most a block had with no named step: 3.0 s; the longest named step: 5.0 s (look)");
    // A block under a second sets no record and says no line.
    const before = said.length;
    k.c.t += 700;
    w.tick();
    expect(said.length).toBe(before);
    w.sayRecords();
    expect(said.at(-1)).toStartWith("[loop] the longest block in this run: 6.0 s (4.5 s CPU), ");
    // A new start begins the records again.
    w.reset();
    w.sayRecords();
    expect(said.at(-1)).toBe("[loop] the longest block in this run: none; the most a block had with no named step: 0.0 s; the longest named step: none");
  });

  test("records under a second are said with an interval totals line when they changed, so a run with no long block still names its longest", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    w.count("turn");
    w.blocking("small", () => { k.c.t += 300; });
    k.c.t += 450;
    w.tick();
    expect(said).toEqual([]);
    // On time ticks to the interval line.
    const ticks = (n: number) => { for (let i = 0; i < n; i++) { k.c.t += 250; w.tick(); } };
    ticks(120);
    expect(said.at(-1)).toBe("[loop] the longest block so far: 0.5 s (0.0 s CPU), its longest named step small 0.3 s; the most a block had with no named step: 0.2 s; the longest named step: 0.3 s (small)");
    // Unchanged since: the next interval line comes without it.
    w.count("turn");
    ticks(120);
    expect(said.filter((l) => l.includes("named step totals")).length).toBe(2);
    expect(said.filter((l) => l.includes("the longest block")).length).toBe(1);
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
    expect(said[1]).toBe("[loop] the event loop was blocked 3.1 s from 1970-01-01T00:16:40.250Z; this process used 1.3 s of CPU in the time; no named step ran in it; under way in it: slow read 3.0 s (1.2 s CPU)");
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
    expect(said[0]).toBe("[loop] the event loop was blocked 1.8 s from 1970-01-01T00:16:40.650Z; this process used 0.7 s of CPU in the time; no named step ran in it; under way in it: long 2.0 s (0.7 s CPU)");
    expect(said.slice(1).filter((l) => !l.startsWith("[loop] the longest block so far: "))).toEqual([]);
    release();
    await open;
  });

  test("a span that goes on is said while it does: after 10 s, a minute and ten minutes, and not again", async () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    let release: () => void = () => {};
    const open = w.during("copy the plugins", () => new Promise<void>((r) => { release = r; }));
    for (let at = 0; at < 1_200_000; at += 250) { w.tick(); k.c.t += 250; }
    expect(said.filter((l) => l.includes("still under way"))).toEqual([
      "[loop] copy the plugins is still under way after 10.0 s",
      "[loop] copy the plugins is still under way after 60.0 s",
      "[loop] copy the plugins is still under way after 600.0 s",
    ]);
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
    expect(said.find((l) => l.includes("the event loop was blocked"))).toContain("steps that ran in it: inner 0.3 s (0.3 s CPU); under way in it: outer 2.3 s (0.3 s CPU)");
  });

  test("a step inside another counts once in the block's unnamed figure (merged, never summed)", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 1_100; // unnamed
    w.blocking("outer", () => { k.c.t += 300; w.blocking("inner", () => { k.c.t += 1_000; }); });
    k.c.t += 250;
    w.tick();
    const line = said.find((l) => l.includes("the event loop was blocked"))!;
    expect(line).toContain("steps that ran in it: inner 1.0 s (0.0 s CPU), outer 1.3 s (0.0 s CPU)");
    expect(line).toEndWith("; unnamed in it: 1.1 s"); // summed, the steps would leave 0.1 s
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
    expect(said.filter((l) => l.includes("named steps of 200 ms"))).toEqual(["[loop] the start's named steps of 200 ms or more: step a 0.3 s (0.0 s CPU)"]);
  });

  const ticks = (w: { tick(): void }, k: ReturnType<typeof clock>, seconds: number): void => { for (let i = 0; i < seconds * 4; i++) { k.c.t += 250; w.tick(); } };
  const totalsOf = (said: string[]): string[] => said.filter((l) => l.includes("named step totals"));

  test("the totals line is also said from the tick every 30 s when something was tallied, worded as since the last one", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.blocking("bot sandbox: draw", () => { k.c.t += 40; });
    w.count("bot turn started");
    ticks(w, k, 29);
    expect(totalsOf(said)).toEqual([]);
    ticks(w, k, 2);
    expect(totalsOf(said)).toEqual(["[loop] named step totals since the last totals line (30.0 s): bot sandbox: draw ×1 (0.04 s, max 0.04 s, 0.00 s CPU); counts: bot turn started ×1"]);
  });

  test("nothing is said at the interval when nothing was tallied, and the tallies start again after a line", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    ticks(w, k, 100);
    expect(totalsOf(said)).toEqual([]);
    w.blocking("step a", () => { k.c.t += 5; });
    ticks(w, k, 31);
    expect(totalsOf(said).length).toBe(1);
    ticks(w, k, 100);
    expect(totalsOf(said).length).toBe(1);
    w.blocking("step b", () => { k.c.t += 5; });
    ticks(w, k, 31);
    const lines = totalsOf(said);
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain("step b ×1");
    expect(lines[1]).not.toContain("step a");
  });

  test("the stop still says its line, of what was tallied since the last interval line", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.count("folders", 3);
    ticks(w, k, 31);
    w.count("folders", 2);
    w.stopSummary();
    expect(totalsOf(said)).toEqual([
      "[loop] named step totals since the last totals line (30.0 s): none; counts: folders ×3",
      "[loop] named step totals: none; counts: folders ×2",
    ]);
  });

  test("the interval widens after the first 20 lines to 10 minutes, and nothing tallied in between is lost", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    for (let i = 0; i < 20; i++) { w.count("x"); ticks(w, k, 30); }
    expect(totalsOf(said).length).toBe(20);
    for (let i = 0; i < 9; i++) { w.count("x", 2); ticks(w, k, 60); }
    expect(totalsOf(said).length).toBe(20);
    w.count("x", 2);
    ticks(w, k, 60);
    expect(totalsOf(said).length).toBe(21);
    expect(totalsOf(said)[20]).toBe("[loop] named step totals since the last totals line (600.0 s): none; counts: x ×20");
    w.count("x");
    w.stopSummary();
    expect(totalsOf(said).at(-1)).toBe("[loop] named step totals: none; counts: x ×1");
  });

  test("the draw's names and counts survive the cut to the biggest 40", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    for (let i = 0; i < 100; i++) { w.blocking(`step ${i}`, () => { k.c.t += 1000; }); w.count(`event ${i}`, 1000); }
    w.blocking("bot sandbox: path resolved", () => { k.c.t += 1; });
    w.count("bot turn started");
    w.count("bot command started (Windows)");
    w.count("bot sandbox: folders read");
    w.stopSummary();
    const line = said.at(-1)!;
    expect(line).toContain("bot sandbox: path resolved ×1");
    expect(line).toContain("bot turn started ×1");
    expect(line).toContain("bot command started (Windows) ×1");
    expect(line).toContain("bot sandbox: folders read ×1");
    const [steps, counts] = line.split("; counts: ") as [string, string];
    expect(steps.split(" ×").length - 1).toBe(41);
    expect(counts.split(" ×").length - 1).toBe(43);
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
  test.skipIf(process.platform === "win32")("the rest of a draw is named and counted: secret places, other homes, home entries, hook and pin folders, run-later names, PATH folders, roots against denies; folders listed, entries checked, paths resolved, and what the run-later denies and link chains walk", () => {
    const names: string[] = [];
    const counts: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    const stopCounts = observeCounts((n) => counts.push(n));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-loopdraw2-")));
    try {
      const moss = join(home, ".moss");
      const proj = join(home, "proj");
      mkdirSync(join(moss, "scratch", "b"), { recursive: true });
      mkdirSync(join(proj, "r", "sub"), { recursive: true });
      writeFileSync(join(home, "zshrc-real"), "x");
      symlinkSync(join(home, "zshrc-real"), join(home, ".zshrc"));
      const fence = new MossFence({ os: "linux", home, mossHome: moss, temp: join(home, "tmp") });
      const policy = fence.forCaller({ kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" } as never).policy();
      botSandboxSettings(policy, { mossHome: moss, userHome: home, os: "linux", level: "automatic", grantedWrite: [proj], ownFolders: [], pathFolders: [join(home, "bin")] });
    } finally {
      stop();
      stopCounts();
      rmSync(home, { recursive: true, force: true });
    }
    const want = ["secret places", "other MOSS homes", "home entries drawn", "hook folders", "kept folder pins", "run-later names", "PATH folders against roots", "roots against denies"];
    expect(want.filter((n) => !names.includes(`bot sandbox: ${n}`))).toEqual([]);
    for (const n of ["folders listed", "entries checked plain", "entries checked as file", "paths resolved"]) expect(counts).toContain(`bot sandbox: ${n}`);
    // What the run-later denies and the link chains walk, counted: the roots each is handed, the entries and folders the
    // repository walk looks at, the lookups and the links resolved.
    for (const n of ["link lookups", "links resolved", "run-later roots", "link roots", "walk roots", "walk folders entered", "walk entries looked at"]) expect(counts).toContain(`bot sandbox: ${n}`);
  });
  test("a Windows command's start is counted, before its sandbox is drawn", async () => {
    const seen: string[] = [];
    const stop = observeNamedSteps((n) => seen.push(`step ${n}`));
    const stopCounts = observeCounts((n) => seen.push(`count ${n}`));
    try {
      const tools = windowsShellTools({
        spawner: { run: async () => { throw new Error("not reached"); } } as never, caller: { kind: "session", sessionId: "s", sessionKind: "bot", bot: "b" } as never, kind: "bot",
        cwd: () => "C:\\x", sandbox: () => { throw new Error("stop at the draw"); }, userHome: "C:\\h", temp: "C:\\t", mossHome: "C:\\h\\.moss",
      } as never);
      await tools.find((t) => t.name === "Bash")!.run({ command: "echo hi" }).catch(() => undefined);
    } finally {
      stop();
      stopCounts();
    }
    expect(seen).toEqual(["count bot command started (Windows)", "step bot sandbox: drawn for a Windows command"]);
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
