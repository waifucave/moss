// What a run of ci.yml starts: its jobs, their matrix legs and the macOS runners among them, for a set of changed files and an
// event, read from the workflow's own `if` and `strategy` (nothing is listed here twice). Used to size a run before it starts
// (`scripts/ci/lane start` prints it), to count what a lane's run would have cost, and by scripts/ci-changes.test.ts to hold the
// areas to the jobs behind them.
//
//   bun scripts/ci/plan.ts [--base <rev> | --all | --files a,b] [--event workflow_dispatch|push|pull_request|merge_group] [--only all|acceptance|acceptance-linux] [--list]
//                          [--own [--areas a,b] [--units u,v] [--at-once]]
//   bun scripts/ci/plan.ts --core-reads (--base <rev> | --files a,b)
//                                   the core test files an own run's one `core · linux` job runs (corelinux_reads): ownTests' core files that Linux runs,
//                                   one repo path per line
//   bun scripts/ci/plan.ts --tests [--base <rev> | --files a,b] [--run]
//                                   the LOCAL half of an own run: the test files that read, import or sit beside a changed file, by the job
//                                   that runs them and its systems; --run runs the ones this system runs, one bun at a time (ownTests below)
//
// Prints the checks and the macOS runners the run would start; `--list` also names every job. `--own` sizes a lane's OWN run (ci-changes.ts
// ownAreasFor: `scripts/ci/lane start`'s default) and prints its scope line; `--areas` and `--units` are what the lane names.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { ownersOf, readsOf, runsOnMacos, tracked } from "./test-reads";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { acceptanceUnits, alsoDispatchFor, areasFor, CI_AREA_NAMES, OWN_OUTPUTS, ownAreasFor, ownScopeOf, type CiArea, type OwnScope, type ReadFile } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import type { Texts } from "./mac-jobs";
import { partsOf, sensitiveParts } from "./short-first";

export type PlanEvent = "pull_request" | "merge_group" | "workflow_dispatch" | "push";

interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  uses?: string;
  "runs-on"?: string;
  strategy?: { matrix?: Record<string, unknown> };
}

export interface PlannedJob {
  id: string;
  /** The checks it starts: one per matrix leg. */
  checks: number;
  macos: number;
  windows: number;
}

export interface Plan {
  jobs: PlannedJob[];
  /** Display names, one per selected matrix leg (including calls to other workflows). */
  names: string[];
  /** Jobs the run leaves out (skipped: they start no runner). */
  skipped: string[];
  checks: number;
  macos: number;
  windows: number;
}

const ROOT = resolve(import.meta.dir, "..", "..");

export function readWorkflow(file = "ci.yml", root = ROOT): { jobs: Record<string, Job> } {
  return Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { jobs: Record<string, Job> };
}

/** Evaluate one job `if` over the few forms ci.yml uses; an atom it does not know throws, so a new form fails a test instead of
 *  silently running or skipping a job. */
