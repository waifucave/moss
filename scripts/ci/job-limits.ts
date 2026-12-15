// Every limit in .github/workflows against how long the jobs really take: a job that prints its result and is then cancelled by its own
// time limit (run 49594649806, the merge-queue run for PR 452: typecheck printed "78 of 78 passed" and was cancelled at its 15-minute limit) must not be possible. Either a job runs well inside
// its limit, or its limit follows the measured time with room.
//
//   bun scripts/ci/job-limits.ts [--rows <file.tsv>] [--workflow ci.yml] [--write-table] [--fresh]
//
// WITHOUT --rows it only lists the limits it reads. WITH --rows it prints each measured job's max and p90 against its limit, and flags a job whose
// max is above 70% of its limit. It never calls the API: the caller fetches the rows and hands over the file. The rows are the jobs of recent
// ci.yml runs (--workflow names the file the runs are of), one per line, tab separated: `name  conclusion  minutes  run`. A step row has the name `<job name> :: <step name>` (the fetch below
// writes the steps that took 3 minutes or more). Fetch (the run ids are the caller's choice: `gh run list -w ci.yml -s completed -L 25 --json databaseId`):
//
//   for id in $RUN_IDS; do gh api "repos/$REPO/actions/runs/$id/jobs?per_page=100" --paginate --jq '.jobs[] | . as $j |
//     ([$j.name, $j.conclusion, (try ((($j.completed_at|fromdate)-($j.started_at|fromdate))/60*10|round/10) catch -1), $j.run_id] | @tsv),
//     ($j.steps[]? | select(.completed_at != null and .started_at != null) | (((.completed_at|fromdate)-(.started_at|fromdate))/60) as $m | select($m >= 3)
//       | [($j.name + " :: " + .name), .conclusion, ($m*10|round/10), $j.run_id] | @tsv)'; done > rows.tsv
//
// A cancelled row is not always a limit: a newer push or a stopped run cancels every job of a run at once, at whatever minute it had reached. A
// job cut by its own limit ran for completed_at - started_at = its limit (a minute more or less for the runner to stop it). So a cancelled row
// whose minutes are at least 95% of the job's limit is "the limit hit", and counts at the limit; a cancelled row below that is "superseded": the
// job ran at least that long, so it counts toward the max as a lower bound, and toward nothing else. A row with minutes below 0 never started.
//
// The measured maxima that tests/ci check against the limits are committed in scripts/ci/job-limits.measured.json: job id -> minutes. The command
// that rebuilds it is printed after every run with --rows (`--write-table`).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..", "..");
export const TABLE_FILE = "scripts/ci/job-limits.measured.json";
/** A job whose measured max is above this share of its limit is flagged: the next slow runner puts it over. */
export const FLAG_SHARE = 0.7;
/** A cancelled row this close to the limit (or beyond) is the limit; below it is a superseded run. */
export const HIT_SHARE = 0.95;
/** The room a new limit gets over the measured max. */
export const ROOM = 1.5;

export interface Limit {
  /** `ci.yml:machine`, `ci.yml:windows-fence/standard-user` (a called workflow's job under its caller), `ci.yml:machine#Step name` for a step. */
  key: string;
  kind: "job" | "step";
  file: string;
  /** The display name as a template: `${{ ... }}` stays in it, and the row's name is matched against it. A called workflow's job is `<caller> / <job>`. */
  name: string;
  /** timeout-minutes; undefined when none is set (GitHub's default is 360). A job that calls a workflow cannot set one. */
  minutes: number | undefined;
  /** A job that only calls another workflow (`uses:`): it has no runner and no limit of its own. */
  calls?: string;
  /** For a step, its job's key. */
  job?: string;
}

/** A limit written inside a step's script rather than as timeout-minutes (a task that ends itself at N seconds), in seconds. */
export interface InnerLimit { job: string; where: string; seconds: number }

interface RawStep { name?: string; run?: string; uses?: string; "timeout-minutes"?: number }
interface RawJob { name?: string; uses?: string; "timeout-minutes"?: number | string; steps?: RawStep[] }

const workflowsDir = (root: string): string => join(root, ".github", "workflows");

function parseWorkflow(file: string, root: string): Record<string, RawJob> {
  const y = Bun.YAML.parse(readFileSync(join(workflowsDir(root), file), "utf8")) as { jobs?: Record<string, RawJob> };
  return y.jobs ?? {};
}

const stepName = (s: RawStep): string | undefined => s.name ?? (s.run !== undefined ? `Run ${s.run.split("\n")[0]!.trim()}` : s.uses !== undefined ? `Run ${s.uses}` : undefined);

