// What a lane's own branch does about the runs it already has on GitHub:
//
//   bun scripts/ci/lane-runs.ts cancel-older --ref lane/x --sha <head> [--created-at <iso>] [--event <event>] [--repo owner/name]
//       a newer head cancels the lane's QUEUED runs on older heads, of every workflow and every kind (push or dispatch). Only on `lane/**`
//       refs; never main, `lane-int/**`, the merge queue (`gh-readonly-queue/**`) or a schedule. Only runs GitHub reports as queued, waiting or
//       pending, on another head and created before this one; the same head keeps its runs. GitHub reports a run as `queued` again whenever its
//       remaining jobs wait for a machine, so each such run's jobs are read first: a run with at least half of its jobs finished (skipped jobs
//       not counted) is kept (one
//       line says so), and a run whose jobs can't be read is kept too. One line per run cancelled or kept. A failure to read or to cancel is a
//       warning and never fails the caller (ci.yml's `changes` job, `scripts/ci/lane start`).
//   bun scripts/ci/lane-runs.ts dispatch-covered --ref lane/x --sha <head> --base <commit> [--repo owner/name]
//       the workflows an own run covers in place of their own push trigger (COVERED): when the lane's diff since --base touches the paths a
//       workflow's merge-queue trigger names, it is dispatched on the head, once per head.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");

/** The run states a newer head may cancel. (A run that is `in_progress` is never cancelled; a `queued` one may have most of its jobs done:
 *  see halfFinished.) */
export const NOT_STARTED = ["queued", "waiting", "pending"] as const;

export interface RunInfo { id: number; name: string; status: string; head_sha: string; head_branch?: string; created_at: string }

