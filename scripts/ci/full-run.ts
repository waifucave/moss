// Starts the full run of the integration branch, and the workflows that no longer start on a push, on the tip of lane-int/moss:
//
//   bun scripts/ci/full-run.ts --repo owner/name --event push|schedule|ended|workflow_dispatch [--force]        (.github/workflows/nightly-lane-int.yml)
//   bun scripts/ci/full-run.ts --repo owner/name --follow <minutes>                                              starts the set's second step, then waits until none is going
//
// All day, one full set after another (the owner, 2026-12-24; until then about twice a day). TARGETS is the set. A set starts on the newest tip as soon
// as no run of the last one is going: at a push when nothing is going, and when a set has ended and the branch has moved meanwhile, with nobody pushing
// (`ended`: the workflow's own follow-up). So a red has the few changes behind it that came in during one set, not those of half a day.
//   * a set at a time: while one run of the set is going nothing of it starts, so there is never more than one set on the machines we all share;
//   * but never less often than before: a target whose own last run began more than EVERY_HOURS ago starts beside a set that goes on for so long;
//   * a run that is still going is never replaced: ci.yml, ios.yml and others end an older manual run of their own when a new one starts;
//   * a cancelled run is no run: the next push starts one. A run started by hand is one (all of them are workflow_dispatch runs). But a set that ended
//     starts nothing again at the same tip, cancelled or not: what a person stops there stays stopped until somebody pushes;
//   * a tip that has its run already gets no second one.
// A landing goes first. While a merge-queue group, or the check of a pull request into main, waits for a machine, no set starts, and what of a set has not
// been asked for yet waits behind it. So a set starts in two steps: the big run (FIRST), and the other kinds only when every job of the big one asked for so
// far has its machine and no landing waits (`--follow` does that), on the big run's own version (SET_BRANCH). GitHub takes no job back that was asked for: those of the big run keep their place. What a
// set tests stays the same; only the moment changes. A set started by hand asks for all of it at once.
// Following a set (`follow` in the step's outputs): what started runs waits for their end and then asks again as `ended`, so the chain goes on by itself
// while the branch moves and ends when it stands still; the next push, or the schedule, starts it again. A waiter that ran out of time asks too, and the
// set still going is waited for on.
// The workflow lets one of these ask at a time, and this ends only when GitHub lists what it started, so two pushes close together start one set.
// A manual run of the workflow asks only whether the tip has its run; `force` asks nothing.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export const BRANCH = "lane-int/moss";
/** Where a set's second step runs: a branch the workflow puts at the version its big run has, as GitHub starts a workflow on a branch and never on a commit.
 *  So one set proves one version, also when the shared branch moved while it waited. Nobody pushes here, and nothing starts when it moves (what the
 *  workflow's own token pushes starts nothing). */
export const SET_BRANCH = "lane-int/all-day";
export const EVERY_HOURS = 11;

/** `title`: ci.yml says in its run's title what it was (`run-name`); the others have one kind of full run each. */
export interface Target { file: string; title?: string; inputs?: Readonly<Record<string, string>> }
export const TARGETS: readonly Target[] = [
  { file: "ci.yml", title: "CI · all · all", inputs: { only: "all", scope: "all" } },
  { file: "ci.yml", title: "CI · acceptance-windows · all", inputs: { only: "acceptance-windows" } },
  { file: "ios.yml", title: "iOS apps · full" },
  { file: "ios-engine.yml" },
  { file: "phone-core.yml" },
  { file: "wm-win-mount-rows.yml" },
  { file: "android.yml" },
  { file: "android-engine.yml" },
  { file: "deb-mount.yml" },
  { file: "fedora-mount.yml" },
  { file: "local-ports-apparmor.yml" },
  { file: "services-dry-run.yml" },
  { file: "screen-joined.yml" },
  { file: "local-model.yml" },
];

export interface ManualRun { id: number; path: string; display_title: string; head_sha: string; status: string; conclusion: string | null; created_at: string }
export interface Asked { tip: string; now: Date; event: string; force?: boolean }

