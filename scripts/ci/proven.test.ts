// Whether a run has already tested exactly what would land on main (proven.ts): a trial that says it and skips nothing. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLimits } from "./job-limits";
import { ask, BUDGET_MS, type CiJob, type CiRun, type Doors, missing, ownFiles, queueJobs, told } from "./proven";

const root = join(import.meta.dir, "..", "..");
const NOW = new Date("2026-12-24T18:00:00Z");
const ago = (h: number): string => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const RUN: CiRun = { id: 7, path: ".github/workflows/ci.yml", event: "workflow_dispatch", head_branch: "lane-int/moss", head_sha: "tested", status: "completed", conclusion: "success", run_attempt: 1, run_started_at: ago(3), html_url: "https://run/7", same_repository: true };
/** Every job a queue group starts, green, by the names ci.yml gives them: a leg's own words stand where the name has a placeholder. */
const FULL: CiJob[] = (() => {
  const limits = readLimits().limits.filter((l) => l.kind === "job" && l.calls === undefined && l.key.startsWith("ci.yml:"));
  return [...queueJobs()].flatMap(([id, n]) => {
    const own = limits.filter((l) => l.key === `ci.yml:${id}` || l.key.startsWith(`ci.yml:${id}/`));
    return Array.from({ length: n }, (_, i) => ({ name: own[i % own.length]!.name.replace(/\$\{\{.*?\}\}/g, `leg-${i}`), conclusion: "success" }));
  });
})();
const landing = (o: Partial<Doors> & { run?: Partial<CiRun>; runs2?: CiRun[]; list?: CiJob[]; files?: string[] } = {}): Doors => ({
  now: () => NOW, tree: () => "T", changed: () => o.files ?? ["packages/core/src/daemon.ts"], line: () => [{ sha: "newest", tree: "N" }, { sha: "tested", tree: "T" }, { sha: "older", tree: "O" }],
  runs: () => o.runs2 ?? [{ ...RUN, ...o.run }], jobs: () => o.list ?? FULL, ...o,
});
const of = (o: Parameters<typeof landing>[0] = {}) => ask(landing(o), { head: "group", base: "main" });

test("proof: a manual run on lane-int/moss of a commit with the same tree, green on its first attempt, not a day old, with every job of the queue", () => {
  const a = of();
  expect([a.proven, a.run?.id, a.same]).toEqual([true, 7, "tested"]);
  // The newest run that will do is found behind others that won't.
  expect(of({ runs2: [{ ...RUN, id: 9, conclusion: "failure" }, { ...RUN, id: 8, status: "in_progress", conclusion: null }, RUN] }).run?.id).toBe(7);
});

describe("no proof: the run", () => {
  const CASES: [string, Partial<CiRun>, string][] = [
    ["not started by hand or by the all-day workflow", { event: "push" }, "no full run"],
    ["on another branch", { head_branch: "lane/x" }, "no full run"],
    ["of another repository", { same_repository: false }, "no full run"],
    ["of another workflow", { path: ".github/workflows/ios.yml" }, "no full run"],
    ["of a commit with another content", { head_sha: "newest" }, "no full run"],
    ["of a commit that is not on the branch's own line", { head_sha: "elsewhere" }, "no full run"],
    ["red", { conclusion: "failure" }, "ended as failure"],
    ["cancelled", { conclusion: "cancelled" }, "ended as cancelled"],
    ["still going", { status: "in_progress", conclusion: null }, "is still going"],
    ["green only at its second attempt", { run_attempt: 2 }, "at attempt 2"],
    ["a day old", { run_started_at: ago(24.1) }, "began 24 h ago"],
    ["without a time that can be read", { run_started_at: "soon" }, "began"],
  ];
  for (const [what, over, why] of CASES) test(what, () => { const a = of({ run: over }); expect([a.proven, a.run, a.why.includes(why)]).toEqual([false, undefined, true]); });
  test("none at all", () => { expect(of({ runs2: [] }).why).toContain("no full run of tested was found"); });
});

