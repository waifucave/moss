// Which machine runs which test files (CI's macOS minutes are the merge queue's bottleneck). Linux runs every test file
// but those that need macOS; the macOS job runs only what needs it:
//   *.darwin.test.ts   macOS through and through (Seatbelt, the Keychain, codesign, a macOS app bundle, Apple's VZ…):
//                      the macOS job only
//   a file importing packages/core/test/helpers/darwin-only.ts   mixed: its macOS tests are `darwinTest(…)` /
//                      `darwinDescribe(…)`, skipping on Linux; it runs on Linux AND on the macOS job
//   every other file   Linux only
//
//   bun scripts/platform-tests.ts --root <dir> [--cwd <dir>] --darwin | --not-darwin [--shard K/N] [--only-file <list>] [--config <json>]
//                                 [--check-known-failures] [--list] [--timeout <ms>] [--slowest <n>]
//
//   --root    where the test files are (relative to the repo root)
//   --cwd     where bun runs (default: the repo root; the core runs in packages/core, for its bunfig and its paths)
//   --shard   the K-th of N even parts of the list (by file, in path order), on either side: Linux's shards and macOS's
//   --only-file  run only the files a list names (one repo path per line; a line outside --root, or a file the side does not run, is left out).
//              The own run's one core job (scripts/ci/plan.ts --core-reads): the same checks, the same config; a list that leaves no file runs nothing and passes
//   --config  the root's reviewed lists (packages/core/test/platform-ci.json), paths relative to --root:
//               linuxKnownFailures   file → { owner, cause }: Linux product bugs, skipped by the Linux shards until fixed
//               linuxSkips           file → reason: a Linux file whose tests may skip (an opt-in fixture, another OS…)
//               runElsewhereFolders  folder/ → reason: a folder (a path ending in `/`) whose files no Linux shard runs: another workflow runs them on
//                                    their own runner (test/parity/*: .github/workflows/parity.yml), so a lane adds files there with no entry each
//               darwinGateAllowed    file → reason: a Linux file that names "darwin" near a test gate without gating
//   --check-known-failures   runs each known failure alone and fails if one now passes (the list only shrinks)
//   --timeout  bun's per-test timeout (`bun test --timeout`). CI passes 20 s: an overloaded runner (the merge queue's
//              Macs above all) took a 5 s-default test past 5129 ms and dropped a PR from the queue for it. Local runs
//              keep bun's 5 s, so a test that is slow for real still shows up there
//   --slowest  prints the N slowest tests of the run (from bun's JUnit report), so a test creeping toward the limit is
//              seen before it fails
//
// The files go to one `bun test` by path (`./…`, so bun takes each as a file, never a name filter). The run fails on
// bun's failure, an empty list, a missing or short "Ran N tests across M files" summary (a dropped file is a failure),
// and, with --config on Linux, on a skipped test or an empty file it can't account for (a macOS test left unmarked
// would otherwise run nowhere). A clear Bun crash (exit 133 or a signal, no summary) is re-run once.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Glob } from "bun";

export const DARWIN_SUFFIX = ".darwin.test.ts";
const TEST_GLOB = "**/*{.test,_test,.spec,_spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}";

export function isDarwinTest(path: string): boolean {
  return path.endsWith(DARWIN_SUFFIX);
}

/** The test files under `root` (relative to the repo root, with `/`), sorted, outside node_modules. */
export function testFiles(repoRoot: string, root: string): string[] {
  const out: string[] = [];
  for (const f of new Glob(TEST_GLOB).scanSync({ cwd: join(repoRoot, root), onlyFiles: true })) {
    const rel = `${root.replace(/\/$/, "")}/${f.split("\\").join("/")}`;
    if (rel.split("/").includes("node_modules")) continue;
    out.push(rel);
  }
  return out.sort();
}

/** Split by the file name alone: `darwin` the *.darwin.test.ts files, else the rest. */
export function select(files: readonly string[], darwin: boolean): string[] {
  return files.filter((f) => isDarwinTest(f) === darwin);
}

/**
 * Whether a test file's source gates tests on macOS: `"darwin"` (or `'darwin'`) in a file that also skips or
 * conditions tests (`.skipIf(`, `.if(`, `… ? test : …`, or an early `return` on `process.platform`). Such a test runs
 * nowhere once its file runs on Linux and the macOS job runs only marked files.
 */