export function evaluate(cond: string | undefined, ctx: { event: PlanEvent; only: string; areas: Record<string, boolean | string>; units?: readonly string[]; mac?: MacPart }): boolean {
  if (cond === undefined) return true;
  const text = cond.trim().replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");
  const tokens = text.match(/contains\(fromJSON\(needs\.changes\.outputs\.(?:mac_units \|\| needs\.changes\.outputs\.)?acceptance_units\),\s*'[^']*'\)|!contains\(needs\.changes\.outputs\.mac_off,\s*'[^']*'\)|!cancelled\(\)|\(|\)|&&|\|\||always\(\)|[A-Za-z_.-]+\s*(?:==|!=)\s*'[^']*'/g) ?? [];
  if (tokens.join("").replace(/\s/g, "") !== text.replace(/\s/g, "")) throw new Error(`plan: cannot read the condition ${JSON.stringify(cond)}`);
  let at = 0;
  const atom = (t: string): boolean => {
    if (t === "always()") return true;
    // A job of one acceptance unit (the computers unit's packaged form): it runs when the run's units name it.
    const unit = /^contains\(fromJSON\(needs\.changes\.outputs\.(mac_units \|\| needs\.changes\.outputs\.)?acceptance_units\),\s*'([^']*)'\)$/.exec(t);
    if (unit !== null) return (unit[1] !== undefined ? ctx.mac?.units ?? ctx.units ?? [] : ctx.units ?? []).includes(unit[2]!);
    // A Mac job an own run left out (scripts/ci/mac-jobs.ts); no other run prints the list.
    const off = /^!contains\(needs\.changes\.outputs\.mac_off,\s*'([^']*)'\)$/.exec(t);
    if (off !== null) return !(ctx.mac?.off ?? []).includes(off[1]!);
    // The Mac jobs ask `!cancelled()` (so a skipped need does not skip them) and that no quick Linux job they wait for failed: a plan models a run in which every job passed.
    if (t === "!cancelled()") return true;
    const m = /^([A-Za-z_.-]+)\s*(==|!=)\s*'([^']*)'$/.exec(t)!;
    const left = m[1]!;
    let value: string;
    if (left === "github.event_name") value = ctx.event;
    else if (left === "github.event.inputs.only") value = ctx.event === "workflow_dispatch" ? ctx.only : "";
    else if (/^needs\.[a-z-]+\.result$/.test(left)) value = "success";
    else if (left === "needs.changes.outputs.mac_units") value = ctx.mac === undefined ? "" : JSON.stringify(ctx.mac.units);
    else if (left.startsWith("needs.changes.outputs.")) value = String(ctx.areas[left.slice("needs.changes.outputs.".length)] ?? "");
    else throw new Error(`plan: cannot read ${left} in ${JSON.stringify(cond)}`);
    return m[2] === "==" ? value === m[3] : value !== m[3];
  };
  const primary = (): boolean => {
    const t = tokens[at++]!;
    if (t === "(") { const v = or(); at++; return v; }
    return atom(t);
  };
  const and = (): boolean => { let v = primary(); while (tokens[at] === "&&") { at++; const r = primary(); v = v && r; } return v; };
  const or = (): boolean => { let v = and(); while (tokens[at] === "||") { at++; const r = and(); v = v || r; } return v; };
  return or();
}

/** What an own run takes on Macs (ci-changes.ts OwnScope.mac). */
export interface MacPart { off: readonly string[]; units: readonly string[] }

/** A matrix's include: the list, or one expression over two lists, the first for an own run that leaves the job's Mac leg out (or takes the macOS job in
 *  one leg). Any other form throws. */
function includeOf(include: unknown, mac: MacPart | undefined): Array<Record<string, unknown>> {
  if (typeof include !== "string") return Array.isArray(include) ? (include as Array<Record<string, unknown>>) : [];
  const m = /^\$\{\{\s*fromJSON\(contains\(needs\.changes\.outputs\.mac_off, '([a-z-]+)'\) && '(\[[^']*\])' \|\| '(\[[^']*\])'\)\s*\}\}$/.exec(include.trim());
  if (m === null) throw new Error(`plan: cannot read the matrix include ${JSON.stringify(include)}`);
  return JSON.parse((mac?.off ?? []).includes(m[1]!) ? m[2]! : m[3]!) as Array<Record<string, unknown>>;
}

/** Every leg of a matrix's include in the runs that leave none out (for the tests that read a job's machines). */
export const fullInclude = (include: unknown): Array<Record<string, unknown>> => includeOf(include, undefined);

/** A matrix selected by a changes output or by a particular manual run's inputs. Any other form throws. */
function fromJson(text: string, areas: Record<string, boolean | string>): unknown[] {
  const manual = /^\$\{\{\s*fromJSON\(inputs\.only == '([^']+)' && inputs\.why == '([^']+)' && '(\[[^']*\])' \|\| '(\[[^']*\])'\)\s*\}\}$/.exec(text.trim());
  if (manual) return JSON.parse(areas["inputs.only"] === manual[1] && areas["inputs.why"] === manual[2] ? manual[3]! : manual[4]!) as unknown[];
  const m = /^\$\{\{\s*fromJSON\(needs\.changes\.outputs\.([a-z_]+) == 'true' && '(\[[^']*\])' \|\| '(\[[^']*\])'\)\s*\}\}$/.exec(text.trim());
  if (m === null) throw new Error(`plan: cannot read the matrix axis ${JSON.stringify(text)}`);
  return JSON.parse(String(areas[m[1]!] ?? "") === "true" ? m[2]! : m[3]!) as unknown[];
}

