// Who used the account's Macs: the minutes every GitHub-hosted macOS job ran, by workflow, branch and job, and how many of them ended in cancelled runs.
//
//   bun scripts/ci/mac-minutes.ts [--from <iso>] [--to <iso>] [--dir <folder>] [--top 15]      (default: the runs created in the last 24 hours)
//
// Reads GitHub only (`gh`, signed in): one call per 100 runs, then one per 100 jobs of each run of a workflow that names a Mac, one at a time (the API
// limit is one for the whole account; a busy day is about 700 calls). `--dir` keeps each finished run's jobs, so a second call reads them there.
// Counted 2026-12-22 00:36 to 12-23 00:42 UTC, before lanes' own runs left the Macs alone (scripts/ci/mac-jobs.ts): 31,363 minutes, 21.8 Macs busy on
// average, 20,133 of them in own runs, 39% in runs that ended cancelled.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface MacRun { id: number; path: string; display_title: string; event: string; head_branch: string; status: string; conclusion: string | null; created_at: string }
export interface MacJob { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null; labels: string[] }
interface Row { minutes: number; workflow: string; kind: string; branch: string; job: string; cancelled: boolean }

/** The Mac jobs that ran, one row each. A re-run lists the jobs it kept again under new ids: the same job with the same start counts once. */
export function rowsOf(runs: ReadonlyArray<{ run: MacRun; jobs: readonly MacJob[] }>, now: Date = new Date()): Row[] {
  const seen = new Set<string>();
  const out: Row[] = [];
  for (const { run, jobs } of runs) {
    const workflow = run.path.replace(/^.*\//, "").replace(/\.ya?ml.*$/, "");
    for (const j of jobs) {
      if (!j.labels.some((l) => /^(?:macos|xcode)-/.test(l)) || j.started_at === null || j.conclusion === "skipped" || j.status === "queued") continue;
      const key = `${run.id} ${j.name} ${j.started_at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const end = j.completed_at === null ? now : new Date(j.completed_at);
      out.push({
        minutes: Math.max(0, (end.getTime() - new Date(j.started_at).getTime()) / 60_000), workflow, kind: run.event === "workflow_dispatch" ? run.display_title : `${workflow} (${run.event})`,
        branch: run.head_branch, job: `${workflow} | ${j.name.replace(/ \d+\/\d+$| \d+ of \d+$/, "").slice(0, 60)}`, cancelled: run.conclusion === "cancelled",
      });
    }
  }
  return out;
}

/** The table's lines: the total, then the largest `top` of each grouping, with the minutes of cancelled runs beside. */
export function report(rows: readonly Row[], hours: number, top = 15): string[] {
  const total = rows.reduce((n, r) => n + r.minutes, 0);
  const cancelled = rows.reduce((n, r) => n + (r.cancelled ? r.minutes : 0), 0);
  const pct = (n: number) => `${total === 0 ? 0 : Math.round((100 * n) / total)}%`;
  const out = [`${rows.length} Mac jobs, ${Math.round(total)} minutes, ${(total / 60 / hours).toFixed(1)} Macs busy on average over ${hours.toFixed(1)} h; ${Math.round(cancelled)} minutes (${pct(cancelled)}) in runs that ended cancelled`];
  for (const by of ["workflow", "kind", "branch", "job"] as const) {
    const sums = new Map<string, { minutes: number; jobs: number; cancelled: number }>();
    for (const r of rows) {
      const s = sums.get(r[by]) ?? { minutes: 0, jobs: 0, cancelled: 0 };
      s.minutes += r.minutes; s.jobs++; if (r.cancelled) s.cancelled += r.minutes;
      sums.set(r[by], s);
    }
    out.push("", `by ${by}: minutes, share, jobs, minutes in cancelled runs`);
    for (const [k, s] of [...sums].sort(([, a], [, b]) => b.minutes - a.minutes).slice(0, top)) out.push(`  ${String(Math.round(s.minutes)).padStart(6)}  ${pct(s.minutes).padStart(4)}  ${String(s.jobs).padStart(4)}  ${String(Math.round(s.cancelled)).padStart(6)}  ${k}`);
  }
  return out;
}

/** The workflow files with a job on a Mac, and those that call one of them: its jobs are then in their runs. (A file that is on another branch only is read too: its runs name a file this checkout does not have.) */
export function macWorkflows(root: string): { mac: Set<string>; known: Set<string> } {
  const dir = join(root, ".github", "workflows");
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const text = new Map(files.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const mac = new Set(files.filter((f) => /\b(?:macos|xcode)-(?:\d|latest)/.test(text.get(f)!)));
  for (const m of mac) for (const [f, t] of text) if (t.includes(`uses: ./.github/workflows/${m}`)) mac.add(f);
  return { known: new Set(files), mac };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => { const i = argv.indexOf(n); return i === -1 ? undefined : argv[i + 1]; };
  const to = new Date(flag("--to") ?? Date.now()), from = new Date(flag("--from") ?? to.getTime() - 24 * 3_600_000);
  const dir = flag("--dir");
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  const gh = (path: string): Record<string, unknown> => {
    for (let i = 0; ; i++) {
      try { return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] })) as Record<string, unknown>; }
      catch (e) { if (i === 2 || /rate limit/i.test(String((e as { stderr?: string }).stderr))) throw e; Bun.sleepSync(3000); }
    }
  };
  const { mac, known } = macWorkflows(resolve(import.meta.dir, "..", ".."));
  const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z");
  // GitHub answers at most 1,000 runs for one window: three hours at a time.
  const runs: MacRun[] = [];
  for (let a = from.getTime(); a < to.getTime(); a += 3 * 3_600_000) {
    const b = Math.min(a + 3 * 3_600_000 - 1000, to.getTime());
    for (let page = 1; ; page++) {
      const got = gh(`repos/{owner}/{repo}/actions/runs?created=${iso(new Date(a))}..${iso(new Date(b))}&per_page=100&page=${page}`).workflow_runs as MacRun[];
      runs.push(...got);
      if (got.length < 100) break;
    }
  }
  const wanted = runs.filter((r) => { const f = r.path.replace(/^.*\//, "").replace(/@.*$/, ""); return !known.has(f) || mac.has(f); });
  console.error(`mac-minutes: ${runs.length} runs, ${wanted.length} of workflows that use a Mac`);
  let unread = 0;
  const all = wanted.flatMap((run) => {
    const kept = dir === undefined ? undefined : join(dir, `${run.id}.json`);
    if (kept !== undefined && existsSync(kept)) return [{ run, jobs: JSON.parse(readFileSync(kept, "utf8")) as MacJob[] }];
    try {
      const jobs: MacJob[] = [];
      for (let page = 1; ; page++) {
        const got = gh(`repos/{owner}/{repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`).jobs as MacJob[];
        jobs.push(...got.map(({ id, name, status, conclusion, started_at, completed_at, labels }) => ({ id, name, status, conclusion, started_at, completed_at, labels })));
        if (got.length < 100) break;
      }
      if (kept !== undefined && run.status === "completed") writeFileSync(kept, JSON.stringify(jobs));
      return [{ run, jobs }];
    } catch { unread++; return []; }
  });
  console.log(`runs created ${iso(from)} to ${iso(to)}${unread > 0 ? `; ${unread} run(s) could not be read and are NOT in the table` : ""}`);
  for (const l of report(rowsOf(all), (to.getTime() - from.getTime()) / 3_600_000, Number(flag("--top") ?? 15))) console.log(l);
}
