import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { judge } from "../ci/acceptance-unit";
import { describeEnd, errorText, LineRing, stepDone, stepStarts, waitForRun, watchLoop } from "./exit-line";

const FIXTURE = join(import.meta.dir, "exit-line-fixture.ts");

/** The fixture run as CI reads a run: its stdout and stderr through pipes. */
async function runFixture(mode: string): Promise<{ code: number | null; signal: string | null; out: string; err: string; last: string[] }> {
  const child = spawn(process.execPath, [FIXTURE, mode], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  const end = await waitForRun(child, { onStdout: (b) => { out += b.toString(); }, onStderr: (b) => { err += b.toString(); } });
  return { code: end.code, signal: end.signal, out, err, last: end.last };
}

describe("a run that ends early says what ended it and in which step", () => {
  test("an unhandled rejection prints what it was and the step, then the run ends non-zero", async () => {
    const r = await runFixture("reject");
    expect(r.code).toBe(2);
    expect(r.err).toContain('acceptance: FAIL: unhandled rejection in step 178 "the link drop-and-return row": Error: the link would not come back');
    expect(r.err).toContain("fixture: cleanup ran");
    expect(r.err.indexOf("FAIL: unhandled rejection")).toBeLessThan(r.err.indexOf("fixture: cleanup ran"));
    expect(r.err).not.toContain("ended with code");
  });

  test("an uncaught exception prints what it was and the step", async () => {
    const r = await runFixture("throw");
    expect(r.code).toBe(2);
    expect(r.err).toContain('acceptance: FAIL: uncaught exception in step 178 "the link drop-and-return row": TypeError: a late failure');
  });

  test("an exit with a non-zero code and nothing recorded prints the code and the step", async () => {
    const r = await runFixture("exit");
    expect(r.code).toBe(1);
    expect(r.err).toContain("fixture: about to leave");
    expect(r.err).toContain('acceptance: ended with code 1 in step 178 "the link drop-and-return row" with no failure recorded');
  });

  test("a clean end prints no extra line", async () => {
    const r = await runFixture("clean");
    expect(r.code).toBe(0);
    expect(r.err).toBe("fixture: working\n");
  });

  test("a second failure during the cleanup prints its line and the cleanup still finishes", async () => {
    const r = await runFixture("twice");
    expect(r.code).toBe(2);
    const first = r.err.indexOf("unhandled rejection in step 178");
    const second = r.err.indexOf("a second unhandled rejection while ending");
    const done = r.err.indexOf("fixture: cleanup finished");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(done).toBeGreaterThan(second);
    expect(r.err).toContain("Error: second failure");
  });

  test("a run that already printed its failure prints no second summary", async () => {
    const r = await runFixture("reported");
    expect(r.code).toBe(1);
    expect(r.err).toBe("fixture: working\nacceptance: FAIL: the row said so itself\n");
  });
});

describe("the owner's side of a unit's own run", () => {
  test("a unit's run that ends non-zero with no rows prints its code and its last lines", async () => {
    const r = await runFixture("loud");
    expect(r.code).toBe(3);
    expect(r.last).toHaveLength(40);
    expect(r.last.some((l) => l.includes("ended with code 3"))).toBe(true);
    const said = describeEnd({ code: r.code, signal: r.signal, last: r.last });
    expect(said[0]).toBe("the unit's own run exited with code 3 with no rows table; its last 40 line(s):");
    expect(said.some((l) => l === "  line 50")).toBe(true);
    expect(said.every((l) => l.length <= 310)).toBe(true);
  });

  test("a run ended by a signal says the signal", async () => {
    if (process.platform === "win32") return;
    const r = await runFixture("kill");
    expect(r.signal).toBe("SIGKILL");
    expect(describeEnd({ code: r.code, signal: r.signal, last: r.last })[0]).toBe("the unit's own run ended by signal SIGKILL with no rows table; its last 1 line(s):");
  });

  test("a run ended from outside, with no line of its own, is said to have been ended from outside", async () => {
    if (process.platform === "win32") return;
    const r = await runFixture("kill");
    const v = judge({ exit: 1, table: "", progress: r.err, logs: [], end: { code: r.code, signal: r.signal, last: r.last }, journal: "" });
    expect(v.details).toContain("run.ts wrote no line of its own as it ended: it was ended from outside (TerminateProcess, a kill, or the engine ending a silent app)");
    // A run that wrote its own end line (here, an exit with a code) is not.
    const own = await runFixture("exit");
    expect(judge({ exit: 1, table: "", progress: own.err, logs: [], end: { code: own.code, signal: own.signal, last: own.last }, journal: "" }).details).toEqual([]);
  });

  test("a loop held past the limit writes one line naming the step and the seconds held", async () => {
    const lines: string[] = [];
    stepStarts(7, "a held step");
    const stop = watchLoop({ everyMs: 20, lateMs: 100, write: (t) => lines.push(t) });
    await new Promise((r) => setTimeout(r, 60));
    for (const until = Date.now() + 400; Date.now() < until;) { /* the loop is held */ }
    await new Promise((r) => setTimeout(r, 80));
    stop();
    stepDone(7, "a held step");
    expect(lines.length).toBeGreaterThanOrEqual(1);
    expect(lines[0]).toMatch(/^acceptance: this process's own loop was held \d+\.\d s from \d{4}-\d\d-\d\dT[\d:.]+Z, in step 7 "a held step"\n$/);
  });

  test("the ring keeps the last lines whole across chunks and cuts a long one", () => {
    const ring = new LineRing(3);
    ring.push("one\ntw");
    ring.push("o\nthree\nfour\n");
    ring.push("five-no-newline");
    expect(ring.last()).toEqual(["three", "four", "five-no-newline"]);
    ring.push(`\n${"y".repeat(400)}\n`);
    expect(ring.last().at(-1)).toBe(`${"y".repeat(300)}…`);
  });

  test("an error's line holds its name, its message on one line and its first frames", () => {
    const e = new Error("first\nsecond");
    const text = errorText(e);
    expect(text.startsWith("Error: first second")).toBe(true);
    expect(text.split(" | ").length).toBeLessThanOrEqual(4);
    expect(errorText("plain words")).toBe("plain words");
  });
});
