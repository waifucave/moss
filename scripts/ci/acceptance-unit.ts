// One acceptance unit on a CI runner (ci.yml's `acceptance` job): scripts/acceptance/run.ts for one unit, headless, with
// its table, its progress and its kept logs written under <out>, and a verdict over them that does not trust the run's
// own exit code alone.
//
//   bun scripts/ci/acceptance-unit.ts <unit> <out dir>      run it and judge it; exits 1 on any problem
//   bun scripts/ci/acceptance-unit.ts --judge <out dir>     judge the files one attempt left in <out dir> (the tests use this)
//
// A unit passes when: the run exited 0; its table has rows and every row says PASS (a row the Mac alone measures says so,
// measured.ts, and is listed as such); the run said "sealed presses refused as covered or unchecked: 0"; and no line anywhere
// says "shown while headless" (the app's own line for a window that would have reached a screen).
//
// A unit runs ONCE (the owner's ruling, 2026-11-20): a unit that fails fails its job, so a row that fails now and then is
// seen and fixed, not passed on a second try. The run's patience is MOSS_ACCEPT_TIME_SCALE (ci.yml).
// The verdict goes to the job's summary ($GITHUB_STEP_SUMMARY) and to the log.
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MEASURED_ON_MAC_ONLY, MEASURED_ROWS } from "../acceptance/measured";
import { NOT_ON_LINUX, NOT_ON_LINUX_ROWS, NOT_ON_MAC, NOT_ON_MAC_ROWS, NOT_ON_WINDOWS_MARK } from "../acceptance/not-on-linux";
import { computersPart, rowsOfComputersPart } from "../acceptance/computers-parts";
import { LIVE_FOLDERS_NOT_SET_UP, MOUNT_STEPS, PACKAGED_COMPUTERS_STEPS, packagedComputers } from "../acceptance/mount-step";
/** The engine's own words when it refuses MOSS's coding agent on Windows (packages/core/src/agents/sandbox/in-process.ts `notAvailableHere`). */
const NOT_ON_WINDOWS_NOTICE = "isn't available on Windows yet";
import { expandUnitIds, units, type UnitId } from "../acceptance/shards";
import { ROWS_JOURNAL, RUN_ROOT_FILE, describeEnd, installExitLine, noteWritten, waitForRun, writeSyncAll, type RunEnd } from "../acceptance/exit-line";
import { pingSilences, silenceReport } from "../acceptance/ping-silences";
import { personName } from "../acceptance/person";

export interface Verdict {
  ok: boolean;
  problems: string[];
  rows: number;
  /** Rows that passed (a row left to the Mac is not one of them). */
  passed: number;
  /** The rows left to the Mac (their names), each with the reason its detail gave. */
  macOnly: { n: number; name: string; reason: string }[];
  /** The rows that say "NOT ON LINUX" (not-on-linux.ts): macOS behaviour by design, with the reason; present only when there are some. */
  notOnLinux?: { n: number; name: string; reason: string }[];
  /** The rows that prove a Linux behaviour and said so on a Mac (not-on-linux.ts `NOT_ON_MAC_ROWS`): listed, never a pass. */
  notOnMac?: { n: number; name: string; reason: string }[];
  /** The rows that did not pass on Windows because MOSS's coding agent has no sandbox there (the product's own notice, `NOT_ON_WINDOWS_NOTICE`), with the detail they gave; present only when there are some. */
  notOnWindows?: { n: number; name: string; reason: string }[];
  /** The live-folder rows of a job that did not put the launcher or helper in place (mount-step.ts): listed, never a pass. */
  liveFoldersNotSetUp?: { n: number; name: string }[];
  /** The rows that were not PASS. */
  failed: { n: number; name: string; detail: string }[];
  /** A run that ended non-zero (or by a signal) with no rows table: its exit code or signal and the last lines it wrote; present only then. */
  ending?: string[];
  /** Each engine's longest main-thread block, from its log's records line (`engineBlocks`); present when the kept logs hold an engine's. */
  blocks?: string[];
  /** With `ending`: what else is known of that end: the line for a run that wrote none of its own, each engine log's app.ping lines, and the partial table from the run's rows journal; present only then. */
  details?: string[];
}

/** The line for a run that ended with no exit line of its own. */
export const ENDED_BY_RELAY = (sig: string): string => `run.ts ended on ${sig}, which this job received and relayed to it`;
export const ENDED_FROM_OUTSIDE = "run.ts wrote no line of its own as it ended: it was ended from outside (TerminateProcess, a kill, or the engine ending a silent app)";
/** The lines run.ts (exit-line.ts) writes as it ends: a failure it caught, a non-zero exit it noticed, a signal it was sent. */
const RUN_END_LINE = /^acceptance: (?:FAIL: (?:unhandled rejection|uncaught exception) |ended with code \d+ |SIG[A-Z]+: cleaning up)/m;

/** The step run.ts announced last ("acceptance: step 173 starts: name") and had not recorded yet, else the last it recorded. */
export function endedInStep(progress: string): string {
  const starts = [...progress.matchAll(/^acceptance: step (\d+) starts: (.*)$/gm)];
  const last = starts.at(-1);
  if (last === undefined) return "before its first step announced itself";
  const after = progress.slice(last.index! + last[0].length);
  return new RegExp(`^acceptance: step ${last[1]}: `, "m").test(after) ? `between steps (after step ${last[1]} "${last[2]!.slice(0, 80)}")` : `step ${last[1]} "${last[2]!.slice(0, 80)}"`;
}