/** GitHub's display name for a leg, including the two computed labels in ci.yml and GitHub's cut for long names. */
function legName(template: string, row: Record<string, unknown>, areas: Record<string, boolean | string>): string {
  const name = template.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key: string) => String(row[key]))
    .replace("${{ needs.changes.outputs.corelinux_reads == 'true' && 'the tests that read the change' || format('{0}/3', matrix.shard) }}",
      String(areas.corelinux_reads) === "true" ? "the tests that read the change" : `${row.shard}/3`)
    .replace("${{ matrix.unit == 'computers' && ' (engines from source, the launcher installed as the deb installs it)' || '' }}",
      row.unit === "computers" ? " (engines from source, the launcher installed as the deb installs it)" : "");
  return name.length > 99 ? name.slice(0, 96) + "..." : name;
}

/** Expand each matrix once for both the runner counts and the list of expected checks. */
function legs(job: Job, units: readonly string[], areas: Record<string, boolean | string> = {}, mac?: MacPart, prefix = "") {
  const runsOn = typeof job["runs-on"] === "string" && !job["runs-on"].includes("${{") ? job["runs-on"] : "";
  const matrix = job.strategy?.matrix;
  let rows: Record<string, unknown>[] = [{}];
  if (matrix !== undefined) {
    const axes = Object.entries(matrix).filter(([k]) => k !== "include" && k !== "exclude");
    if (axes.length === 0) rows = includeOf(matrix.include, mac);
    for (const [k, v] of axes) {
      const values = typeof v === "string" ? (k === "unit" ? (v.includes("mac_units") ? mac?.units ?? units : units) : fromJson(v, areas)) : v as unknown[];
      rows = rows.flatMap((row) => values.map((value) => ({ ...row, [k]: value })));
    }
  }
  return rows.map((row) => ({ runner: String(row.runner ?? runsOn), name: legName(prefix + job.name, row, areas) }));
}

/** Whether a job of windows-fence.yml runs with these inputs: its condition is a row of `inputs.… != …`, all of them asked. */
function fenceJobRuns(cond: string, inputs: { only: string; skipE2e: boolean; skipUsers?: boolean; skipArm64?: boolean }): boolean {
  if (inputs.skipE2e && cond.includes("inputs.skip_e2e != true")) return false;
  if (inputs.skipUsers === true && cond.includes("inputs.skip_users != true")) return false;
  if (inputs.skipArm64 === true && cond.includes("inputs.skip_arm64 != true")) return false;
  return ![...cond.matchAll(/inputs\.only != '([a-z0-9]+)'/g)].some((m) => m[1] === inputs.only);
}