export function gatesOnDarwin(source: string): boolean {
  if (!/["']darwin["']/.test(source)) return false;
  return /\.(skipIf|if|todoIf|runIf)\(/.test(source) || /\?\s*(test|describe|it)\s*:/.test(source) ||
    /if\s*\(\s*process\.platform\s*[!=]==?\s*["']darwin["']\s*\)\s*\{?\s*return/.test(source);
}

/** Whether a test file marks its macOS-only tests with the core's helper (packages/core/test/helpers/darwin-only.ts):
 *  such a file runs on Linux, its marked tests skipping there, and on the macOS job too. */
export function usesDarwinOnly(source: string): boolean {
  return /from\s+["'][^"']*helpers\/darwin-only["']/.test(source);
}

/** The macOS job's files: the *.darwin.test.ts ones and the mixed ones (`usesDarwinOnly`). */
export function macosFiles(files: readonly string[], read: (f: string) => string): string[] {
  return files.filter((f) => isDarwinTest(f) || usesDarwinOnly(read(f)));
}

/** The K-th (1-based) of N parts of `files`, dealt round-robin in path order. */
export function shardOf(files: readonly string[], k: number, n: number): string[] {
  return files.filter((_, i) => i % n === k - 1);
}

export interface PlatformCi {
  linuxKnownFailures: Record<string, { owner: string; cause: string }>;
  linuxSkips: Record<string, string>;
  /** folder prefix (ends in `/`, relative to the root) → reason: files under it run in another workflow, never in a Linux shard. */
  runElsewhereFolders: Record<string, string>;
  darwinGateAllowed: Record<string, string>;
}

export function parseConfig(text: string): PlatformCi {
  const c = JSON.parse(text) as Partial<PlatformCi>;
  const known = c.linuxKnownFailures ?? {};
  for (const [f, e] of Object.entries(known)) {
    if (typeof e?.owner !== "string" || e.owner === "" || typeof e.cause !== "string" || e.cause === "") throw new Error(`linuxKnownFailures["${f}"] needs an owner and a cause`);
  }
  for (const [k, v] of [["linuxSkips", c.linuxSkips ?? {}], ["runElsewhereFolders", c.runElsewhereFolders ?? {}], ["darwinGateAllowed", c.darwinGateAllowed ?? {}]] as const) {
    for (const [f, why] of Object.entries(v)) if (typeof why !== "string" || why === "") throw new Error(`${k}["${f}"] needs a reason`);
  }
  for (const f of Object.keys(c.runElsewhereFolders ?? {})) if (!f.endsWith("/")) throw new Error(`runElsewhereFolders["${f}"] must be a folder path ending in /`);
  return { linuxKnownFailures: known, linuxSkips: c.linuxSkips ?? {}, runElsewhereFolders: c.runElsewhereFolders ?? {}, darwinGateAllowed: c.darwinGateAllowed ?? {} };
}

/**
 * The reviewed lists against the tree (paths relative to the root): every listed file exists and runs on Linux, a
 * Linux file that gates on darwin is marked or reviewed, and no review is stale.
 */
export function configProblems(cfg: PlatformCi, linuxFiles: readonly string[], read: (f: string) => string): string[] {
  const problems: string[] = [];
  const linux = new Set(linuxFiles);
  for (const [k, list] of [["linuxKnownFailures", cfg.linuxKnownFailures], ["linuxSkips", cfg.linuxSkips], ["darwinGateAllowed", cfg.darwinGateAllowed]] as const) {
    for (const f of Object.keys(list)) if (!linux.has(f)) problems.push(`${k} lists ${f}, which is not a test file Linux runs (moved, renamed or marked .darwin?)`);
  }
  for (const dir of Object.keys(cfg.runElsewhereFolders)) {
    if (!linuxFiles.some((f) => f.startsWith(dir))) problems.push(`runElsewhereFolders lists ${dir}, which holds no test file: remove the entry`);
  }
  for (const f of linuxFiles) {
    const src = read(f);
    const gates = gatesOnDarwin(src) && !usesDarwinOnly(src);
    if (gates && !(f in cfg.darwinGateAllowed)) problems.push(`${f} gates tests on darwin but runs on Linux: name it *.darwin.test.ts, or mark its macOS tests with darwinTest/darwinDescribe (test/helpers/darwin-only.ts)`);
    if (!gates && f in cfg.darwinGateAllowed) problems.push(`darwinGateAllowed lists ${f}, which no longer looks like a darwin gate: remove the entry`);
  }
  return problems;
}

export interface FileResult { tests: number; skipped: number; failures: number }

/**
 * Per file, from bun's JUnit report: its top-level <testsuite> (two-space indent) totals. A `test.todo` is reported
 * as skipped (`<skipped message="TODO" />`) but is pending on every OS, not a Linux skip: it is left out of `skipped`.
 */
export function parseJunit(xml: string): Map<string, FileResult> {
  const out = new Map<string, FileResult>();
  for (const m of xml.matchAll(/^ {2}<testsuite ([^>]*?)(?:\/>|>([\s\S]*?)^ {2}<\/testsuite>)/gm)) {
    const attr = (name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(m[1]!)?.[1];
    const file = attr("file");
    if (file === undefined) continue;
    const todos = (m[2] ?? "").match(/<skipped message="TODO"/g)?.length ?? 0;
    const prev = out.get(file) ?? { tests: 0, skipped: 0, failures: 0 };
    out.set(file, { tests: prev.tests + Number(attr("tests") ?? 0), skipped: prev.skipped + Math.max(0, Number(attr("skipped") ?? 0) - todos), failures: prev.failures + Number(attr("failures") ?? 0) });
  }
  return out;
}

/**
 * Linux's skips and empty files against the reviewed lists: a file whose tests skipped (or that ran none) must mark its
 * macOS tests (`usesDarwinOnly`) or be in linuxSkips; a linuxSkips file in this run that skipped nothing is stale.
 * `ran` is per file relative to the root; `selected` the files given to bun.
 */
export function skipProblems(selected: readonly string[], ran: Map<string, FileResult>, cfg: PlatformCi, read: (f: string) => string): string[] {
  const problems: string[] = [];
  for (const f of selected) {
    const r = ran.get(f);
    const skipped = r === undefined || r.tests === 0 ? "ran no tests" : r.skipped > 0 ? `skipped ${r.skipped} of ${r.tests} tests` : undefined;
    const allowed = f in cfg.linuxSkips || usesDarwinOnly(read(f));
    if (skipped !== undefined && !allowed) problems.push(`${f} ${skipped} on Linux: mark its macOS tests (darwinTest/darwinDescribe or *.darwin.test.ts), or review the skip in linuxSkips`);
    if (skipped === undefined && f in cfg.linuxSkips) problems.push(`linuxSkips lists ${f}, which skipped nothing on Linux: remove the entry`);
  }
  return problems;
}

/** Whether a file lies under one of the config's run-elsewhere folders (no Linux shard runs it). */
export function runsElsewhere(file: string, cfg: PlatformCi): boolean {
  return Object.keys(cfg.runElsewhereFolders).some((dir) => file.startsWith(dir));
}

export function parseSummary(output: string): { tests: number; files: number } | null {
  const m = [...output.matchAll(/^Ran (\d+) tests? across (\d+) files?\./gm)].pop();
  return m ? { tests: Number(m[1]), files: Number(m[2]) } : null;
}

/**
 * One plain line per shard saying how it ended: bun's exit code and signal, the counts parsed from its summary and
 * its JUnit report, and each check that made the script itself exit non-zero. Print only: it decides nothing.
 */
export function endLine(side: string, r: { exitCode: number | null; signal?: string | null; output: string }, junit: Map<string, FileResult> | undefined, problems: readonly string[], scriptExit: number): string {
  const s = parseSummary(r.output);
  let counts = "no junit report";
  if (junit !== undefined) {
    let tests = 0, skipped = 0, failures = 0;
    for (const v of junit.values()) { tests += v.tests; skipped += v.skipped; failures += v.failures; }
    counts = `junit ${tests} tests, ${failures} failed, ${skipped} skipped`;
  }
  const why = problems.length === 0 ? "none (the script found nothing to fail)" : problems.join(" | ");
  return `platform-tests: ${side} ended: bun exit ${r.exitCode === null ? "none" : r.exitCode}, signal ${r.signal ?? "none"}; ${s === null ? "no summary line" : `summary ${s.tests} tests across ${s.files} files`}; ${counts}; checks that failed: ${why}; the script exits ${scriptExit}`;
}

/** What is wrong with a run of `expected` files (none means it passed). */
export function runProblems(exitCode: number | null, output: string, expected: number): string[] {
  const problems: string[] = [];
  if (expected === 0) problems.push("no test files were selected");
  if (exitCode !== 0) problems.push(`bun test exited ${exitCode ?? "on a signal"}`);
  const s = parseSummary(output);
  if (s === null) problems.push('bun printed no "Ran N tests across M files" summary');
  else if (s.files < expected) problems.push(`bun ran ${s.files} files, fewer than the ${expected} selected: files were dropped`);
  return problems;
}

/** A clear Bun crash: exit 133 or death by signal, and the summary line never appeared. */
export function isClearCrash(exitCode: number | null, output: string): boolean {
  return (exitCode === 133 || exitCode === null) && parseSummary(output) === null;
}

export interface Args {
  root: string;
  cwd: string | undefined;
  darwin: boolean;
  shard: { k: number; n: number } | undefined;
  onlyFile?: string | undefined;
  config: string | undefined;
  checkKnownFailures: boolean;
  list: boolean;
  timeoutMs: number | undefined;
  slowest: number;
}

export function parseArgs(argv: readonly string[]): Args {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${flag} takes a value`);
    return v;
  };
  const root = value("--root");
  const darwin = argv.includes("--darwin");
  const notDarwin = argv.includes("--not-darwin");
  if (root === undefined) throw new Error("platform-tests takes --root <dir>");
  if (darwin === notDarwin) throw new Error("platform-tests takes exactly one of --darwin and --not-darwin");
  const s = value("--shard");
  let shard: Args["shard"];
  if (s !== undefined) {
    const m = /^(\d+)\/(\d+)$/.exec(s);
    const k = Number(m?.[1]), n = Number(m?.[2]);
    if (!m || n < 1 || k < 1 || k > n) throw new Error(`--shard takes K/N with 1 <= K <= N, not ${s}`);
    shard = { k, n };
  }
  const count = (flag: string): number | undefined => {
    const v = value(flag);
    if (v === undefined) return undefined;
    if (!/^[1-9]\d*$/.test(v)) throw new Error(`${flag} takes a positive whole number, not ${v}`);
    return Number(v);
  };
  return {
    root, cwd: value("--cwd"), darwin, shard, onlyFile: value("--only-file"), config: value("--config"), checkKnownFailures: argv.includes("--check-known-failures"), list: argv.includes("--list"),
    timeoutMs: count("--timeout"), slowest: count("--slowest") ?? 0,
  };
}

/** The files of `files` (relative to `root`) that a list of repo paths names; a path outside the root names none. */
export function onlyNamed(files: readonly string[], listText: string, root: string): string[] {
  const prefix = `${root.replace(/\/$/, "")}/`;
  const named = new Set(listText.split("\n").map((l) => l.trim()).filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length)));
  return files.filter((f) => named.has(f));
}

/** The `n` slowest tests in a JUnit report, slowest first: seconds and `file > suite > name`. */
export function slowestTests(xml: string, n: number): Array<{ seconds: number; test: string }> {
  const out: Array<{ seconds: number; test: string }> = [];
  for (const m of xml.matchAll(/<testcase ([^>]*?)\/?>/g)) {
    const attr = (name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(m[1]!)?.[1];
    const seconds = Number(attr("time") ?? NaN);
    if (!Number.isFinite(seconds)) continue;
    const unescape = (t: string): string => t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    out.push({ seconds, test: [attr("file"), attr("classname"), attr("name")].filter((x) => x !== undefined && x !== "").map((x) => unescape(x!)).join(" > ") });
  }
  return out.sort((a, b) => b.seconds - a.seconds).slice(0, n);
}

interface Run { exitCode: number | null; signal?: string | null; output: string }

/** Runs one `bun test`, its output shown as it comes (a job that hangs says which file it was in) and kept for the checks below. */
function runBun(cwd: string, files: readonly string[], junit?: string, timeoutMs?: number, show = true): Promise<Run> {
  const args = ["test", ...(timeoutMs !== undefined ? ["--timeout", String(timeoutMs)] : []), ...(junit ? ["--reporter=junit", `--reporter-outfile=${junit}`] : []), ...files.map((f) => `./${f}`)];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const take = (to: NodeJS.WriteStream) => (d: Buffer) => { const t = d.toString("utf8"); output += t; if (show) to.write(t); };
    child.stdout.on("data", take(process.stdout));
    child.stderr.on("data", take(process.stderr));
    child.on("error", (e) => resolve({ exitCode: 1, output: `${output}${e.message}\n` }));
    child.on("close", (code, signal) => resolve({ exitCode: code, signal, output }));
  });
}

async function main(): Promise<number> {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = parseArgs(process.argv.slice(2));
  const cwd = join(repoRoot, args.cwd ?? ".");
  const rootAbs = join(repoRoot, args.root);
  // Every path below is relative to the root; bun is handed them relative to cwd.
  const fromRoot = (f: string): string => relative(rootAbs, join(repoRoot, f)).split("\\").join("/");
  const toCwd = (f: string): string => relative(cwd, join(rootAbs, f)).split("\\").join("/");
  const read = (f: string): string => readFileSync(join(rootAbs, f), "utf8");
  const all = testFiles(repoRoot, args.root).map(fromRoot);
  const cfg = args.config ? parseConfig(readFileSync(join(repoRoot, args.config), "utf8")) : undefined;
  const linuxAll = select(all, false);
  const problems: string[] = [];

  let files = args.darwin ? macosFiles(all, read) : linuxAll.filter((f) => !(cfg && (f in cfg.linuxKnownFailures || runsElsewhere(f, cfg))));
  if (!args.darwin && cfg) problems.push(...configProblems(cfg, linuxAll, read));
  if (args.shard) files = shardOf(files, args.shard.k, args.shard.n);
  if (args.onlyFile !== undefined) {
    files = onlyNamed(files, readFileSync(args.onlyFile, "utf8"), args.root);
    if (files.length === 0 && !args.list) {
      for (const p of problems) console.error(`platform-tests: ${p}`);
      console.log(`platform-tests: none of the files in ${args.onlyFile} is a ${args.darwin ? "macOS" : "Linux"} test file under ${args.root}: nothing to run`);
      return problems.length === 0 ? 0 : 1;
    }
  }
  if (args.list) {
    for (const f of files) console.log(f);
    return problems.length === 0 ? 0 : 1;
  }

  if (args.checkKnownFailures && cfg) {
    for (const [f, e] of Object.entries(cfg.linuxKnownFailures)) {
      if (!existsSync(join(rootAbs, f))) continue; // configProblems names it
      const r = await runBun(cwd, [toCwd(f)], undefined, args.timeoutMs, false);
      if (r.exitCode === 0) problems.push(`${f} now passes on Linux: remove it from linuxKnownFailures (owner ${e.owner})`);
      else console.log(`platform-tests: known Linux failure, still failing as listed: ${f} (owner ${e.owner}: ${e.cause})`);
    }
  }

  const side = `${args.darwin ? "macOS" : "Linux"}${args.shard ? ` shard ${args.shard.k}/${args.shard.n}` : ""}`;
  console.log(`platform-tests: ${files.length} test file(s) under ${args.root} for ${side}`);
  const tmp = mkdtempSync(join(tmpdir(), "platform-tests-"));
  let last: Run | undefined;
  let report: Map<string, FileResult> | undefined;
  try {
    const junit = (!args.darwin && cfg) || args.slowest > 0 ? join(tmp, "junit.xml") : undefined;
    let r = await runBun(cwd, files.map(toCwd), junit, args.timeoutMs);
    if (isClearCrash(r.exitCode, r.output)) {
      console.log(`::warning::bun crashed (${r.exitCode === null ? "a signal" : `exit ${r.exitCode}`}, no summary): re-running once`);
      r = await runBun(cwd, files.map(toCwd), junit, args.timeoutMs);
    }
    last = r;
    problems.push(...runProblems(r.exitCode, r.output, files.length));
    if (junit && existsSync(junit)) { try { report = parseJunit(readFileSync(junit, "utf8")); } catch { /* the line says there was no report */ } }
    if (junit && args.slowest > 0 && existsSync(junit)) {
      console.log(`platform-tests: the ${args.slowest} slowest tests of ${side}${args.timeoutMs !== undefined ? ` (the limit is ${args.timeoutMs / 1000} s)` : ""}:`);
      for (const t of slowestTests(readFileSync(junit, "utf8"), args.slowest)) console.log(`  ${t.seconds.toFixed(2).padStart(7)} s  ${t.test}`);
    }
    if (junit && !args.darwin && cfg) {
      if (!existsSync(junit)) problems.push("bun wrote no JUnit report");
      else {
        // JUnit names files relative to where bun ran; the lists name them relative to the root.
        const ran = new Map([...parseJunit(readFileSync(junit, "utf8"))].map(([f, v]) => [relative(rootAbs, join(cwd, f)).split("\\").join("/"), v]));
        problems.push(...skipProblems(files, ran, cfg, read));
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  for (const p of problems) console.error(`platform-tests: ${p}`);
  const code = problems.length === 0 ? 0 : 1;
  if (last !== undefined) console.log(endLine(side, last, report, problems, code));
  return code;
}

// exitCode, not exit(): a pipe takes the whole output (bun's report and summary) before the process ends.
if (import.meta.main) void main().then((code) => { process.exitCode = code; });