const NO_RUN = ["cancelled", "skipped", "startup_failure"];
/** A run of this kind, also one started to be kept (`· kept` in its title: a new one would end it like any other). */
export const isRunOf = (t: Target, r: Pick<ManualRun, "path" | "display_title">): boolean =>
  r.path.replace(/^.*\//, "").replace(/@.*$/, "") === t.file && (t.title === undefined || r.display_title === t.title || r.display_title === `${t.title} · kept`);

const targetRuns = (runs: readonly ManualRun[]): ManualRun[] => runs.filter((r) => TARGETS.some((t) => isRunOf(t, r)));
/** The runs of the set that have not ended, of whichever tip. */
export const goingOf = (runs: readonly ManualRun[]): ManualRun[] => targetRuns(runs).filter((r) => r.status !== "completed");

/** Whether a target starts now, and why (not). `runs`: the branch's manual runs, of every workflow. */
export function due(t: Target, runs: readonly ManualRun[], a: Asked): { start: boolean; why: string } {
  if (a.force === true) return { start: true, why: "forced" };
  const mine = runs.filter((r) => isRunOf(t, r) && !(r.status === "completed" && NO_RUN.includes(r.conclusion ?? "")));
  if (mine.some((r) => r.head_sha === a.tip)) return { start: false, why: "the tip already has a run" };
  if (a.event === "workflow_dispatch") return { start: true, why: "started by hand" };
  if (mine.some((r) => r.status !== "completed")) return { start: false, why: "one is still going" };
  if (a.event === "ended" && runs.some((r) => isRunOf(t, r) && r.head_sha === a.tip)) return { start: false, why: "its run at this tip was cancelled" };
  const hours = (a.now.getTime() - Math.max(...mine.map((r) => Date.parse(r.created_at)))) / 3_600_000;
  const since = mine.length === 0 ? "no run found" : `the last one began ${hours.toFixed(1)} h ago`;
  const going = goingOf(runs);
  if (going.length > 0 && hours <= EVERY_HOURS) return { start: false, why: `the set is still going (${going.length} of its runs)` };
  return { start: true, why: since };
}

/** The set's first step: the big run. The other kinds are its second. */
export const FIRST = TARGETS[0]!;
/** The kinds of the set's second step that nobody has asked for since its big run began. */
export function owedOf(runs: readonly ManualRun[]): { first: ManualRun | undefined; owed: Target[] } {
  const first = runs.filter((r) => isRunOf(FIRST, r) && !NO_RUN.includes(r.conclusion ?? "")).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (first === undefined) return { first, owed: [] };
  const since = Date.parse(first.created_at);
  return { first, owed: TARGETS.filter((t) => t !== FIRST && !runs.some((r) => isRunOf(t, r) && (r.status !== "completed" || r.head_sha === first.head_sha || Date.parse(r.created_at) >= since))) };
}

export interface Doors { gh(args: string[]): string; now(): Date; sleep(ms: number): void; say(line: string): void }

/** The branch's manual runs and those of the sets' second steps, the newest hundred of each. */
const listRuns = (d: Pick<Doors, "gh">, repo: string): ManualRun[] => [BRANCH, SET_BRANCH].flatMap((branch) => d.gh(["api", "--method", "GET", `repos/${repo}/actions/runs`, "-f", `branch=${branch}`, "-f", "event=workflow_dispatch", "-f", "per_page=100", "--jq", ".workflow_runs[] | {id, path, display_title, head_sha, status, conclusion, created_at}"])
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as ManualRun));

const lines = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T);
interface AskedJob { name: string; status: string; created_at: string; completed_at: string | null }
const jobsOf = (d: Pick<Doors, "gh">, repo: string, run: number): AskedJob[] =>
  lines<AskedJob>(d.gh(["api", "--paginate", `repos/${repo}/actions/runs/${run}/jobs?per_page=100`, "--jq", ".jobs[] | {name, status, created_at, completed_at}"]));
/** Whether a landing's run waits for a machine: longer than the moment GitHub always takes, or no job of it asked for yet. */
function waits(d: Pick<Doors, "gh" | "now">, repo: string, run: number): boolean {
  const jobs = jobsOf(d, repo, run);
  return jobs.length === 0 || jobs.some((j) => j.status === "queued" && d.now().getTime() - Date.parse(j.created_at) >= WAITS_MS);
}
/** What keeps the big run from having all it asked for; undefined: nothing. Its jobs are asked for once `changes`, its first, has said which. */
function bigLacks(d: Pick<Doors, "gh" | "now">, repo: string, run: number): string | undefined {
  const jobs = jobsOf(d, repo, run), sizes = jobs.find((j) => j.name === "changes");
  if (sizes?.completed_at == null || d.now().getTime() - Date.parse(sizes.completed_at) < WAITS_MS) return "it has not asked for its jobs yet";
  const queued = jobs.filter((j) => j.status === "queued").length;
  return queued > 0 ? `${queued} of its jobs have no machine yet` : undefined;
}
export const WAITS_MS = 60_000;
/** Older than this, a landing's run that never ended is one GitHub forgot (one of 2026-09 is still listed as queued). */
const FORGOTTEN_MS = 6 * 3_600_000;

