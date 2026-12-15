import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { units } from "./shards";
import { FULL_STEPS } from "./steps";
import {
  DAY_BIG_STEP, DAY_SMALL_STEP, DAY_EVENT_STEPS, DAY_FILES_STEP, DAY_MESSAGES_STEP, DAY_PAIR_STEP, DAY_RESTART_BETA_STEP, DAY_STEPS, DAY_STEPS_OF_ROUND, DAY_WAITS_STEP, DayBook,
  bigMiB, checkLedger, dayRounds, eventAfter, heavyRound, judgeDeliveries, markOf, planRound, renderReport, rowsOf, runDay, sha256OfFile, textSince, timesArrived,
  whyLines, writeRandomFile, writeReport, type Called, type DayDeps,
} from "./day-step";

const tmp = (): string => mkdtempSync(join(tmpdir(), "day-step-test-"));

describe("the day unit's rows", () => {
  test("every row starts with 'day: ', none repeats, each is in the table and owned by the day unit", () => {
    expect(new Set(DAY_STEPS).size).toBe(DAY_STEPS.length);
    for (const s of DAY_STEPS) { expect(s).toStartWith("day: "); expect(FULL_STEPS).toContain(s); }
    expect(units().find((u) => u.id === "day")!.rows).toEqual([...DAY_STEPS]);
    expect(DAY_STEPS).toHaveLength(1 + DAY_STEPS_OF_ROUND.length + DAY_EVENT_STEPS.length + 3);
  });

  test("the rounds, the big file, the heavy rounds and the events follow their inputs", () => {
    expect(dayRounds({})).toBe(7);
    expect(dayRounds({ MOSS_DAY_ROUNDS: "3" })).toBe(3);
    expect([dayRounds({ MOSS_DAY_ROUNDS: "0" }), dayRounds({ MOSS_DAY_ROUNDS: "99" }), dayRounds({ MOSS_DAY_ROUNDS: "x" })]).toEqual([7, 7, 7]);
    expect([bigMiB("linux", {}), bigMiB("darwin", {}), bigMiB("win32", {}), bigMiB("linux", { MOSS_DAY_BIG_MIB: "5" })]).toEqual([200, 200, 30, 5]);
    expect([1, 2, 3, 4].map((r) => heavyRound(r, 4, {}))).toEqual([true, false, false, true]);
    expect(heavyRound(2, 4, { MOSS_DAY_HEAVY: "every" })).toBe(true);
    expect([1, 2, 3, 4, 5, 6, 7].map((r) => eventAfter(r))).toEqual([...DAY_EVENT_STEPS, DAY_EVENT_STEPS[0]]);
    const plan = planRound(2, 4, [{ name: "a" }, { name: "b", heavy: true }]);
    expect(plan[0]).toEqual({ name: "a" });
    expect(plan[1]!.notRun).toContain("not run");
    expect(planRound(1, 4, [{ name: "b", heavy: true }])[0]).toEqual({ name: "b" });
  });
});

