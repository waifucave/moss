// A round: what is tested of the joined version before it becomes lane-int/moss. Types of every part, the core tests the change can reach, every
// other part's tests, and the generated files. It ran on one Mac, a quarter of an hour of all its cores; `.github/workflows/round.yml` runs it on
// GitHub's machines instead, one leg each, and this script is both the list and the runner.
//
//   bun scripts/ci/round.ts --legs --base <commit>                     the matrix of round.yml
//   bun scripts/ci/round.ts --leg <name> --base <commit> --out <dir>   runs a leg: <dir>/results/<group>.json, <dir>/logs/<group>.log
//   bun scripts/ci/round.ts --collect <dir> --base <commit>            all legs' results as one report; fails when a group is red or MISSING
//
// The list is written once, here. A leg can't drop a group unseen: `--collect` asks for every group by name, and for every core test file that
// `coreFiles` names, whoever ran it.
import { spawn, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const M = "plugins/moss/plugins";
export const CORE_LEGS = 8;

export interface Group {
  name: string;
  cwd: string;
  /** Arguments for the pinned Bun. The core's groups get their files added. */
  args: string[];
  minutes: number;
  /** Which eighth of the core's files. */
  core?: number;
}

const types = (cwd: string): Group => ({ name: `types ${cwd}`, cwd, args: ["run", "typecheck"], minutes: 15 });
/** For a test that names no time of its own. A hosted Mac stands still for seconds now and then (reading the sources 5.3 s for 1, otool's first start 5.1,
 *  both 2026-12-26), and Bun's five seconds then fail a test that has nothing to do with time. One that times something has its own number. */
const PATIENT = ["--timeout", "30000"];
const tests = (cwd: string): Group => ({ name: cwd, cwd, args: ["test", ...PATIENT], minutes: 15 });
const core = (k: number): Group => ({ name: `c${k}`, cwd: "packages/core", args: ["test", ...PATIENT], minutes: 25, core: k });

export interface Leg {
  name: string;
  /** Types and nothing else need no Mac: a typecheck says the same on every system. */
  on: "mac" | "linux";
  /** How many of its groups at once. */
  jobs: number;
  groups: Group[];
}

export const LEGS: readonly Leg[] = [
  { name: "types-core", on: "linux", jobs: 1, groups: [types("packages/core")] },
  {
    name: "types-apps", on: "linux", jobs: 3,
    groups: [
      { name: "types scripts", cwd: ".", args: ["x", "--no-install", "tsc", "--noEmit", "-p", "scripts"], minutes: 15 },
      ...["packages/cli", "packages/protocol", "packages/plugin-sdk", "apps/desktop", "apps/moss", "plugins/vscode"].map(types),
    ],
  },
  { name: "types-plugins", on: "linux", jobs: 3, groups: ["conversation", "composer", "sidebar", "shell", "panel", "canvas", "settings"].map((p) => types(`${M}/${p}`)) },
  ...Array.from({ length: CORE_LEGS }, (_, k): Leg => ({ name: `core-${k}`, on: "mac", jobs: 1, groups: [core(k)] })),
  { name: "apps", on: "mac", jobs: 1, groups: ["apps/desktop", "apps/moss", "packages/cli", "packages/app-release"].map(tests) },
  {
    name: "parts", on: "mac", jobs: 1,
    groups: [
      ...["shell", "conversation", "composer", "sidebar", "panel", "canvas", "settings"].map((p) => tests(`${M}/${p}`)),
      ...["packages/protocol", "packages/plugin-sdk", "plugins/vscode", "scripts/ci", "scripts/acceptance"].map(tests),
      { name: "rename", cwd: "packages/core", args: ["test", ...PATIENT, "./test/rename"], minutes: 15 },
      { name: "site", cwd: "services/site", args: ["test", ...PATIENT], minutes: 15 },
      { name: "browser-view", cwd: `${M}/browser-view`, args: ["test", ...PATIENT], minutes: 15 },
      { name: "web", cwd: `${M}/web`, args: ["test", ...PATIENT], minutes: 15 },
      { name: "sign-in", cwd: `${M}/sign-in`, args: ["test", ...PATIENT], minutes: 15 },
      { name: "services", cwd: "scripts", args: ["test", ...PATIENT, "./services", "./platform-tests.test.ts"], minutes: 15 },
      // (what `protocol:generate` calls through pnpm, which a runner has not got)
      { name: "generate", cwd: "packages/protocol", args: ["run", "generate"], minutes: 10 },
    ],
  },
];

/**
 * The legs for a change with this many core test files. A Mac is waited for longer (up to ten minutes, 2026-12-26) than a small eighth takes (one or
 * two), so a small change puts four eighths on each of two Macs, a middling one two on each of four.
 */
export function legsFor(coreFileCount: number): Leg[] {
  const macs = coreFileCount <= 300 ? 2 : coreFileCount <= 600 ? 4 : CORE_LEGS;
  const cores = LEGS.filter((l) => l.groups[0]!.core !== undefined);
  const together = Array.from({ length: macs }, (_, m): Leg => {
    const mine = cores.filter((_, k) => k % macs === m);
    return { name: `core-${mine.map((l) => l.groups[0]!.core).join("")}`, on: "mac", jobs: 1, groups: mine.flatMap((l) => l.groups) };
  });
  return [...LEGS.filter((l) => !cores.includes(l)), ...together];
}

export const GROUPS: readonly Group[] = LEGS.flatMap((leg) => leg.groups);

/** Always run: a change nobody names in an import can still break them. */
const ALWAYS = ["packages/core/test/main-thread", "packages/core/test/settings-list", "packages/core/test/approvals", "packages/core/test/projector",
  "packages/core/src/registry/tests/build-macros.test.ts", "packages/core/test/hook-shim-exemption.test.ts"];
/** Built or live programs: GitHub's own jobs run these, a round never has. */
const NOT_HERE = /e2e\.test|live\.test|links\/tests\/back-soon/;

/**
 * The core's test files for a change, relative to packages/core: those that read, import or sit beside a changed file (plan.ts --core-reads), the
 * tests of every changed folder of src, the changed tests themselves, and ALWAYS.
 */
export function coreFiles(changed: readonly string[], reads: readonly string[], list: (path: string) => string[]): string[] {
  const isTest = (f: string) => f.startsWith("packages/core/") && f.endsWith("test.ts");
  const folders = new Set(changed.filter((f) => f.startsWith("packages/core/src/")).map((f) => dirname(f).replace(/\/tests$/, "").replace(/\/testing$/, "")));
  folders.delete("packages/core/src");
  const beside = [...folders].flatMap((d) => [...list(`${d}/tests`), ...list(d.replace("packages/core/src", "packages/core/test"))]);
  const all = new Set([...beside, ...changed, ...reads, ...ALWAYS.flatMap(list)].filter((f) => isTest(f) && !NOT_HERE.test(f)));
  return [...all].sort().map((f) => `./${f.slice("packages/core/".length)}`);
}
export const shareOf = (files: readonly string[], k: number): string[] => files.filter((_, i) => i % CORE_LEGS === k);

const lines = (text: string): string[] => text.split("\n").map((l) => l.trim()).filter(Boolean);
const run = (cmd: string, args: string[]): string[] => lines(execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] }));
/** A plan or a git that fails throws here. An empty list never passes as "nothing to run": ALWAYS is never empty. */
export function filesFor(base: string): string[] {
  const changed = run("git", ["diff", "--name-only", "--diff-filter=d", base, "HEAD"]);
  const reads = run(process.execPath, ["scripts/ci/plan.ts", "--core-reads", "--base", base]);
  const files = coreFiles(changed, reads, (path) => run("git", ["ls-files", "--", path]));
  if (files.length < 20) throw new Error(`round: only ${files.length} core test files. The ones that always run are more than that.`);
  return files;
}

