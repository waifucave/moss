// Whether a run has already tested exactly the content that is about to land on main, and what the landing leaves out for it (the owner, 2026-12-24: main
// doesn't test the same content twice).
//
//   bun scripts/ci/proven.ts --repo owner/name --head <commit> --base <commit of main> --event merge_group|pull_request [--line <folder>] [--run <its own run>]
//                                                          (ci.yml, job `changes`; `--line`: the git folder that has lane-int/moss's commits, else this one)
//
// Proof is a run of ci.yml that GitHub lists, with all of this true:
//   * a manual run (by hand or by the all-day workflow) on lane-int/moss, in this repository, of a commit on that branch's own line;
//   * finished, green, on its first attempt, begun less than MAX_HOURS ago;
//   * its commit has the same git tree as what would land. (So main has not moved in content, and no other pull request is in the group.)
//   * every job a merge-queue group starts is in it and green, counted by ci.yml's own jobs and legs (plan.ts), not by the run's title;
//   * and none of those was red in another test of the same content, a manual run on the branch or a landing's, also one that is still going: a green one
//     doesn't outvote a red one.
// A landing that changes one of ownFiles() (ci.yml, the plan, this script and what it stands on) is never proven. In doubt there is no proof: a question
// GitHub doesn't answer, an answer that can't be read, a run still going, BUDGET_MS gone.
//
// Nothing a branch can write is read: no file of it, title, artifact, commit status or label; ci.yml checks this script out from main's commit.
//
// What a landing does with it (`landing`; ci.yml reads `left_to` and `repeats`, and without either everything runs):
//   * a merge-queue group with proof starts none of the jobs the proof covers. Names and layout run always. The gate is green because of that run alone,
//     and names it;
//   * one proven landing in ONE_IN runs in full all the same, so it keeps showing that proof and truth agree. Its content chooses it, not a person, and a
//     second try is chosen like the first;
//   * a repeat that was red where its proof was green ends the leaving out: every landing runs in full until the run is in LOOKED_FILE with what was found.
//     That file is main's own copy too, so it counts once it has landed;
//   * a pull request into main whose content is a commit of lane-int/moss tests nothing itself. The queue tests that very content, or names the run that has.
//
// It was a trial from 2026-12-24 to 26 that skipped nothing. Three landings had a proof. Two of their repeats were green (51968248519, 51973799340). One was
// red (51960198923) for one picture check of the gallery, 2 of 255 off, and green at the next try with nothing changed. What the rule costs: a fault that shows
// only sometimes has one chance less to be seen before main. A fourth landing's content was green in its full run (51987362786) and red in the queue for such
// a fault, a real one (51995916376). It had no proof, as it changed a workflow of ownFiles().
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CI_AREA_NAMES, type CiArea } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import { BRANCH } from "./full-run";
import { HIT_SHARE, matches, readLimits, ROOT } from "./job-limits";
import { planFor } from "./plan";

export const MAX_HOURS = 24;
export const BUDGET_MS = 120_000;
export const ONE_IN = 10;
/** Whether a proven landing runs in full all the same: by its content's own id (its git tree), so nobody picks and every try of it is chosen alike. */
export const repeats = (tree: string): boolean => parseInt(tree.slice(0, 8), 16) % ONE_IN === 0;
/** The step of ci.yml's job `changes` that runs only in such a repeat: how a later landing knows the run for one. */
export const REPEAT_STEP = "One proven landing in ten is tested in full all the same";
export const LOOKED_FILE = "scripts/ci/repeats-looked-at.json";
/** GitHub gives no more than this of a list of runs, whatever it counts. */
const MOST_LISTED = 1000;
/** What decides which tests run and whether they count: ci.yml with the workflows it calls, and this script with every script it stands on (its imports,
 *  theirs, and so on) and its list. A landing that changes one of these is tested in full. */
export function ownFiles(root = ROOT): string[] {
  const found = new Set(["scripts/ci/proven.ts"]);
  for (const f of found) for (const m of readFileSync(join(root, f), "utf8").matchAll(/^import [^;]*?from "(\.{1,2}\/[^"]+)";/gm)) found.add(`${join(dirname(f), m[1]!)}.ts`);
  const called = [...readFileSync(join(root, ".github/workflows/ci.yml"), "utf8").matchAll(/^ {4}uses: \.\/(\.github\/workflows\/[\w-]+\.yml)$/gm)].map((m) => m[1]!);
  return [".github/workflows/ci.yml", ...new Set(called), ...[...found].sort(), LOOKED_FILE];
}

