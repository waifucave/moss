// scripts/ci/lane-runs.ts: a newer head cancels the lane's queued runs on older heads, and the workflow a lane's own run covers is dispatched.
// Nothing here reaches GitHub: `gh` is a stand-in that answers from a list and records what it was asked to cancel.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cancelOlder, coveredFor, dispatchCovered, endedByPush, endOlder, halfFinished, isLaneRef, jobCounts, ORDINARY, supersededRuns, type RunInfo } from "./lane-runs";

const run = (id: number, status: string, sha: string, created: string, name = "CI", branch = "lane/x"): RunInfo => ({ id, name, status, head_sha: sha, head_branch: branch, created_at: created });
const NEW = "bbbbbbbbbbbb";
const OLD = "aaaaaaaaaaaa";
const cur = { ref: "lane/x", sha: NEW, createdAt: "2026-12-15T21:40:00Z" };

describe("which runs a newer head supersedes", () => {
  const runs = [
    run(1, "queued", OLD, "2026-12-15T21:00:00Z", "CI"),
    run(2, "waiting", OLD, "2026-12-15T21:01:00Z", "deno notices"),
    run(3, "pending", OLD, "2026-12-15T21:02:00Z", "local-ports-apparmor"),
    run(4, "in_progress", OLD, "2026-12-15T21:03:00Z"),
    run(5, "queued", NEW, "2026-12-15T21:04:00Z"),
    run(6, "queued", OLD, "2026-12-15T21:50:00Z"),
    run(7, "completed", OLD, "2026-12-15T21:05:00Z"),
  ];
  test("a lane ref cancels older-head queued runs of every workflow and every kind; the same head, a started run and a later run are kept", () => {
    expect(supersededRuns(runs, cur).map((r) => r.id)).toEqual([1, 2, 3]);
  });
  test("main, lane-int, the merge queue and a schedule cancel nothing", () => {
    for (const ref of ["main", "lane-int/moss", "gh-readonly-queue/main/pr-4-abc"]) expect([ref, supersededRuns(runs, { ...cur, ref })]).toEqual([ref, []]);
    for (const event of ["merge_group", "schedule"]) expect([event, supersededRuns(runs, { ...cur, event })]).toEqual([event, []]);
    expect(isLaneRef("lane/l1-run-pileup")).toBe(true);
    expect(isLaneRef("lane-int/moss")).toBe(false);
  });
  test("a run of another branch is not touched", () => {
    expect(supersededRuns([run(9, "queued", OLD, "2026-12-15T21:00:00Z", "CI", "lane/y")], cur)).toEqual([]);
  });
});