/** The table of a run that wrote none, from its rows journal (one JSON line per row, exit-line.ts ROWS_JOURNAL): the rows it recorded, then the unit's other rows as "not run", and the step it ended in. */
export function journalTable(journal: string, expected: readonly string[], progress: string): string[] {
  const got: { n: number; name: string; status: string; detail: string; seconds?: number }[] = [];
  for (const l of journal.split("\n")) {
    if (l.trim() === "") continue;
    try { got.push(JSON.parse(l) as (typeof got)[number]); } catch { /* a line cut by the end */ }
  }
  const out = [`the table from the run's rows journal: ${got.length} row(s) recorded, ${expected.filter((n) => !got.some((r) => r.name === n)).length} not run; the run ended in ${endedInStep(progress)}`];
  for (const r of got) out.push(`| ${r.n} | ${r.name.slice(0, 120)} | ${r.status.padEnd(7)} | ${(r.seconds === undefined ? "-" : `${r.seconds.toFixed(1)} s`).padStart(8)} | - | ${r.detail.slice(0, 200)}`);
  for (const name of expected) if (!got.some((r) => r.name === name)) out.push(`| - | ${name.slice(0, 120)} | not run |        - | - | the run ended before this row`);
  return out;
}

/** One table row of run.ts's output: `| 12 | the step's name | PASS | 3.1 s | main | detail`. */
export function parseRows(table: string): { n: number; name: string; status: string; detail: string }[] {
  const out: { n: number; name: string; status: string; detail: string }[] = [];
  for (const line of table.split("\n")) {
    const m = /^\| (\d+) \| (.*?)\s* \| (\S+)\s* \|[^|]*\|[^|]*\| ?(.*)$/.exec(line);
    if (m !== null) out.push({ n: Number(m[1]), name: m[2]!, status: m[3]!, detail: m[4]!.trim() });
  }
  return out;
}

/** An engine's main thread held this long with no named step (`blocking`, packages/core/src/loop-watch.ts) fails the unit:
 *  a block that long must say where it was. */
export const UNNAMED_BLOCK_LIMIT_S = 5;
/** The longest a named step may hold an engine's main thread: today's worst over the three systems, rounded up (31.9 s,
 *  "registry: put the plugins", a Linux acceptance run, 2026-12-13; next 6.2 s "model plugins: build the catalog" and 5.8 s
 *  "bot sandbox: repository look"). A ratchet: lower it as steps leave the main thread, never raise it. The goal is 1 s,
 *  said in every verdict and not yet a gate. */
export const NAMED_BLOCK_CEILING_S = 32;
export const MAIN_THREAD_GOAL_S = 1;
/** The engine's records line (loop-watch.ts `recordsLine`). */
const RECORDS = /\[loop\] the longest block (?:so far|in this run): (.*?); the most a block had with no named step: ([\d.]+) s; the longest named step: (none|([\d.]+) s \((.*)\))\s*$/;
/** What the engine's witness thread saw of a block (loop-witness.ts): how long, how much of it unnamed, how much of it the witness lost; and where the
 *  system says it, how long the main thread was ready to run and how long it had a processor, how busy all processors were and this engine's part of that. */
const WITNESS = /\[loop\] the witness of a block of ([\d.]+) s with ([\d.]+) s unnamed: it lost ([\d.]+) s(?:; the main thread was ready to run for ([\d.]+) s of it and had a processor for ([\d.]+) s)?(?:; the processors were (\d+)% busy, (\d+)% of that this process)?\s*$/;
/** All processors are full from here on; and the engine didn't fill them itself while its part of that is no more than this. */
const FULL_PERCENT = 90, OWN_PERCENT_MAX = 50;
export interface Witnessed { block: number; unnamed: number; lost: number; ready?: number; had?: number; busy?: number; own?: number }
/** Where to look first for a held main thread. It stands beside the problem and changes nothing of it: a hold over the limit fails whoever held it. */
export function witnessWords(w: Witnessed): string {
  const of = `${w.lost.toFixed(1)} s of ${w.block.toFixed(1)} s`;
  const late = w.lost >= 0.8 * w.block ? `the machine gave nobody a turn: the witness lost ${of}`
    : w.lost <= 0.2 * w.block ? `the engine was blocked: the witness was on time (it lost ${of})` : `the machine was full for a part of it: the witness lost ${of}`;
  if (w.ready === undefined || w.had === undefined) return late;
  const without = Math.max(0, w.ready - w.had), waited = Math.max(0, w.block - w.ready);
  const full = w.busy !== undefined && w.own !== undefined && w.busy >= FULL_PERCENT && w.own <= OWN_PERCENT_MAX;
  const who = without > waited && without > w.had ? (full ? "the machine was full, the main thread was ready without a processor" : "the main thread was ready without a processor")
    : waited > w.had ? "the main thread waited for something in the engine" : "the main thread worked";
  return `${who}: ready without one ${without.toFixed(1)} s, waited ${waited.toFixed(1)} s, worked ${w.had.toFixed(1)} s of ${w.block.toFixed(1)} s${w.busy === undefined ? "" : ` (the processors ${w.busy}% busy, ${w.own ?? 0}% of that this engine)`}; the witness lost ${w.lost.toFixed(1)} s`;
}
const ENGINE_LOG = /(^|[\\/])daemon[^\\/]*\.log(\.\d+)?$/;

