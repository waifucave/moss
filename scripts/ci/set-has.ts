// Whether the all-day set (full-run.ts) has a pull request's very commit, so that the pull request doesn't run the same check once more:
//
//   bun scripts/ci/set-has.ts --repo owner/name --workflow ios.yml --head <its commit> --merged <what its check would test>
//                                                                                        (.github/workflows/ios-pull-request.yml, its first job)
//
// A landing brings a commit of lane-int/moss, and the set runs all of ios.yml on it: 16 jobs, 15 of them on Macs, about 400 Mac minutes. The landing's pull
// request ran the same 16 again, and no gate asks for them (9b342d26be: 52167884070 and 52173197841, both red in the same row). This account has 50 Macs at
// once, and they are what everything waits for.
//
// So a pull request leaves this check to the set's run of its very commit, whether that has ended, is going or still waits for a machine. It names the run, and
// is red when something in that run is. It runs the check itself, as before, when
//   * the set has no run of this commit, or only ones that were stopped (a job stopped by its own time limit stops the run too, in GitHub's words);
//   * main has something this commit hasn't: then its check is of more than this commit;
//   * the question has no answer.
// What this gives up: a run that is stopped after a pull request was left to it. That version then has no whole check of this kind; the next set has the next.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { BRANCH, isRunOf, type ManualRun, SET_BRANCH, TARGETS } from "./full-run";

export interface SetRun extends ManualRun { head_branch: string; html_url: string; run_started_at: string }
export interface SetJob { name: string; conclusion: string | null }
export interface Doors {
  now(): Date;
  /** The id of a commit's content. */
  tree(commit: string): string;
  /** The runs by hand of a workflow at a commit, on any branch. */
  runs(workflow: string, commit: string): SetRun[];
  jobs(run: number): SetJob[];
}
/** `leftTo`: the address of the set's run that has this commit; without it the check runs here. `red`: what is red in that run, in words. */
export interface Answer { leftTo?: string; red?: string; said: string }

/** Started (or started again) longer ago than this and not ended: GitHub has forgotten the run. */
const FORGOTTEN_MS = 6 * 3_600_000;

interface State { is: "red" | "green" | "going"; red: string[] }
/** What a run says of its commit; undefined: nothing, because it was stopped. */
function stateOf(d: Doors, r: SetRun): State | undefined {
  const ended = r.status === "completed";
  if (ended && r.conclusion === "success") return { is: "green", red: [] };
  if (ended ? r.conclusion !== "failure" : d.now().getTime() - Date.parse(r.run_started_at) > FORGOTTEN_MS) return undefined;
  const jobs = d.jobs(r.id), red = jobs.filter((j) => j.conclusion === "failure").map((j) => j.name);
  // (One job stopped, and the run will end as stopped, whatever its other jobs say.)
  if (!ended && jobs.some((j) => j.conclusion === "cancelled" || j.conclusion === "timed_out")) return undefined;
  return { is: ended || red.length > 0 ? "red" : "going", red };
}

export function setHas(d: Doors, a: { workflow: string; head: string; merged: string }): Answer {
  const short = a.head.slice(0, 10), here = (why: string): Answer => ({ said: `Runs here, as always: ${why}.` });
  try {
    const kind = TARGETS.find((t) => t.file === a.workflow);
    if (kind === undefined) throw new Error(`${a.workflow} is not in the set`);
    if (d.tree(a.head) !== d.tree(a.merged)) return here(`main has something ${short} hasn't, so this check is of more than that commit`);
    const runs = d.runs(a.workflow, a.head).filter((r) => isRunOf(kind, r) && r.head_sha === a.head && (r.head_branch === BRANCH || r.head_branch === SET_BRANCH));
    if (runs.length === 0) return here(`the all-day set has no run of ${short}`);
    const told = runs.flatMap((run) => { const s = stateOf(d, run); return s === undefined ? [] : [{ run, ...s }]; });
    // (A red one first: a green one of the same commit doesn't outvote it.)
    const by = told.find((t) => t.is === "red") ?? told.find((t) => t.is === "green") ?? told.find((t) => t.is === "going");
    if (by === undefined) return here(`the all-day set's run of ${short} was stopped (${runs.map((r) => r.html_url).join(", ")})`);
    const leftTo = by.run.html_url, left = `Left to the all-day set: ${leftTo}`, names = by.red.join(", ");
    if (by.is === "green") return { leftTo, said: `${left} has run this check on this very commit (${short}), all of it green.` };
    if (by.is === "going") return { leftTo, said: `${left} runs this check on this very commit (${short}) and hasn't ended yet. How it ends is to be seen there.` };
    const red = by.run.status === "completed" ? `was red${names === "" ? "" : `: ${names}`}` : `has red jobs already: ${names}`;
    return { leftTo, red: `${leftTo} ${red}`, said: `${left} has this very commit (${short}) and ${red}.` };
  } catch (e) { return here(`whether the all-day set has ${short} could not be found out (${(e as Error).message.split("\n")[0]})`); }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  const repo = flag("--repo"), workflow = flag("--workflow"), head = flag("--head"), merged = flag("--merged");
  if ([repo, workflow, head, merged].includes("")) { console.error("usage: set-has.ts --repo owner/name --workflow <file> --head <commit> --merged <commit>"); process.exit(2); }
  // A question GitHub doesn't answer at once is asked again: running everything here because of one lost answer costs 400 Mac minutes.
  const gh = (args: string[]): string => {
    for (let i = 1; ; i++) {
      try { return execFileSync("gh", ["api", "--method", "GET", ...args], { encoding: "utf8", maxBuffer: 1 << 26, timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] }); }
      catch (e) { if (i === 3) throw e; Bun.sleepSync(1_000); }
    }
  };
  const lines = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T);
  const a = setHas({
    now: () => new Date(),
    tree: (c) => gh([`repos/${repo}/git/commits/${c}`, "--jq", ".tree.sha"]).trim(),
    runs: (file, c) => lines<SetRun>(gh([`repos/${repo}/actions/workflows/${file}/runs`, "-f", `head_sha=${c}`, "-f", "event=workflow_dispatch", "-f", "per_page=100",
      "--jq", ".workflow_runs[] | {id, path, display_title, head_sha, head_branch, status, conclusion, created_at, run_started_at, html_url}"])),
    jobs: (id) => lines<SetJob>(gh(["--paginate", `repos/${repo}/actions/runs/${id}/jobs`, "-f", "per_page=100", "--jq", ".jobs[] | {name, conclusion}"])),
  }, { workflow, head, merged });
  console.log(a.said);
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    console.log(`::notice title=${a.leftTo === undefined ? "runs here" : "left to the all-day set"}::${a.said}`);
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `### ${workflow}: ${a.leftTo === undefined ? "runs here" : "left to the all-day set"}\n\n${a.said}\n\n`);
  }
  // Last, and in one piece: whatever stops this script before leaves no answer, and the check runs here.
  if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], `left_to=${a.leftTo ?? ""}\nred=${a.red ?? ""}\n`);
}