/** A lane's own branch. Not `lane-int/**` (the integration branch), not main, not the merge queue's `gh-readonly-queue/**`. */
export function isLaneRef(ref: string): boolean {
  return ref.replace(/^refs\/heads\//, "").startsWith("lane/");
}

/** The runs a run of `cur` supersedes: not started, on another head, created before it, on a lane's branch, for an event that is a push or a
 *  manual run (a merge group or a schedule never cancels anything). */
export function supersededRuns(runs: readonly RunInfo[], cur: { ref: string; sha: string; createdAt: string; event?: string }): RunInfo[] {
  if (!isLaneRef(cur.ref)) return [];
  if (cur.event === "merge_group" || cur.event === "schedule") return [];
  return runs.filter((r) => (NOT_STARTED as readonly string[]).includes(r.status) && r.head_sha !== cur.sha && r.created_at < cur.createdAt && (r.head_branch === undefined || r.head_branch === cur.ref.replace(/^refs\/heads\//, "")));
}

export interface Gh { (args: string[]): string }

/** A run's jobs that count, each line "<status> <conclusion>" as the jobs list gives them: a skipped job (status `completed`, conclusion
 *  `skipped`) counts neither as finished nor in the total, since an own run skips most of ci.yml's jobs from its first minute. */
export function jobCounts(jobs: readonly string[]): { done: number; total: number } {
  const counted = jobs.map((l) => l.trim().split(/\s+/)).filter(([status, conclusion]) => status !== undefined && status !== "" && conclusion !== "skipped");
  return { done: counted.filter(([status]) => status === "completed").length, total: counted.length };
}

/** A run with at least half of its (not skipped) jobs finished is kept: GitHub shows it as `queued` while its last jobs wait for a machine. */
export function halfFinished(jobs: readonly string[]): boolean {
  const { done, total } = jobCounts(jobs);
  return total > 0 && done * 2 >= total;
}

const repoPath = (repo?: string) => (repo === undefined || repo === "" ? "repos/{owner}/{repo}" : `repos/${repo}`);

/** Lists and cancels. `gh` runs the GitHub CLI (or a stand-in); every failure is a warning. Returns the lines it printed. */
export function cancelOlder(gh: Gh, cur: { ref: string; sha: string; createdAt: string; event?: string; repo?: string }, say: (line: string) => void = console.log): number {
  if (!isLaneRef(cur.ref) || cur.event === "merge_group" || cur.event === "schedule") return 0;
  const branch = cur.ref.replace(/^refs\/heads\//, "");
  let cancelled = 0;
  const seen = new Set<number>();
  for (const status of NOT_STARTED) {
    let runs: RunInfo[] = [];
    try {
      const out = gh(["api", "--method", "GET", `${repoPath(cur.repo)}/actions/runs`, "-f", `branch=${branch}`, "-f", `status=${status}`, "-f", "per_page=100", "--jq", ".workflow_runs[] | {id, name, status, head_sha, head_branch, created_at}"]);
      runs = out.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as RunInfo);
    } catch (e) {
      say(`lane-runs: warning: could not list the ${status} runs of ${branch} (${(e as Error).message.split("\n")[0]}); nothing cancelled for them`);
      continue;
    }
    for (const r of supersededRuns(runs, { ref: branch, sha: cur.sha, createdAt: cur.createdAt, event: cur.event })) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      let jobs: string[];
      try {
        jobs = gh(["api", "--method", "GET", "--paginate", `${repoPath(cur.repo)}/actions/runs/${r.id}/jobs`, "-f", "filter=latest", "-f", "per_page=30", "--jq", ".jobs[] | \"\\(.status) \\(.conclusion // \"-\")\""]).split("\n").filter((l) => l.trim() !== "");
      } catch (e) {
        say(`lane-runs: warning: could not read the jobs of run ${r.id} (${(e as Error).message.split("\n")[0]}); kept`);
        continue;
      }
      if (halfFinished(jobs)) {
        const { done, total } = jobCounts(jobs);
        say(`kept run ${r.id} (${r.name}, head ${r.head_sha.slice(0, 9)}): ${done} of ${total} jobs finished (skipped jobs not counted)`);
        continue;
      }
      try {
        gh(["api", "--method", "POST", `${repoPath(cur.repo)}/actions/runs/${r.id}/cancel`]);
        say(`cancelled run ${r.id} (${r.name}, head ${r.head_sha.slice(0, 9)}, ${r.status}): superseded by ${cur.sha.slice(0, 9)}`);
        cancelled++;
      } catch (e) {
        say(`lane-runs: warning: could not cancel run ${r.id} (${(e as Error).message.split("\n")[0]})`);
      }
    }
  }
  return cancelled;
}

/** The workflows whose push trigger no longer starts on a lane's branch because the lane's own run covers them: dispatched on the head when the
 *  diff touches the paths their merge-queue trigger names. (A workflow's own file is among those paths, so a change to it runs it.) */
export const COVERED: readonly string[] = ["local-ports-apparmor.yml"];

/** The paths a covered workflow's merge-queue trigger names, `dir/**` as the prefix `dir/`. */
export function coveredPaths(file: string, root = ROOT): string[] {
  const doc = Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { on?: { merge_group?: { paths?: string[] } | null } };
  return (doc.on?.merge_group?.paths ?? []).map((g) => g.replace(/\/\*\*$/, "/"));
}

export function coveredFor(changed: readonly string[], root = ROOT): string[] {
  return COVERED.filter((file) => { const paths = coveredPaths(file, root); return changed.some((p) => paths.some((g) => (g.endsWith("/") ? p.startsWith(g) : p === g))); });
}

/** Dispatches each covered workflow the diff needs, unless the head already has a run of it that was not cancelled. Returns the files dispatched. */
export function dispatchCovered(gh: Gh, cur: { ref: string; sha: string; changed: readonly string[]; repo?: string }, say: (line: string) => void = console.log, root = ROOT): string[] {
  if (!isLaneRef(cur.ref)) return [];
  const branch = cur.ref.replace(/^refs\/heads\//, "");
  const done: string[] = [];
  for (const file of coveredFor(cur.changed, root)) {
    try {
      const have = gh(["api", "--method", "GET", `${repoPath(cur.repo)}/actions/workflows/${file}/runs`, "-f", `branch=${branch}`, "-f", `head_sha=${cur.sha}`, "-f", "per_page=10", "--jq", "[.workflow_runs[] | select(.conclusion != \"cancelled\")] | length"]).trim();
      if (have !== "" && have !== "0") { say(`${file}: the head already has a run`); continue; }
      gh(["api", "--method", "POST", `${repoPath(cur.repo)}/actions/workflows/${file}/dispatches`, "-f", `ref=${branch}`]);
      say(`dispatched ${file} on ${branch} (the diff touches its paths; its own push trigger no longer starts on a lane's branch)`);
      done.push(file);
    } catch (e) {
      say(`lane-runs: warning: could not dispatch ${file} (${(e as Error).message.split("\n")[0]}); start it by hand: gh workflow run ${file} --ref ${branch}`);
    }
  }
  return done;
}

const realGh: Gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => { const at = argv.indexOf(name); return at === -1 ? undefined : (argv[at + 1] ?? ""); };
  const ref = flag("--ref") ?? "";
  const sha = flag("--sha") ?? "";
  try {
    if (argv[0] === "cancel-older" && ref !== "" && sha !== "") {
      const n = cancelOlder(realGh, { ref, sha, createdAt: flag("--created-at") || new Date().toISOString(), event: flag("--event"), repo: flag("--repo") });
      if (n === 0) console.log(`lane-runs: no queued run of an older head to cancel on ${ref}`);
    } else if (argv[0] === "dispatch-covered" && ref !== "" && sha !== "" && (flag("--base") ?? "") !== "") {
      const changed = execFileSync("git", ["diff", "--name-only", "--no-renames", flag("--base")!, sha], { encoding: "utf8" }).split("\n").filter(Boolean);
      dispatchCovered(realGh, { ref, sha, changed, repo: flag("--repo") });
    } else {
      console.error("usage: lane-runs.ts cancel-older --ref <lane/x> --sha <head> | dispatch-covered --ref <lane/x> --sha <head> --base <commit>");
    }
  } catch (e) {
    console.log(`lane-runs: warning: ${(e as Error).message.split("\n")[0]}`);
  }
  process.exit(0);
}