/** Each engine's longest main-thread block, from the last records line in its log (one line per engine), and the problems:
 *  a block with more than `UNNAMED_BLOCK_LIMIT_S` no named step accounts for, a named step over `NAMED_BLOCK_CEILING_S`. */
/** The run's words for an engine call that got no answer (client.ts's RpcError, rpc-timeout-diagnosis.ts). */
const MISSED_ANSWER = /\(no answer within \d+ ms\)|: no answer within \d+ ms|nothing answered \S+ within \d+ ms|setup got no answer to /;
/** The line for an engine that said no records line at its end in a run that missed an answer: print only, never a gate. The
 *  engine's log has no times, so "after the miss" is read as "at its end": an engine that stops says its records ("in this
 *  run"); one ended in the middle of a block says none. A Windows engine is always ended hard, so there the line is a hint. */
export const UNDER_WAY_AT_END = "a block was under way at the end, unnamed";

/** A stretch the harness's own 100 ms ticker ran late by more than a second: its wall start (ms) and how late it was. */
export interface HarnessLate { at: number; ms: number }
export const HARNESS_TICK_MS = 100;
export const HARNESS_LATE_FILE = "harness-late.txt";
/** The harness's own ticker: every 100 ms, a tick more than a second late is kept with its wall time. It says whether the
 *  runner itself stalled while an engine was blocked (a print beside the block, never a gate). */
export function startHarnessTicker(
  now: () => number = Date.now,
  every: (tick: () => void) => () => void = (tick) => { const t = setInterval(tick, HARNESS_TICK_MS); (t as { unref?: () => void }).unref?.(); return () => clearInterval(t); },
  onLate: (late: HarnessLate) => void = () => {},
): { stop(): HarnessLate[] } {
  let last = now();
  const lates: HarnessLate[] = [];
  const end = every(() => {
    const at = now();
    const late = at - last - HARNESS_TICK_MS;
    if (late > 1000 && lates.length < 10_000) {
      const l = { at: last + HARNESS_TICK_MS, ms: late };
      lates.push(l);
      try { onLate(l); } catch { /* a print only: a write that fails loses the line, never the run */ }
    }
    last = at;
  });
  return { stop: () => { end(); return lates; } };
}
export const renderHarnessLate = (lates: readonly HarnessLate[]): string => lates.map((l) => `${new Date(l.at).toISOString()} ${Math.round(l.ms)}`).join("\n") + (lates.length > 0 ? "\n" : "");
export function parseHarnessLate(text: string): HarnessLate[] {
  const out: HarnessLate[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+Z) (\d+)$/.exec(line.trim());
    if (m !== null && Number.isFinite(Date.parse(m[1]!))) out.push({ at: Date.parse(m[1]!), ms: Number(m[2]) });
  }
  return out;
}
/** Parses run.ts's own loop-held lines (`exit-line.ts` `watchLoop`: "this process's own loop was held N s from ISO")
 *  and stall-watch harness-late lines ("STALL: the harness itself ran N s late (its 1 s timer) ... time ISO") into HarnessLate windows. */
