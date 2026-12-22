// The line a run that ends early leaves behind: what ended it and in which step.
//
// A run that exits non-zero with no table and no failure line (an unhandled rejection whose text never reached the log, a
// process ended from outside, an exit on a path that printed nothing) read in CI as "FAIL (0/0 rows)" with no reason. This
// module is installed at the start of scripts/acceptance/run.ts (and of the unit's owner, scripts/ci/acceptance-unit.ts):
//   - an unhandled rejection or an uncaught exception writes ONE `acceptance: FAIL: ...` line, then ends the run non-zero
//     after the normal cleanup has had a bounded chance;
//   - an exit with a non-zero code, when no failure line and no table were written, writes `acceptance: ended with code ...`;
//   - every line written here goes out synchronously (fs.writeSync), so a pipe that is still draining at process.exit cannot
//     drop it.
// The owner's side (the process that waits for a unit's own run): `waitForRun` keeps the last lines the child wrote, and
// `describeEnd` says its exit code or signal and those lines when it ended without a rows table.
import type { ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";

/** How long a line's error text may be, and how many stack frames follow it. */
const MESSAGE_CUT = 400;
const FRAMES = 3;
/** The lines of a child's output kept for the owner's report, and where a long one is cut. */
export const LAST_LINES = 40;
export const LINE_CUT = 300;

/** Writes `text` to a file descriptor whole and before it returns: partial writes are continued, a full pipe (EAGAIN) is waited out
 *  for up to two seconds, and a descriptor that is closed is ignored. It never throws. */
export function writeSyncAll(fd: number, text: string): void {
  const buf = Buffer.from(text);
  let at = 0;
  let spins = 0;
  while (at < buf.length) {
    try {
      at += writeSync(fd, buf, at, buf.length - at);
      spins = 0;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EAGAIN" && spins++ < 200) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        continue;
      }
      return;
    }
  }
}

/** The two small files run.ts leaves in its --keep-logs folder for its owner (scripts/ci/acceptance-unit.ts), for a run that is ended from outside and writes no table:
 *  RUN_ROOT_FILE holds the path of the run's temp folder (the engines' homes and logs), written at the run's start; ROWS_JOURNAL holds one JSON line per recorded row, appended as it is recorded. */
export const RUN_ROOT_FILE = "run-root.txt";
export const ROWS_JOURNAL = "rows.jsonl";

let current: { n: number; name: string } | undefined;
let lastDone: { n: number; name: string } | undefined;
let written = false;

/** A step starts: the run is inside it until `stepDone`. */
export function stepStarts(n: number, name: string): void {
  current = { n, name };
}
/** A step's result was recorded: the run is between steps. */
export function stepDone(n: number, name: string): void {
  lastDone = { n, name };
  if (current !== undefined && current.n === n) current = undefined;
}
/** Some line that says why the run ended (a failure line, the table) is out, or about to be: the exit handler adds nothing then. */
export function noteWritten(): void {
  written = true;
}
/** Where the run is, in words: `step 178 "the link drop..."`, or the last step it finished when none has announced itself. */
export function whereWords(): string {
  const short = (s: string): string => s.replace(/\s+/g, " ").slice(0, 60);
  if (current !== undefined) return `step ${current.n} "${short(current.name)}"`;
  if (lastDone !== undefined) return `no step (after step ${lastDone.n} "${short(lastDone.name)}", the next had not announced itself)`;
  return "no step (before the first one)";
}

/** An error's own text for one line: its name and message (newlines folded, cut), then its first stack frames. */
export function errorText(reason: unknown): string {
  const fold = (s: string): string => s.replace(/\s+/g, " ").trim();
  if (reason instanceof Error) {
    const frames = (reason.stack ?? "").split("\n").filter((l) => /^\s+at /.test(l)).slice(0, FRAMES).map((l) => fold(l));
    return `${reason.name}: ${fold(reason.message).slice(0, MESSAGE_CUT)}${frames.length > 0 ? ` | ${frames.join(" | ")}` : ""}`;
  }
  return fold(typeof reason === "string" ? reason : (() => { try { return JSON.stringify(reason) ?? String(reason); } catch { return String(reason); } })()).slice(0, MESSAGE_CUT);
}

export interface InstallOptions {
  /** The line's start: `acceptance` for the run, `acceptance-unit` for its owner. */
  prefix?: string;
  /** The normal cleanup, given a bounded chance before the run ends after an unhandled error. */
  cleanup?: () => Promise<unknown> | unknown;
  cleanupCapMs?: number;
  /** The code the run ends with after an unhandled error (default 2, the code of "the run itself failed"). */
  fatalCode?: number;
}

let installed = false;