/** The landings that wait for a machine: a merge-queue group, or a pull request into main. */
export function landingsWaiting(d: Pick<Doors, "gh" | "now">, repo: string): string[] {
  type R = { id: number; head_branch: string; status: string; created_at: string; bases: string[] };
  return ["merge_group", "pull_request"].flatMap((event) =>
    lines<R>(d.gh(["api", "--method", "GET", `repos/${repo}/actions/runs`, "-f", `event=${event}`, "-f", "per_page=50", "--jq", ".workflow_runs[] | {id, head_branch, status, created_at, bases: [.pull_requests[].base.ref]}"]))
      .filter((r) => r.status !== "completed" && d.now().getTime() - Date.parse(r.created_at) < FORGOTTEN_MS && (event === "merge_group" || r.bases.length === 0 || r.bases.includes("main")))
      .filter((r) => waits(d, repo, r.id)).map((r) => `${event === "merge_group" ? "the merge queue's group" : "the pull request"} ${r.head_branch} (run ${r.id})`));
}

const nameOf = (t: Target): string => `${t.file}${t.title === undefined ? "" : ` (${t.title})`}`;
/** Puts the sets' branch at a version; made when it isn't there yet. */
function standAt(d: Doors, repo: string, sha: string): void {
  try { d.gh(["api", "--method", "PATCH", `repos/${repo}/git/refs/heads/${SET_BRANCH}`, "-f", `sha=${sha}`, "-F", "force=true"]); }
  catch { d.gh(["api", "--method", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${SET_BRANCH}`, "-f", `sha=${sha}`]); }
}

/** Asks GitHub for one kind on a branch's tip; false, and said, when it refuses. */
function begin(d: Doors, repo: string, t: Target, why: string, branch = BRANCH): boolean {
  try {
    d.gh(["workflow", "run", t.file, "--repo", repo, "--ref", branch, ...Object.entries(t.inputs ?? {}).flatMap(([k, v]) => ["-f", `${k}=${v}`])]);
    d.say(`started ${nameOf(t)}: ${why}`);
    return true;
  } catch (e) { d.say(`::error::${nameOf(t)} could not be started: ${(e as Error).message.split("\n")[0]}`); return false; }
}

/** Goes with a set, looking every LOOK_EVERY: starts its second step once the big run has its machines and no landing waits, then waits until nothing of it is
 *  going and no landing waits, so the next one can start. `ended` false: `minutes` ran out first. A look GitHub doesn't answer is made again. */
export const LOOK_EVERY_MS = 180_000;
export function followSet(d: Doors, a: { repo: string; minutes: number }): { ended: boolean; failed: Target[] } {
  const until = d.now().getTime() + a.minutes * 60_000, failed: Target[] = [];
  let last = "";
  const say = (l: string): void => { if (l !== last) d.say(l); last = l; };
  for (;; d.sleep(LOOK_EVERY_MS)) {
    try {
      const runs = listRuns(d, a.repo), going = goingOf(runs), { first, owed } = owedOf(runs), left = owed.filter((t) => !failed.includes(t));
      if (left.length > 0 || going.length === 0) {
        const landings = landingsWaiting(d, a.repo);
        const lacks = left.length > 0 && first!.status !== "completed" ? bigLacks(d, a.repo, first!.id) : undefined;
        if (landings.length > 0) say(`a landing goes first: ${landings.join(", ")} waits for machines${left.length > 0 ? `; ${left.length} kinds of the set wait behind it` : ""}`);
        else if (lacks !== undefined) say(`${left.length} kinds of the set wait for its big run: ${lacks}`);
        else if (left.length > 0) {
          let on = SET_BRANCH, where = `on its version ${first!.head_sha.slice(0, 10)}`;
          // (Not moved: the kinds still run, on the shared branch's tip.)
          try { standAt(d, a.repo, first!.head_sha); } catch (e) { d.say(`::warning::${SET_BRANCH} could not be put at ${first!.head_sha.slice(0, 10)} (${(e as Error).message.split("\n")[0]})`); on = BRANCH; where = `on the tip of ${BRANCH}`; }
          for (const t of left) if (!begin(d, a.repo, t, `the big run has its machines, and no landing waits; ${where}`, on)) failed.push(t);
          last = "";
        }
        else { d.say("no run of the set is going"); return { ended: true, failed }; }
      } else say(`${going.length} still going: ${going.map((r) => r.display_title).join(", ")}`);
    } catch (e) { d.say(`GitHub didn't answer (${(e as Error).message.split("\n")[0]}); asked again`); }
    if (d.now().getTime() >= until) { d.say(`still going after ${a.minutes} minutes`); return { ended: false, failed }; }
  }
}

/** Asks for each target and starts those that are due; a target that can't be started is said and fails the caller at the end. */
export function startDue(d: Doors, a: { repo: string; event: string; force?: boolean }): { started: Target[]; failed: Target[]; follow: boolean } {
  const tip = d.gh(["api", `repos/${a.repo}/git/ref/heads/${BRANCH}`, "--jq", ".object.sha"]).trim();
  d.say(`the tip of ${BRANCH} is ${tip.slice(0, 10)}`);
  const list = (): ManualRun[] => listRuns(d, a.repo);
  const runs = list();
  const began = d.now();
  const started: Target[] = [], failed: Target[] = [];
  const asked = TARGETS.map((t) => ({ t, ...due(t, runs, { tip, now: began, event: a.event, force: a.force }) }));
  for (const x of asked) if (!x.start) d.say(`skipped ${nameOf(x.t)}: ${x.why}`);
  let begins = asked.filter((x) => x.start), later = false;
  // By hand all of it starts at once. Else a landing goes first, a set whose second step is still owed gets that first, and a new one begins with its big run;
  // `later`: whoever follows does the rest.
  if (begins.length > 0 && a.force !== true && a.event !== "workflow_dispatch") {
    let landings: string[];
    try { landings = landingsWaiting(d, a.repo); } catch (e) { landings = [`GitHub didn't say whether one waits (${(e as Error).message.split("\n")[0]})`]; }
    const { owed } = owedOf(runs), idle = goingOf(runs).length === 0;
    if (landings.length > 0) { d.say(`nothing starts now, a landing goes first: ${landings.join(", ")}`); begins = []; later = true; }
    // (not when whoever followed it says it is over: then those kinds could not be started, and the new set asks for them again)
    else if (a.event !== "ended" && idle && owed.length > 0) { d.say(`the last set still owes ${owed.length} kinds, they come first: ${owed.map(nameOf).join(", ")}`); begins = []; later = true; }
    else if (begins.some((x) => x.t === FIRST)) { if (begins.length > 1) d.say(`${begins.length - 1} kinds start once the big run has its machines`); begins = begins.filter((x) => x.t === FIRST); }
  }
  for (const { t, why } of begins) (begin(d, a.repo, t, why) ? started : failed).push(t);
  // Somebody has to be there for the rest and when these end; and when who waited ran out of time and the set goes on, again.
  const follow = later || started.length > 0 || (a.event === "ended" && goingOf(runs).length > 0);
  // GitHub lists a new run a few seconds after it took it: the next push asks only after that, and finds it.
  const listed = (t: Target): boolean => list().some((r) => isRunOf(t, r) && Date.parse(r.created_at) >= began.getTime() - 60_000);
  for (let i = 0; started.length > 0 && i < 12; i++) {
    if (started.every(listed)) return { started, failed, follow };
    d.sleep(5_000);
  }
  if (started.length > 0) d.say("::warning::GitHub does not list every started run after a minute: a push right now could start one again");
  return { started, failed, follow };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  const minutes = Number(flag("--follow") || "0");
  if (flag("--repo") === "" || (flag("--event") === "" && !(minutes > 0))) { console.error("usage: full-run.ts --repo owner/name --event push|schedule|ended|workflow_dispatch [--force], or --follow <minutes>"); process.exit(2); }
  const doors: Doors = {
    gh: (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }), now: () => new Date(), sleep: (ms) => Bun.sleepSync(ms), say: (l) => console.log(l),
  };
  // (Time running out is no failure: the workflow asks again either way, and waits on when the set is still going.)
  if (minutes > 0) process.exit(followSet(doors, { repo: flag("--repo"), minutes }).failed.length > 0 ? 1 : 0);
  const { started, failed, follow } = startDue(doors, { repo: flag("--repo"), event: flag("--event"), force: argv.includes("--force") });
  // Whether the workflow's job `last results` reads the runs before these.
  if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], `started=${started.length}\nfollow=${follow}\n`);
  process.exit(failed.length > 0 ? 1 : 0);
}