export function parseProgressLoopHeld(progress: string): HarnessLate[] {
  const out: HarnessLate[] = [];
  for (const m of progress.matchAll(/this process's own loop was held ([\d.]+) s from (\d{4}-\d\d-\d\dT[\d:.]+Z)/g)) {
    const at = Date.parse(m[2]!);
    const ms = Math.round(Number(m[1]) * 1000);
    if (Number.isFinite(at) && Number.isFinite(ms) && ms > 0) out.push({ at, ms });
  }
  for (const m of progress.matchAll(/STALL: the harness itself ran ([\d.]+) s late \(its 1 s timer\)[^\n]*?time (\d{4}-\d\d-\d\dT[\d:.]+Z)/g)) {
    const end = Date.parse(m[2]!);
    const ms = Math.round(Number(m[1]) * 1000);
    if (Number.isFinite(end) && Number.isFinite(ms) && ms > 0) out.push({ at: end - ms, ms });
  }
  return out;
}
/** Total harness stall (ms, merged union so duplicates never double-count) overlapping `[from, to]`. */
function mergedHarnessStallMs(from: number, to: number, lates: readonly HarnessLate[]): number {
  const overlapping: [number, number][] = [];
  for (const l of lates) {
    if (l.at < to && l.at + l.ms > from) overlapping.push([l.at, l.at + l.ms]);
  }
  if (overlapping.length === 0) return 0;
  overlapping.sort((a, b) => a[0] - b[0]);
  let totalMs = 0;
  let [curStart, curEnd] = overlapping[0]!;
  for (let i = 1; i < overlapping.length; i++) {
    const [s, e] = overlapping[i]!;
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      totalMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  totalMs += curEnd - curStart;
  return totalMs;
}
/** An engine's block line (loop-watch.ts): its length and its wall start. */
const BLOCK_LINE = /\[loop\] the event loop was blocked ([\d.]+) s from (\d{4}-\d\d-\d\dT[\d:.]+Z)/g;
/** The engine blocks the runner was also late in: "the runner stalled too (the harness was late N s)", at most 20. */
export function runnerStalls(logs: readonly { file: string; text: string }[], lates: readonly HarnessLate[]): string[] {
  const out: string[] = [];
  if (lates.length === 0) return out;
  for (const f of logs) {
    if (!ENGINE_LOG.test(f.file)) continue;
    for (const m of f.text.matchAll(BLOCK_LINE)) {
      const from = Date.parse(m[2]!);
      const to = from + Number(m[1]) * 1000;
      const late = mergedHarnessStallMs(from, to, lates);
      if (late > 1000 && out.length < 20) out.push(`${f.file}: a block of ${m[1]} s from ${m[2]}: the runner stalled too (the harness was late ${(late / 1000).toFixed(1)} s)`);
    }
  }
  return out;
}

export const MACHINE_STOOD = "the machine stood: the witness was late too";
/** "By as much": the test program was late for this much of a block, at least. */
const AS_LATE = 0.9;
/** Whether an engine's unnamed hold over the limit was the machine standing still: every block line of its log that long, and
 *  one at least as long as the unnamed stretch, fell in a time the test program itself ran late for most of, and the engine's
 *  own witness did not say of a block of that length that it was on time. Anything less fails as before. */
export function machineStood(text: string, unnamed: number, lates: readonly HarnessLate[]): boolean {
  const onTime = text.split(/\r?\n/).map((l) => WITNESS.exec(l)).flatMap((w) => (w !== null && Number(w[3]) <= 0.2 * Number(w[1]) ? [Number(w[1])] : []));
  const long = [...text.matchAll(BLOCK_LINE)].map((m) => ({ s: Number(m[1]), from: Date.parse(m[2]!) })).filter((b) => b.s > UNNAMED_BLOCK_LIMIT_S);
  return long.some((b) => b.s >= unnamed - 0.15) && long.every((b) => mergedHarnessStallMs(b.from, b.from + b.s * 1000, lates) >= AS_LATE * b.s * 1000 && !onTime.some((s) => Math.abs(s - b.s) <= 0.3));
}

/** The line an engine whose sync-call clock was installed after its modules loaded says (packages/core/src/sync-clock.ts). */
export const SYNC_CLOCK_LATE = "[loop] sync clock: installed after the program loaded (late)";
/** Each engine whose sync-call clock came late: it times no function imported by name, so a block's sync call could go
 *  unnamed. A compiled core's preload and the acceptance engine (scripts/acceptance/daemon.ts) install it first. */
export function lateSyncClocks(logs: readonly { file: string; text: string }[]): string[] {
  return logs.filter((f) => ENGINE_LOG.test(f.file) && f.text.includes(SYNC_CLOCK_LATE))
    .map((f) => `${f.file}: the engine's sync-call clock was installed after its modules loaded ("(late)"), so a function they imported by name is not timed; a compiled core installs it by its preload, the source engine first thing in scripts/acceptance/daemon.ts`);
}

export function engineBlocks(logs: readonly { file: string; text: string }[], missedAnswer = false, lates: readonly HarnessLate[] = []): { lines: string[]; problems: string[] } {
  const lines: string[] = [];
  const problems: string[] = [];
  let worst: { s: number; file: string; what: string } | undefined;
  for (const f of logs) {
    if (!ENGINE_LOG.test(f.file)) continue;
    let last: RegExpExecArray | undefined;
    let lastText = "";
    let unnamed = 0;
    let named: { s: number; name: string } | undefined;
    let seen: Witnessed | undefined;
    for (const l of f.text.split(/\r?\n/)) {
      const w = WITNESS.exec(l);
      if (w !== null) {
        const num = (k: number) => (w[k] === undefined ? {} : { [["ready", "had", "busy", "own"][k - 4]!]: Number(w[k]) });
        const one: Witnessed = { block: Number(w[1]), unnamed: Number(w[2]), lost: Number(w[3]), ...num(4), ...num(5), ...num(6), ...num(7) };
        if (seen === undefined || one.unnamed > seen.unnamed) seen = one;
      }
      const m = RECORDS.exec(l);
      if (m === null) continue;
      last = m;
      lastText = l;
      unnamed = Math.max(unnamed, Number(m[2]));
      if (m[4] !== undefined && (named === undefined || Number(m[4]) > named.s)) named = { s: Number(m[4]), name: m[5]! };
    }
    const atEnd = missedAnswer && !lastText.includes("the longest block in this run:") ? `; ${UNDER_WAY_AT_END} (the run missed an answer, and the engine said no records line at its end)` : "";
    if (last === undefined) { lines.push(`${f.file}: no records line (an engine that predates it, or one ended before it said one)${atEnd}`); continue; }
    lines.push(`${f.file}: the longest block ${last[1]}; the most a block had with no named step ${unnamed.toFixed(1)} s; the longest named step ${named === undefined ? "none" : `${named.s.toFixed(1)} s (${named.name})`}${atEnd}`);
    const s = Number(/^([\d.]+) s/.exec(last[1]!)?.[1] ?? 0);
    if (worst === undefined || s > worst.s) worst = { s, file: f.file, what: last[1]! };
    if (unnamed > UNNAMED_BLOCK_LIMIT_S && machineStood(f.text, unnamed, lates)) lines.push(`${f.file}: ${MACHINE_STOOD}: ${unnamed.toFixed(1)} s with no named step, counted as the machine's`);
    else if (unnamed > UNNAMED_BLOCK_LIMIT_S) problems.push(`${f.file}: the engine's main thread was held ${unnamed.toFixed(1)} s with no named step (more than ${UNNAMED_BLOCK_LIMIT_S} s); its records: the longest block ${last[1]!.slice(0, 200)}${seen === undefined ? "" : `; ${witnessWords(seen)}`}`);
    if (named !== undefined && named.s > NAMED_BLOCK_CEILING_S) problems.push(`${f.file}: the named step "${named.name.slice(0, 120)}" held the engine's main thread ${named.s.toFixed(1)} s, over the ceiling of ${NAMED_BLOCK_CEILING_S} s (scripts/ci/acceptance-unit.ts NAMED_BLOCK_CEILING_S, which only goes down)`);
  }
  if (worst !== undefined) lines.unshift(`the longest main-thread block of the run's engines: ${worst.what.slice(0, 200)} (${worst.file}); the goal is ${MAIN_THREAD_GOAL_S} s`);
  return { lines, problems };
}

/** The verdict over a finished run: its exit code, its table (stdout), its progress (stderr) and the kept logs' text. */
export function judge(input: { exit: number; table: string; progress: string; logs: readonly { file: string; text: string }[]; expected?: readonly string[]; end?: RunEnd; journal?: string; relayed?: string; harnessLate?: readonly HarnessLate[] }): Verdict {
  const problems: string[] = [];
  const rows = parseRows(input.table);
  // A row the unit owns (shards.ts) and the table lacks was dropped, not passed.
  for (const name of input.expected ?? []) if (!rows.some((r) => r.name === name)) problems.push(`the unit's row "${name.slice(0, 120)}" is not in the table`);
  if (input.exit !== 0) problems.push(`run.ts exited ${input.exit}`);
  if (rows.length === 0) problems.push("the run printed no table rows");
  const macOnly: Verdict["macOnly"] = [];
  const notLinux: NonNullable<Verdict["notOnLinux"]> = [];
  const notMac: NonNullable<Verdict["notOnMac"]> = [];
  const failed: Verdict["failed"] = [];
  const notWin: NonNullable<Verdict["notOnWindows"]> = [];
  let markedWin = 0;
  const notSetUp: NonNullable<Verdict["liveFoldersNotSetUp"]> = [];
  for (const r of rows) {
    if (r.status === "PASS" && r.detail.startsWith(MEASURED_ON_MAC_ONLY)) {
      // Only the rows measured.ts names may leave their bar to the Mac; the marker on any other row is a problem.
      if (MEASURED_ROWS.some((m) => r.name.startsWith(m.prefix))) macOnly.push({ n: r.n, name: r.name, reason: r.detail.slice(MEASURED_ON_MAC_ONLY.length).replace(/^: /, "") });
      else problems.push(`row ${r.n} "${r.name}" says it is measured on the Mac only, and is not one of the rows allowed to (scripts/acceptance/measured.ts)`);
    } else if (r.status === "PASS" && r.detail.startsWith(LIVE_FOLDERS_NOT_SET_UP)) {
      if ((MOUNT_STEPS as readonly string[]).includes(r.name)) notSetUp.push({ n: r.n, name: r.name });
      else problems.push(`row ${r.n} "${r.name}" says live folders are not set up, and is not a live-folder row (scripts/acceptance/mount-step.ts)`);
    } else if (r.status === "PASS" && r.detail.startsWith(NOT_ON_MAC)) {
      if (NOT_ON_MAC_ROWS.some((m) => r.name.startsWith(m.prefix))) notMac.push({ n: r.n, name: r.name, reason: r.detail.slice(NOT_ON_MAC.length).replace(/^: /, "") });
      else problems.push(`row ${r.n} "${r.name}" says it is not run on macOS, and is not one of the rows allowed to (scripts/acceptance/not-on-linux.ts)`);
    } else if (r.status === "PASS" && r.detail.startsWith(NOT_ON_LINUX)) {
      // Only the rows not-on-linux.ts names may say so; the marker on any other row is a problem.
      if (NOT_ON_LINUX_ROWS.some((m) => r.name.startsWith(m.prefix))) notLinux.push({ n: r.n, name: r.name, reason: r.detail.slice(NOT_ON_LINUX.length).replace(/^: /, "") });
      else problems.push(`row ${r.n} "${r.name}" says it is not run on Linux, and is not one of the rows allowed to (scripts/acceptance/not-on-linux.ts)`);
    } else if (r.status === "PASS" && r.detail.startsWith(NOT_ON_WINDOWS_MARK)) {
      // The same rows, on Windows: no plugin fence or window glass there. Listed as not on Windows, never counted as a pass.
      if (NOT_ON_LINUX_ROWS.some((m) => r.name.startsWith(m.prefix))) { notWin.push({ n: r.n, name: r.name, reason: r.detail.slice(NOT_ON_WINDOWS_MARK.length).replace(/^: /, "").slice(0, 300) }); markedWin++; }
      else problems.push(`row ${r.n} "${r.name}" says it is not run on Windows, and is not one of the rows allowed to (scripts/acceptance/not-on-linux.ts)`);
    } else if (r.status !== "PASS" && r.detail.includes(NOT_ON_WINDOWS_NOTICE)) {
      // The row's own failure carries the engine's refusal to run MOSS's coding agent on Windows (agents/sandbox/in-process.ts): the row proves
      // a behaviour of an agent turn, which Windows has no sandbox for yet. Listed, never counted as a pass, and no problem (the product says it).
      notWin.push({ n: r.n, name: r.name, reason: r.detail.slice(0, 300) });
    } else if (r.status !== "PASS") {
      problems.push(`row ${r.n} "${r.name}" is ${r.status}: ${r.detail.slice(0, 300)}`);
      failed.push({ n: r.n, name: r.name, detail: r.detail.slice(0, 300) });
    }
  }
  if (!/acceptance: sealed presses refused as covered or unchecked: 0\b/.test(input.progress)) {
    const said = /acceptance: (?:FAIL: )?(\d+ of the run's own presses on a sealed button were refused[^\n]*)/.exec(input.progress)?.[1];
    problems.push(said !== undefined ? `sealed presses were refused as covered or unchecked: ${said.slice(0, 200)}` : 'the run never said "sealed presses refused as covered or unchecked: 0"');
  }
  const shown = (text: string): string | undefined => text.split("\n").find((l) => /shown while headless/.test(l));
  const fromProgress = shown(input.progress);
  if (fromProgress !== undefined) problems.push(`a window was shown while headless (progress): ${fromProgress.slice(0, 200)}`);
  for (const f of input.logs) {
    const line = shown(f.text);
    if (line !== undefined) problems.push(`a window was shown while headless (${f.file}): ${line.slice(0, 200)}`);
  }
  // A runner stall explains a block beside it; it takes a block's red away only where `machineStood` says the machine stood.
  const allHarnessLate = [...(input.harnessLate ?? []), ...parseProgressLoopHeld(input.progress)];
  const blocks = engineBlocks(input.logs, MISSED_ANSWER.test(input.progress) || MISSED_ANSWER.test(input.table), allHarnessLate);
  problems.push(...blocks.problems);
  problems.push(...lateSyncClocks(input.logs));
  blocks.lines.push(...runnerStalls(input.logs, allHarnessLate));
  // run.ts exits 1 for a row it could not pass: with every such row listed as not on Windows, that exit is already said.
  const exitProblem = `run.ts exited ${input.exit}`;
  const unexplainedRows = problems.filter((p) => p !== exitProblem).length > 0 || failed.length > 0;
  if (notWin.length > 0 && !unexplainedRows) problems.splice(problems.indexOf(exitProblem) >= 0 ? problems.indexOf(exitProblem) : problems.length, 1);
  // A run that ended without a rows table says how it ended and what it wrote last: "FAIL (0/0 rows)" alone names no cause.
  const ending = rows.length === 0 && input.end !== undefined && (input.end.signal !== null || input.end.code !== 0) ? describeEnd(input.end) : [];
  const details: string[] = [];
  if (ending.length > 0) {
    // Code 2 is run.ts's own: its early exits (a bad argument, a missing build) print a line and exit 2 before the exit line is installed.
    if (input.relayed !== undefined) details.push(ENDED_BY_RELAY(input.relayed));
    else if (input.end?.code !== 2 && !RUN_END_LINE.test(input.progress)) details.push(ENDED_FROM_OUTSIDE);
    // Each engine's app.ping lines: "didn't answer app.ping" is the engine ending the app (the harness is the app of its pair).
    for (const f of input.logs) {
      const s = pingSilences(f.text);
      if (s.silent.length + s.ended.length > 0 || /(^|[\\/])daemon[^\\/]*\.log/.test(f.file)) details.push(...silenceReport(f.file, f.text));
    }
    if (input.journal !== undefined && (input.journal.trim() !== "" || (input.expected ?? []).length > 0)) details.push(...journalTable(input.journal, input.expected ?? [], input.progress));
  }
  return { ok: problems.length === 0, problems, rows: rows.length, passed: rows.filter((r) => r.status === "PASS").length - macOnly.length - notLinux.length - notMac.length - markedWin - notSetUp.length, macOnly, ...(notMac.length > 0 ? { notOnMac: notMac } : {}), ...(notSetUp.length > 0 ? { liveFoldersNotSetUp: notSetUp } : {}), ...(notLinux.length > 0 ? { notOnLinux: notLinux } : {}), ...(notWin.length > 0 ? { notOnWindows: notWin } : {}), failed, ...(blocks.lines.length > 0 ? { blocks: blocks.lines } : {}), ...(ending.length > 0 ? { ending, details } : {}) };
}

/** The text of every `*.log` file under `dir` (kept logs: the daemons', the app's), at most 20 MiB each. */
function keptLogs(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.log(\.\d+)?$/.test(e.name)) out.push({ file: p.slice(dir.length + 1), text: readFileSync(p, "utf8").slice(0, 20 * 1024 * 1024) });
    }
  };
  walk(dir);
  return out;
}