export interface CiRun { id: number; path: string; event: string; head_branch: string; head_sha: string; status: string; conclusion: string | null; run_attempt: number; run_started_at: string; html_url: string; same_repository: boolean }
/** `minutes` it ran, and the names of its steps that `passed`: only `attempts` has them. */
export interface CiJob { name: string; conclusion: string | null; minutes?: number | null; passed?: string[] }
/** A merge-queue group's run of ci.yml; `tree`: its content. */
export interface QueueRun { id: number; html_url: string; status: string; conclusion: string | null; run_attempt: number; tree: string | null }
/** LOOKED_FILE: red repeats somebody has looked at, by the number of their run, with what it was. Nothing before `since` is asked for. */
export interface Looked { since: string; looked: Record<string, string> }
export interface Doors {
  now(): Date;
  /** The tree of a commit; the files that differ between two; the commits of lane-int/moss's own line, each with its tree. */
  tree(commit: string): string;
  changed(base: string, head: string): string[];
  line(): { sha: string; tree: string }[];
  runs(): CiRun[];
  jobs(run: number): CiJob[];
  looked(): Looked;
  /** The queue's runs since a moment, and how many GitHub counts. */
  landings(since: string): { runs: QueueRun[]; total: number };
  /** The jobs of a run in every attempt of it. */
  attempts(run: number): CiJob[];
}
export interface Answer { proven: boolean; why: string; run?: CiRun; /** The content's id. */ tree?: string }

/** The jobs a merge-queue group starts (but the one that only shows whoever lands the other kinds' last runs), by their id in ci.yml, and how many legs each has. */
export function queueJobs(): Map<string, number> {
  const all = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, true])) as Record<CiArea, boolean>;
  return new Map(planFor(all, ON_GITHUB, "merge_group").jobs.filter((j) => j.id !== "unasked").map((j) => [j.id, j.checks]));
}

/** Which of ci.yml's jobs a name in a run's list is: its id (a called workflow's jobs are their caller's) and its time limit in minutes. */
function known(): (name: string) => { id: string; limit: number }[] {
  const limits = readLimits().limits.filter((l) => l.kind === "job" && l.key.startsWith("ci.yml:"));
  return (name) => matches(limits, name).map((l) => ({ id: l.key.slice("ci.yml:".length).split("/")[0]!, limit: l.minutes ?? 360 }));
}

/** What of the queue's jobs a run's list of jobs does not show green: empty when it has them all. */
export function missing(jobs: readonly CiJob[], wanted = queueJobs()): string[] {
  const which = known(), green = new Map<string, number>();
  for (const j of jobs) {
    if (j.conclusion !== "success") continue;
    for (const id of new Set(which(j.name).map((k) => k.id))) green.set(id, (green.get(id) ?? 0) + 1);
  }
  return [...wanted].flatMap(([id, n]) => ((green.get(id) ?? 0) >= n ? [] : [`${id} (${green.get(id) ?? 0} of ${n})`]));
}

/** Throws once BUDGET_MS is over: said between the questions, so what has taken too long has no answer. */
type Late = () => void;
const lateFrom = (d: Doors): Late => {
  const until = d.now().getTime() + BUDGET_MS;
  return () => { if (d.now().getTime() > until) throw new Error(`no answer within ${BUDGET_MS / 1000} s`); };
};
const firstLine = (e: unknown): string => (e as Error).message.split("\n")[0]!;

/** The queue's jobs that were red in a run, in any attempt of it. One that ran into its time limit is red too, though GitHub calls it cancelled and the whole run
 *  with it (51972309685): it ran as long as its limit (job-limits.ts). Any other cancelled job was ended from outside, and says nothing. Neither does the gate of
 *  a cancelled run, which is red whatever the others were. */
export function redIn(r: { conclusion: string | null }, jobs: readonly CiJob[], wanted = queueJobs()): string[] {
  const which = known();
  const red = (j: CiJob): boolean => which(j.name).some(({ id, limit }) => wanted.has(id) && (j.conclusion === "failure" || j.conclusion === "timed_out" ? id !== "gate" || r.conclusion !== "cancelled"
    : j.conclusion === "cancelled" && (j.minutes ?? 0) >= HIT_SHARE * limit));
  return [...new Set(jobs.filter(red).map((j) => j.name))];
}
/** A run that didn't simply end green: only its jobs say whether anything in it was red. One still going can have a red job already. */
const unclear = (r: { status: string; conclusion: string | null; run_attempt: number }): boolean => !(r.status === "completed" && r.conclusion === "success" && r.run_attempt === 1);

