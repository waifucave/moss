// Whether a pull request leaves its check of the iPhone apps to the all-day set's run of its very commit (set-has.ts, ios-pull-request.yml, whose script runs
// here as it is). GitHub is a stand-in.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TARGETS } from "./full-run";
import { type Doors, setHas, type SetJob, type SetRun } from "./set-has";

const root = join(import.meta.dir, "..", "..");
const NOW = new Date("2026-12-27T22:40:00Z"), COMMIT = "79360f8b70aa7faa3291b8dd9cef133c8f0d9e58";
const ago = (h: number): string => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const RUN: SetRun = { id: 7, path: ".github/workflows/ios.yml", display_title: "iOS apps · full", head_sha: COMMIT, head_branch: "lane-int/all-day", status: "completed", conclusion: "success", created_at: ago(0.5), run_started_at: ago(0.5), html_url: "https://run/7" };
const GOING = { status: "in_progress", conclusion: null };
const never = () => { throw new Error("nobody asked for this"); };
/** A pull request of COMMIT, with these runs of it at GitHub. */
const pull = (runs: Partial<SetRun>[], o: Partial<Doors> = {}) =>
  setHas({ now: () => NOW, tree: () => "T", runs: () => runs.map((r) => ({ ...RUN, ...r, html_url: `https://run/${r.id ?? RUN.id}` })), jobs: never, ...o }, { workflow: "ios.yml", head: COMMIT, merged: "merged" });
const jobs = (list: SetJob[]) => ({ jobs: () => list });
const UI = "UI tests · MOSS · 1 of 6", BUILT: SetJob = { name: "build both apps and their UI tests", conclusion: "success" };

describe("a pull request whose very commit the all-day set has leaves the check to that run and names it", () => {
  test("when it has ended green, on the set's own branch or on the shared one, kept or not", () => {
    for (const r of [{}, { head_branch: "lane-int/moss" }, { display_title: "iOS apps · full · kept" }])
      expect(pull([r])).toEqual({ leftTo: "https://run/7", said: "Left to the all-day set: https://run/7 has run this check on this very commit (79360f8b70), all of it green." });
  });
  test("when it is going, or still waits for a machine, and says that it hasn't ended", () => {
    const said = "Left to the all-day set: https://run/7 runs this check on this very commit (79360f8b70) and hasn't ended yet. How it ends is to be seen there.";
    expect(pull([GOING], jobs([BUILT, { name: UI, conclusion: null }, { name: "selected UI tests (quick)", conclusion: "skipped" }]))).toEqual({ leftTo: "https://run/7", said });
    expect(pull([{ status: "queued", conclusion: null }], jobs([]))).toEqual({ leftTo: "https://run/7", said });
  });
  test("when something in it is red, and is red itself: ended (9b342d26be), or going with a red job already (79360f8b70)", () => {
    expect(pull([{ conclusion: "failure" }], jobs([BUILT, { name: UI, conclusion: "failure" }, { name: "ios", conclusion: "failure" }]))).toEqual({
      leftTo: "https://run/7", red: `https://run/7 was red: ${UI}, ios`, said: `Left to the all-day set: https://run/7 has this very commit (79360f8b70) and was red: ${UI}, ios.` });
    expect(pull([GOING], jobs([BUILT, { name: UI, conclusion: "failure" }, { name: "UI tests · MOSS · 2 of 6", conclusion: null }]))).toEqual({
      leftTo: "https://run/7", red: `https://run/7 has red jobs already: ${UI}`, said: `Left to the all-day set: https://run/7 has this very commit (79360f8b70) and has red jobs already: ${UI}.` });
    // (red without a red job in the list is red all the same)
    expect(pull([{ conclusion: "failure" }], jobs([])).red).toBe("https://run/7 was red");
  });
  test("of several, a red one counts before a green one, and one that was stopped not at all", () => {
    const red = jobs([{ name: UI, conclusion: "failure" }]);
    expect(pull([{ id: 9 }, { id: 8, conclusion: "failure" }], red)).toMatchObject({ leftTo: "https://run/8", red: `https://run/8 was red: ${UI}` });
    const green = pull([{ id: 9, conclusion: "cancelled" }, { id: 8 }]);
    expect([green.leftTo, green.red]).toEqual(["https://run/8", undefined]);
    expect(pull([{ id: 9, ...GOING }, { id: 8 }], jobs([BUILT])).leftTo).toBe("https://run/8");
  });
});

describe("it runs the check itself, and says why", () => {
  const here = (a: { leftTo?: string; red?: string; said: string }, why: string) => expect(a).toEqual({ said: `Runs here, as always: ${why}.` });
  test("when the set never started one for this commit; a quick run, a lane's, the one that repeats a single test, another commit's and another workflow's are none", () => {
    for (const runs of [[], [{ display_title: "iOS apps · quick" }], [{ head_branch: "lane/ctl-next339" }], [{ display_title: "iOS apps · the tall card" }], [{ head_sha: "another" }], [{ path: ".github/workflows/ios-engine.yml" }]])
      here(pull(runs), "the all-day set has no run of 79360f8b70");
  });
  test("when the set's run was stopped, is being stopped, or was forgotten by GitHub", () => {
    const why = "the all-day set's run of 79360f8b70 was stopped (https://run/7)";
    for (const conclusion of ["cancelled", "skipped", "startup_failure", "timed_out"]) here(pull([{ conclusion }]), why);
    // (a job stopped by its own time limit ends the whole run as cancelled, also with a red one beside it)
    here(pull([GOING], jobs([{ name: UI, conclusion: "failure" }, { name: "UI tests · MOSS · 2 of 6", conclusion: "cancelled" }])), why);
    here(pull([{ status: "queued", conclusion: null, created_at: ago(7), run_started_at: ago(7) }]), why);
    // (one started again counts from then)
    expect(pull([{ ...GOING, created_at: ago(7), run_started_at: ago(1) }], jobs([BUILT])).leftTo).toBe("https://run/7");
  });
  test("when main has something the commit hasn't", () => {
    here(pull([{}], { tree: (c) => c, runs: never }), "main has something 79360f8b70 hasn't, so this check is of more than that commit");
  });
  test("when GitHub doesn't answer, whichever question it was", () => {
    const down = () => { throw new Error("HTTP 502\nmore"); };
    for (const o of [{ tree: down }, { runs: down }]) here(pull([{}], o), "whether the all-day set has 79360f8b70 could not be found out (HTTP 502)");
    here(pull([GOING], { jobs: down }), "whether the all-day set has 79360f8b70 could not be found out (HTTP 502)");
  });
});

