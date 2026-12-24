// Starts the full run of the integration branch, and the workflows that no longer start on a push, on the tip of lane-int/moss:
//
//   bun scripts/ci/full-run.ts --repo owner/name --event push|schedule|ended|workflow_dispatch [--force]        (.github/workflows/nightly-lane-int.yml)
//   bun scripts/ci/full-run.ts --repo owner/name --wait <minutes>                                                until no run of the set is going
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
// Following a set (`follow` in the step's outputs): what started runs waits for their end and then asks again as `ended`, so the chain goes on by itself
// while the branch moves and ends when it stands still; the next push, or the schedule, starts it again. A waiter that ran out of time asks too, and the
// set still going is waited for on.
// The workflow lets one of these ask at a time, and this ends only when GitHub lists what it started, so two pushes close together start one set.
// A manual run of the workflow asks only whether the tip has its run; `force` asks nothing.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export const BRANCH = "lane-int/moss";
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
];

export interface ManualRun { path: string; display_title: string; head_sha: string; status: string; conclusion: string | null; created_at: string }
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

export interface Doors { gh(args: string[]): string; now(): Date; sleep(ms: number): void; say(line: string): void }

/** The branch's manual runs, the newest hundred. */
const listRuns = (d: Pick<Doors, "gh">, repo: string): ManualRun[] => d.gh(["api", "--method", "GET", `repos/${repo}/actions/runs`, "-f", `branch=${BRANCH}`, "-f", "event=workflow_dispatch", "-f", "per_page=100", "--jq", ".workflow_runs[] | {path, display_title, head_sha, status, conclusion, created_at}"])
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as ManualRun);

/** Waits until no run of the set is going, looking every LOOK_EVERY; false when `minutes` ran out first. A look GitHub doesn't answer is made again. */
export const LOOK_EVERY_MS = 180_000;
export function waitForSet(d: Doors, a: { repo: string; minutes: number }): boolean {
  const until = d.now().getTime() + a.minutes * 60_000;
  for (let last = -1; ; d.sleep(LOOK_EVERY_MS)) {
    let going: ManualRun[] | undefined;
    try { going = goingOf(listRuns(d, a.repo)); } catch (e) { d.say(`GitHub didn't answer (${(e as Error).message.split("\n")[0]}); asked again`); }
    if (going?.length === 0) { d.say("no run of the set is going"); return true; }
    if (going !== undefined && going.length !== last) { last = going.length; d.say(`${going.length} still going: ${going.map((r) => r.display_title).join(", ")}`); }
    if (d.now().getTime() >= until) { d.say(`still going after ${a.minutes} minutes`); return false; }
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
  for (const t of TARGETS) {
    const name = `${t.file}${t.title === undefined ? "" : ` (${t.title})`}`;
    const { start, why } = due(t, runs, { tip, now: began, event: a.event, force: a.force });
    if (!start) { d.say(`skipped ${name}: ${why}`); continue; }
    try {
      d.gh(["workflow", "run", t.file, "--repo", a.repo, "--ref", BRANCH, ...Object.entries(t.inputs ?? {}).flatMap(([k, v]) => ["-f", `${k}=${v}`])]);
      d.say(`started ${name}: ${why}`);
      started.push(t);
    } catch (e) {
      d.say(`::error::${name} could not be started: ${(e as Error).message.split("\n")[0]}`);
      failed.push(t);
    }
  }
  // Somebody has to be there when these end; and when a waiter ran out of time and the set goes on, again.
  const follow = started.length > 0 || (a.event === "ended" && goingOf(runs).length > 0);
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
  const minutes = Number(flag("--wait") || "0");
  if (flag("--repo") === "" || (flag("--event") === "" && !(minutes > 0))) { console.error("usage: full-run.ts --repo owner/name --event push|schedule|ended|workflow_dispatch [--force], or --wait <minutes>"); process.exit(2); }
  const doors: Doors = {
    gh: (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }), now: () => new Date(), sleep: (ms) => Bun.sleepSync(ms), say: (l) => console.log(l),
  };
  // (Time running out is no failure: the workflow asks again either way, and waits on when the set is still going.)
  if (minutes > 0) { waitForSet(doors, { repo: flag("--repo"), minutes }); process.exit(0); }
  const { started, failed, follow } = startDue(doors, { repo: flag("--repo"), event: flag("--event"), force: argv.includes("--force") });
  // Whether the workflow's job `last results` reads the runs before these.
  if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], `started=${started.length}\nfollow=${follow}\n`);
  process.exit(failed.length > 0 ? 1 : 0);
}