export function ask(d: Doors, a: { head: string; base: string }, late = lateFrom(d)): Answer {
  const no = (why: string): Answer => ({ proven: false, why });
  try {
    const tree = d.tree(a.head), at = new Set(d.line().filter((c) => c.tree === tree).map((c) => c.sha)), files = ownFiles();
    const own = d.changed(a.base, a.head).filter((f) => files.includes(f));
    if (own.length > 0) return no(`it changes what decides the tests: ${own.join(", ")}`);
    const [same] = at;
    if (same === undefined) return no(`no commit of ${BRANCH} has this content (main has something else, or more than one pull request is in the group)`);
    late();
    const here = d.runs().filter((r) => at.has(r.head_sha) && r.head_branch === BRANCH && r.event === "workflow_dispatch" && r.path.replace(/@.*$/, "") === ".github/workflows/ci.yml" && r.same_repository);
    if (here.length === 0) return no(`no full run of ${same.slice(0, 10)} was found`);
    const reasons: string[] = [];
    let by: CiRun | undefined;
    for (const r of here) {
      const hours = (d.now().getTime() - Date.parse(r.run_started_at)) / 3_600_000;
      const against = r.status !== "completed" ? "is still going" : r.conclusion !== "success" ? `ended as ${r.conclusion}` : r.run_attempt !== 1 ? `was green at attempt ${r.run_attempt} only`
        : !(hours >= 0 && hours < MAX_HOURS) ? `began ${hours.toFixed(0)} h ago` : undefined;
      if (against !== undefined) { reasons.push(`run ${r.id} ${against}`); continue; }
      late();
      const gone = missing(d.jobs(r.id));
      late();
      if (gone.length === 0) { by = r; break; }
      reasons.push(`run ${r.id} did not run all the queue's jobs green: ${gone.join(", ")}`);
    }
    if (by === undefined) return no(reasons.join("; "));
    // (The queue's own runs of this content are asked for in `landing`, with the red repeats.)
    for (const r of here.filter(unclear)) {
      const red = redIn(r, d.attempts(r.id));
      late();
      if (red.length > 0) return no(`run ${by.id} was green for this content, but run ${r.id} was red for it: ${red.join(", ")}`);
    }
    return { proven: true, why: `run ${by.id} tested exactly this content (${by.head_sha.slice(0, 10)}, tree ${tree.slice(0, 10)}), every job of the queue green`, run: by, tree };
  } catch (e) { return no(`it could not be found out: ${firstLine(e)}`); }
}

/** The landing that speaks against leaving this content's tests out, and why: one of the very same content that was red, or the newest repeat that was red where its
 *  proof was green and that nobody has looked at yet. A run that ended green only when it was started again was red. `own`: the asking landing's own run, which is
 *  in GitHub's list too. */
export function against(d: Doors, tree: string, late = lateFrom(d), own?: number): { run: QueueRun; why: "same" | "repeat" } | undefined {
  const { since, looked } = d.looked(), { runs, total } = d.landings(since);
  if (total > runs.length || runs.length >= MOST_LISTED) throw new Error(`GitHub lists ${runs.length} of the ${total} landings since ${since}: move "since" on in ${LOOKED_FILE}, up to where all red repeats have been looked at`);
  for (const run of runs) {
    const same = run.tree === tree, repeat = run.tree !== null && repeats(run.tree) && !Object.hasOwn(looked, String(run.id));
    if (run.id === own || !unclear(run) || !(same || repeat)) continue;
    late();
    const jobs = d.attempts(run.id);
    late();
    if (redIn(run, jobs).length > 0 && (same || jobs.some((j) => j.passed?.includes(REPEAT_STEP)))) return { run, why: same ? "same" : "repeat" };
  }
  return undefined;
}

/** What a landing does. */
export interface Landing {
  /** Who has tested this content, or will: the run's address in a merge-queue group, the queue for a pull request. Without it everything runs. */
  leftTo?: string;
  /** The run that has tested this content, when it is tested in full all the same (one in ONE_IN). */
  repeats?: string;
  said: string;
}

