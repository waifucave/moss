import { describe, expect, test } from "bun:test";
import { units } from "../acceptance/shards";
import { MEASURED_ON_MAC_ONLY } from "../acceptance/measured";
import { NOT_ON_MAC, NOT_ON_MAC_ROWS } from "../acceptance/not-on-linux";
import { ENDED_BY_RELAY, ENDED_FROM_OUTSIDE, NAMED_BLOCK_CEILING_S, UNDER_WAY_AT_END, endedInStep, engineBlocks, journalTable, judge, lateSyncClocks, parseHarnessLate, SYNC_CLOCK_LATE, parseRows, pressTimings, renderHarnessLate, runnerStalls, stallReports, startHarnessTicker } from "./acceptance-unit";
import { ON_GITHUB } from "./acceptance-units";
import { mkdtempSync as stallDir, writeFileSync as writeStall } from "node:fs";
import { tmpdir as stallTmp } from "node:os";
import { join as stallJoin } from "node:path";

const TABLE = `
MOSS acceptance (source)

| # | step                  | result  |        s | shard  | first failing call / detail
|---|-----------------------|---------|----------|--------|----------------------------
| 1 | first start           | PASS    |     12.3 s | -      | the app paired | and set up
| 2 | a model key           | PASS    |      1.0 s | -      | added

2/2 passed
slowest: 1 (12 s) first start
`;
const OK_PROGRESS = "acceptance: step 1: PASS\nacceptance: sealed presses refused as covered or unchecked: 0\nacceptance: audio: 1 app start(s) muted, none played unmuted\n";

