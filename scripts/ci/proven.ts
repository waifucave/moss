// Whether a run has already tested exactly the content that is about to land on main (the owner, 2026-12-24: main doesn't test the same content twice).
// A TRIAL: it only says which run would have proven it. Nothing is skipped, no gate reads it, and everything runs as before.
//
//   bun scripts/ci/proven.ts --repo owner/name --head <commit> --base <commit of main> --event merge_group|pull_request     (ci.yml, job `already-tested`)
//
// Proof is a run of ci.yml that GitHub lists, with all of this true:
//   * a manual run (by hand or by the all-day workflow) on lane-int/moss, in this repository, of a commit on that branch's own line;
//   * finished, green, on its first attempt, begun less than MAX_HOURS ago;
//   * its commit has the same git tree as what would land. (So main has not moved in content, and no other pull request is in the group.)
//   * every job a merge-queue group starts is in it and green, counted by ci.yml's own jobs and legs (plan.ts), not by the run's title.
// A landing that changes one of ownFiles() (ci.yml, the plan, this script and what it stands on) is never proven. In doubt there is no proof: a question
// GitHub doesn't answer, an answer that can't be read, a run still going, BUDGET_MS gone.
//
// Nothing a branch can write is read: no file of it, title, artifact, commit status or label; ci.yml checks this script out from main's commit.
//
// It also says of a pull request whether its content is a commit of lane-int/moss: that one's check may later be left to the queue, which tests the same.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CI_AREA_NAMES, type CiArea } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import { BRANCH } from "./full-run";
import { matches, readLimits, ROOT } from "./job-limits";
import { planFor } from "./plan";

export const MAX_HOURS = 24;
export const BUDGET_MS = 120_000;
/** What decides which tests run and whether they count: ci.yml with the workflows it calls, and this script with every script it stands on (its imports,
 *  theirs, and so on). A landing that changes one of these is tested in full. */
export function ownFiles(root = ROOT): string[] {
  const found = new Set(["scripts/ci/proven.ts"]);
  for (const f of found) for (const m of readFileSync(join(root, f), "utf8").matchAll(/^import [^;]*?from "(\.{1,2}\/[^"]+)";/gm)) found.add(`${join(dirname(f), m[1]!)}.ts`);
  const called = [...readFileSync(join(root, ".github/workflows/ci.yml"), "utf8").matchAll(/^ {4}uses: \.\/(\.github\/workflows\/[\w-]+\.yml)$/gm)].map((m) => m[1]!);
  return [".github/workflows/ci.yml", ...new Set(called), ...[...found].sort()];
}

export interface CiRun { id: number; path: string; event: string; head_branch: string; head_sha: string; status: string; conclusion: string | null; run_attempt: number; run_started_at: string; html_url: string; same_repository: boolean }
export interface CiJob { name: string; conclusion: string | null }
export interface Doors {
  now(): Date;
  /** The tree of a commit; the files that differ between two; the commits of lane-int/moss's own line, each with its tree. */
  tree(commit: string): string;
  changed(base: string, head: string): string[];
  line(): { sha: string; tree: string }[];
  runs(): CiRun[];
  jobs(run: number): CiJob[];
}
export interface Answer { proven: boolean; why: string; run?: CiRun; /** The commit of lane-int/moss with this content. */ same?: string }

/** The jobs a merge-queue group starts (but the one that asks this), by their id in ci.yml, and how many legs each has. */
export function queueJobs(): Map<string, number> {
  const all = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, true])) as Record<CiArea, boolean>;
  return new Map(planFor(all, ON_GITHUB, "merge_group").jobs.filter((j) => j.id !== "already-tested").map((j) => [j.id, j.checks]));
}

/** What of the queue's jobs a run's list of jobs does not show green: empty when it has them all. */
export function missing(jobs: readonly CiJob[], wanted = queueJobs()): string[] {
  const limits = readLimits().limits.filter((l) => l.kind === "job" && l.key.startsWith("ci.yml:"));
  const green = new Map<string, number>();
  for (const j of jobs) {
    if (j.conclusion !== "success") continue;
    for (const id of new Set(matches(limits, j.name).map((l) => l.key.slice("ci.yml:".length).split("/")[0]!))) green.set(id, (green.get(id) ?? 0) + 1);
  }
  return [...wanted].flatMap(([id, n]) => ((green.get(id) ?? 0) >= n ? [] : [`${id} (${green.get(id) ?? 0} of ${n})`]));
}