describe("no proof: the whole set", () => {
  const without = (name: RegExp) => FULL.filter((j) => !name.test(j.name));
  test("a job missing, skipped or cancelled, or one leg of a job, is named, whatever the run is called and however green it is", () => {
    expect(missing(FULL)).toEqual([]);
    expect(missing(without(/^typecheck$/))).toEqual(["typecheck (0 of 1)"]);
    for (const conclusion of ["skipped", "cancelled", "failure", null]) expect(missing(FULL.map((j) => (j.name === "typecheck" ? { ...j, conclusion } : j)))).toEqual(["typecheck (0 of 1)"]);
    const leg = FULL.findIndex((j) => j.name.startsWith("acceptance-linux · leg-"));
    expect(missing(FULL.filter((_, i) => i !== leg))[0]).toMatch(/^acceptance-linux \((\d+) of (\d+)\)$/);
    expect(of({ list: without(/^typecheck$/) })).toMatchObject({ proven: false, why: "run 7 did not run all the queue's jobs green: typecheck (0 of 1)" });
    expect(of({ list: [] }).proven).toBe(false);
  });
});

describe("no proof: the content", () => {
  test("main holds something else, or two pull requests share the group: no commit of the branch has that tree", () => {
    const a = of({ tree: () => "another" });
    expect([a.proven, a.same, a.why.includes("no commit of lane-int/moss has this content")]).toEqual([false, undefined, true]);
  });
  test("a landing that changes ci.yml, the plan, this script or what it stands on is tested in full, though a run fits", () => {
    const files = ownFiles();
    for (const f of files) { const a = of({ files: ["docs/a.md", f] }); expect([f, a.proven, a.why]).toEqual([f, false, `it changes what decides the tests: ${f}`]); }
    for (const f of [".github/workflows/ci.yml", "scripts/ci/plan.ts", "scripts/ci/proven.ts", ".github/workflows/windows-fence.yml", ".github/workflows/parity.yml", "scripts/ci-changes.ts", "scripts/ci/acceptance-units.ts", "scripts/ci/job-limits.ts"]) expect(files).toContain(f);
    for (const f of files) expect([f, existsSync(join(root, f))]).toEqual([f, true]);
  });
});

describe("no proof: in doubt", () => {
  test("a question that gets no answer, whichever it is", () => {
    const fails = () => { throw new Error("HTTP 502"); };
    for (const k of ["tree", "changed", "line", "runs", "jobs"] as const) { const a = of({ [k]: fails }); expect([k, a.proven, a.why]).toEqual([k, false, "it could not be found out: HTTP 502"]); }
  });
  test("two minutes gone", () => {
    let t = NOW.getTime();
    const slow = { now: () => new Date(t), jobs: () => { t += BUDGET_MS + 1; return FULL; } };
    expect(of(slow)).toMatchObject({ proven: false, why: "it could not be found out: no answer within 120 s" });
  });
});

describe("what is said", () => {
  test("always that it is a trial and everything runs; the run by its address, or why there is none", () => {
    expect(told(of(), "merge_group")).toEqual(["Trial, everything runs all the same: this would have been proven by https://run/7. run 7 tested exactly this content (tested, tree T), every job of the queue green."]);
    expect(told(of({ runs2: [] }), "merge_group")[0]).toStartWith("Trial: no proof, so everything would run, as it does.");
  });
  test("a pull request whose content is a commit of lane-int/moss would leave the testing to the queue and says it tested nothing; any other keeps its check", () => {
    expect(told(of({ runs2: [] }), "pull_request")[1]).toBe("Trial: this check would have left the testing to the merge queue and tested nothing itself: the content is tested of lane-int/moss.");
    expect(told(of({ files: [".github/workflows/ci.yml"] }), "pull_request")[1]).toContain("left the testing to the merge queue");
    expect(told(of({ tree: () => "another" }), "pull_request")[1]).toBe("Trial: this check would run as it does: the content is not a commit of lane-int/moss.");
  });
});

test("in ci.yml nothing waits for it or reads it, it runs for a queue group and a pull request to main alone, may only read, and takes main's copy of the scripts", () => {
  type Job = { if?: string; needs?: string | string[]; permissions?: unknown; "continue-on-error"?: boolean; steps: { uses?: string; with?: Record<string, string>; run?: string }[] };
  const text = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const jobs = (Bun.YAML.parse(text) as { jobs: Record<string, Job> }).jobs, job = jobs["already-tested"]!;
  expect(Object.entries(jobs).filter(([, j]) => [j.needs ?? []].flat().includes("already-tested") || JSON.stringify(j).includes("needs.already-tested")).map(([id]) => id)).toEqual([]);
  expect([job.if, job.permissions, job["continue-on-error"], "outputs" in job]).toEqual(["github.event_name == 'merge_group' || github.event_name == 'pull_request'", { contents: "read", actions: "read" }, true, false]);
  expect(job.steps[0]!.with!.ref).toBe("${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha }}");
  expect(job.steps.map((s) => s.run ?? "").join("\n")).not.toMatch(/git (checkout|switch|merge)/);
});