// ------------------------------------------------------------------------------------------------------------------------------- the workflows
type Step = { id?: string; if?: string; run?: string; env?: Record<string, string>; "continue-on-error"?: boolean; "timeout-minutes"?: number };
type Job = { if?: string; needs?: string; uses?: string; with?: unknown; permissions?: unknown; outputs?: Record<string, string>; "timeout-minutes"?: number; steps?: Step[] };
type Workflow = { on: Record<string, { paths?: string[] } | null>; concurrency: { group: string }; jobs: Record<string, Job> };
const workflow = (f: string): Workflow => Bun.YAML.parse(readFileSync(join(root, ".github/workflows", f), "utf8")) as Workflow;
const ios = workflow("ios.yml"), wf = workflow("ios-pull-request.yml"), steps = wf.jobs.asked!.steps!, asked = steps.find((s) => s.id === "asked")!;

test("ios.yml no longer starts on a pull request itself; ios-pull-request.yml does, for the same files, and calls all of it, unless a run of the set was named", () => {
  expect([Object.keys(ios.on).sort(), Object.keys(wf.on)]).toEqual([["push", "workflow_call", "workflow_dispatch"], ["pull_request"]]);
  expect(wf.on.pull_request!.paths).toEqual([...ios.on.push!.paths!, ".github/workflows/ios-pull-request.yml"]);
  expect(wf.jobs.apps).toEqual({ name: "iOS apps", needs: "asked", if: "${{ !cancelled() && needs.asked.outputs.left_to == '' }}", uses: "./.github/workflows/ios.yml" } as Job);
  // (A called workflow in its caller's group would end it.)
  expect(ios.concurrency.group).toStartWith("ios-${{ github.head_ref || github.ref }}");
  expect(wf.concurrency.group).toBe("ios-pull-request-${{ github.head_ref }}");
  expect(TARGETS.filter((t) => t.file === "ios.yml")).toEqual([{ file: "ios.yml", title: "iOS apps · full" }]);
});

test("a question that fails or takes too long fails nothing and names no run; only a red run of the set makes the first job red", () => {
  expect([asked["continue-on-error"], asked["timeout-minutes"]! < wf.jobs.asked!["timeout-minutes"]!]).toEqual([true, true]);
  expect(wf.jobs.asked!.outputs).toEqual({ left_to: "${{ steps.asked.outputs.left_to }}" });
  expect(wf.jobs.asked!.permissions).toEqual({ actions: "read", contents: "read" });
  const red = steps.at(-1)!;
  expect([red.if, red.env, red.run!.trim().endsWith("exit 1")]).toEqual(["steps.asked.outputs.red != ''", { RED: "${{ steps.asked.outputs.red }}" }, true]);
});

test("the step answers as GitHub would have it: the run's address, what is red in it, and the same words in the summary", () => {
  const ask = (gh: string) => {
    const dir = mkdtempSync(join(tmpdir(), "moss-set-has-")), out = join(dir, "out"), summary = join(dir, "summary");
    try {
      for (const f of [out, summary]) writeFileSync(f, "");
      for (const [name, text] of Object.entries({ bun: `exec "${process.execPath}" "$@"`, gh })) { writeFileSync(join(dir, name), `#!/bin/bash\n${text}\n`); chmodSync(join(dir, name), 0o755); }
      const r = spawnSync("bash", ["-e", "-c", asked.run!], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO: "waifucave/moss", HEAD_SHA: COMMIT, MERGED_SHA: "merged", GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary } });
      return { status: r.status, out: readFileSync(out, "utf8"), summary: readFileSync(summary, "utf8") };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const answers = (run: Partial<SetRun>) => `case "$*" in
"api --method GET repos/waifucave/moss/git/commits/"*) echo T ;;
"api --method GET repos/waifucave/moss/actions/workflows/ios.yml/runs -f head_sha=${COMMIT} -f event=workflow_dispatch "*) echo '${JSON.stringify({ ...RUN, ...run })}' ;;
"api --method GET --paginate repos/waifucave/moss/actions/runs/7/jobs "*) echo '${JSON.stringify({ name: UI, conclusion: "failure" })}' ;;
*) exit 1 ;; esac`;
  expect(ask(answers({}))).toEqual({ status: 0, out: "left_to=https://run/7\nred=\n",
    summary: "### ios.yml: left to the all-day set\n\nLeft to the all-day set: https://run/7 has run this check on this very commit (79360f8b70), all of it green.\n\n" });
  expect(ask(answers({ conclusion: "failure" }))).toMatchObject({ status: 0, out: `left_to=https://run/7\nred=https://run/7 was red: ${UI}\n` });
  const down = ask("echo 'HTTP 502' >&2; exit 1");
  expect([down.status, down.out, down.summary.startsWith("### ios.yml: runs here\n\nRuns here, as always: whether the all-day set has 79360f8b70 could not be found out")]).toEqual([0, "left_to=\nred=\n", true]);
}, 20_000);