describe("cancelOlder", () => {
  // jobs: a run's jobs as "<status> <conclusion>" (the default: two waiting); a run named in failJobs has jobs that can't be read.
  const fake = (runs: RunInfo[], failCancel = new Set<number>(), failList = false, jobs: Record<number, string[]> = {}, failJobs = new Set<number>()) => {
    const calls: string[] = [];
    const gh = (args: string[]): string => {
      calls.push(args.join(" "));
      if (args.includes("POST")) { const id = Number(args.find((a) => a.endsWith("/cancel"))!.match(/runs\/(\d+)\/cancel/)![1]); if (failCancel.has(id)) throw new Error("HTTP 409"); return ""; }
      const jobsOf = args.find((a) => /\/runs\/\d+\/jobs$/.test(a));
      if (jobsOf !== undefined) { const id = Number(jobsOf.match(/runs\/(\d+)\/jobs/)![1]); if (failJobs.has(id)) throw new Error("HTTP 502"); return (jobs[id] ?? ["queued -", "queued -"]).join("\n"); }
      if (failList) throw new Error("HTTP 502");
      const status = args[args.indexOf("-f", args.indexOf(`branch=lane/x`) + 1) + 1]!.replace("status=", "");
      return runs.filter((r) => r.status === status).map((r) => JSON.stringify(r)).join("\n");
    };
    return { gh, calls };
  };
  const runs = [run(1, "queued", OLD, "2026-12-15T21:00:00Z", "CI"), run(2, "waiting", OLD, "2026-12-15T21:01:00Z", "acceptance-windows"), run(3, "queued", NEW, "2026-12-15T21:02:00Z"), run(4, "in_progress", OLD, "2026-12-15T21:03:00Z")];
  test("cancels the older-head queued runs of other workflows, one line each, and keeps the same head and the started run", () => {
    const { gh, calls } = fake(runs);
    const said: string[] = [];
    expect(cancelOlder(gh, cur, (l) => said.push(l))).toBe(2);
    expect(calls.filter((c) => c.includes("POST")).map((c) => c.match(/runs\/(\d+)\/cancel/)![1])).toEqual(["1", "2"]);
    expect(said).toEqual([`cancelled run 1 (CI, head ${OLD.slice(0, 9)}, queued): superseded by ${NEW.slice(0, 9)}`, `cancelled run 2 (acceptance-windows, head ${OLD.slice(0, 9)}, waiting): superseded by ${NEW.slice(0, 9)}`]);
  });
  test("a queued run with at least half of its jobs finished is kept, with a line; one with fewer is cancelled; skipped jobs count for neither; unreadable jobs keep the run", () => {
    // GitHub shows a run as queued again while its last jobs wait for a machine (2026-12-15: run 49634421478, queued with 109 jobs finished).
    expect([halfFinished([]), halfFinished(["completed success", "queued -"]), halfFinished(["completed success", "queued -", "queued -"]), halfFinished(["completed failure", "completed success", "in_progress -"])]).toEqual([false, true, false, true]);
    // An own run skips most jobs from its first minute (status completed, conclusion skipped): those count neither as finished nor in the total.
    const ownRunEarly = ["completed success", "completed success", "queued -", "queued -", "queued -", ...Array<string>(30).fill("completed skipped")];
    expect([jobCounts(ownRunEarly), halfFinished(ownRunEarly), halfFinished(Array<string>(5).fill("completed skipped"))]).toEqual([{ done: 2, total: 5 }, false, false]);
    const said: string[] = [];
    const { gh, calls } = fake(runs, new Set(), false, { 1: ["completed success", "completed success", "completed success", "queued -"], 2: ["completed success", "queued -", "queued -", ...Array<string>(20).fill("completed skipped")] });
    expect(cancelOlder(gh, cur, (l) => said.push(l))).toBe(1);
    expect(calls.filter((c) => c.includes("POST")).map((c) => c.match(/runs\/(\d+)\/cancel/)![1])).toEqual(["2"]);
    expect(said[0]).toBe(`kept run 1 (CI, head ${OLD.slice(0, 9)}): 3 of 4 jobs finished (skipped jobs not counted)`);
    const unreadable = fake(runs, new Set(), false, {}, new Set([1]));
    const said2: string[] = [];
    expect(cancelOlder(unreadable.gh, cur, (l) => said2.push(l))).toBe(1);
    expect(said2.some((l) => l.includes("could not read the jobs of run 1") && l.endsWith("kept"))).toBe(true);
  });
  test("main, lane-int, a merge group and a schedule make no call at all", () => {
    for (const c of [{ ...cur, ref: "main" }, { ...cur, ref: "lane-int/moss" }, { ...cur, ref: "gh-readonly-queue/main/pr-1-a" }, { ...cur, event: "merge_group" }, { ...cur, event: "schedule" }]) {
      const { gh, calls } = fake(runs);
      expect(cancelOlder(gh, c, () => {})).toBe(0);
      expect(calls).toEqual([]);
    }
  });
  test("a failure to list or to cancel only warns and goes on", () => {
    const said: string[] = [];
    const failing = fake(runs, new Set([1]));
    expect(cancelOlder(failing.gh, cur, (l) => said.push(l))).toBe(1);
    expect(said.some((l) => l.includes("warning: could not cancel run 1"))).toBe(true);
    const down = fake(runs, new Set(), true);
    expect(cancelOlder(down.gh, cur, (l) => said.push(l))).toBe(0);
    expect(said.some((l) => l.includes("could not list the queued runs"))).toBe(true);
  });
});