/** What the run starts for `areas` (and the acceptance `units`), on `event`. */
export function planFor(areas: Record<CiArea, boolean> & Partial<Record<string, boolean>>, units: readonly string[], event: PlanEvent, only = "all", root = ROOT, mac?: MacPart, why = ""): Plan {
  const wf = readWorkflow("ci.yml", root);
  const ctx = { event, only, areas: { ...areas } as Record<string, boolean | string>, units, ...(mac !== undefined ? { mac } : {}) };
  for (const [k, v] of Object.entries(ctx.areas)) ctx.areas[k] = String(v);
  if (event === "workflow_dispatch") {
    ctx.areas["inputs.only"] = only;
    ctx.areas["inputs.why"] = why;
  }
  const jobs: PlannedJob[] = [];
  const names: string[] = [];
  const skipped: string[] = [];
  for (const [id, job] of Object.entries(wf.jobs)) {
    if (!evaluate(job.if, ctx)) { skipped.push(id); continue; }
    let checks: ReturnType<typeof legs>;
    if (job.uses !== undefined) {
      // A workflow this one calls: its jobs are this job's checks. An own run calls parity twice, its macOS leg by itself (`legs`).
      const legsIn = id === "parity-mac" ? "mac" : id === "parity" && String(ctx.areas.own) === "true" ? "no-mac" : "";
      const called = readWorkflow(job.uses.replace(/^\.\/\.github\/workflows\//, ""), root);
      // What ci.yml passes the Windows fence's workflow: the guard takes its setup and end-to-end jobs alone, which the ordinary call then leaves to it;
      // in an own run the Windows consumers can request just the two unit runners.
      const fence = id === "windows-fence-guard" ? { only: "e2e", skipE2e: false }
        : id === "windows-fence" ? { only: areas.windows_suite === false ? "unit" : "", skipE2e: String(ctx.areas.fenceguard) === "true" || areas.windows_users === false, skipUsers: areas.windows_users === false, skipArm64: areas.windows_arm === false } : undefined;
      const rows = Object.values(called.jobs).filter((j) => legsIn === "" || !(j.if ?? "").includes(`inputs.legs != '${legsIn}'`)).filter((j) => fence === undefined || fenceJobRuns(j.if ?? "", fence))
        // (parity's rows on Windows' fence start on a push to a rows branch alone, never when ci.yml calls it)
        .filter((j) => !(j.if ?? "").includes("github.event_name == 'push' && startsWith(github.ref, 'refs/heads/lane/"));
      checks = rows.flatMap((j) => legs(j, units, ctx.areas, mac, `${job.name} / `));
    } else checks = legs(job, units, ctx.areas, mac);
    names.push(...checks.map((c) => c.name));
    jobs.push({ id, checks: checks.length, macos: checks.filter((c) => c.runner.startsWith("macos")).length, windows: checks.filter((c) => c.runner.startsWith("windows")).length });
  }
  const sum = (f: (j: PlannedJob) => number) => jobs.reduce((n, j) => n + f(j), 0);
  return { jobs, names, skipped, checks: sum((j) => j.checks), macos: sum((j) => j.macos), windows: sum((j) => j.windows) };
}

/** The plan of a lane's OWN run for the files changed (ci-changes.ts ownAreasFor; `read` gives a changed file's text, by default the
 *  working tree's), with the areas and units the lane names. */
export function planForOwn(changed: readonly string[] | undefined, opts: { read?: ReadFile; force?: readonly string[]; units?: readonly string[]; parked?: readonly string[] | "all"; root?: string; texts?: Texts; atOnce?: boolean } = {}): Plan & { areas: CiArea[]; units: string[]; own: OwnScope } {
  const root = opts.root ?? ROOT;
  const read: ReadFile = opts.read ?? ((p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return undefined; } });
  const own = ownAreasFor(changed, { read, root, ...(opts.force !== undefined ? { force: opts.force } : {}), ...(opts.units !== undefined ? { units: opts.units } : {}), ...(opts.parked !== undefined ? { parked: opts.parked } : {}), ...(opts.texts !== undefined ? { texts: opts.texts } : {}) });
  const outputs = Object.fromEntries(OWN_OUTPUTS.map((o) => [o, own.outputs[o]]));
  return { ...planFor({ ...own.areas, ...outputs, at_once: opts.atOnce === true }, own.units, "workflow_dispatch", "all", root, own.mac), areas: CI_AREA_NAMES.filter((a) => own.areas[a]), units: own.units, own };
}

/** A test file a change reaches, why, the job that runs it and that job's systems. */
export interface OwnTest { test: string; why: string; job: string; os: Array<"linux" | "macos" | "windows"> }

const JOB_OF: Readonly<Record<string, { job: string; os: OwnTest["os"] }>> = {
  scripts: { job: "scripts · linux", os: ["linux"] }, scriptsmac: { job: "macOS (scripts)", os: ["macos"] },
  corelinux: { job: "core · linux", os: ["linux"] }, core: { job: "macOS (core)", os: ["macos"] }, link: { job: "link", os: ["linux", "windows", "macos"] },
  cli: { job: "cli", os: ["linux", "windows", "macos"] }, extension: { job: "test · winter-for-chrome", os: ["linux"] }, workspaces: { job: "workspaces", os: ["linux", "macos", "windows"] },
};

/** The tests a change reaches, for a lane to run on its own machine before its own run (the LOCAL half of `own`): every tracked test file that
 *  READS a changed path (scripts/ci/test-reads.ts: its path literals and joins), IMPORTS a changed file directly (a relative import), or SITS
 *  BESIDE one (the same folder, its `test/` or `tests/` folder, or the package's `test/` folder of the same sub-path), and every changed test.
 *  It does not see a test that reaches a changed file through another module (an import of an import), nor a path assembled at run time. */
export function ownTests(changed: readonly string[], root = ROOT): OwnTest[] {
  const t = tracked(root);
  const isTest = (f: string) => /\.(?:test|proof)\.[cm]?[jt]sx?$/.test(f);
  const changedSet = new Set(changed);
  const near = new Set<string>();
  for (const c of changed) {
    const d = dirname(c);
    near.add(`${d}/`); near.add(`${d}/test/`); near.add(`${d}/tests/`);
    // packages/x/src/a/b.ts -> packages/x/test/a/
    const m = /^((?:packages|apps|plugins\/(?:[^/]+\/)*?)[^/]+)\/src\/(.*)$/.exec(d + "/");
    if (m !== null) near.add(`${m[1]}/test/${m[2]}`);
  }
  const out: OwnTest[] = [];
  for (const f of [...t.files].sort()) {
    if (!isTest(f)) continue;
    let why: string | undefined;
    if (changedSet.has(f)) why = "changed";
    else if (near.has(`${dirname(f)}/`)) why = "beside a changed file";
    else {
      const src = readFileSync(join(root, f), "utf8");
      const read = [...readsOf(src, t)].find((r) => changed.some((c) => (r.endsWith("/") ? c.startsWith(r) : c === r)));
      if (read !== undefined) why = `reads ${read}`;
      else {
        // Paths from the test's own folder: what it imports, and what it joins to `import.meta.dir` to read or run.
        const own = [...src.matchAll(/(?:\bfrom\s+|\bimport\(\s*|\brequire\(\s*)(["'])(\.{1,2}\/[^"']+)\1/g)].map((m) => ({ verb: "imports", path: m[2]! }));
        for (const m of src.matchAll(/\bimport\.meta\.dir\s*,\s*((?:(["'])[^"'\n]+\2\s*,?\s*)+)\)/g)) own.push({ verb: "reads", path: [...m[1]!.matchAll(/["']([^"']+)["']/g)].map((x) => x[1]!).join("/") });
        for (const { verb, path } of own) {
          const r = join("/r", dirname(f), path).replace(/^\/r\//, "");
          const hit = [r, `${r}.ts`, `${r}.tsx`, `${r}.js`, `${r}.mjs`, `${r}/index.ts`].find((x) => changedSet.has(x));
          if (hit !== undefined) { why = `${verb} ${hit}`; break; }
        }
      }
    }
    if (why === undefined) continue;
    const owners = ownersOf(f, isTest(f) && f.startsWith("packages/core/") ? readFileSync(join(root, f), "utf8") : undefined);
    const owner = owners === null ? undefined : owners.find((o) => o !== "core" || runsOnMacos(f)) ?? owners[0];
    const job = owner === undefined ? { job: "names and layout, or no CI job", os: ["linux" as const] } : JOB_OF[owner] ?? { job: owner, os: ["linux" as const] };
    out.push({ test: f, why, job: job.job, os: [...job.os] });
  }
  return out;
}

/** The core test files an own run's one `core · linux` job runs when the diff leaves the core's own sources alone (ci-changes.ts corelinux_reads): the
 *  core's tests that ownTests finds (they read, import or sit beside a changed file, or are changed) and Linux runs (every one but `*.darwin.test.ts`,
 *  which runs on the macOS legs only). The core's scans of the plugins, the scripts, the examples and the guides are found as the reads they are
 *  (test-reads.ts `readsOf`: a bare folder joined to the repo root is a read of every file in it), so a new scan is in the list without an entry here. */
export function coreReadsTests(changed: readonly string[], root = ROOT): string[] {
  return ownTests(changed, root).map((t) => t.test).filter((f) => f.startsWith("packages/core/") && !f.endsWith(".darwin.test.ts"));
}

/** The plan for the files changed (`undefined`: every area) as a lane's manual run takes them: the areas ci-changes.ts selects. */
export function planForFiles(changed: readonly string[] | undefined, event: PlanEvent = "workflow_dispatch", only = "all", root = ROOT, parked?: readonly string[] | "all", why = ""): Plan & { areas: CiArea[]; units: string[] } {
  const areas = areasFor(changed, parked);
  const units = areas.acceptance ? acceptanceUnits(changed) : [];
  return { ...planFor(areas, units, event, only, root, undefined, why), areas: CI_AREA_NAMES.filter((a) => areas[a]), units };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => { const at = argv.indexOf(name); return at === -1 ? undefined : (argv[at + 1] ?? ""); };
  const base = flag("--base");
  const files = flag("--files");
  const changed = argv.includes("--all") ? undefined
    : files !== undefined ? files.split(",").filter(Boolean)
    : base !== undefined ? (() => { try { return execFileSync("git", ["diff", "--name-only", "--no-renames", base, "HEAD"], { encoding: "utf8" }).split("\n").filter(Boolean); } catch { return undefined; } })()
    : undefined;
  const event = (flag("--event") ?? "workflow_dispatch") as PlanEvent;
  // The parked areas (ci-changes.ts PARKED): `--parked-base` is the lane's own diff when `--all` is given; `--parked` runs them.
  const parkedBase = flag("--parked-base");
  const parkedDiff = parkedBase === undefined ? undefined : (() => { try { return execFileSync("git", ["diff", "--name-only", "--no-renames", parkedBase, "HEAD"], { encoding: "utf8" }).split("\n").filter(Boolean); } catch { return "all" as const; } })();
  if (argv.includes("--core-reads")) {
    if (changed === undefined) { console.error("plan: --core-reads needs --base or --files"); process.exit(2); }
    const tests = coreReadsTests(changed);
    console.error(`plan: ${tests.length} core test file(s) read, import or sit beside the ${changed.length} changed file(s)${tests.length === 0 ? ": nothing for core · linux to run in this own run" : ""}`);
    for (const t of tests) console.log(t);
    process.exit(0);
  }
  if (argv.includes("--tests")) {
    if (changed === undefined) { console.error("plan: --tests needs --base or --files"); process.exit(2); }
    const tests = ownTests(changed);
    const here = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
    console.log(`${tests.length} test file(s) reach the ${changed.length} changed file(s) (read, import, beside, or changed; not an import of an import):`);
    for (const job of [...new Set(tests.map((x) => x.job))]) {
      const of = tests.filter((x) => x.job === job);
      console.log(`  ${job} (${of[0]!.os.join(", ")})`);
      for (const x of of) console.log(`    ${x.test}  [${x.why}]`);
    }
    if (argv.includes("--run")) {
      // One bun at a time, each test where its package runs it (the core's and the CLI's from their own folder, for their bunfig).
      const mine = tests.filter((x) => x.os.includes(here));
      const cwdOf = (f: string) => /^(packages\/(?:core|cli))\//.exec(f)?.[1] ?? "";
      let failed = 0;
      for (const cwd of [...new Set(mine.map((x) => cwdOf(x.test)))]) {
        const files = mine.filter((x) => cwdOf(x.test) === cwd).map((x) => `./${cwd === "" ? x.test : x.test.slice(cwd.length + 1)}`);
        console.log(`plan: running ${files.length} on ${here}${cwd === "" ? "" : ` in ${cwd}`}`);
        const r = Bun.spawnSync([join(ROOT, "scripts", "pinned-bun"), "test", ...files], { cwd: join(ROOT, cwd), stdout: "inherit", stderr: "inherit" });
        if (r.exitCode !== 0) failed++;
      }
      process.exit(failed === 0 ? 0 : 1);
    }
    process.exit(0);
  }
  const list = (name: string) => (flag(name) ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "");
  const parked = argv.includes("--parked") ? "all" as const : parkedDiff;
  let p: Plan & { areas: CiArea[]; units: string[] };
  if (argv.includes("--own")) {
    let own: ReturnType<typeof planForOwn>;
    try {
      const show = (rev: string, p: string) => { try { return execFileSync("git", ["show", `${rev}:${p}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 }); } catch { return undefined; } };
      own = planForOwn(changed, { atOnce: argv.includes("--at-once"), ...(base !== undefined ? { texts: { base: (p: string) => show(base, p), head: (p: string) => show("HEAD", p) } } : {}), force: list("--areas"), units: list("--units"), ...(parked !== undefined ? { parked } : {}) });
    } catch (e) { console.error((e as Error).message); process.exit(2); }
    p = own;
    console.log(ownScopeOf({ changed, own: own.own, why: "plan.ts", ...(base !== undefined && changed !== undefined ? { base: base.slice(0, 9) } : {}) }).scope);
    if (argv.includes("--at-once")) {
      const parts = partsOf(own.names);
      console.log(`${parts.short.length} short checks, ${parts.long.length} long checks. One extra Linux runner reports progress. Both parts count.`);
      const longToo = sensitiveParts(changed);
      if (longToo.length) console.log(`Wait for the long checks before joining changes to ${longToo.join(", ")}.`);
    }
  } else p = planForFiles(changed, event, flag("--only") ?? "all", ROOT, parked, flag("--why"));
  console.log(`${p.checks} checks start (${p.macos} on macOS, ${p.windows} on Windows), ${p.skipped.length} jobs skipped; areas: ${p.areas.join(" ") || "none"}; acceptance units: ${p.units.length} of ${ON_GITHUB.length}`);
  const also = alsoDispatchFor(changed ?? (Array.isArray(parkedDiff) ? parkedDiff : undefined), ROOT);
  if (also.length > 0) console.log(`also dispatch on this head by hand (the diff hits their paths; not part of this run): ${also.join(", ")}`);
  if (argv.includes("--list")) for (const j of p.jobs) console.log(`  ${j.id}\t${j.checks}\t${j.macos} macOS`);
}