describe("the acceptance unit's verdict", () => {
  test("reads the rows of run.ts's table, a detail with a pipe in it included", () => {
    expect(parseRows(TABLE)).toEqual([
      { n: 1, name: "first start", status: "PASS", detail: "the app paired | and set up" },
      { n: 2, name: "a model key", status: "PASS", detail: "added" },
    ]);
  });

  test("a clean run passes", () => {
    expect(judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: [] })).toEqual({ ok: true, problems: [], rows: 2, passed: 2, macOnly: [], failed: [] });
  });

  test("a row that is not PASS fails it, whatever the exit code says", () => {
    const v = judge({ exit: 0, table: TABLE.replace("| 2 | a model key           | PASS   ", "| 2 | a model key           | BLOCKED"), progress: OK_PROGRESS, logs: [] });
    expect(v.ok).toBe(false);
    expect(v.problems[0]).toContain('row 2 "a model key" is BLOCKED');
  });

  test("a nonzero exit, an empty table, or no sealed-presses line fails it", () => {
    expect(judge({ exit: 1, table: TABLE, progress: OK_PROGRESS, logs: [] }).problems).toEqual(["run.ts exited 1"]);
    expect(judge({ exit: 2, table: "", progress: OK_PROGRESS, logs: [] }).problems).toEqual(["run.ts exited 2", "the run printed no table rows"]);
    expect(judge({ exit: 0, table: TABLE, progress: "acceptance: step 1: PASS\n", logs: [] }).problems).toEqual(['the run never said "sealed presses refused as covered or unchecked: 0"']);
  });

  test("a run that ended without a table says its code or signal and its last lines", () => {
    const end = { code: 1, signal: null, last: ["acceptance: step 174: PASS: x", "fixture: last"] };
    const v = judge({ exit: 1, table: "", progress: OK_PROGRESS, logs: [], end });
    expect(v.ending).toEqual(["the unit's own run exited with code 1 with no rows table; its last 2 line(s):", "  acceptance: step 174: PASS: x", "  fixture: last"]);
    expect(judge({ exit: 1, table: "", progress: OK_PROGRESS, logs: [], end: { ...end, code: null, signal: "SIGTERM" } }).ending![0]).toContain("ended by signal SIGTERM");
    // With rows in the table, or a clean end, nothing is added.
    expect(judge({ exit: 1, table: TABLE, progress: OK_PROGRESS, logs: [], end }).ending).toBeUndefined();
    expect(judge({ exit: 0, table: "", progress: OK_PROGRESS, logs: [], end: { ...end, code: 0 } }).ending).toBeUndefined();
  });

  test("a run that ended with no table prints the table from its rows journal: the rows it recorded, the rest 'not run', and the step it ended in", () => {
    const journal = `${JSON.stringify({ n: 1, name: "first start", status: "PASS", detail: "the app paired", seconds: 12.3 })}\n${JSON.stringify({ n: 2, name: "a model key", status: "FAIL", detail: "no key", seconds: 1 })}\n{"n":3,"na`;
    const progress = "acceptance: step 1 starts: first start\nacceptance: step 1: PASS: x\nacceptance: step 2 starts: a model key\nacceptance: step 2: FAIL: no key\nacceptance: step 3 starts: a third row\n";
    const expected = ["first start", "a model key", "a third row", "a fourth row"];
    const end = { code: 1, signal: null, last: ["acceptance: step 3 starts: a third row"] };
    const v = judge({ exit: 1, table: "", progress, logs: [], expected, end, journal });
    expect(v.ok).toBe(false);
    expect(v.rows).toBe(0);
    expect(v.details![0]).toBe(ENDED_FROM_OUTSIDE);
    expect(v.details![1]).toBe('the table from the run\'s rows journal: 2 row(s) recorded, 2 not run; the run ended in step 3 "a third row"');
    expect(v.details![2]).toMatch(/^\| 1 \| first start \| PASS    \| +12\.3 s \| - \| the app paired$/);
    expect(v.details![3]).toMatch(/^\| 2 \| a model key \| FAIL    \| +1\.0 s \| - \| no key$/);
    expect(v.details!.slice(4)).toEqual(["| - | a third row | not run |        - | - | the run ended before this row", "| - | a fourth row | not run |        - | - | the run ended before this row"]);
    // A journal with no row (the run ended before its first) still lists every row of the unit as not run.
    expect(journalTable("", ["a", "b"], "").slice(1)).toEqual(["| - | a | not run |        - | - | the run ended before this row", "| - | b | not run |        - | - | the run ended before this row"]);
    expect(endedInStep(`${progress}acceptance: step 3: PASS: y\n`)).toBe('between steps (after step 3 "a third row")');
    // A run with rows in its table, or one that ended clean, adds none of this.
    expect(judge({ exit: 1, table: TABLE, progress, logs: [], end, journal }).details).toBeUndefined();
  });

  test("an engine log holding \"didn't answer app.ping\" gets that line printed, and a run that wrote its own end line is not called ended from outside", () => {
    const line = "2026-12-14T10:00:00.000Z [moss] app connection 3 didn't answer app.ping for 15001 ms; ending it";
    const logs = [{ file: "daemon-beta.log", text: `a\n${line}\nb` }, { file: "daemon-alpha.log", text: "quiet" }, { file: "app.log", text: "quiet" }];
    const end = { code: 1, signal: null, last: [] };
    const v = judge({ exit: 1, table: "", progress: "acceptance: step 1 starts: x\n", logs, end, journal: "" });
    const said = v.details!.join("\n");
    expect(said).toContain("daemon-beta.log app.ping silences over half the limit: 0; apps ended for it: 1");
    expect(said).toContain(`  ${line}`);
    expect(said).toContain("daemon-alpha.log app.ping silences over half the limit: 0; apps ended for it: 0");
    expect(said).not.toContain("app.log app.ping");
    expect(v.details).toContain(ENDED_FROM_OUTSIDE);
    const own = judge({ exit: 1, table: "", progress: 'acceptance: step 1 starts: x\nacceptance: ended with code 1 in step 1 "x" with no failure recorded\n', logs, end, journal: "" });
    expect(own.details).not.toContain(ENDED_FROM_OUTSIDE);
  });

  test("run.ts's own early exit (code 2) and a signal this job relayed are not called ended from outside", () => {
    const progress = "acceptance: step 1 starts: x\n";
    const early = judge({ exit: 2, table: "", progress, logs: [], end: { code: 2, signal: null, last: [] }, journal: "" });
    expect(early.details).not.toContain(ENDED_FROM_OUTSIDE);
    const relayed = judge({ exit: 128, table: "", progress, logs: [], end: { code: null, signal: "SIGTERM", last: [] }, journal: "", relayed: "SIGTERM" });
    expect(relayed.details).toContain(ENDED_BY_RELAY("SIGTERM"));
    expect(relayed.details).not.toContain(ENDED_FROM_OUTSIDE);
  });

  test("presses refused as covered or unchecked fail it, with the run's own count", () => {
    const progress = "acceptance: FAIL: 3 of the run's own presses on a sealed button were refused as covered or unchecked, e.g. x\n";
    const v = judge({ exit: 1, table: TABLE, progress, logs: [] });
    expect(v.problems.some((p) => p.startsWith("sealed presses were refused as covered or unchecked: 3 of the run's own presses"))).toBe(true);
  });

  test("a row the unit owns that the table lacks fails it", () => {
    const v = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: [], expected: ["first start", "a model key", "a row that was dropped"] });
    expect(v.problems).toEqual(['the unit\'s row "a row that was dropped" is not in the table']);
    expect(judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: [], expected: ["first start", "a model key"] }).ok).toBe(true);
  });

  test('a "shown while headless" line in the progress or in any kept log fails it', () => {
    const line = "2026-11-16T10:00:00.000Z [moss-app] window: shown while headless (main)";
    expect(judge({ exit: 0, table: TABLE, progress: `${OK_PROGRESS}${line}\n`, logs: [] }).ok).toBe(false);
    const v = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: [{ file: "app.log", text: `a\n${line}\nb` }, { file: "daemon-1.log", text: "fine" }] });
    expect(v.problems).toEqual([`a window was shown while headless (app.log): ${line}`]);
  });

  test("a Linux-only row on a Mac is listed as not on macOS, not counted as a pass, and only the rows not-on-linux.ts names may say so", () => {
    const name = `${NOT_ON_MAC_ROWS[0]!.prefix}, a server`;
    const table = `| # | step | result | s | shard | detail\n|---|---|---|---|---|---\n| 1 | ${name} | PASS | 1.0 s | - | ${NOT_ON_MAC}: why; checked here: a read\n| 2 | a model key | PASS | 1.0 s | - | ${NOT_ON_MAC}: why\n`;
    const v = judge({ exit: 0, table, progress: OK_PROGRESS, logs: [] });
    expect(v.notOnMac).toEqual([{ n: 1, name, reason: "why; checked here: a read" }]);
    expect(v.passed).toBe(1);
    expect(v.problems).toEqual(['row 2 "a model key" says it is not run on macOS, and is not one of the rows allowed to (scripts/acceptance/not-on-linux.ts)']);
  });

  test("a row left to the Mac is listed, not counted as a pass, and only the rows measured.ts names may be", () => {
    const idle = TABLE.replace("| 2 | a model key           | PASS    |      1.0 s | -      | added", `| 2 | window: an idle app with MOSS's tab open stays cheap | PASS | 1.0 s | - | ${MEASURED_ON_MAC_ONLY}: a runner's load moves it`);
    const v = judge({ exit: 0, table: idle, progress: OK_PROGRESS, logs: [] });
    expect(v.ok).toBe(true);
    expect({ rows: v.rows, passed: v.passed, macOnly: v.macOnly.map((m) => m.n) }).toEqual({ rows: 2, passed: 1, macOnly: [2] });
    const other = TABLE.replace("| added", `| ${MEASURED_ON_MAC_ONLY}: no reason`);
    expect(judge({ exit: 0, table: other, progress: OK_PROGRESS, logs: [] }).problems[0]).toContain("is not one of the rows allowed to");
  });

  test("the units a lane's check runs (ci.yml's matrix) own their rows between them, once each; `main` is the chain and the window's three", () => {
    // The matrix is the changes job's list (ci.yml), of ON_GITHUB (acceptance-units.ts): scripts/ci-changes.test.ts holds ci.yml to that.
    const matrix = [...ON_GITHUB];
    const mine = units().filter((u) => matrix.includes(u.id));
    expect(mine.map((u) => u.id as string).sort()).toEqual([...matrix].sort());
    const names = mine.flatMap((u) => u.rows);
    expect(new Set(names).size).toBe(names.length);
    // 57 since lane MC: the rows that need a bot's tab run elsewhere (scripts/acceptance/elsewhere.ts); the cards row is back,
    // on a code session (a plugin's own cards are its own tools' cards).
    expect(names.length).toBeGreaterThan(56);
  });

  test("the moss unit (MOSS, the bots app) owns its 23 rows", () => {
    const moss = units().find((u) => u.id === "moss")!;
    expect(moss.rows.length).toBe(23);
    expect(new Set(moss.rows).size).toBe(23);
  });

  test("the sealed presses' timings: the distribution of the fresh reports that came, the late and covered ones, the presses made again", () => {
    const line = (kind: string, ms: number) => `[moss-app] sealed: press on card_x allow_once in island: fresh report ${kind} after ${ms} ms`;
    const logs = [
      { file: "app.log", text: [line("uncovered", 120), line("uncovered", 130), line("uncovered", 150), line("uncovered", 300), line("none in time", 402), "sealed: press on card_x allow_once in island: late"].join("\n") },
      { file: "moss-app.log", text: [line("covered", 90), "moss: sealed: a press over card_y button:allow_once reached no sealed page; it says press again"].join("\n") },
    ];
    const progress = ["acceptance: sealed press (MOSS): landed first try", "acceptance: sealed press (MOSS): landed first try", "acceptance: sealed press (MOSS): landed on retry (the first press said late)", "acceptance: sealed presses with no fresh report in time, landed on the next press: 2"].join("\n");
    const said = pressTimings(logs, progress);
    expect(said).toContain("n=4 min=120 median=150 p95=300 max=300");
    expect(said).toContain("none in time 1; covered 1;");
    expect(said).toContain('"press again" words 2;');
    expect(said).toContain("landed first try 2; presses landed on a retry 3");
    expect(pressTimings([], "")).toContain("no fresh report logged");
  });

  test("each engine's longest main-thread block is said from its last records line; a block with over 5 s no named step fails", () => {
    const rec = (when: string, longest: string, unnamed: number, step: string) => `2026-12-15T12:00:00Z [loop] the longest block ${when}: ${longest}; the most a block had with no named step: ${unnamed.toFixed(1)} s; the longest named step: ${step}`;
    const logs = [
      { file: "daemon-1.log", text: [rec("so far", "1.2 s, its longest named step look 1.0 s", 0.2, "1.0 s (look)"), rec("in this run", "2.0 s, its longest named step look 1.8 s", 0.2, "1.8 s (look)")].join("\n") },
      { file: "own/daemon-beta.log", text: rec("so far", "40.3 s, no named step; the last point before it: live folders: end asked (0.2 s before it)", 40.3, "none") },
      { file: "daemon-old.log", text: "an older engine's log" },
      { file: "app.log", text: rec("so far", "99.0 s, no named step", 99, "none") },
    ];
    const b = engineBlocks(logs);
    expect(b.lines).toEqual([
      "the longest main-thread block of the run's engines: 40.3 s, no named step; the last point before it: live folders: end asked (0.2 s before it) (own/daemon-beta.log); the goal is 1 s",
      "daemon-1.log: the longest block 2.0 s, its longest named step look 1.8 s; the most a block had with no named step 0.2 s; the longest named step 1.8 s (look)",
      "own/daemon-beta.log: the longest block 40.3 s, no named step; the last point before it: live folders: end asked (0.2 s before it); the most a block had with no named step 40.3 s; the longest named step none",
      "daemon-old.log: no records line (an engine that predates it, or one ended before it said one)",
    ]);
    expect(b.problems).toHaveLength(1);
    expect(b.problems[0]).toStartWith("own/daemon-beta.log: the engine's main thread was held 40.3 s with no named step");
    const v = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs });
    expect(v.ok).toBe(false);
    expect(v.blocks).toEqual(b.lines);
  });

  test("a records line with the block's CPU (loop-watch.ts since the clock covers the whole class) is read the same way", () => {
    const line = "[loop] the longest block in this run: 8.3 s (0.4 s CPU), no named step; a sync call was under way in it: sqlite sessions Statement.get 8.1 s at packages/core/src/sessions/store.ts:300; the most a block had with no named step: 8.3 s; the longest named step: none";
    const b = engineBlocks([{ file: "daemon-1.log", text: line }]);
    expect(b.lines[0]).toBe("the longest main-thread block of the run's engines: 8.3 s (0.4 s CPU), no named step; a sync call was under way in it: sqlite sessions Statement.get 8.1 s at packages/core/src/sessions/store.ts:300 (daemon-1.log); the goal is 1 s");
    expect(b.problems).toHaveLength(1);
    expect(b.problems[0]).toStartWith("daemon-1.log: the engine's main thread was held 8.3 s with no named step");
  });

  test("a main thread held over 5 s fails whatever the witness saw; the verdict says beside it where to look", () => {
    const log = (lost: number) => [
      "[loop] the witness of a block of 1.4 s with 1.4 s unnamed: it lost 0.0 s",
      `[loop] the witness of a block of 5.6 s with 5.6 s unnamed: it lost ${lost.toFixed(1)} s`,
      "[loop] the longest block in this run: 5.6 s (0.6 s CPU), no named step; the most a block had with no named step: 5.6 s; the longest named step: none",
    ].join("\n");
    for (const [lost, words] of [[5.1, "the machine gave nobody a turn: the witness lost 5.1 s of 5.6 s"], [0.1, "the engine was blocked: the witness was on time (it lost 0.1 s of 5.6 s)"], [2.5, "the machine was full for a part of it: the witness lost 2.5 s of 5.6 s"]] as const) {
      const logs = [{ file: "daemon-1.log", text: log(lost) }];
      const { problems } = engineBlocks(logs);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toStartWith("daemon-1.log: the engine's main thread was held 5.6 s with no named step (more than 5 s)");
      expect(problems[0]).toEndWith(words);
      expect(judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs }).ok).toBe(false);
    }
  });

  test("a block of over 5 s is the machine's only where the record shows it: ready to run, no processor, and others had filled them all", () => {
    const log = (unnamed: number, more: string, also = "") => [
      `[loop] the witness of a block of ${unnamed.toFixed(1)} s with ${unnamed.toFixed(1)} s unnamed: it lost 3.4 s${more}`, ...(also === "" ? [] : [also]),
      `[loop] the longest block in this run: ${unnamed.toFixed(1)} s (0.7 s CPU), no named step; the most a block had with no named step: ${unnamed.toFixed(1)} s; the longest named step: none`,
    ].join("\n");
    const saw = (ready: number, had: number, busy: number, own: number) => `; the main thread was ready to run for ${ready.toFixed(1)} s of it and had a processor for ${had.toFixed(1)} s; the processors were ${busy}% busy, ${own}% of that this process`;
    const blocks = (text: string) => engineBlocks([{ file: "daemon-1.log", text }]);
    const full = blocks(log(5.9, saw(5.8, 0.5, 99, 4)));
    expect(full.problems).toEqual([]);
    expect(full.lines.some((l) => l.includes("a block of 5.9 s with 5.9 s unnamed was the machine's, not the engine's") && l.includes("was ready without a processor 5.3 s"))).toBe(true);
    expect(judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: [{ file: "daemon-1.log", text: log(5.9, saw(5.8, 0.5, 99, 4)) }] }).ok).toBe(true);
    // It waited for something, it worked, a processor was free, the engine filled the machine itself, more than 5 s are still its own, or nothing is known.
    for (const more of [saw(0.9, 0.5, 99, 4), saw(5.9, 5.8, 99, 4), saw(5.8, 0.5, 60, 4), saw(5.8, 0.5, 99, 80), ""]) expect([more, blocks(log(5.9, more)).problems.length]).toEqual([more, 1]);
    expect(blocks(log(14, saw(8, 0.5, 99, 4))).problems).toHaveLength(1);
    expect(blocks(log(5.9, saw(0.9, 0.5, 99, 4))).problems[0]).toContain("waited for something in the engine 5.0 s");
    // Another long block beside it is judged by its own record, and one with no record counts whole.
    expect(blocks(log(7, saw(6.9, 0.2, 99, 4), "[loop] the witness of a block of 5.4 s with 5.4 s unnamed: it lost 0.0 s")).problems[0]).toContain("held 5.4 s with no named step");
    expect(blocks(log(7, saw(6.9, 0.2, 99, 4)).replace("no named step: 7.0 s", "no named step: 9.0 s")).problems[0]).toContain("held 9.0 s with no named step");
  });

  test("a named step over the ceiling fails; one under it and an unnamed 5 s pass", () => {
    const line = (step: number, unnamed: number) => `[loop] the longest block in this run: ${step.toFixed(1)} s, its longest named step walk ${step.toFixed(1)} s; the most a block had with no named step: ${unnamed.toFixed(1)} s; the longest named step: ${step.toFixed(1)} s (walk)`;
    expect(engineBlocks([{ file: "daemon-1.log", text: line(NAMED_BLOCK_CEILING_S, 5) }]).problems).toEqual([]);
    const over = engineBlocks([{ file: "daemon-1.log", text: line(NAMED_BLOCK_CEILING_S + 0.5, 0) }]).problems;
    expect(over).toHaveLength(1);
    expect(over[0]).toContain(`the named step "walk" held the engine's main thread ${(NAMED_BLOCK_CEILING_S + 0.5).toFixed(1)} s, over the ceiling`);
  });

  test("a run that missed an answer says which engines ended with no records line: a block under way at the end, a print and no gate", () => {
    const stopped = "[loop] the longest block in this run: 0.4 s, no named step, no point passed before it; the most a block had with no named step: 0.4 s; the longest named step: none";
    const cut = "[loop] the longest block so far: 1.2 s, no named step; the last point before it: x (0.1 s before it); the most a block had with no named step: 1.2 s; the longest named step: none";
    const logs = [{ file: "daemon-1.log", text: stopped }, { file: "daemon-beta.log", text: cut }];
    const missed = engineBlocks(logs, true).lines;
    expect(missed.find((l) => l.startsWith("daemon-1.log"))).not.toContain(UNDER_WAY_AT_END);
    expect(missed.find((l) => l.startsWith("daemon-beta.log"))).toContain(UNDER_WAY_AT_END);
    expect(engineBlocks(logs, false).lines.some((l) => l.includes(UNDER_WAY_AT_END))).toBe(false);
    const v = judge({ exit: 1, table: TABLE, progress: `${OK_PROGRESS}acceptance: step 3: FAIL: session.send (no answer within 15000 ms)\n`, logs });
    expect(v.blocks?.some((l) => l.startsWith("daemon-beta.log") && l.includes(UNDER_WAY_AT_END))).toBe(true);
    expect(v.problems.some((p) => p.includes(UNDER_WAY_AT_END))).toBe(false);
  });

  test("a block the harness was also late in says the runner stalled too, beside it; a print only, never a pass", () => {
    const at = Date.parse("2026-12-15T12:00:10.000Z");
    const block = (s: number, from: string) => `[loop] the event loop was blocked ${s.toFixed(1)} s from ${from}; this process used 0.0 s of CPU in the time; no named step ran in it; no sync call`;
    const rec = "[loop] the longest block in this run: 8.3 s, no named step, no point passed before it; the most a block had with no named step: 8.3 s; the longest named step: none";
    const logs = [
      { file: "daemon-alpha.log", text: [block(8.3, "2026-12-15T12:00:08.000Z"), block(1.6, "2026-12-15T12:01:00.000Z"), rec].join("\n") },
      { file: "app.log", text: block(9, "2026-12-15T12:00:08.000Z") },
    ];
    // The harness was 2.5 s late from 12:00:10, inside the first block's window; a 0.9 s late tick is not counted.
    const lates = parseHarnessLate(renderHarnessLate([{ at, ms: 2_500 }, { at: Date.parse("2026-12-15T12:01:00.500Z"), ms: 900 }]));
    expect(lates).toEqual([{ at, ms: 2_500 }, { at: Date.parse("2026-12-15T12:01:00.500Z"), ms: 900 }]);
    expect(runnerStalls(logs, lates)).toEqual(["daemon-alpha.log: a block of 8.3 s from 2026-12-15T12:00:08.000Z: the runner stalled too (the harness was late 2.5 s)"]);
    expect(runnerStalls(logs, [{ at: Date.parse("2026-12-15T12:00:30.000Z"), ms: 5_000 }])).toEqual([]);
    const v = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs, harnessLate: lates });
    expect(v.blocks).toContain("daemon-alpha.log: a block of 8.3 s from 2026-12-15T12:00:08.000Z: the runner stalled too (the harness was late 2.5 s)");
    // The 8.3 s unnamed block still fails the unit: a runner stall explains a red, it never turns one green.
    expect(v.ok).toBe(false);
    expect(v.problems.some((p) => p.includes("8.3 s with no named step"))).toBe(true);
  });

  test("run.ts's own loop-held and stall-watch lines are merged into the runner-stall print, and the unit still fails over 5 s", () => {
    const block = (s: number, from: string) => `[loop] the event loop was blocked ${s.toFixed(1)} s from ${from}; this process used 2.9 s of CPU in the time; no named step ran in it; no sync call`;
    const rec = (s: number) => `[loop] the longest block in this run: ${s.toFixed(1)} s (2.9 s CPU), no named step; the last point before it: plugin MCP: a server answered its listing (2.3 s before it); the most a block had with no named step: ${s.toFixed(1)} s; the longest named step: 2.0 s (plugin MCP: refresh)`;

    // 11.6 s engine block with harness held 20.7 s in the same window -> runner stall is printed and the unit still fails.
    const starvedLogs = [{ file: "daemon-1.log", text: [block(11.6, "2026-12-18T18:54:50.000Z"), rec(11.6)].join("\n") }];
    const starvedProgress = `acceptance: this process's own loop was held 20.7 s from 2026-12-18T18:54:45.200Z, in no step (before the first one)\n${OK_PROGRESS}`;
    const starved = judge({ exit: 0, table: TABLE, progress: starvedProgress, logs: starvedLogs });
    expect(starved.ok).toBe(false);
    expect(starved.problems.some((p) => p.includes("11.6 s with no named step"))).toBe(true);
    expect(starved.blocks).toContain("daemon-1.log: a block of 11.6 s from 2026-12-18T18:54:50.000Z: the runner stalled too (the harness was late 20.7 s)");

    // 6.0 s engine block with harness loop fine -> fails with no runner-stall line.
    const slowLogs = [{ file: "daemon-1.log", text: [block(6.0, "2026-12-18T18:56:00.000Z"), rec(6.0)].join("\n") }];
    const slow = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: slowLogs });
    expect(slow.ok).toBe(false);
    expect(slow.problems.some((p) => p.includes("6.0 s with no named step"))).toBe(true);
    expect(slow.blocks?.some((l) => l.includes("the runner stalled too"))).toBe(false);

    // 6.0 s engine block with harness held 20.7 s in a DIFFERENT window -> fails with no runner-stall line.
    const wrongWindow = judge({ exit: 0, table: TABLE, progress: starvedProgress, logs: slowLogs });
    expect(wrongWindow.ok).toBe(false);
    expect(wrongWindow.problems.some((p) => p.includes("6.0 s with no named step"))).toBe(true);
    expect(wrongWindow.blocks?.some((l) => l.includes("the runner stalled too"))).toBe(false);

    // Under 5 s engine block with harness loop fine -> PASS as today.
    const okLogs = [{ file: "daemon-1.log", text: [block(4.2, "2026-12-18T18:56:00.000Z"), rec(4.2)].join("\n") }];
    const ok = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: okLogs });
    expect(ok.ok).toBe(true);
    expect(ok.problems).toEqual([]);

    // Split consecutive harness stalls (5.8 s + 5.3 s = 11.1 s) spanning one 13.4 s engine block -> merged union is printed and the unit still fails.
    const splitLogs = [{ file: "daemon-1.log", text: [block(13.4, "2026-12-19T00:43:07.747Z"), rec(13.4)].join("\n") }];
    const splitProgress = [
      "acceptance: this process's own loop was held 5.8 s from 2026-12-19T00:43:08.040Z, in no step (before the first one)",
      "acceptance: this process's own loop was held 5.3 s from 2026-12-19T00:43:13.826Z, in no step (before the first one)",
      OK_PROGRESS,
    ].join("\n");
    const split = judge({ exit: 0, table: TABLE, progress: splitProgress, logs: splitLogs });
    expect(split.ok).toBe(false);
    expect(split.problems.some((p) => p.includes("13.4 s with no named step"))).toBe(true);
    expect(split.blocks).toContain("daemon-1.log: a block of 13.4 s from 2026-12-19T00:43:07.747Z: the runner stalled too (the harness was late 11.1 s)");

    // Duplicate overlapping reports of the same 2.5 s stall do not double-count in the printed figure, and the unit still fails.
    const dupLogs = [{ file: "daemon-1.log", text: [block(8.3, "2026-12-19T00:44:00.000Z"), rec(8.3)].join("\n") }];
    const dupProgress = [
      "acceptance: this process's own loop was held 2.5 s from 2026-12-19T00:44:02.000Z, in no step (before the first one)",
      "acceptance: STALL: the harness itself ran 2.5 s late (its 1 s timer): the whole runner was held up. time 2026-12-19T00:44:04.500Z; loadavg 10.0 10.0 10.0",
      OK_PROGRESS,
    ].join("\n");
    const dup = judge({ exit: 0, table: TABLE, progress: dupProgress, logs: dupLogs, harnessLate: [{ at: Date.parse("2026-12-19T00:44:02.000Z"), ms: 2_500 }] });
    expect(dup.ok).toBe(false);
    expect(dup.problems.some((p) => p.includes("8.3 s with no named step"))).toBe(true);
    expect(dup.blocks).toContain("daemon-1.log: a block of 8.3 s from 2026-12-19T00:44:00.000Z: the runner stalled too (the harness was late 2.5 s)");
  });

  test("the harness ticker keeps a tick more than a second late, with its wall start", () => {
    let t = 1_000_000;
    let tick = () => {};
    const written: string[] = [];
    const ticker = startHarnessTicker(() => t, (fn) => { tick = fn; return () => {}; }, (l) => written.push(renderHarnessLate([l])));
    for (const step of [100, 1_100, 100, 2_600, 100]) { t += step; tick(); }
    // Written when seen, not at the end: a unit ended from outside still leaves it.
    expect(written).toEqual([`${new Date(1_001_400).toISOString()} 2500\n`]);
    expect(ticker.stop()).toEqual([{ at: 1_001_400, ms: 2_500 }]);
  });

  test("an engine whose sync-call clock came late fails the unit; one installed first, or a log with no clock line, does not", () => {
    const rec = "[loop] the longest block in this run: 0.4 s, no named step, no point passed before it; the most a block had with no named step: 0.4 s; the longest named step: none";
    const complete = "[loop] sync clock: installed before the program (complete)";
    const logs = [
      { file: "daemon-1.log", text: [complete, rec, complete].join("\n") },
      { file: "own/daemon-beta.log", text: [SYNC_CLOCK_LATE, rec, SYNC_CLOCK_LATE].join("\n") },
      { file: "daemon-old.log", text: rec },
      { file: "app.log", text: SYNC_CLOCK_LATE },
    ];
    // The engine's own words (packages/core/src/sync-clock.ts syncClockLine; pinned there too).
    expect(SYNC_CLOCK_LATE).toBe("[loop] sync clock: installed after the program loaded (late)");
    const late = lateSyncClocks(logs);
    expect(late).toHaveLength(1);
    expect(late[0]).toStartWith("own/daemon-beta.log: the engine's sync-call clock was installed after its modules loaded");
    const v = judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs });
    expect(v.ok).toBe(false);
    expect(v.problems).toContain(late[0]!);
    expect(judge({ exit: 0, table: TABLE, progress: OK_PROGRESS, logs: logs.filter((l) => l.file !== "own/daemon-beta.log") }).ok).toBe(true);
  });
});

test("the reports of an app that stopped answering are printed in the job's log, with where its threads were", () => {
  const dir = stallDir(stallJoin(stallTmp(), "stall-reports-"));
  writeStall(stallJoin(dir, "stall-ui-app-7-1.txt"), "time now\nmemory MemAvailable: 5 kB\n");
  writeStall(stallJoin(dir, "stall-ui-app-7-1.sample.txt"), "a thread\n");
  writeStall(stallJoin(dir, "daemon-1.log"), "a line\n");
  expect(stallReports(dir)).toEqual(["--- stall-ui-app-7-1.sample.txt\na thread\n", "--- stall-ui-app-7-1.txt\ntime now\nmemory MemAvailable: 5 kB\n"]);
  expect(stallReports(stallJoin(dir, "none"))).toEqual([]);
});
