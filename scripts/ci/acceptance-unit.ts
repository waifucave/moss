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
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MEASURED_ON_MAC_ONLY, MEASURED_ROWS } from "../acceptance/measured";
import { NOT_ON_LINUX, NOT_ON_LINUX_ROWS, NOT_ON_MAC, NOT_ON_MAC_ROWS, NOT_ON_WINDOWS_MARK } from "../acceptance/not-on-linux";
import { LIVE_FOLDERS_NOT_SET_UP, MOUNT_STEPS, PACKAGED_COMPUTERS_STEPS, packagedComputers } from "../acceptance/mount-step";
/** The engine's own words when it refuses MOSS's coding agent on Windows (packages/core/src/agents/sandbox/in-process.ts `notAvailableHere`). */
const NOT_ON_WINDOWS_NOTICE = "isn't available on Windows yet";
import { expandUnitIds, units, type UnitId } from "../acceptance/shards";
import { describeEnd, installExitLine, noteWritten, waitForRun, writeSyncAll, type RunEnd } from "../acceptance/exit-line";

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

/** The verdict over a finished run: its exit code, its table (stdout), its progress (stderr) and the kept logs' text. */
export function judge(input: { exit: number; table: string; progress: string; logs: readonly { file: string; text: string }[]; expected?: readonly string[]; end?: RunEnd }): Verdict {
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
  // run.ts exits 1 for a row it could not pass: with every such row listed as not on Windows, that exit is already said.
  const exitProblem = `run.ts exited ${input.exit}`;
  const unexplainedRows = problems.filter((p) => p !== exitProblem).length > 0 || failed.length > 0;
  if (notWin.length > 0 && !unexplainedRows) problems.splice(problems.indexOf(exitProblem) >= 0 ? problems.indexOf(exitProblem) : problems.length, 1);
  // A run that ended without a rows table says how it ended and what it wrote last: "FAIL (0/0 rows)" alone names no cause.
  const ending = rows.length === 0 && input.end !== undefined && (input.end.signal !== null || input.end.code !== 0) ? describeEnd(input.end) : [];
  return { ok: problems.length === 0, problems, rows: rows.length, passed: rows.filter((r) => r.status === "PASS").length - macOnly.length - notLinux.length - notMac.length - markedWin - notSetUp.length, macOnly, ...(notMac.length > 0 ? { notOnMac: notMac } : {}), ...(notSetUp.length > 0 ? { liveFoldersNotSetUp: notSetUp } : {}), ...(notLinux.length > 0 ? { notOnLinux: notLinux } : {}), ...(notWin.length > 0 ? { notOnWindows: notWin } : {}), failed, ...(ending.length > 0 ? { ending } : {}) };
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
    ...(v.macOnly.length > 0 ? ["", ...v.macOnly.map((m) => `- measured on the Mac only: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnLinux ?? []).length > 0 ? ["", ...v.notOnLinux!.map((m) => `- not on Linux: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnMac ?? []).length > 0 ? ["", ...v.notOnMac!.map((m) => `- not on macOS: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason}`)] : []),
    ...((v.notOnWindows ?? []).length > 0 ? ["", ...v.notOnWindows!.map((m) => `- not on Windows: row ${m.n} "${m.name.slice(0, 100)}": ${m.reason.slice(0, 200)}`)] : []),
    ...((v.liveFoldersNotSetUp ?? []).length > 0 ? ["", ...v.liveFoldersNotSetUp!.map((m) => `- live folders not set up in this job: row ${m.n} "${m.name.slice(0, 100)}"`)] : []),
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

/** One attempt's files judged: its verdict and its report. */
function judgeAttempt(unit: string, out: string, exit: number, expected: readonly string[] | undefined, label: string, end?: RunEnd): { v: Verdict; text: string } {
  const table = existsSync(join(out, "table.txt")) ? readFileSync(join(out, "table.txt"), "utf8") : "";
  const progress = existsSync(join(out, "progress.txt")) ? readFileSync(join(out, "progress.txt"), "utf8") : "";
  const logs = keptLogs(join(out, "logs"));
  const v = judge({ exit, table, progress, logs, ...(expected !== undefined ? { expected } : {}), ...(end !== undefined ? { end } : {}) });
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
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => relay(sig));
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
  const expected = packaged !== undefined ? [...PACKAGED_COMPUTERS_STEPS] : known.filter((u) => parts.includes(u.id)).flatMap((u) => u.rows);
  const out = resolve(outArg);
  mkdirSync(out, { recursive: true });
  installExitLine({ prefix: "acceptance-unit", fatalCode: 1 });
  const end = await runUnit(unit, out);
  const { v, text } = judgeAttempt(unit, out, exitOf(end), expected, packaged !== undefined ? " (packaged)" : "", end);
  finish(text, v.ok, out);
}