/** Installs the handlers; a second call does nothing. */
export function installExitLine(o: InstallOptions = {}): void {
  if (installed) return;
  installed = true;
  const prefix = o.prefix ?? "acceptance";
  const fatalCode = o.fatalCode ?? 2;
  const line = (text: string): void => writeSyncAll(2, `${prefix}: ${text}\n`);
  let fatal = false;
  const onFatal = (what: string) => (reason: unknown): void => {
    // A second failure while the cleanup runs only writes its line: the cleanup's own end or the cap ends the run.
    if (fatal) { line(`FAIL: a second ${what} while ending, in ${whereWords()}: ${errorText(reason)}`); return; }
    fatal = true;
    written = true;
    // Whatever ends the run from here on ends it non-zero.
    process.exitCode = fatalCode;
    line(`FAIL: ${what} in ${whereWords()}: ${errorText(reason)}`);
    let ended = false;
    const end = (): void => { if (!ended) { ended = true; process.exit(fatalCode); } };
    // The cleanup gets its chance, never longer than the cap; whatever it throws ends the run all the same.
    setTimeout(end, o.cleanupCapMs ?? 20_000);
    try { void Promise.resolve(o.cleanup?.()).then(end, end); } catch { end(); }
  };
  process.on("unhandledRejection", onFatal("unhandled rejection"));
  process.on("uncaughtException", onFatal("uncaught exception"));
  process.on("exit", (code) => {
    if (code === 0 || written) return;
    written = true;
    line(`ended with code ${code} in ${whereWords()} with no failure recorded`);
  });
}

/** Watches this process's own loop: a tick (every 500 ms, not holding the process open) that comes more than `lateMs` late writes one line, synchronously,
 *  with the step the run was in and the seconds the loop was held. A held loop answers nothing, the engine's app.ping included. Returns the stop. */
export function watchLoop(o: { prefix?: string; lateMs?: number; everyMs?: number; write?: (text: string) => void } = {}): () => void {
  const every = o.everyMs ?? 500;
  const late = o.lateMs ?? 2_000;
  const write = o.write ?? ((text: string): void => writeSyncAll(2, text));
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - last - every > late) write(`${o.prefix ?? "acceptance"}: this process's own loop was held ${((now - last) / 1000).toFixed(1)} s from ${new Date(last).toISOString()}, in ${whereWords()}\n`);
    last = now;
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}

/** The last `n` lines of a text, each cut at LINE_CUT characters, empty ones dropped. */
export function lastLinesOf(text: string, n = LAST_LINES): string[] {
  return text.split(/\r?\n/).filter((l) => l.trim() !== "").slice(-n).map((l) => (l.length > LINE_CUT ? `${l.slice(0, LINE_CUT)}…` : l));
}

/** The last lines a child wrote, kept as they stream (a line split over two chunks is joined). */
export class LineRing {
  private lines: string[] = [];
  private partial = "";
  constructor(private readonly max = LAST_LINES) {}
  push(chunk: string | Buffer): void {
    const parts = (this.partial + chunk.toString()).split(/\r?\n/);
    this.partial = parts.pop() ?? "";
    // A partial line that grows without a newline is kept cut, not whole.
    if (this.partial.length > LINE_CUT * 4) this.partial = this.partial.slice(0, LINE_CUT * 4);
    for (const l of parts) if (l.trim() !== "") this.lines.push(l.length > LINE_CUT ? `${l.slice(0, LINE_CUT)}…` : l);
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }
  last(): string[] {
    const tail = this.partial.trim() === "" ? [] : [this.partial.length > LINE_CUT ? `${this.partial.slice(0, LINE_CUT)}…` : this.partial];
    return [...this.lines, ...tail].slice(-this.max);
  }
}

export interface RunEnd {
  code: number | null;
  signal: string | null;
  /** The last lines it wrote (stdout and stderr, in the order they came). */
  last: string[];
}

/** Waits for a unit's own run (a child process): its output goes to `onData` as it streams and into a ring of the last lines; resolves
 *  when the child has closed (its output drained), with its exit code or signal and those lines. */
export function waitForRun(child: ChildProcess, o: { onStdout?: (b: Buffer) => void; onStderr?: (b: Buffer) => void; lines?: number } = {}): Promise<RunEnd> {
  const ring = new LineRing(o.lines ?? LAST_LINES);
  child.stdout?.on("data", (b: Buffer) => { ring.push(b); o.onStdout?.(b); });
  child.stderr?.on("data", (b: Buffer) => { ring.push(b); o.onStderr?.(b); });
  return new Promise<RunEnd>((done) => {
    child.on("error", (err) => { ring.push(`could not run: ${errorText(err)}\n`); });
    child.on("close", (code, signal) => done({ code, signal, last: ring.last() }));
  });
}

/** What to print when a unit's run ended non-zero (or by a signal) with no rows table: its exit code or signal and its last lines. */
export function describeEnd(end: RunEnd): string[] {
  const how = end.signal !== null ? `ended by signal ${end.signal}` : `exited with code ${end.code}`;
  return [`the unit's own run ${how} with no rows table; its last ${end.last.length} line(s):`, ...end.last.map((l) => `  ${l}`)];
}
