// What a lane's own branch does about the runs it already has on GitHub:
//
//   bun scripts/ci/lane-runs.ts cancel-older --ref lane/x --sha <head> [--created-at <iso>] [--event <event>] [--repo owner/name]
//       a newer head cancels the lane's QUEUED runs on older heads, of every workflow and every kind (push or dispatch). Only on `lane/**`
//       refs; never main, `lane-int/**`, the merge queue (`gh-readonly-queue/**`) or a schedule. Only runs GitHub reports as queued, waiting or
//       pending, on another head and created before this one; the same head keeps its runs. GitHub reports a run as `queued` again whenever its
//       remaining jobs wait for a machine, so each such run's jobs are read first: a run with at least half of its jobs finished (skipped jobs
//       not counted) is kept, and so is a run whose jobs can't be read. One line per run cancelled or kept. A failure to read or to cancel is
//       a warning and never fails the caller (ci.yml's `changes` job, `scripts/ci/lane start`).
//   bun scripts/ci/lane-runs.ts make-room --ref lane/x --sha <head> [--starts all,acceptance-windows] [--repo owner/name]
//       what `scripts/ci/lane start` does from the computer that pushes, before it starts the new run: ends the lane's runs on OLDER heads that the new one
//       makes stale. In progress or not: an own run of ci.yml and a quick iPhone run (ORDINARY, by their titles), and the runs of the kinds started now
//       (--starts: ci.yml's `only`, whatever their scope); of every other workflow and kind those that wait for a machine, as cancel-older does. Never
//       one started with `keep` (its title says it), never a run on this head, never on main, `lane-int/**` or the merge queue. A phone's, a picture's
//       or a Windows run that is under way goes on: a newer run of its workflow ends it, by that workflow's own group. One look at GitHub's list, one
//       request for each run ended. (In the 24 hours to 2026-12-23 00:42 UTC, 6,460 of 31,363 Mac minutes went to a head that a newer run of its branch
//       had already replaced.)
//   A run is ended with GitHub's force-cancel: an ordinary cancel lets jobs that say `always()` ask for a machine first, and what replaces the run waits.
//   bun scripts/ci/lane-runs.ts dispatch-covered --ref lane/x --sha <head> --base <commit> [--repo owner/name]
//       the workflows an own run covers in place of their own push trigger (COVERED): when the lane's diff since --base touches the paths a
//       workflow names, it is dispatched on the head, once per head. With --round, for the round (.github/workflows/round.yml): the long ones too.
//   COVERED='["local-model.yml"]' bun scripts/ci/lane-runs.ts read-covered --ref lane/x --sha <head> [--repo owner/name]
//       both gates' last question, and the round's: waits for the runs of these workflows on the head and exits 1 for one that is red, was ended, has not
//       ended in time or never started.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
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
export function supersededRuns(runs: readonly TitledRun[], cur: { ref: string; sha: string; createdAt: string; event?: string }): RunInfo[] {
  if (!isLaneRef(cur.ref)) return [];
  if (cur.event === "merge_group" || cur.event === "schedule") return [];
  return runs.filter((r) => (NOT_STARTED as readonly string[]).includes(r.status) && !isKept(r) && r.head_sha !== cur.sha && r.created_at < cur.createdAt && (r.head_branch === undefined || r.head_branch === cur.ref.replace(/^refs\/heads\//, "")));
}

/** The titles of a lane's ordinary runs (ci.yml's and ios.yml's `run-name`): what a newer head ends. */
export const ORDINARY: readonly string[] = ["CI · all · own", "iOS apps · quick"];
/** Started with `keep`: nothing but its own end ends it. */
export const isKept = (r: { display_title?: string }): boolean => (r.display_title ?? "").endsWith(" · kept");

export type TitledRun = RunInfo & { display_title?: string; event?: string };
/** Why a new head ends a run of its branch: it is ordinary, or of a kind that is started now; "waits": only if it has not got far (halfFinished). */
export function staleBy(r: TitledRun, cur: { ref: string; sha: string; starts?: readonly string[] }): "ends" | "waits" | undefined {
  if (!isLaneRef(cur.ref) || r.status === "completed" || r.head_sha === cur.sha || isKept(r) || (r.head_branch !== undefined && r.head_branch !== cur.ref.replace(/^refs\/heads\//, ""))) return undefined;
  const title = r.display_title ?? "";
  if (ORDINARY.includes(title) || (cur.starts ?? []).some((only) => title.startsWith(`CI · ${only} · `))) return "ends";
  return (NOT_STARTED as readonly string[]).includes(r.status) ? "waits" : undefined;
}

/** Ends one run at once. `force-cancel` asks no job of it for a machine any more; where GitHub refuses that, the ordinary cancel. */
function endRun(gh: Gh, repo: string | undefined, id: number): void {
  try { gh(["api", "--method", "POST", `${repoPath(repo)}/actions/runs/${id}/force-cancel`]); }
  catch { gh(["api", "--method", "POST", `${repoPath(repo)}/actions/runs/${id}/cancel`]); }
}

const jobsOf = (gh: Gh, repo: string | undefined, id: number): string[] =>
  gh(["api", "--method", "GET", "--paginate", `${repoPath(repo)}/actions/runs/${id}/jobs`, "-f", "filter=latest", "-f", "per_page=30", "--jq", ".jobs[] | \"\\(.status) \\(.conclusion // \"-\")\""]).split("\n").filter((l) => l.trim() !== "");
const first = (e: unknown): string => (e as Error).message.split("\n")[0]!;

/** Ends what a new head makes stale (staleBy), one line each. Every failure is a warning. */
export function makeRoom(gh: Gh, cur: { ref: string; sha: string; starts?: readonly string[]; repo?: string }, say: (line: string) => void = console.log): number {
  if (!isLaneRef(cur.ref)) return 0;
  const branch = cur.ref.replace(/^refs\/heads\//, "");
  let runs: TitledRun[];
  try {
    runs = gh(["api", "--method", "GET", `${repoPath(cur.repo)}/actions/runs`, "-f", `branch=${branch}`, "-f", "per_page=100", "--jq", '.workflow_runs[] | select(.status != "completed") | {id, name, display_title, event, status, head_sha, head_branch, created_at}'])
      .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as TitledRun);
  } catch (e) { say(`lane-runs: warning: could not list the runs of ${branch} (${first(e)}); nothing ended`); return 0; }
  let ended = 0;
  for (const r of runs) {
    const why = staleBy(r, { ...cur, ref: branch });
    if (why === undefined) continue;
    const what = `run ${r.id} (${r.display_title !== undefined && r.display_title.startsWith(r.name) ? r.display_title : r.name}, head ${r.head_sha.slice(0, 9)}, ${r.status})`;
    if (why === "waits") {
      try {
        const jobs = jobsOf(gh, cur.repo, r.id);
        // (One that was ended already and only waits to say so has most of its jobs done too: it goes.)
        if (halfFinished(jobs) && !jobs.some((j) => j.endsWith(" cancelled"))) { const { done, total } = jobCounts(jobs); say(`kept ${what}: ${done} of ${total} jobs finished (skipped jobs not counted)`); continue; }
      } catch (e) { say(`lane-runs: warning: could not read the jobs of run ${r.id} (${first(e)}); kept`); continue; }
    }
    try { endRun(gh, cur.repo, r.id); say(`ended ${what}: ${cur.sha.slice(0, 9)} takes its place`); ended++; } catch (e) { say(`lane-runs: warning: could not end run ${r.id} (${first(e)})`); }
  }
  return ended;
}

export interface Gh { (args: string[]): string }
const repoPath = (repo?: string) => (repo === undefined || repo === "" ? "repos/{owner}/{repo}" : `repos/${repo}`);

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


/** Lists and cancels. `gh` runs the GitHub CLI (or a stand-in); every failure is a warning. Returns the lines it printed. */
export function cancelOlder(gh: Gh, cur: { ref: string; sha: string; createdAt: string; event?: string; repo?: string }, say: (line: string) => void = console.log): number {
  if (!isLaneRef(cur.ref) || cur.event === "merge_group" || cur.event === "schedule") return 0;
  const branch = cur.ref.replace(/^refs\/heads\//, "");
  let cancelled = 0;
  const seen = new Set<number>();
  for (const status of NOT_STARTED) {
    let runs: TitledRun[] = [];
    try {
      const out = gh(["api", "--method", "GET", `${repoPath(cur.repo)}/actions/runs`, "-f", `branch=${branch}`, "-f", `status=${status}`, "-f", "per_page=100", "--jq", ".workflow_runs[] | {id, name, display_title, status, head_sha, head_branch, created_at}"]);
      runs = out.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as TitledRun);
    } catch (e) {
      say(`lane-runs: warning: could not list the ${status} runs of ${branch} (${(e as Error).message.split("\n")[0]}); nothing cancelled for them`);
      continue;
    }
    for (const r of supersededRuns(runs, { ref: branch, sha: cur.sha, createdAt: cur.createdAt, event: cur.event })) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      let jobs: string[];
      try {
        jobs = jobsOf(gh, cur.repo, r.id);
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
        endRun(gh, cur.repo, r.id);
        say(`cancelled run ${r.id} (${r.name}, head ${r.head_sha.slice(0, 9)}, ${r.status}): superseded by ${cur.sha.slice(0, 9)}`);
        cancelled++;
      } catch (e) {
        say(`lane-runs: warning: could not cancel run ${r.id} (${(e as Error).message.split("\n")[0]})`);
      }
    }
  }
  return cancelled;
}

/** A workflow beside ci.yml whose red means a fault a person meets. A lane's own run starts it on the lane's head when the lane's diff touches its paths,
 *  and both of that run's gates read how it ended (`readCovered`); the round does the same with all of the version's changes. Before 2026-12-30 it was
 *  started and read by nobody: local-model.yml was red on every branch for five hours. */
export interface Covered {
  file: string;
  /** What it catches, in a word for the log. */
  what: string;
  /** Given with a lane's start; the round starts it whole. */
  lane?: Readonly<Record<string, string>>;
  /** Too long for a lane's run (three quarters of an hour of four Windows machines): the round alone. */
  roundOnly?: true;
}
export const COVERED: readonly Covered[] = [
  { file: "local-ports-apparmor.yml", what: "local ports on a stock Ubuntu" },
  { file: "local-model.yml", what: "the local model on every system, and no internet" },
  { file: "phone-core.yml", what: "the phones' core against the engine", lane: { linux_only: "true" } },
  { file: "phone-licences.yml", what: "the licences the phone apps show" },
  { file: "spike-screen.yml", what: "watching and driving a screen: the helpers' tests on each system" },
  { file: "deb-mount.yml", what: "the Debian package's folders and keyring" },
  { file: "fedora-mount.yml", what: "the Fedora package's folders" },
  { file: "package-manifests.yml", what: "Homebrew's and winget's own checks" },
  { file: "wm-win-mount-rows.yml", what: "folders of another environment on Windows", roundOnly: true },
];

/** The paths a covered workflow names: those of its merge-queue trigger, or of its push where it has none there. */
export function coveredPaths(file: string, root = ROOT): string[] {
  const doc = Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { on?: { merge_group?: { paths?: string[] } | null; push?: { paths?: string[] } | null } };
  return doc.on?.merge_group?.paths ?? doc.on?.push?.paths ?? [];
}

/** The covered workflows a change needs. `changed` undefined: nobody could tell what changed, so all of them. */
export function coveredFor(changed: readonly string[] | undefined, o: { round?: boolean; root?: string } = {}): string[] {
  return COVERED.filter((c) => c.roundOnly !== true || o.round === true).map((c) => c.file).filter((file) => {
    if (changed === undefined) return true;
    const paths = coveredPaths(file, o.root).map((g) => new Bun.Glob(g));
    return changed.some((p) => paths.some((g) => g.match(p)));
  });
}

interface BesideRun { id: number; path: string; display_title: string; status: string; conclusion: string | null; created_at: string; html_url: string }
/** The head's own runs of every workflow, the newest first. One request for all: a workflow's token has a thousand an hour. */
function besideRuns(gh: Gh, cur: { branch: string; sha: string; repo?: string }): BesideRun[] {
  return gh(["api", "--method", "GET", `${repoPath(cur.repo)}/actions/runs`, "-f", `branch=${cur.branch}`, "-f", `head_sha=${cur.sha}`, "-f", "per_page=100", "--jq",
    ".workflow_runs[] | {id, path, display_title, status, conclusion, created_at, html_url}"])
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as BesideRun).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
/** The run that counts for a file: the newest that was not ended from outside. One that only made the model's release (its title says so) tested nothing. */
const counts = (runs: readonly BesideRun[], file: string): BesideRun | undefined =>
  runs.find((r) => r.path.replace(/^.*\//, "").replace(/@.*$/, "") === file && r.conclusion !== "cancelled" && !r.display_title.endsWith(" · release"));

/** Dispatches each covered workflow the change needs, unless the head already has a run of it. A failure is a warning here: `readCovered` finds no run of it
 *  and is red. Returns the files dispatched. */
export function dispatchCovered(gh: Gh, cur: { ref: string; sha: string; changed: readonly string[] | undefined; repo?: string; round?: boolean }, say: (line: string) => void = console.log, root = ROOT): string[] {
  if (!isLaneRef(cur.ref)) return [];
  const branch = cur.ref.replace(/^refs\/heads\//, "");
  const need = coveredFor(cur.changed, { round: cur.round === true, root }), done: string[] = [];
  let runs: BesideRun[] = [];
  if (need.length > 0) try { runs = besideRuns(gh, { branch, sha: cur.sha, ...(cur.repo === undefined ? {} : { repo: cur.repo }) }); } catch (e) { say(`lane-runs: warning: could not list the head's runs (${first(e)}); each is started`); }
  for (const file of need) {
    const have = counts(runs, file);
    if (have !== undefined) { say(`${file}: the head already has a run (${have.html_url})`); continue; }
    const inputs = cur.round === true ? {} : COVERED.find((c) => c.file === file)!.lane ?? {};
    try {
      gh(["api", "--method", "POST", `${repoPath(cur.repo)}/actions/workflows/${file}/dispatches`, "-f", `ref=${branch}`, ...Object.entries(inputs).flatMap(([k, v]) => ["-f", `inputs[${k}]=${v}`])]);
      say(`dispatched ${file} on ${branch} (the change touches its paths; its own push trigger does not start on this branch)`);
      done.push(file);
    } catch (e) {
      say(`lane-runs: warning: could not dispatch ${file} (${first(e)}); start it by hand: gh workflow run ${file} --ref ${branch}`);
    }
  }
  return done;
}

/** How long a run may be nowhere to be seen, and how long one is waited for: a gate asks last, when most have long ended. */
export const SEEN_WITHIN_MS = 5 * 60_000, ENDS_WITHIN_MS = 75 * 60_000, ASK_EVERY_MS = 60_000;
export interface Waits { now(): number; sleep(ms: number): Promise<void> }

/** Whether every workflow that was to run beside this one passed. A run that never started, was ended from outside, has not ended in time or can't be read
 *  is not green. */
export async function readCovered(gh: Gh, cur: { ref: string; sha: string; files: readonly string[]; repo?: string }, w: Waits, say: (line: string) => void = console.log): Promise<{ wrong: string[] }> {
  const branch = cur.ref.replace(/^refs\/heads\//, ""), began = w.now(), wrong: string[] = [];
  const what = (file: string): string => { const c = COVERED.find((x) => x.file === file); return c === undefined ? file : `${file} (${c.what})`; };
  let open = [...new Set(cur.files)];
  while (open.length > 0) {
    let runs: BesideRun[] | undefined, why = "";
    try { runs = besideRuns(gh, { branch, sha: cur.sha, ...(cur.repo === undefined ? {} : { repo: cur.repo }) }); } catch (e) { why = first(e); }
    const waited = w.now() - began;
    open = open.filter((file) => {
      const r = runs === undefined ? undefined : counts(runs, file);
      if (r?.status === "completed") {
        if (r.conclusion === "success") say(`${what(file)}: green (${r.html_url})`); else wrong.push(`${what(file)}: ${r.conclusion ?? "no result"} (${r.html_url})`);
        return false;
      }
      if (runs !== undefined && r === undefined && waited >= SEEN_WITHIN_MS) { wrong.push(`${what(file)}: no run of it on this head, so it has not run`); return false; }
      if (waited < ENDS_WITHIN_MS) return true;
      wrong.push(r === undefined ? `${what(file)}: its runs could not be read (${why})` : `${what(file)}: not ended yet (${r.html_url})`);
      return false;
    });
    if (open.length > 0) await w.sleep(ASK_EVERY_MS);
  }
  return { wrong };
}

/** The list a gate was given: a JSON list of files, written by the job that started them. None at all is not an empty one. */
export function coveredList(text: string | undefined): string[] | undefined {
  try {
    const list = JSON.parse(text ?? "") as unknown;
    return Array.isArray(list) && list.every((f) => typeof f === "string" && COVERED.some((c) => c.file === f)) ? (list as string[]) : undefined;
  } catch { return undefined; }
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
    } else if (argv[0] === "make-room" && ref !== "" && sha !== "") {
      const n = makeRoom(realGh, { ref, sha, starts: (flag("--starts") ?? "").split(",").filter(Boolean), repo: flag("--repo") });
      if (n === 0) console.log(`lane-runs: no older run to end on ${ref}`);
    } else if (argv[0] === "dispatch-covered" && ref !== "" && sha !== "") {
      const base = flag("--base") ?? "", round = argv.includes("--round");
      let changed: string[] | undefined;
      try { if (base !== "") changed = execFileSync("git", ["diff", "--name-only", "--no-renames", base, sha], { encoding: "utf8" }).split("\n").filter(Boolean); } catch (e) { console.log(`lane-runs: warning: ${first(e)}`); }
      if (changed === undefined) console.log("lane-runs: nobody can tell what changed, so every workflow that runs beside this one is started");
      // Before anything is started: the gates ask for each of these, started or not.
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `covered=${JSON.stringify(isLaneRef(ref) ? coveredFor(changed, { round }) : [])}\n`);
      dispatchCovered(realGh, { ref, sha, changed, repo: flag("--repo"), round });
    } else if (argv[0] === "read-covered" && ref !== "" && sha !== "") {
      const files = coveredList(process.env.COVERED);
      const { wrong } = files === undefined ? { wrong: ["what was to run beside this run was not said, so nobody can tell that it passed"] }
        : await readCovered(realGh, { ref, sha, files, repo: flag("--repo") }, { now: Date.now, sleep: (ms) => Bun.sleep(ms) });
      if (files?.length === 0) console.log("nothing had to run beside this run");
      for (const w of wrong) console.log(`::error title=beside this run::${w}`);
      if (wrong.length > 0) process.exit(1);
    } else {
      console.error("usage: lane-runs.ts cancel-older --ref <lane/x> --sha <head> | make-room --ref <lane/x> --sha <head> [--starts <only,...>] | dispatch-covered --ref <lane/x> --sha <head> --base <commit> [--round] | read-covered --ref <lane/x> --sha <head> (COVERED: the list)");
    }
  } catch (e) {
    console.log(`lane-runs: warning: ${(e as Error).message.split("\n")[0]}`);
    if (argv[0] === "read-covered") process.exit(1);
  }
  process.exit(0);
}
