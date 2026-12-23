import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpuBusy, processTree, runnerState, settleLoad, stallReportsDone, watchAppStall, watchPingLines } from "./stall-watch";

test("an app whose target list never comes back is reported once, with a report file; one that answers is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stall-watch-"));
  try {
    const said: string[] = [];
    let alive = true;
    let asks = 0;
    // A pid no process has: the sample can't run, which the report must survive.
    const stopStalled = watchAppStall({ name: "stalled", pid: 2 ** 22 + 7, port: 1, logs: dir, say: (l) => said.push(l), alive: () => alive, ask: () => (asks++ === 0 ? Promise.resolve() : new Promise(() => undefined)) });
    const stopFine = watchAppStall({ name: "fine", pid: 2 ** 22 + 8, port: 2, logs: dir, say: (l) => said.push(l), alive: () => alive, ask: async () => undefined });
    await Bun.sleep(6_500);
    alive = false;
    stopStalled();
    stopFine();
    await stallReportsDone();
    expect(said.filter((l) => l.includes("stalled") && l.startsWith("STALL:"))).toHaveLength(1);
    expect(said.some((l) => l.includes("fine"))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith("stall-stalled-") && f.endsWith("-1.txt"))).toHaveLength(1);
    if (process.platform === "linux") {
      const sample = join(dir, `stall-stalled-${2 ** 22 + 7}-1.sample.txt`);
      expect(readFileSync(sample, "utf8")).toContain("gone before its threads could be sampled");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("the machine's state and a process tree read without throwing", () => {
  expect(runnerState()).toContain("loadavg");
  if (process.platform === "linux") expect(runnerState()).toMatch(/memory MemTotal: \d+ kB, MemAvailable: \d+ kB/);
  expect(typeof processTree(process.pid)).toBe("string");
});

test("the daemon's line about an app not answering app.ping looks at each running app, once per line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stall-ping-"));
  try {
    const said: string[] = [];
    writeFileSync(join(dir, "daemon-1.log"), "[moss] app connection 2 counts as user\n");
    const stop = watchPingLines({ logs: dir, say: (l) => said.push(l), apps: () => [{ name: "app", pid: 2 ** 22 + 9, alive: () => true }, { name: "gone-app", pid: 2 ** 22 + 10, alive: () => false }] });
    await Bun.sleep(700);
    expect(said).toEqual([]);
    appendFileSync(join(dir, "daemon-1.log"), "[moss] the app (connection 2) has not answered app.ping for 5003 ms\n");
    await Bun.sleep(1_200);
    stop();
    await stallReportsDone();
    expect(said.filter((l) => l.startsWith("STALL:") && l.includes("5003 ms") && l.includes("app (pid"))).toHaveLength(1);
    expect(readdirSync(dir).filter((f) => f.startsWith("stall-ping-1-app-"))).not.toHaveLength(0);
    expect(readdirSync(dir).some((f) => f.includes("gone-app"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("the settle wait ends when the CPUs are quiet three times running, is bounded, and never fails", async () => {
  const said: string[] = [];
  let t = 0;
  // A quiet machine in these seams: instant CPU low and the one-minute load under two per CPU (2 on the 3 CPUs the seam names).
  const base = { sleep: async (ms: number) => { t += ms; }, now: () => t, load: () => 2, cpus: () => 3 };
  const seq = [0.9, 0.8, 0.2, 0.9, 0.1, 0.2, 0.3];
  const r = await settleLoad((l) => said.push(l), { ...base, busy: async () => seq.shift() ?? 0 });
  expect(r.waitedMs).toBe(12_000); // quiet only counts when it runs three samples without a busy one between
  expect(said.at(-1)).toContain("the rows start after 12 s");
  t = 0;
  const stuck = await settleLoad((l) => said.push(l), { ...base, maxMs: 20_000, busy: async () => 0.95 });
  expect(stuck.waitedMs).toBe(20_000);
  expect(said.at(-1)).toContain("still busy");
  t = 0;
  expect((await settleLoad(() => {}, { ...base, busy: async () => 0.1 })).waitedMs).toBe(4_000);
  expect(await cpuBusy(50)).toBeGreaterThanOrEqual(0);
});

test("the settle wait does not end on a momentarily idle CPU while the load is still high, and its bound is 240 s", async () => {
  const said: string[] = [];
  let t = 0;
  const base = { sleep: async (ms: number) => { t += ms; }, now: () => t, cpus: () => 3 };
  // The CPUs read idle at every sample, but the load (runnable and waiting threads queued) stays at 70: not quiet, so the full bound runs out.
  const loaded = await settleLoad((l) => said.push(l), { ...base, maxMs: 20_000, load: () => 70, busy: async () => 0.1 });
  expect(loaded.waitedMs).toBe(20_000);
  expect(said.at(-1)).toContain("still busy");
  expect(loaded.load).toBe(70);
  t = 0;
  // The load falls under the bound (2 per CPU is 6 here) only at the third sample: quiet runs from there, three samples running.
  const loads = [70, 70, 2, 2, 2];
  const settled = await settleLoad(() => {}, { ...base, load: () => loads.shift() ?? 2, busy: async () => 0.1 });
  expect(settled.waitedMs).toBe(8_000);
  t = 0;
  // No bound asked for: the default wait is 240 s before the rows run on a busy machine anyway.
  const byDefault = await settleLoad(() => {}, { ...base, load: () => 70, busy: async () => 0.95 });
  expect(byDefault.waitedMs).toBe(240_000);
});