describe("files lost or changed", () => {
  test("a file written is hashed where it was made, and an unchanged, a changed and a missing one are told apart", () => {
    const dir = tmp();
    try {
      const book = new DayBook();
      const w = (name: string): string => { const p = join(dir, name); book.wrote({ owner: "Beta", path: p, ...writeRandomFile(p, 3000) }); return p; };
      const same = w("same.bin");
      const edited = w("edited.bin");
      const gone = w("gone.bin");
      expect(sha256OfFile(same)).toHaveLength(64);
      writeFileSync(edited, "other bytes of the same size?");
      rmSync(gone);
      const got = checkLedger(book);
      expect(got.checked).toBe(3);
      expect(got.lost).toEqual([`Beta: ${gone}`]);
      expect(got.changed).toEqual([`Beta: ${edited}`]);
      expect(sha256OfFile(join(dir, "none"))).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a move follows the file to its new place, and a file moved and lost is told", () => {
    const dir = tmp();
    try {
      const book = new DayBook();
      const from = join(dir, "a.bin");
      const to = join(dir, "b.bin");
      book.wrote({ owner: "Alpha", path: from, ...writeRandomFile(from, 100) });
      renameSync(from, to);
      book.moved({ owner: "Alpha", path: from }, { owner: "Beta", path: to });
      expect(book.ledger().map((e) => [e.owner, e.path])).toEqual([["Beta", to]]);
      expect(checkLedger(book)).toEqual({ checked: 1, lost: [], changed: [] });
      rmSync(to);
      expect(checkLedger(book).lost).toEqual([`Beta: ${to}`]);
      book.forget("Beta", to);
      expect(checkLedger(book).checked).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("messages", () => {
  test("a message counts once for each turn it started, never for the sender's own directive or a turn's later requests", () => {
    const id = "day-msg-r1-aaa-ab";
    const reqs = [
      { lastUserText: `day a2b r1 ACCEPTANCE-CALL SendMessage {"to":"x","message":"${id}"}` },
      { lastUserText: `message from an agent: ${id}` },
      { lastUserText: `message from an agent: ${id}`, toolResult: { text: "ok" } },
      { lastUserText: "something else" },
    ];
    expect(timesArrived(id, reqs)).toBe(1);
    expect(timesArrived(id, [...reqs, { lastUserText: `again ${id}` }])).toBe(2);
    expect(timesArrived("day-msg-none", reqs)).toBe(0);
  });

  test("a lost message and a duplicated one are listed", () => {
    const book = new DayBook();
    book.expectDelivery({ id: "m1", from: "A", to: "B", got: 1 });
    book.expectDelivery({ id: "m2", from: "A", to: "B", got: 0 });
    book.expectDelivery({ id: "m3", from: "B", to: "A", got: 2 });
    expect(judgeDeliveries(book)).toEqual({ sent: 3, lost: ["m2 (A to B)"], duplicated: ["m3 (B to A) x2"] });
  });
});

describe("waits with and without a line that says why", () => {
  test("the text of an engine log after a mark, from the start of a log that is another file now, and the lines that give a reason", () => {
    const dir = tmp();
    try {
      const log = join(dir, "daemon.log");
      writeFileSync(log, "old line\n");
      const mark = markOf(log);
      writeFileSync(log, "old line\nplain line\n[loop] the event loop was blocked 9.9 s\nlinks: abc heard nothing for 10.9 s\n", { flag: "w" });
      const after = textSince(mark, log);
      expect(after).toContain("plain line");
      expect(after).not.toContain("old line");
      expect(whyLines(after)).toEqual(["[loop] the event loop was blocked 9.9 s", "links: abc heard nothing for 10.9 s"]);
      const other = join(dir, "daemon-2.log");
      writeFileSync(other, "fresh start\n");
      expect(textSince(mark, other)).toBe("fresh start\n");
      expect(textSince(mark, undefined)).toBe("");
      expect(whyLines("nothing to say\nanother")).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("the report", () => {
  const book = (): DayBook => {
    const b = new DayBook();
    b.recordStep({ step: DAY_STEPS_OF_ROUND[0], round: 1, ok: true, ms: 1200, detail: "listed" });
    b.recordStep({ step: DAY_STEPS_OF_ROUND[0], round: 2, ok: false, ms: 9000, detail: "the listing lacks beta.txt" });
    b.recordStep({ step: DAY_BIG_STEP, round: 2, ok: true, ms: 0, detail: "not run: heavy", notRun: "not run: heavy" });
    b.recordEvent({ event: DAY_RESTART_BETA_STEP, round: 1, back: true, backMs: 14_500, detail: "Beta's engine restarted" });
    b.recordEvent({ event: DAY_EVENT_STEPS[2], round: 3, back: false, detail: "off", manual: "not back even after: nothing done" });
    b.recordEvent({ event: DAY_EVENT_STEPS[5], round: 6, notRun: "a small volume is made on Linux only", back: true, detail: "" });
    b.recordWait({ step: DAY_STEPS_OF_ROUND[0], round: 2, what: "list", ms: 9000, why: ["[loop] the event loop was blocked 9.9 s"] });
    b.recordWait({ step: DAY_STEPS_OF_ROUND[1], round: 2, what: "edit", ms: 7000, why: [] });
    b.expectDelivery({ id: "m1", from: "A", to: "B", got: 1 });
    return b;
  };

  test("the table lists each step's ok, failed, not run and longest time; the events say when they came back; the totals say what was lost", () => {
    const lines = renderReport(book(), { os: "linux", rounds: 7, bigMiB: 200, checked: { checked: 10, lost: ["Beta: /x"], changed: [] } });
    expect(lines[0]).toBe("MOSS day measure (linux; 7 round(s); big file 200 MiB)");
    expect(lines).toContain("| browse the other computer's folder: list it and read a file through home/<Other>/… | 1 | 1 | 0 | 9.0 s | 10.2 s |");
    expect(lines.some((l) => l.startsWith("| one big file crosses") && l.includes("| 0 | 0 | 1 | 0.0 s |"))).toBe(true);
    expect(lines.some((l) => l.includes("(1) | yes | 14.5 s |"))).toBe(true);
    expect(lines.some((l) => l.includes("(3) | did not come back | - |"))).toBe(true);
    expect(lines.some((l) => l.includes("(6) | not run | - |"))).toBe(true);
    expect(lines).toContain("files: 10 checked on their owners' disks; lost 1; changed 0");
    expect(lines).toContain("messages: 1 sent; lost 0; duplicated 0");
    expect(lines).toContain("waits over 5 s: 2; with a line saying why 1; without 1");
  });

  test("the unit's rows: a failure is FAIL, a step not run or an event not run is PASS with its reason, and every row of the table but the pair's is there", () => {
    const rows = rowsOf(book(), { checked: { checked: 10, lost: ["Beta: /x"], changed: [] } });
    expect(rows.map((r) => r.name)).toEqual(DAY_STEPS.filter((s) => s !== DAY_PAIR_STEP));
    const by = (n: string) => rows.find((r) => r.name === n)!;
    expect(by(DAY_STEPS_OF_ROUND[0]).status).toBe("FAIL");
    expect(by(DAY_STEPS_OF_ROUND[0]).detail).toContain("1 ok, 1 failed, 0 not run; longest 9.0 s; first failure: the listing lacks beta.txt");
    expect(by(DAY_BIG_STEP)).toEqual({ name: DAY_BIG_STEP, status: "PASS", detail: "not run: heavy" });
    expect(by(DAY_RESTART_BETA_STEP).status).toBe("PASS");
    expect(by(DAY_EVENT_STEPS[2]).status).toBe("FAIL");
    expect(by(DAY_EVENT_STEPS[5])).toEqual({ name: DAY_EVENT_STEPS[5], status: "PASS", detail: "a small volume is made on Linux only" });
    expect(by(DAY_FILES_STEP).status).toBe("FAIL");
    expect(by(DAY_MESSAGES_STEP).status).toBe("PASS");
    expect(by(DAY_WAITS_STEP).detail).toContain("2 wait(s) over 5 s; 1 with a line saying why, 1 without");
  });

  test("the report is written as day-report.txt and day-report.json in the kept-logs folder", () => {
    const dir = tmp();
    try {
      const b = book();
      writeReport(join(dir, "logs"), b, ["a line", "another"], { os: "linux", rounds: 7 });
      expect(readFileSync(join(dir, "logs", "day-report.txt"), "utf8")).toBe("a line\nanother\n");
      const json = JSON.parse(readFileSync(join(dir, "logs", "day-report.json"), "utf8"));
      expect([json.os, json.rounds, json.steps.length, json.events.length, json.waits.length]).toEqual(["linux", 7, 3, 3, 2]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("the driver", () => {
  // The big file is 1 MiB here, not 200.
  beforeAll(() => { process.env.MOSS_DAY_BIG_MIB = "1"; });
  afterAll(() => { delete process.env.MOSS_DAY_BIG_MIB; });
  /** Doors that do nothing a step needs: every step fails on its own check, the probe works, and nothing throws. */
  const deps = (over: Partial<DayDeps> = {}): { deps: DayDeps; said: string[]; events: string[] } => {
    const dir = tmp();
    mkdirSync(join(dir, "alpha"), { recursive: true });
    const said: string[] = [];
    const events: string[] = [];
    const ok = (text: string): Called => ({ ok: true, text, ms: 1 });
    return {
      said, events,
      deps: {
        platform: "linux", rounds: 3, bunPath: "bun", betaProject: join(dir, "beta"), alphaOwn: () => join(dir, "alpha"),
        bash: async (command) => (command.includes("probe") ? ok(/probe (\d+)/.exec(command)?.[0] ?? `probe ${/probe-(\d+)/.exec(command)?.[1]}`) : { ok: false, text: "refused", ms: 1 }),
        tool: async () => ({ ok: false, text: "refused", ms: 1 }),
        toOwn: async () => undefined, startAgent: async () => "session", pump: async () => undefined, requests: () => [],
        logs: () => ({ alpha: undefined, beta: undefined }), sleep: async () => undefined, say: (l) => said.push(l),
        event: async (name) => { events.push(name); return { detail: "done" }; }, rescue: async () => undefined, restore: async () => "both engines restarted", finish: async () => undefined,
        keepLogs: undefined, limits: { probeMs: 50, rescueMs: 50, pollMs: 1, messageMs: 20 },
        ...over,
      },
    };
  };

  test("a round runs every step and records a failed one without stopping; the heavy ones run in the first and last round only; an event follows each round but the last", async () => {
    const { deps: d, events } = deps();
    const book = await runDay(d);
    expect(book.steps).toHaveLength(DAY_STEPS_OF_ROUND.length * 3);
    expect(book.steps.filter((s) => s.step === DAY_BIG_STEP).map((s) => s.notRun !== undefined)).toEqual([false, true, false]);
    expect(book.steps.filter((s) => s.step === DAY_STEPS_OF_ROUND[0]).every((s) => !s.ok)).toBe(true);
    expect(events).toEqual([DAY_EVENT_STEPS[0], DAY_EVENT_STEPS[1]]);
    expect(book.events.map((e) => [e.event, e.round, e.back])).toEqual([[DAY_EVENT_STEPS[0], 1, true], [DAY_EVENT_STEPS[1], 2, true]]);
  });

  test("an event the pair does not come back from is recorded as such, after one try at what a person would do", async () => {
    let rescued = 0;
    const { deps: d } = deps({
      rounds: 2,
      bash: async () => ({ ok: false, text: "computer offline", ms: 1 }),
      rescue: async () => { rescued++; return "Alpha made the main again"; },
    });
    const book = await runDay(d);
    expect(rescued).toBe(1);
    expect(book.events[0]).toMatchObject({ round: 1, back: false });
    expect(book.events[0]!.manual).toContain("not back even after: Alpha made the main again");
    expect(book.events[0]!.restored).toContain("both engines restarted; round 2 began from the restored pair");
    expect(book.restoredRounds).toEqual([2]);
    expect(renderReport(book, { os: "linux", rounds: 2, bigMiB: 1 }).some((l) => l.startsWith("rounds that began from a restored pair") && l.endsWith("2"))).toBe(true);
  });

  test("files a command the Bash tool ended were never written: not copied, never lost; the rate and the count are said", async () => {
    const killed = "[timed out after 600000ms, killed]";
    const { deps: d } = deps({ rounds: 1, bash: async () => ({ ok: false, text: killed, ms: 600_000, killed: true }) });
    const book = await runDay(d);
    const small = book.steps.find((x) => x.step === DAY_SMALL_STEP)!;
    expect(small.ok).toBe(false);
    expect(small.detail).toContain("0 of 2000 files in 600.0 s (0.0 files a second)");
    expect(small.detail).toContain("ended by the Bash tool's time limit (600000 ms)");
    expect(small.detail).toContain("none counted as lost");
    expect(book.landed.lost).toEqual([]);
    expect(book.landed.changed).toEqual([]);
  });

  test("an event that did not run says why and is not counted as a failure, and a step that throws never ends the run", async () => {
    const { deps: d } = deps({ rounds: 2, event: async () => ({ notRun: "not on this OS" }), tool: async () => { throw new Error("the door fell over"); } });
    const book = await runDay(d);
    expect(book.events[0]).toMatchObject({ round: 1, notRun: "not on this OS", back: true });
    expect(book.steps.some((s) => s.detail.includes("the door fell over"))).toBe(true);
  });
});