function report(unit: string, v: Verdict, table: string, label = ""): string {
  const tail = table.split("\n").filter((l) => /^\d+\/\d+ passed|^slowest:/.test(l)).join("\n");
  return [
    `### acceptance: ${unit}${label} — ${v.ok ? "PASS" : "FAIL"} (${v.passed}/${v.rows} rows${v.macOnly.length > 0 ? `, ${v.macOnly.length} left to the Mac` : ""}${(v.notOnLinux ?? []).length > 0 ? `, ${v.notOnLinux!.length} not on Linux` : ""}${(v.notOnMac ?? []).length > 0 ? `, ${v.notOnMac!.length} not on macOS` : ""}${(v.notOnWindows ?? []).length > 0 ? `, ${v.notOnWindows!.length} not on Windows` : ""})`,
    ...(v.problems.length > 0 ? ["", ...v.problems.map((p) => `- ${p}`)] : []),
    ...((v.ending ?? []).length > 0 ? ["", ...v.ending!.map((l, i) => (i === 0 ? `- ${l}` : l))] : []),
    ...((v.details ?? []).length > 0 ? ["", ...v.details!.map((l) => (/^[|\s]/.test(l) ? l : `- ${l}`))] : []),
    ...(v.macOnly.length > 0 ? ["", ...v.macOnly.map((m) => `- measured on the Mac only: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnLinux ?? []).length > 0 ? ["", ...v.notOnLinux!.map((m) => `- not on Linux: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnMac ?? []).length > 0 ? ["", ...v.notOnMac!.map((m) => `- not on macOS: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnWindows ?? []).length > 0 ? ["", ...v.notOnWindows!.map((m) => `- not on Windows: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason.slice(0, 200)}`)] : []),
    ...((v.liveFoldersNotSetUp ?? []).length > 0 ? ["", ...v.liveFoldersNotSetUp!.map((m) => `- live folders not set up in this job: row ${m.n} "${m.name.slice(0, 100)}"`)] : []),
    ...((v.blocks ?? []).length > 0 ? ["", ...v.blocks!.map((l) => `- main thread: ${l}`)] : []),
    ...(tail !== "" ? ["", "```", tail, "```"] : []),
    "",
  ].join("\n");
}

/** The sealed presses of an attempt, from the apps' kept logs and the run's progress: how long the page took for the reading each
 *  press asked for ("fresh report uncovered after 140 ms", min / median / p95 / max), how many had none in time or read as covered, how many
 *  times a card said "press again", and how many presses the run made again (what the harness printed). One line, so a limit that is too short
 *  or a press that needed a second go shows up in every run's log, not only in a failing one. */
export function pressTimings(logs: readonly { file: string; text: string }[], progress: string): string {
  const ms: number[] = [];
  let none = 0;
  let covered = 0;
  let again = 0;
  for (const l of logs) {
    for (const m of l.text.matchAll(/fresh report (uncovered|covered|none in time) after (\d+) ms/g)) {
      if (m[1] === "uncovered") ms.push(Number(m[2]));
      else if (m[1] === "none in time") none++;
      else covered++;
    }
    again += (l.text.match(/sealed: press on [^\n]*: late\b/g) ?? []).length + (l.text.match(/reached no sealed page/g) ?? []).length;
  }
  const retries = (progress.match(/sealed press \(MOSS\): landed on retry/g) ?? []).length + (progress.match(/sealed presses with no fresh report in time, landed on the next press: (\d+)/g) ?? []).reduce((n, x) => n + Number(/: (\d+)$/.exec(x)![1]), 0);
  const first = (progress.match(/sealed press \(MOSS\): landed first try/g) ?? []).length;
  ms.sort((a, b) => a - b);
  const at = (q: number): number => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]!;
  const dist = ms.length === 0 ? "no fresh report logged" : `fresh report ms: n=${ms.length} min=${ms[0]} median=${at(0.5)} p95=${at(0.95)} max=${ms[ms.length - 1]}`;
  return `sealed presses: ${dist}; none in time ${none}; covered ${covered}; "press again" words ${again}; MOSS presses landed first try ${first}; presses landed on a retry ${retries}`;
}

/** Copies the files under `from` that `to` lacks. */
function copyMissing(from: string, to: string): number {
  let n = 0;
  if (!existsSync(from)) return 0;
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) n += copyMissing(src, dst);
    else if (!existsSync(dst)) { try { copyFileSync(src, dst); n++; } catch { /* in use, or best effort */ } }
  }
  return n;
}

/** A run that ended with no table never copied its logs: they are still in its run folder (named in RUN_ROOT_FILE), and are copied to the kept logs from there. */
function keepRunFolderLogs(logsOut: string): number {
  try {
    const file = join(logsOut, RUN_ROOT_FILE);
    if (!existsSync(file)) return 0;
    const root = readFileSync(file, "utf8").trim();
    if (root === "") return 0;
    return copyMissing(join(root, "logs"), logsOut) + copyMissing(join(root, personName(), ".moss", "logs"), logsOut);
  } catch { return 0; /* a folder a live engine still holds: the verdict never depends on the copy */ }
}
/** What the run wrote down each time an app stopped answering (stall-watch.ts: the machine's memory and load, the app's processes, names
 *  only, and where its main thread was), in the job's own log, so a freeze can be read without its artifact. */
export function stallReports(logs: string): string[] {
  let files: string[] = [];
  try { files = readdirSync(logs).filter((f) => /^stall-.*\.txt$/.test(f)).sort(); } catch { return []; }
  return files.slice(0, 12).map((f) => `--- ${f}\n${readFileSync(join(logs, f), "utf8").split("\n").slice(0, 130).map((l) => l.slice(0, 260)).join("\n")}`);
}
function printStallReports(logs: string): void {
  const said = stallReports(logs);
  if (said.length > 0) console.log(`::group::the stall reports (${said.length})\n${said.join("\n")}\n::endgroup::`);
}

/** The signal this owner relayed to run.ts, if any. */
let relayedSignal: string | undefined;

/** One attempt's files judged: its verdict and its report. */
function judgeAttempt(unit: string, out: string, exit: number, expected: readonly string[] | undefined, label: string, end?: RunEnd): { v: Verdict; text: string } {
  const table = existsSync(join(out, "table.txt")) ? readFileSync(join(out, "table.txt"), "utf8") : "";
  const progress = existsSync(join(out, "progress.txt")) ? readFileSync(join(out, "progress.txt"), "utf8") : "";
  if (table === "" && end !== undefined && (end.signal !== null || end.code !== 0)) {
    const copied = keepRunFolderLogs(join(out, "logs"));
    if (copied > 0) console.log(`acceptance-unit: ${unit}${label}: run.ts did not keep its logs; ${copied} file(s) copied from its run folder`);
  }
  printStallReports(join(out, "logs"));
  const logs = keptLogs(join(out, "logs"));
  const journal = existsSync(join(out, "logs", ROWS_JOURNAL)) ? readFileSync(join(out, "logs", ROWS_JOURNAL), "utf8") : "";
  const harnessLate = existsSync(join(out, HARNESS_LATE_FILE)) ? parseHarnessLate(readFileSync(join(out, HARNESS_LATE_FILE), "utf8")) : [];
  const v = judge({ exit, table, progress, logs, harnessLate, ...(expected !== undefined ? { expected } : {}), ...(end !== undefined ? { end, journal, ...(relayedSignal !== undefined ? { relayed: relayedSignal } : {}) } : {}) });
  if (unit !== "(judged)") console.log(`acceptance-unit: ${unit}${label}: ${pressTimings(logs, progress)}`);
  const text = report(unit, v, table, label);
  writeFileSync(join(out, "verdict.md"), text);
  return { v, text };
}

function finish(text: string, ok: boolean, out: string): never {
  writeFileSync(join(out, "verdict.md"), text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  // The verdict leaves before the process ends: a pipe still draining at process.exit dropped the last lines of a run's output on Windows.
  noteWritten();
  writeSyncAll(1, `\n${text}\n`);
  process.exit(ok ? Number(process.exitCode ?? 0) : 1);
}

/** The number the run counts as its exit: its code, or 128 for a signal (1 when it said neither). */
const exitOf = (end: RunEnd): number => end.code ?? (end.signal === null ? 1 : 128);

/** run.ts for one unit into `out`: its table, its progress, its kept logs and renders; the exit code. */
async function runUnit(unit: string, out: string): Promise<RunEnd> {
  mkdirSync(join(out, "logs"), { recursive: true });
  mkdirSync(join(out, "renders"), { recursive: true });
  const repo = resolve(import.meta.dir, "..", "..");
  const table = createWriteStream(join(out, "table.txt"));
  const progress = createWriteStream(join(out, "progress.txt"));
  const child = spawn(process.execPath, [join(repo, "scripts", "acceptance", "run.ts"), "--verbose", "--keep-logs", join(out, "logs"), "--units", unit], {
    cwd: repo,
    env: { ...process.env, MOSS_ACCEPT_RENDERS: join(out, "renders") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  // The table and the progress go to the job's log as they come, and to their own files for the verdict and the artifact.
  const relay = (sig: NodeJS.Signals) => child.kill(sig);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { relayedSignal = sig; writeSyncAll(2, `acceptance-unit: ${sig} received at ${new Date().toISOString()}; relaying it to run.ts (pid ${child.pid})\n`); relay(sig); });
  // `close`, not `exit`: it comes after the child's stdout and stderr are drained, so the table and the progress are whole when their files end (on Windows `exit` came first and the last rows of a long table were lost).
  const end = await waitForRun(child, {
    onStdout: (b) => { table.write(b); process.stdout.write(b); },
    onStderr: (b) => { progress.write(b); process.stderr.write(b); },
  });
  await Promise.all([new Promise((r) => table.end(r)), new Promise((r) => progress.end(r))]);
  writeFileSync(join(out, "exit.txt"), `${exitOf(end)}\n`);
  return end;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--judge") {
    if (args[1] === undefined) { console.error("usage: acceptance-unit.ts --judge <out dir>"); process.exit(2); }
    const dir = resolve(args[1]);
    const { v, text } = judgeAttempt("(judged)", dir, Number(readFileSync(join(dir, "exit.txt"), "utf8").trim()), undefined, "");
    finish(text, v.ok, dir);
  }
  const [unit, outArg] = args.filter((a) => !a.startsWith("--"));
  if (unit === undefined || outArg === undefined) { console.error("usage: acceptance-unit.ts <unit> <out dir>"); process.exit(2); }
  const known = units();
  const parts = expandUnitIds([unit as UnitId]);
  if (parts.some((id) => !known.some((u) => u.id === id))) { console.error(`acceptance-unit: no unit "${unit}" in scripts/acceptance/shards.ts (${known.map((u) => u.id).join(", ")}, main)`); process.exit(2); }
  // The computers unit's packaged form (mount-step.ts) runs its own rows: those are the ones the table must hold.
  const packaged = unit === "computers" ? packagedComputers() : undefined;
  // One part of the computers unit (computers-parts.ts, the Windows job) is held to its own rows: a part that lost one is red.
  const part = unit === "computers" && packaged === undefined ? computersPart() : undefined;
  const expected = packaged !== undefined ? [...PACKAGED_COMPUTERS_STEPS] : part !== undefined ? [...rowsOfComputersPart(part)] : known.filter((u) => parts.includes(u.id)).flatMap((u) => u.rows);
  const out = resolve(outArg);
  mkdirSync(out, { recursive: true });
  installExitLine({ prefix: "acceptance-unit", fatalCode: 1 });
  // Each late stretch is written as it is seen, so a unit ended from outside still leaves them for `--judge`.
  writeFileSync(join(out, HARNESS_LATE_FILE), "");
  const ticker = startHarnessTicker(undefined, undefined, (l) => appendFileSync(join(out, HARNESS_LATE_FILE), renderHarnessLate([l])));
  const end = await runUnit(unit, out);
  ticker.stop();
  const { v, text } = judgeAttempt(unit, out, exitOf(end), expected, packaged !== undefined ? " (packaged)" : part !== undefined ? ` (part ${part})` : "", end);
  finish(text, v.ok, out);
}