export interface Result { group: string; exit: number; pass: number; skip: number; fail: number; failed: string[]; seconds: number; files?: string[] }
const fileName = (group: string) => group.replace(/[^A-Za-z0-9-]+/g, "_");

export function resultOf(group: string, exit: number, log: string, seconds: number, files?: string[]): Result {
  const count = (word: string) => [...log.matchAll(new RegExp(`^\\s*(\\d+) ${word}\\b`, "gm"))].reduce((n, m) => n + Number(m[1]), 0);
  const failed = [...new Set(lines(log).filter((l) => l.startsWith("(fail)") || /error TS\d/.test(l)))].slice(0, 25).map((l) => l.slice(0, 300));
  return { group, exit, pass: count("pass"), skip: count("skip"), fail: count("fail"), failed, seconds, ...(files ? { files } : {}) };
}

async function runGroup(group: Group, out: string, files: readonly string[]): Promise<Result> {
  const mine = group.core === undefined ? undefined : shareOf(files, group.core);
  // Each group has a home of its own, as in the local round: nothing of the machine's user is read.
  const home = mkdtempSync(join(process.env.RUNNER_TEMP ?? "/tmp", "round-"));
  const log = join(out, "logs", `${fileName(group.name)}.log`);
  const fd = openSync(log, "w");
  const began = Date.now();
  const bun = join(ROOT, "scripts/pinned-bun");
  const child = spawn(bun, [...group.args, ...(mine ?? [])], {
    cwd: join(ROOT, group.cwd), stdio: ["ignore", fd, fd], detached: true,
    env: { ...process.env, HOME: home, MOSS_HOME: join(home, ".moss"),
      // (one pinned Bun for all groups: a fresh home would fetch it again)
      ...(process.env.RUNNER_TEMP ? { MOSS_BUN_CACHE: join(process.env.RUNNER_TEMP, "moss-bun") } : {}), NODE_OPTIONS: "--max-old-space-size=6144" },
  });
  const late = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* over */ } }, group.minutes * 60_000);
  const exit = await new Promise<number>((done) => {
    child.on("error", () => done(127));
    child.on("exit", (code) => done(code ?? 137));
  });
  clearTimeout(late);
  closeSync(fd);
  const result = resultOf(group.name, exit, readFileSync(log, "utf8"), Math.round((Date.now() - began) / 1000), mine);
  writeFileSync(join(out, "results", `${fileName(group.name)}.json`), JSON.stringify(result));
  return result;
}