/** Every job (and every step that has its own limit) of every workflow, a called workflow's jobs once under each job that calls it. */
export function readLimits(root = ROOT): { limits: Limit[]; inner: InnerLimit[] } {
  const limits: Limit[] = [];
  const inner: InnerLimit[] = [];
  const files = readdirSync(workflowsDir(root)).filter((f) => f.endsWith(".yml")).sort();
  const visit = (file: string, prefix: string, namePrefix: string, depth: number): void => {
    if (depth > 4) throw new Error(`job-limits: workflows call each other more than 4 deep at ${file}`);
    for (const [id, job] of Object.entries(parseWorkflow(file, root))) {
      const key = `${prefix}${id}`;
      const name = `${namePrefix}${job.name ?? id}`;
      const m = job.uses !== undefined ? /^\.\/\.github\/workflows\/([^/]+\.yml)$/.exec(job.uses) : null;
      const raw = job["timeout-minutes"];
      limits.push({ key, kind: "job", file, name, minutes: typeof raw === "number" ? raw : undefined, ...(job.uses !== undefined ? { calls: job.uses } : {}) });
      if (m !== null) visit(m[1]!, `${key}/`, `${job.name ?? id} / `, depth + 1);
      for (const s of job.steps ?? []) {
        const sn = stepName(s);
        if (s["timeout-minutes"] !== undefined && sn !== undefined) limits.push({ key: `${key}#${sn}`, kind: "step", file, name: sn, minutes: s["timeout-minutes"], job: key });
        for (const i of innerLimits(s.run ?? "", root)) inner.push({ job: key, ...i });
      }
    }
  };
  for (const f of files) visit(f, `${f}:`, "", 0);
  return { limits, inner };
}

/** The seconds a step's script gives a task: `-Seconds N` in the run text, and in the scripts/ci/**.ps1 it runs, `$limit = N` and the last number of an
 *  Invoke-Streamed / Invoke-Limited / Invoke-AsUser call (how windows-fence's suite gets its 5,400 s). */
