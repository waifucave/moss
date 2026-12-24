// Starts the full run of the integration branch, and the workflows that no longer start on a push, on the tip of lane-int/moss:
//
//   bun scripts/ci/full-run.ts --repo owner/name --event push|schedule|workflow_dispatch [--force]        (.github/workflows/nightly-lane-int.yml)
//
// About twice a day. GitHub starts a schedule when it likes (cimd-live.yml, due at 06:17 UTC, ran 85 times in the 86 days to 2026-12-22 and started
// 0.9 to 20 hours after its time, half of them more than 7.8), so a push to the branch asks too: a target starts when its last run BEGAN more than
// EVERY_HOURS ago. The schedule asks the same question, for the days without a push. Per target:
//   * a run that is still going is never replaced: ci.yml, ios.yml and others end an older manual run of their own when a new one starts;
//   * a cancelled run is no run: the next push starts one. A run started by hand is one (all of them are workflow_dispatch runs);
//   * a tip that has its run already gets no second one.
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
export const isRunOf = (t: Target, r: ManualRun): boolean => r.path.replace(/^.*\//, "").replace(/@.*$/, "") === t.file && (t.title === undefined || r.display_title === t.title);

/** Whether a target starts now, and why (not). `runs`: the branch's manual runs, of every workflow. */
export function due(t: Target, runs: readonly ManualRun[], a: Asked): { start: boolean; why: string } {
  if (a.force === true) return { start: true, why: "forced" };
  const mine = runs.filter((r) => isRunOf(t, r) && !(r.status === "completed" && NO_RUN.includes(r.conclusion ?? "")));
  if (mine.some((r) => r.head_sha === a.tip)) return { start: false, why: "the tip already has a run" };
  if (a.event === "workflow_dispatch") return { start: true, why: "started by hand" };
  if (mine.some((r) => r.status !== "completed")) return { start: false, why: "one is still going" };
  const last = Math.max(...mine.map((r) => Date.parse(r.created_at)));
  const hours = (a.now.getTime() - last) / 3_600_000;
  if (hours <= EVERY_HOURS) return { start: false, why: `the last one began ${hours.toFixed(1)} h ago` };
  return { start: true, why: mine.length === 0 ? "no run found" : `the last one began ${hours.toFixed(1)} h ago` };
}

export interface Doors { gh(args: string[]): string; now(): Date; sleep(ms: number): void; say(line: string): void }

/** Asks for each target and starts those that are due; a target that can't be started is said and fails the caller at the end. */
export function startDue(d: Doors, a: { repo: string; event: string; force?: boolean }): { started: Target[]; failed: Target[] } {
  const tip = d.gh(["api", `repos/${a.repo}/git/ref/heads/${BRANCH}`, "--jq", ".object.sha"]).trim();
  d.say(`the tip of ${BRANCH} is ${tip.slice(0, 10)}`);
  const list = (): ManualRun[] => d.gh(["api", "--method", "GET", `repos/${a.repo}/actions/runs`, "-f", `branch=${BRANCH}`, "-f", "event=workflow_dispatch", "-f", "per_page=100", "--jq", ".workflow_runs[] | {path, display_title, head_sha, status, conclusion, created_at}"])
    .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as ManualRun);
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
  // GitHub lists a new run a few seconds after it took it: the next push asks only after that, and finds it.
  const listed = (t: Target): boolean => list().some((r) => isRunOf(t, r) && Date.parse(r.created_at) >= began.getTime() - 60_000);
  for (let i = 0; started.length > 0 && i < 12; i++) {
    if (started.every(listed)) return { started, failed };
    d.sleep(5_000);
  }
  if (started.length > 0) d.say("::warning::GitHub does not list every started run after a minute: a push right now could start one again");
  return { started, failed };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  if (flag("--repo") === "" || flag("--event") === "") { console.error("usage: full-run.ts --repo owner/name --event push|schedule|workflow_dispatch [--force]"); process.exit(2); }
  const { started, failed } = startDue({
    gh: (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] }), now: () => new Date(), sleep: (ms) => Bun.sleepSync(ms), say: (l) => console.log(l),
  }, { repo: flag("--repo"), event: flag("--event"), force: argv.includes("--force") });
  // Whether the workflow's job `last results` reads the runs before these.
  if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], `started=${started.length}\n`);
  process.exit(failed.length > 0 ? 1 : 0);
}