const sentence = (r: Result) => `${r.group} exit ${r.exit}  ${r.pass} pass  ${r.fail} fail  ${r.skip} skip  ${r.seconds} s`;

/** The report of all legs, and why it isn't green. */
export function collect(results: readonly Result[], files: readonly string[]): { report: string[]; wrong: string[] } {
  const by = new Map(results.map((r) => [r.group, r]));
  const wrong: string[] = [];
  const report: string[] = [];
  for (const group of GROUPS) {
    const r = by.get(group.name);
    if (!r) { wrong.push(`${group.name}: no result, so it has not run`); report.push(`${group.name} exit 1 MISSING`); continue; }
    report.push(sentence(r), ...r.failed);
    if (r.exit !== 0 || r.fail > 0) wrong.push(`${group.name}: red`);
    else if (group.args[0] === "test" && r.pass === 0) wrong.push(`${group.name}: green, but not one test ran`);
  }
  const ran = new Set(results.flatMap((r) => r.files ?? []));
  const left = files.filter((f) => !ran.has(f));
  if (left.length > 0) wrong.push(`${left.length} core test files ran nowhere: ${left.slice(0, 5).join(", ")}`);
  return { report, wrong };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string) => { const i = argv.indexOf(name); return i < 0 ? "" : (argv[i + 1] ?? ""); };
  const need = (name: string) => { const v = flag(name); if (v === "" || v.startsWith("--")) { console.error(`round: ${name} is missing`); process.exit(2); } return v; };
  if (argv.includes("--legs")) console.log(JSON.stringify(legsFor(filesFor(need("--base")).length).map(({ name, on }) => ({ name, on }))));
  else if (argv.includes("--leg")) {
    const name = need("--leg");
    const leg = [2, 4, CORE_LEGS].flatMap((n) => legsFor(n * 150)).find((l) => l.name === name);
    if (!leg) { console.error(`round: no leg ${flag("--leg")}`); process.exit(2); }
    const out = resolve(need("--out"));
    for (const d of ["results", "logs"]) mkdirSync(join(out, d), { recursive: true });
    const files = leg.groups.some((g) => g.core !== undefined) ? filesFor(need("--base")) : [];
    const queue = [...leg.groups];
    let red = 0;
    await Promise.all(Array.from({ length: leg.jobs }, async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        const r = await runGroup(g, out, files);
        console.log([sentence(r), ...r.failed].join("\n"));
        if (r.exit !== 0 || r.fail > 0) { red++; console.log(lines(readFileSync(join(out, "logs", `${fileName(g.name)}.log`), "utf8")).slice(-60).join("\n")); }
      }
    }));
    const changed = run("git", ["status", "--porcelain"]);
    if (changed.length > 0) { red++; console.log(`the tree is not clean afterwards:\n${changed.slice(0, 20).join("\n")}`); }
    process.exit(red === 0 ? 0 : 1);
  } else if (argv.includes("--collect")) {
    const dir = resolve(need("--collect"));
    const results = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Result) : [];
    const { report, wrong } = collect(results, filesFor(need("--base")));
    console.log(report.join("\n"));
    for (const w of wrong) console.log(`::error::${w}`);
    console.log(wrong.length === 0 ? `ROUND GREEN: ${GROUPS.length} groups` : `ROUND RED: ${wrong.length} of ${GROUPS.length} groups`);
    process.exit(wrong.length === 0 ? 0 : 1);
  } else { console.error("round: --legs, --leg <name> or --collect <dir>"); process.exit(2); }
}