function innerLimits(run: string, root: string): { where: string; seconds: number }[] {
  const out: { where: string; seconds: number }[] = [];
  for (const m of run.matchAll(/-Seconds\s+(\d+)/g)) out.push({ where: "the step's command", seconds: Number(m[1]) });
  for (const m of run.matchAll(/scripts\/ci\/[\w./-]+\.ps1/g)) {
    const p = join(root, m[0]);
    if (!existsSync(p)) continue;
    readFileSync(p, "utf8").split("\n").forEach((line, i) => {
      const at = `${m[0]}:${i + 1}`;
      const l = /^\s*\$limit\s*=\s*(\d+)\s*$/.exec(line);
      if (l !== null) out.push({ where: at, seconds: Number(l[1]) });
      const c = /\bInvoke-(?:Streamed|Limited|AsUser|AsUserHere)\b.*?\s(\d{3,})\s*$/.exec(line);
      if (c !== null) out.push({ where: at, seconds: Number(c[1]) });
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------- rows

export interface Row { name: string; conclusion: string; minutes: number; run: string }

export function parseRows(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const [name, conclusion, minutes, run] = line.split("\t");
    const n = Number(minutes);
    if (name === undefined || conclusion === undefined || run === undefined || !Number.isFinite(n)) throw new Error(`job-limits: not a row (name, conclusion, minutes, run): ${JSON.stringify(line)}`);
    rows.push({ name, conclusion, minutes: n, run: run.trim() });
  }
  return rows;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const parts = (template: string): string[] => template.split(/\$\{\{.*?\}\}/);

/** How closely a template fits a row name: the number of its fixed characters, or -1 for no fit. GitHub cuts a long name at 97 characters and adds "...". */
export function fit(template: string, rowName: string): number {
  const lits = parts(template);
  const fixed = lits.join("").length;
  if (rowName.endsWith("...")) {
    const cut = rowName.slice(0, -3);
    return lits.length === 1 ? (lits[0]!.startsWith(cut) ? fixed : -1) : cut.startsWith(lits[0]!) ? lits[0]!.length : -1;
  }
  return new RegExp(`^${lits.map(escape).join("[\\s\\S]*")}$`).test(rowName) ? fixed : -1;
}

/** The limits a row belongs to: the best fit by fixed characters, every one that ties (the same template under two ids). */
export function matches(limits: readonly Limit[], rowName: string): Limit[] {
  let best = -1;
  let out: Limit[] = [];
  for (const l of limits) {
    const f = fit(l.name, rowName);
    if (f < 0) continue;
    if (f > best) { best = f; out = [l]; } else if (f === best) out.push(l);
  }
  return out;
}

export interface Stat {
  key: string;
  kind: "job" | "step";
  limit: number | undefined;
  /** Rows that ran to the end by themselves (success or failure). */
  done: number;
  /** The limit hit (cancelled at the limit). */
  hit: number;
  /** Cancelled below the limit: a superseded or stopped run. */
  superseded: number;
  /** The longest the job ran, in minutes: finished rows, the limit for a hit, the cut-off minute for a superseded row (a lower bound). */
  max: number;
  p90: number | undefined;
  share: number | undefined;
  flagged: boolean;
  /** Matches another key with the same name template (the same job under two ids): its rows count for both. */
  shared?: boolean;
}

export function measure(limits: readonly Limit[], rows: readonly Row[]): Stat[] {
  const jobs = limits.filter((l) => l.kind === "job" && l.calls === undefined);
  const steps = limits.filter((l) => l.kind === "step");
  const finished = new Map<string, number[]>();
  const extra = new Map<string, { hit: number; superseded: number; max: number }>();
  const note = (key: string): { hit: number; superseded: number; max: number } => {
    let e = extra.get(key);
    if (e === undefined) { e = { hit: 0, superseded: 0, max: 0 }; extra.set(key, e); }
    return e;
  };
  const byKey = new Map(limits.map((l) => [l.key, l]));
  for (const r of rows) {
    if (r.minutes < 0) continue;
    let targets: Limit[];
    const at = r.name.indexOf(" :: ");
    if (at >= 0) {
      const js = matches(jobs, r.name.slice(0, at));
      targets = steps.filter((s) => js.some((j) => j.key === s.job) && fit(s.name, r.name.slice(at + 4)) >= 0);
    } else targets = matches(jobs, r.name);
    for (const t of targets) {
      if (r.conclusion === "cancelled" || r.conclusion === "timed_out") {
        const e = note(t.key);
        if (t.minutes !== undefined && r.minutes >= HIT_SHARE * t.minutes) { e.hit++; e.max = Math.max(e.max, t.minutes); } else { e.superseded++; e.max = Math.max(e.max, r.minutes); }
      } else if (r.conclusion === "success" || r.conclusion === "failure") {
        const list = finished.get(t.key) ?? [];
        list.push(r.minutes);
        finished.set(t.key, list);
      }
    }
  }
  const out: Stat[] = [];
  for (const key of new Set([...finished.keys(), ...extra.keys()])) {
    const l = byKey.get(key)!;
    const done = (finished.get(key) ?? []).sort((a, b) => a - b);
    const e = extra.get(key) ?? { hit: 0, superseded: 0, max: 0 };
    const max = Math.max(done.at(-1) ?? 0, e.max);
    const share = l.minutes !== undefined ? max / l.minutes : max / 360;
    out.push({
      key, kind: l.kind, limit: l.minutes, done: done.length, hit: e.hit, superseded: e.superseded, max,
      p90: done.length > 0 ? done[Math.ceil(0.9 * done.length) - 1]! : undefined,
      share, flagged: share > FLAG_SHARE,
    });
  }
  const names = new Map<string, number>();
  for (const l of jobs) names.set(l.name, (names.get(l.name) ?? 0) + 1);
  for (const s of out) if (s.kind === "job" && (names.get(byKey.get(s.key)!.name) ?? 0) > 1) s.shared = true;
  return out.sort((a, b) => b.share! - a.share! || a.key.localeCompare(b.key));
}

/** The limit a flagged job should have: the measured max with room (x1.5, rounded up), never below what it has (this lane lowers none). */
export const newLimit = (s: Pick<Stat, "max" | "limit">): number => Math.max(Math.ceil(s.max * ROOM), s.limit ?? 0);

// ---------------------------------------------------------------------------------------------------------------------------------- the table

export type Table = Record<string, number>;

export function readTable(root = ROOT): Table {
  const p = join(root, TABLE_FILE);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as { maxMinutes: Table }).maxMinutes : {};
}

/** Job id -> measured max in minutes (rounded up), jobs only; the larger of the committed one and the new one unless `fresh`. */
export function buildTable(stats: readonly Stat[], old: Table, fresh: boolean): Table {
  const t: Table = fresh ? {} : { ...old };
  for (const s of stats) {
    if (s.kind !== "job") continue;
    t[s.key] = Math.max(Math.ceil(s.max), fresh ? 0 : (t[s.key] ?? 0));
  }
  return Object.fromEntries(Object.entries(t).sort(([a], [b]) => a.localeCompare(b)));
}

export const REGENERATE = `bun scripts/ci/job-limits.ts --rows rows.tsv --write-table   # rows.tsv: the fetch in this file's header; add --fresh to rebuild rather than raise`;

// ---------------------------------------------------------------------------------------------------------------------------------- the report

const f1 = (n: number | undefined): string => (n === undefined ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(1));

export function report(limits: readonly Limit[], inner: readonly InnerLimit[], stats: readonly Stat[]): string {
  const lines: string[] = [];
  const jobs = limits.filter((l) => l.kind === "job" && l.calls === undefined);
  const noLimit = jobs.filter((l) => l.minutes === undefined);
  lines.push(`${jobs.length} jobs in ${new Set(limits.map((l) => l.file)).size} workflows, ${limits.filter((l) => l.kind === "step").length} steps with their own limit, ${noLimit.length} job(s) with no timeout-minutes${noLimit.length > 0 ? `: ${noLimit.map((l) => l.key).join(", ")}` : ""}.`);
  if (stats.length > 0) {
    lines.push("", `${"limit".padStart(5)} ${"max".padStart(6)} ${"p90".padStart(6)} ${"used".padStart(5)}  rows (done/limit hit/superseded)  job`);
    for (const s of stats) {
      const used = s.share === undefined ? "-" : `${Math.round(s.share * 100)}%`;
      const what = `${s.done}/${s.hit}/${s.superseded}`;
      const flag = s.flagged ? `  FLAGGED: limit ${newLimit(s)}` : "";
      lines.push(`${f1(s.limit).padStart(5)} ${f1(s.max).padStart(6)} ${f1(s.p90).padStart(6)} ${used.padStart(5)}  ${what.padEnd(32)} ${s.key}${s.kind === "step" ? " (step)" : ""}${s.shared ? " (name shared with another id)" : ""}${flag}`);
    }
  }
  // A script's own limits, seconds, grouped by where they are written: only the long ones (20 minutes and up) matter next to a job's.
  const long = new Map<string, { seconds: number; jobs: string[] }>();
  for (const i of inner) if (i.seconds >= 1200) { const e = long.get(i.where) ?? { seconds: i.seconds, jobs: [] }; e.jobs.push(i.job); long.set(i.where, e); }
  if (long.size > 0) {
    lines.push("", "Limits written inside a script, 20 minutes and up:");
    for (const [where, e] of long) lines.push(`  ${String(e.seconds).padStart(6)} s = ${f1(e.seconds / 60).padStart(5)} min  ${where}  (${e.jobs.slice(0, 2).join(", ")}${e.jobs.length > 2 ? ` and ${e.jobs.length - 2} more` : ""})`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--rows");
  const wf = args.includes("--workflow") ? args[args.indexOf("--workflow") + 1]! : "ci.yml";
  const { limits, inner } = readLimits();
  // The rows are the jobs of one workflow's runs: only that workflow's own jobs (and the ones it calls) can be what a row is of.
  const stats = at >= 0 ? measure(limits.filter((l) => l.key.startsWith(`${wf}:`)), parseRows(readFileSync(args[at + 1]!, "utf8"))) : [];
  console.log(report(limits, inner, stats));
  if (at >= 0) {
    if (args.includes("--write-table")) {
      const table = buildTable(stats, readTable(), args.includes("--fresh"));
      writeFileSync(join(ROOT, TABLE_FILE), `${JSON.stringify({ about: "The longest each job ran in the measured runs, in minutes: scripts/ci/job-limits.test.ts holds every one under 70% of the job's timeout-minutes. Rebuilt by scripts/ci/job-limits.ts --write-table.", maxMinutes: table }, null, 2)}\n`);
      console.log(`\nwrote ${TABLE_FILE} (${Object.keys(table).length} jobs)`);
    } else console.log(`\nTo update the committed table of measured maxima: ${REGENERATE}`);
    // --fail-on-flag (the twice-a-day run, nightly-lane-int.yml): a job that has drifted over 70% of its limit fails that job, so the
    // committed table never goes stale unseen.
    const flagged = stats.filter((s) => s.flagged);
    if (args.includes("--fail-on-flag") && flagged.length > 0) {
      for (const s of flagged) console.log(`::error::${s.key}: ran ${s.max.toFixed(1)} of its ${s.limit} minutes (over 70%): raise its limit to ${newLimit(s)} or make it faster, then ${REGENERATE}`);
      process.exitCode = 1;
    }
  }
}