export function landing(d: Doors, a: { head: string; base: string; event: "merge_group" | "pull_request"; run?: number }): Landing {
  const late = lateFrom(d);
  if (a.event === "pull_request") {
    try {
      const tree = d.tree(a.head), same = d.line().find((c) => c.tree === tree)?.sha.slice(0, 10);
      late();
      return same === undefined ? { said: `This check runs as always: its content is no commit of ${BRANCH}.` }
        : { leftTo: `the merge queue, which tests this very content (${same} of ${BRANCH}) or names the run that has`, said: `This check tests nothing itself: its content is ${same} of ${BRANCH}, and the merge queue tests that very content or names the run that has.` };
    } catch (e) { return { said: `This check runs as always: whether its content is a commit of ${BRANCH} could not be found out (${firstLine(e)}).` }; }
  }
  const p = ask(d, a, late);
  if (!p.proven) return { said: `No proof, so everything runs: ${p.why}.` };
  const url = p.run!.html_url;
  if (repeats(p.tree!)) return { repeats: url, said: `One proven landing in ${ONE_IN}, chosen by its content, is tested in full all the same, and this is one: ${p.why} (${url}).` };
  try {
    const no = against(d, p.tree!, late, a.run);
    if (no?.why === "same") return { said: `Everything runs, though ${url} has tested exactly this content: its landing ${no.run.html_url} was red.` };
    if (no !== undefined) return { said: `Everything runs, though ${url} has tested exactly this content: the repeat ${no.run.html_url} was red where its proof was green, and nobody has looked at it yet. Whoever has adds ${no.run.id} to ${LOOKED_FILE} with what it was.` };
  } catch (e) { return { said: `Everything runs, though ${url} has tested exactly this content: whether a landing speaks against it could not be found out (${firstLine(e)}).` }; }
  return { leftTo: url, said: `Nothing is tested again: ${p.why} (${url}).` };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  const repo = flag("--repo"), head = flag("--head"), base = flag("--base"), event = flag("--event");
  if (repo === "" || head === "" || base === "" || (event !== "merge_group" && event !== "pull_request")) { console.error("usage: proven.ts --repo owner/name --head <commit> --base <commit> --event merge_group|pull_request [--line <folder>] [--run <its own run>]"); process.exit(2); }
  const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
  const lines = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T);
  const ofCi = (query: string[], jq: string): string => run("gh", ["api", "--method", "GET", `repos/${repo}/actions/workflows/ci.yml/runs`, ...query.flatMap((q) => ["-f", q]), "--jq", jq]);
  const l = landing({
    now: () => new Date(),
    tree: (c) => run("git", ["rev-parse", `${c}^{tree}`]).trim(),
    changed: (b, h) => run("git", ["diff", "--name-only", "--no-renames", b, h]).split("\n").filter((x) => x !== ""),
    line: () => run("git", ["-C", flag("--line") || ".", "log", "--first-parent", "--format=%H %T", `refs/remotes/origin/${BRANCH}`]).trim().split("\n").map((x) => ({ sha: x.split(" ")[0]!, tree: x.split(" ")[1]! })),
    runs: () => lines<CiRun>(ofCi([`branch=${BRANCH}`, "event=workflow_dispatch", "per_page=60"],
      ".workflow_runs[] | {id, path, event, head_branch, head_sha, status, conclusion, run_attempt, run_started_at, html_url, same_repository: (.head_repository.id != null and .head_repository.id == .repository.id)}")),
    jobs: (id) => lines<CiJob>(run("gh", ["api", "--paginate", `repos/${repo}/actions/runs/${id}/jobs?per_page=50`, "--jq", ".jobs[] | {name, conclusion}"])),
    looked: () => JSON.parse(readFileSync(join(ROOT, LOOKED_FILE), "utf8")) as Looked,
    landings: (since) => {
      const runs: QueueRun[] = [];
      let total = 0;
      // (A page that isn't full is the last.)
      for (let page = 1; page <= MOST_LISTED / 100 && runs.length === (page - 1) * 100; page++) {
        const got = JSON.parse(ofCi(["event=merge_group", `created=>=${since}`, "exclude_pull_requests=true", "per_page=100", `page=${page}`],
          "{total: .total_count, runs: [.workflow_runs[] | {id, html_url, status, conclusion, run_attempt, tree: .head_commit.tree_id}]}")) as { total: number; runs: QueueRun[] };
        total = got.total;
        runs.push(...got.runs);
      }
      return { runs, total };
    },
    attempts: (id) => lines<CiJob>(run("gh", ["api", "--paginate", `repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=50`, "--jq", ".jobs[] | {name, conclusion, minutes: (try (((.completed_at | fromdate) - (.started_at | fromdate)) / 60) catch null), passed: [.steps[]? | select(.conclusion == \"success\") | .name]}"])),
  }, { head, base, event, run: Number(flag("--run")) || undefined });
  const said = l.said.replace(/\s+/g, " ");
  console.log(said);
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    console.log(`::notice title=already tested::${said}`);
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `### Already tested?\n\n${said}\n\n`);
  }
  // Last, and in one piece: whatever stops this script before leaves no answer, and everything runs.
  if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], `left_to=${l.leftTo ?? ""}\nrepeats=${l.repeats ?? ""}\n`);
}