describe("a push ends the lane's older ordinary runs", () => {
  const titled = (id: number, status: string, title: string, over: Partial<RunInfo> = {}) => ({ ...run(id, status, OLD, "2026-12-15T21:00:00Z"), display_title: title, ...over });
  const runs = [
    titled(1, "in_progress", "CI · all · own"), titled(2, "queued", "iOS apps · quick"),
    // started on purpose for their head: a full, a scoped and a single-area run, a full iPhone run, an own run with `keep`; another workflow's run
    titled(3, "in_progress", "CI · all · all"), titled(4, "in_progress", "CI · all · scoped"), titled(5, "in_progress", "CI · acceptance-linux · all"),
    titled(6, "in_progress", "iOS apps · full"), titled(7, "in_progress", "CI · all · own · kept"), titled(8, "in_progress", "craft build"),
    // the pushed head's own run, one made after the push, a finished one, another branch's
    titled(9, "in_progress", "CI · all · own", { head_sha: NEW }), titled(10, "queued", "CI · all · own", { created_at: "2026-12-15T21:50:00Z" }),
    titled(11, "completed", "CI · all · own"), titled(12, "in_progress", "CI · all · own", { head_branch: "lane/y" }),
  ];
  test("an own run and a quick iPhone run of an older head are ended, one in progress too; what was started on purpose for a head is not", () => {
    expect(endedByPush(runs, cur).map((r) => r.id)).toEqual([1, 2]);
  });
  test("main, lane-int (the all-day run's branch) and the merge queue: nothing is ended and nothing is asked", () => {
    for (const ref of ["main", "lane-int/moss", "gh-readonly-queue/main/pr-4-abc"]) {
      expect([ref, endedByPush(runs, { ...cur, ref })]).toEqual([ref, []]);
      const calls: string[][] = [];
      expect(endOlder((a) => { calls.push(a); return ""; }, { ...cur, ref }, () => {})).toBe(0);
      expect(calls).toEqual([]);
    }
  });
  test("each ended run is said in one line; a run that can't be ended, or a list that can't be read, only warns", () => {
    const gh = (args: string[]): string => {
      if (args.includes("POST")) { if (args.some((a) => a.includes("/2/cancel"))) throw new Error("HTTP 409"); return ""; }
      if (args.includes("status=waiting")) throw new Error("HTTP 502");
      return runs.filter((r) => args.includes(`status=${r.status}`)).map((r) => JSON.stringify(r)).join("\n");
    };
    const said: string[] = [];
    expect(endOlder(gh, cur, (l) => said.push(l))).toBe(1);
    expect(said).toContain(`ended run 1 (CI, head ${OLD.slice(0, 9)}, in_progress): ${NEW.slice(0, 9)} was pushed after it`);
    expect(said.filter((l) => l.includes("warning"))).toHaveLength(2);
  });
  test("the titles are the ones the workflows give, and the push workflow runs on lane branches alone", () => {
    const wf = (f: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", f), "utf8")) as { on: Record<string, unknown>; "run-name"?: string; jobs: Record<string, { steps: Array<{ run?: string }> }> };
    expect(wf("ci.yml")["run-name"]).toBe("${{ github.event_name == 'workflow_dispatch' && format('CI · {0} · {1}{2}', inputs.only, inputs.scope, inputs.keep && ' · kept' || '') || '' }}");
    expect(wf("ios.yml")["run-name"]).toBe("${{ github.event_name == 'workflow_dispatch' && (inputs.quick && 'iOS apps · quick' || 'iOS apps · full') || '' }}");
    expect(ORDINARY).toEqual(["CI · all · own", "iOS apps · quick"]);
    const push = wf("push-ends-older.yml");
    expect(push.on).toEqual({ push: { branches: ["lane/**"] } });
    expect(push.jobs["end-older"]!.steps.at(-1)!.run).toContain("lane-runs.ts end-older");
  });
});

describe("the workflows a lane's own run covers", () => {
  test("the local model's: a lane that changed what it tests has it run, and one that only took in the tip (its own diff is without it) has not", () => {
    for (const f of ["packages/core/src/local-model/pictures.ts", "scripts/ci/local-model-e2e.ts", ".github/workflows/local-model.yml"]) expect(coveredFor([f])).toEqual(["local-model.yml"]);
    expect(coveredFor(["packages/core/src/sessions/reply-files.ts", "scripts/ci/plan.ts"])).toEqual([]);
  });

  test("a diff that touches its merge-queue paths dispatches it once per head; one that does not, does not", () => {
    expect(coveredFor(["packaging/linux/after-install.sh"])).toEqual(["local-ports-apparmor.yml"]);
    expect(coveredFor(["bun.lock"])).toEqual(["local-ports-apparmor.yml"]);
    expect(coveredFor([".github/workflows/local-ports-apparmor.yml"])).toEqual(["local-ports-apparmor.yml"]);
    expect(coveredFor(["docs/not-a-file-anywhere.md", "packages/core/src/other.ts"])).toEqual([]);
    const calls: string[] = [];
    let have = "0";
    const gh = (args: string[]): string => { calls.push(args.join(" ")); return args.includes("POST") ? "" : have; };
    const said: string[] = [];
    expect(dispatchCovered(gh, { ref: "lane/x", sha: NEW, changed: ["bun.lock"] }, (l) => said.push(l))).toEqual(["local-ports-apparmor.yml"]);
    expect(calls.some((c) => c.includes("workflows/local-ports-apparmor.yml/dispatches") && c.includes("ref=lane/x"))).toBe(true);
    have = "1";
    calls.length = 0;
    expect(dispatchCovered(gh, { ref: "lane/x", sha: NEW, changed: ["bun.lock"] }, () => {})).toEqual([]);
    expect(calls.some((c) => c.includes("dispatches"))).toBe(false);
    // not on a branch that is not a lane's
    expect(dispatchCovered(gh, { ref: "lane-int/moss", sha: NEW, changed: ["bun.lock"] }, () => {})).toEqual([]);
  });
});