export function ask(d: Doors, a: { head: string; base: string }): Answer {
  const until = d.now().getTime() + BUDGET_MS;
  const no = (why: string, more: Partial<Answer> = {}): Answer => ({ proven: false, why, ...more });
  let same: string | undefined;
  const late = (): void => { if (d.now().getTime() > until) throw new Error(`no answer within ${BUDGET_MS / 1000} s`); };
  try {
    const tree = d.tree(a.head), line = d.line(), files = ownFiles();
    same = line.find((c) => c.tree === tree)?.sha;
    const more = same === undefined ? {} : { same };
    const own = d.changed(a.base, a.head).filter((f) => files.includes(f));
    if (own.length > 0) return no(`it changes what decides the tests: ${own.join(", ")}`, more);
    if (same === undefined) return no(`no commit of ${BRANCH} has this content (main has something else, or more than one pull request is in the group)`);
    late();
    const at = new Set(line.filter((c) => c.tree === tree).map((c) => c.sha));
    const here = d.runs().filter((r) => at.has(r.head_sha) && r.head_branch === BRANCH && r.event === "workflow_dispatch" && r.path.replace(/@.*$/, "") === ".github/workflows/ci.yml" && r.same_repository);
    if (here.length === 0) return no(`no full run of ${same.slice(0, 10)} was found`, more);
    const reasons: string[] = [];
    for (const r of here) {
      const hours = (d.now().getTime() - Date.parse(r.run_started_at)) / 3_600_000;
      const against = r.status !== "completed" ? "is still going" : r.conclusion !== "success" ? `ended as ${r.conclusion}` : r.run_attempt !== 1 ? `was green at attempt ${r.run_attempt} only`
        : !(hours >= 0 && hours < MAX_HOURS) ? `began ${hours.toFixed(0)} h ago` : undefined;
      if (against !== undefined) { reasons.push(`run ${r.id} ${against}`); continue; }
      late();
      const gone = missing(d.jobs(r.id));
      late();
      if (gone.length === 0) return { proven: true, why: `run ${r.id} tested exactly this content (${r.head_sha.slice(0, 10)}, tree ${tree.slice(0, 10)}), every job of the queue green`, run: r, ...more };
      reasons.push(`run ${r.id} did not run all the queue's jobs green: ${gone.join(", ")}`);
    }
    return no(reasons.join("; "), more);
  } catch (e) { return no(`it could not be found out: ${(e as Error).message.split("\n")[0]}`, same === undefined ? {} : { same }); }
}

/** What the run says about it, the first line alone enough. */
export function told(a: Answer, event: string): string[] {
  return [
    a.proven ? `Trial, everything runs all the same: this would have been proven by ${a.run!.html_url}. ${a.why}.` : `Trial: no proof, so everything would run, as it does. ${a.why}.`,
    ...(event !== "pull_request" ? [] : [a.same !== undefined
      ? `Trial: this check would have left the testing to the merge queue and tested nothing itself: the content is ${a.same.slice(0, 10)} of ${BRANCH}.`
      : `Trial: this check would run as it does: the content is not a commit of ${BRANCH}.`]),
  ];
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  const repo = flag("--repo"), head = flag("--head"), base = flag("--base"), event = flag("--event");
  if (repo === "" || head === "" || base === "") { console.error("usage: proven.ts --repo owner/name --head <commit> --base <commit> --event <event>"); process.exit(2); }
  const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
  const lines = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T);
  const answer = ask({
    now: () => new Date(),
    tree: (c) => run("git", ["rev-parse", `${c}^{tree}`]).trim(),
    changed: (b, h) => run("git", ["diff", "--name-only", "--no-renames", b, h]).split("\n").filter((l) => l !== ""),
    line: () => run("git", ["log", "--first-parent", "--format=%H %T", `refs/remotes/origin/${BRANCH}`]).trim().split("\n").map((l) => ({ sha: l.split(" ")[0]!, tree: l.split(" ")[1]! })),
    runs: () => lines<CiRun>(run("gh", ["api", "--method", "GET", `repos/${repo}/actions/workflows/ci.yml/runs`, "-f", `branch=${BRANCH}`, "-f", "event=workflow_dispatch", "-f", "per_page=60",
      "--jq", ".workflow_runs[] | {id, path, event, head_branch, head_sha, status, conclusion, run_attempt, run_started_at, html_url, same_repository: (.head_repository.id != null and .head_repository.id == .repository.id)}"])),
    jobs: (id) => lines<CiJob>(run("gh", ["api", "--paginate", `repos/${repo}/actions/runs/${id}/jobs?per_page=50`, "--jq", ".jobs[] | {name, conclusion}"])),
  }, { head, base });
  const out = told(answer, event);
  console.log(out.join("\n"));
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    console.log(`::notice title=already tested::${out.join(" ")}`);
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `### Already tested?\n\n${out.map((l) => `- ${l}`).join("\n")}\n\n`);
  }
}
