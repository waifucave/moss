// Whether a run has already tested exactly what is about to land on main, and what the landing leaves out for it (proven.ts and ci.yml's `changes` and
// `gate`, whose scripts run here as they are). GitHub is a stand-in.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CI_AREA_NAMES, type CiArea } from "../ci-changes";
import { readLimits } from "./job-limits";
import { planFor } from "./plan";
import { against, ask, BUDGET_MS, type CiJob, type CiRun, type Doors, landing, LOOKED_FILE, type Looked, missing, ONE_IN, ownFiles, type QueueRun, queueJobs, REPEAT_STEP, repeats } from "./proven";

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
/** GitHub and git as they answer for a landing that a full run has tested; `content` is the id of what would land. */
const doors = (o: Partial<Doors> & { run?: Partial<CiRun>; runs2?: CiRun[]; list?: CiJob[]; files?: string[]; content?: string } = {}): Doors => ({
  now: () => NOW, tree: () => o.content ?? "T", changed: () => o.files ?? ["packages/core/src/daemon.ts"], line: () => [{ sha: "newest", tree: "N" }, { sha: "tested", tree: o.content ?? "T" }, { sha: "older", tree: "O" }],
  runs: () => o.runs2 ?? [{ ...RUN, ...o.run }], jobs: () => o.list ?? FULL, looked: () => ({ since: "2026-12-20", looked: {} }), landings: () => ({ runs: [], total: 0 }),
  attempts: () => { throw new Error("nobody asked for a red run's jobs"); }, ...Object.fromEntries(Object.entries(o).filter(([k]) => !["run", "runs2", "list", "files", "content"].includes(k))),
});
const of = (o: Parameters<typeof doors>[0] = {}) => ask(doors(o), { head: "group", base: "main" });
/** What a merge-queue group does, and a pull request into main. */
const group = (o: Parameters<typeof doors>[0] = {}) => landing(doors(o), { head: "group", base: "main", event: "merge_group" });
const pull = (o: Parameters<typeof doors>[0] = {}) => landing(doors(o), { head: "merge", base: "main", event: "pull_request" });

test("proof: a manual run on lane-int/moss of a commit with the same tree, green on its first attempt, not a day old, with every job of the queue", () => {
  const a = of();
  expect([a.proven, a.run?.id, a.tree]).toEqual([true, 7, "T"]);
  // The newest run that will do is found behind others that won't.
  expect(of({ runs2: [{ ...RUN, id: 9, run_started_at: ago(30) }, { ...RUN, id: 8, status: "in_progress", conclusion: null }, RUN], attempts: () => [{ name: "typecheck", conclusion: null }] }).run?.id).toBe(7);
});

/** A run in which one job was stopped after so many minutes and nothing else was red but the gate. GitHub calls the job and the run cancelled, whoever stopped it. */
const stopped = (minutes: number): CiJob[] => [{ name: "typecheck", conclusion: "success", minutes: 4 }, { name: "acceptance · creative", conclusion: "cancelled", minutes }, { name: "gate", conclusion: "failure", minutes: 0.1 }];
const LIMIT = readLimits().limits.find((l) => l.key === "ci.yml:acceptance")!.minutes!;

describe("a green test of a content doesn't outvote a red one", () => {
  const two = (other: Partial<CiRun>, jobs: CiJob[]) => of({ runs2: [RUN, { ...RUN, id: 9, ...other }], attempts: (id) => { expect(id).toBe(9); return jobs; } });
  test("of another run on the branch, also one that was green only when it was started again, was ended after something in it was red, or is still going", () => {
    for (const other of [{ conclusion: "failure" }, { run_attempt: 2 }, { conclusion: "cancelled" }]) {
      expect(two(other, [{ name: "gallery 6 of 10", conclusion: "failure" }, { name: "gallery 6 of 10", conclusion: "success" }, { name: "gate", conclusion: "failure" }]))
        .toEqual({ proven: false, why: `run 7 was green for this content, but run 9 was red for it: gallery 6 of 10${other.conclusion === "cancelled" ? "" : ", gate"}` });
    }
    expect(two({ status: "in_progress", conclusion: null }, [{ name: "gallery 6 of 10", conclusion: "failure" }, { name: "gate", conclusion: null }]).why).toBe("run 7 was green for this content, but run 9 was red for it: gallery 6 of 10");
  });
  test("but what the queue doesn't ask for says nothing about it, nor a run that was only ended", () => {
    for (const [other, jobs] of [[{ conclusion: "failure" }, [{ name: "acceptance-windows · media", conclusion: "failure" }, { name: "gate", conclusion: "success" }]],
      [{ conclusion: "cancelled" }, stopped(LIMIT / 2)]] as [Partial<CiRun>, CiJob[]][]) expect(two(other, jobs).run?.id).toBe(7);
  });
  test("a job that ran into its time limit is a red one, though GitHub calls it and the whole run cancelled (51972309685)", () => {
    expect(two({ conclusion: "cancelled" }, stopped(LIMIT + 0.35)).why).toBe("run 7 was green for this content, but run 9 was red for it: acceptance · creative");
  });
  test("of its own landing: the next try runs everything", () => {
    const own: QueueRun = { id: 20, html_url: "https://run/20", status: "completed", conclusion: "failure", run_attempt: 1, tree: "T" };
    const next = (run: Partial<QueueRun>, jobs: CiJob[]) => group({ landings: () => ({ runs: [{ ...own, ...run }], total: 1 }), attempts: () => jobs, looked: () => ({ since: "2026-12-20", looked: { "20": "looked at, and still tested in full" } }) });
    expect(next({}, [{ name: "gallery 6 of 10", conclusion: "failure" }])).toEqual({ said: "Everything runs, though https://run/7 has tested exactly this content: its landing https://run/20 was red." });
    expect(next({ tree: "another" }, []).leftTo).toBe("https://run/7");
    expect(next({ conclusion: "cancelled" }, [{ name: "gate", conclusion: "failure" }]).leftTo).toBe("https://run/7");
  });
  test("as on 2026-12-26: version 1364, green in its full run and red in the queue for a fault that shows only sometimes, while that landing was still going", () => {
    const url = "https://github.com/waifucave/moss/actions/runs/", full: CiRun = { ...RUN, id: 51987362786, html_url: `${url}51987362786` };
    const landed: QueueRun = { id: 51995916376, html_url: `${url}51995916376`, status: "queued", conclusion: null, run_attempt: 1, tree: "T" };
    const next = (jobs: CiJob[], run?: number) => landing(doors({ runs2: [full], landings: () => ({ runs: [landed], total: 1 }), attempts: (id) => { expect(id).toBe(landed.id); return jobs; } }), { head: "group", base: "main", event: "merge_group", run });
    const red: CiJob[] = [{ name: "typecheck", conclusion: "success" }, { name: "acceptance-linux · browser", conclusion: "failure" }, { name: "gate", conclusion: null }];
    expect(next(red)).toEqual({ said: `Everything runs, though ${full.html_url} has tested exactly this content: its landing ${landed.html_url} was red.` });
    // One that is going and has nothing red yet says nothing; and a landing doesn't hold its own run against itself.
    expect(next(red.filter((j) => j.conclusion !== "failure")).leftTo).toBe(full.html_url);
    expect(next(red, landed.id).leftTo).toBe(full.html_url);
  });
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
    expect([a.proven, a.why.includes("no commit of lane-int/moss has this content")]).toEqual([false, true]);
  });
  test("a landing that changes ci.yml, the plan, this script or what it stands on is tested in full, though a run fits", () => {
    const files = ownFiles();
    for (const f of files) { const a = of({ files: ["docs/a.md", f] }); expect([f, a.proven, a.why]).toEqual([f, false, `it changes what decides the tests: ${f}`]); }
    for (const f of [".github/workflows/ci.yml", "scripts/ci/plan.ts", "scripts/ci/proven.ts", ".github/workflows/windows-fence.yml", ".github/workflows/parity.yml", "scripts/ci-changes.ts", "scripts/ci/acceptance-units.ts", "scripts/ci/job-limits.ts", "scripts/ci/repeats-looked-at.json"]) expect(files).toContain(f);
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

describe("a merge-queue group", () => {
  test("with a proof leaves its tests to the run that did them, and names it", () => {
    const l = group();
    expect([l.leftTo, l.repeats]).toEqual(["https://run/7", undefined]);
    expect(l.said).toBe("Nothing is tested again: run 7 tested exactly this content (tested, tree T), every job of the queue green (https://run/7).");
  });
  test("without one runs everything, and says why", () => {
    for (const o of [{ runs2: [] }, { run: { conclusion: "failure" } }, { run: { status: "in_progress", conclusion: null } }, { run: { run_attempt: 2 } }, { tree: () => "another" }, { files: [".github/workflows/ci.yml"] }, { list: FULL.slice(1) }]) {
      const l = group(o);
      expect([l.leftTo, l.repeats, l.said.startsWith("No proof, so everything runs: ")]).toEqual([undefined, undefined, true]);
    }
  });
  test("runs everything when any question fails, or two minutes are gone", () => {
    const fails = () => { throw new Error("HTTP 502\nand more"); };
    for (const k of ["tree", "changed", "line", "runs", "jobs", "looked", "landings"] as const) { const l = group({ [k]: fails }); expect([k, l.leftTo, l.repeats, l.said.includes("could not be found out"), l.said.includes("HTTP 502"), l.said.includes("and more")]).toEqual([k, undefined, undefined, true, true, false]); }
    let t = NOW.getTime();
    const slow = { now: () => new Date(t), landings: () => { t += BUDGET_MS + 1; return { runs: [RED_ONE], total: 1 }; } };
    expect(group(slow)).toEqual({ said: "Everything runs, though https://run/7 has tested exactly this content: whether a landing speaks against it could not be found out (no answer within 120 s)." });
  });
});

/** A content that is one of the ten, and a landing of it that was tested in full though proven, and was red. */
const CHOSEN = "0000000a".padEnd(40, "0");
const RED_ONE: QueueRun = { id: 31, html_url: "https://run/31", status: "completed", conclusion: "failure", run_attempt: 1, tree: CHOSEN };
const MARK: CiJob = { name: "changes", conclusion: "success", passed: ["Set up job", REPEAT_STEP] };

describe("one proven landing in ten is tested in full all the same", () => {
  test("its content chooses it: about one in ten, the same for every try of it", () => {
    const ids = Array.from({ length: 2_000 }, (_, i) => createHash("sha1").update(`landing ${i}`).digest("hex"));
    const share = ids.filter(repeats).length / ids.length;
    expect(ONE_IN).toBe(10);
    expect(share).toBeGreaterThan(0.07);
    expect(share).toBeLessThan(0.13);
    // (another commit, another day: the same answer)
    for (const head of ["first-try", "second-try"]) expect(landing(doors({ content: CHOSEN }), { head, base: "main", event: "merge_group" })).toMatchObject({ repeats: "https://run/7" });
  });
  test("it leaves nothing out, says so and names the run it repeats", () => {
    const l = group({ content: CHOSEN });
    expect([l.leftTo, l.repeats]).toEqual([undefined, "https://run/7"]);
    expect(l.said).toStartWith("One proven landing in 10, chosen by its content, is tested in full all the same, and this is one: run 7 tested exactly this content");
  });
  test("a landing with no proof is none, whatever its content", () => {
    expect(group({ content: CHOSEN, runs2: [] })).toEqual({ said: "No proof, so everything runs: no full run of tested was found." });
  });
});

describe("a repeat that was red where its proof was green", () => {
  const after = (run: Partial<QueueRun>, jobs: CiJob[], looked: Looked["looked"] = {}) => group({ landings: () => ({ runs: [{ ...RED_ONE, ...run }], total: 1 }), attempts: () => jobs, looked: () => ({ since: "2026-12-20", looked }) });
  const RED_JOBS: CiJob[] = [MARK, { name: "gallery 6 of 10", conclusion: "failure" }, { name: "gate", conclusion: "failure" }];
  test("ends the leaving out: the next proven landing runs in full, names that run and says what to do", () => {
    const l = after({}, RED_JOBS);
    expect([l.leftTo, l.repeats]).toEqual([undefined, undefined]);
    expect(l.said).toBe(`Everything runs, though https://run/7 has tested exactly this content: the repeat https://run/31 was red where its proof was green, and nobody has looked at it yet. Whoever has adds 31 to ${LOOKED_FILE} with what it was.`);
  });
  test("counts too when it ended green only by being started again, or was cut by a job's own time limit", () => {
    expect(after({ conclusion: "success", run_attempt: 2 }, [...RED_JOBS, { name: "gallery 6 of 10", conclusion: "success" }]).leftTo).toBeUndefined();
    expect(after({ conclusion: "cancelled" }, [MARK, ...stopped(LIMIT + 0.35)]).leftTo).toBeUndefined();
    expect(after({ conclusion: "cancelled" }, RED_JOBS).leftTo).toBeUndefined();
  });
  test("counts no more once somebody has looked", () => { expect(after({}, RED_JOBS, { "31": "what it was" }).leftTo).toBe("https://run/7"); });
  test("is not a repeat that was green, goes on, or was ended from outside before anything was red, nor a landing that had no proof", () => {
    const green: Partial<QueueRun> = { conclusion: "success" };
    for (const [run, jobs] of [[green, []], [{ status: "in_progress", conclusion: null }, []], [{ tree: null }, []], [{ tree: "00000001" }, []],
      [{ conclusion: "cancelled" }, [MARK, ...stopped(LIMIT / 2)]], [{}, [{ ...MARK, passed: ["Set up job"] }, { name: "typecheck", conclusion: "failure" }]]] as [Partial<QueueRun>, CiJob[]][]) {
      expect([JSON.stringify(run), after(run, jobs).leftTo]).toEqual([JSON.stringify(run), "https://run/7"]);
    }
  });
  test("is never lost in a list GitHub cuts short: then everything runs, and it says what to do", () => {
    const l = group({ landings: () => ({ runs: [], total: 1_001 }) });
    expect([l.leftTo, l.said.includes('GitHub lists 0 of the 1001 landings since 2026-12-20: move "since" on in scripts/ci/repeats-looked-at.json')]).toEqual([undefined, true]);
    const green = Array.from({ length: 1_000 }, (_, i): QueueRun => ({ ...RED_ONE, id: 100 + i, conclusion: "success" }));
    expect([group({ landings: () => ({ runs: green, total: 1_000 }) }).leftTo, group({ landings: () => ({ runs: green.slice(1), total: 999 }) }).leftTo]).toEqual([undefined, "https://run/7"]);
  });
  test("the newest one is named", () => {
    expect(against(doors({ landings: () => ({ runs: [{ ...RED_ONE, id: 40, conclusion: "success" }, { ...RED_ONE, id: 33 }, RED_ONE], total: 3 }), attempts: () => RED_JOBS }), "T")).toMatchObject({ run: { id: 33 }, why: "repeat" });
  });
  test("the list of those somebody has looked at has a day to start from and a sentence for each", () => {
    const { since, looked } = JSON.parse(readFileSync(join(root, LOOKED_FILE), "utf8")) as Looked;
    expect(Number.isFinite(Date.parse(since))).toBe(true);
    for (const [id, what] of Object.entries(looked)) expect([id, /^\d+$/.test(id), what.length > 30]).toEqual([id, true, true]);
  });
});

describe("a pull request into main", () => {
  const never = () => { throw new Error("a pull request asks for no run"); };
  test("whose content is a commit of lane-int/moss tests nothing itself and leaves that to the queue, also when it changes ci.yml", () => {
    const l = pull({ files: [".github/workflows/ci.yml"], runs: never, jobs: never, looked: never, landings: never });
    expect([l.leftTo, l.repeats]).toEqual(["the merge queue, which tests this very content (tested of lane-int/moss) or names the run that has", undefined]);
    expect(l.said).toBe("This check tests nothing itself: its content is tested of lane-int/moss, and the merge queue tests that very content or names the run that has.");
  });
  test("with any other content, or when that can't be found out, runs its check as always", () => {
    expect(pull({ tree: () => "another" })).toEqual({ said: "This check runs as always: its content is no commit of lane-int/moss." });
    for (const k of ["tree", "line"] as const) expect(pull({ [k]: () => { throw new Error("no such commit"); } })).toEqual({ said: "This check runs as always: whether its content is a commit of lane-int/moss could not be found out (no such commit)." });
  });
});

// ------------------------------------------------------------------------------------------------------------------------------- ci.yml
type Step = { id?: string; name?: string; if?: string; uses?: string; run?: string; with?: Record<string, string>; env?: Record<string, string>; "working-directory"?: string; "continue-on-error"?: boolean; "timeout-minutes"?: number };
type Job = { if?: string; needs?: string | string[]; permissions?: unknown; outputs?: Record<string, string>; "continue-on-error"?: boolean; "timeout-minutes"?: number; steps?: Step[] };
const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
const steps = jobs.changes!.steps!, step = (id: string) => steps.find((x) => x.id === id)!;
const NONE = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>;
const PROOF = "https://github.com/waifucave/moss/actions/runs/51954516585", QUEUE = "the merge queue, which tests this very content (1cea86a84a of lane-int/moss) or names the run that has";

/** Runs one of ci.yml's scripts as GitHub does (`bash -e`), with this Bun, a git that fetches nothing and the stand-ins given; its outputs, by name. */
function script(run: string, env: Record<string, string>, stand: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "moss-landing-")), out = join(dir, "out");
  try {
    writeFileSync(out, "");
    const git = Bun.which("git")!;
    for (const [name, text] of Object.entries({ bun: `exec "${process.execPath}" "$@"`, git: `[ "$1" = fetch ] && exit 0\nexec "${git}" "$@"`, ...stand })) { writeFileSync(join(dir, name), `#!/bin/bash\n${text}\n`); chmodSync(join(dir, name), 0o755); }
    const r = spawnSync("bash", ["-e", "-c", run], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: "", ...env, GITHUB_OUTPUT: out } });
    return { status: r.status, said: r.stdout + r.stderr, outputs: Object.fromEntries(readFileSync(out, "utf8").split("\n").filter((l) => l !== "").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) as Record<string, string> };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe("ci.yml asks", () => {
  test("in `changes`, for a queue group's first run and a pull request into main alone, with main's own copy of the script; a question that fails or takes too long fails nothing", () => {
    const at = (id: string) => steps.findIndex((x) => x.id === id);
    expect(step("mains").if).toBe("(github.event_name == 'merge_group' && github.run_attempt == '1') || (github.event_name == 'pull_request' && github.base_ref == 'main')");
    expect(step("mains").with).toMatchObject({ ref: "${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha }}", "persist-credentials": false });
    expect([step("asked").if, step("asked")["working-directory"]]).toEqual(["steps.mains.outcome == 'success'", step("mains").with!.path!]);
    expect(step("asked").run).not.toMatch(/git (checkout|switch|merge|reset|worktree)|\.\.\//);
    expect([at("mains") < at("asked"), at("asked") < at("areas")]).toEqual([true, true]);
    for (const id of ["mains", "asked"]) expect([id, step(id)["continue-on-error"], step(id)["timeout-minutes"]! > 0]).toEqual([id, true, true]);
    expect(step("mains")["timeout-minutes"]! + step("asked")["timeout-minutes"]! + 5).toBeLessThan(jobs.changes!["timeout-minutes"]!);
    expect([jobs.changes!.outputs!.left_to, jobs.changes!.outputs!.repeats]).toEqual(["${{ steps.asked.outputs.left_to }}", "${{ steps.asked.outputs.repeats }}"]);
  });
  test("and only `changes` and the gate read the answer; a repeat is marked by the step a later landing knows it by", () => {
    expect(Object.entries(jobs).filter(([, j]) => /needs\.changes\.outputs\.(left_to|repeats)/.test(JSON.stringify(j))).map(([id]) => id)).toEqual(["gate"]);
    expect(steps.filter((x) => /steps\.asked\./.test(JSON.stringify(x))).map((x) => x.name)).toEqual([REPEAT_STEP, "Which areas changed"]);
    expect(steps.find((x) => x.name === REPEAT_STEP)!.if).toBe("steps.asked.outputs.repeats != ''");
  });
  test("main's script answers in one piece, at its end: `left_to` for a proven group, `repeats` for one in ten, nothing when GitHub or git fails", () => {
    // (the branch's commits come from a folder of their own: `git -C <folder> log`, and nowhere else)
    const REPO = "waifucave/moss", RUNNER_TEMP = "/runner", ask = (tree: string, gh = "", landings = "[]") => script(step("asked").run!, { REPO, RUNNER_TEMP, GITHUB_RUN_ID: "31", HEAD_SHA: "head", BASE_SHA: "base", EVENT: "merge_group" }, {
      git: `case "$*" in "-C /runner/line log "*) echo "tested ${tree}" ;; "-C /runner/line "* | "init -q --bare /runner/line" | "fetch "*) ;; "rev-parse "*) echo ${tree} ;; "diff "*) echo packages/core/src/daemon.ts ;; *) exit 1 ;; esac`,
      gh: `${gh}\ncase "$*" in\n*event=merge_group*) echo '{"total":'$(echo '${landings}' | jq length)',"runs":${landings}}' ;;\n*/actions/runs/7/jobs*) cat <<'E'\n${FULL.map((j) => JSON.stringify(j)).join("\n")}\nE\n;;\n*event=workflow_dispatch*) echo '${JSON.stringify({ ...RUN, html_url: PROOF, run_started_at: new Date(Date.now() - 3_600_000).toISOString() })}' ;;\n*) exit 1 ;; esac`,
    });
    const plain = "f".repeat(39) + "1";
    expect([repeats(plain), repeats(CHOSEN)]).toEqual([false, true]);
    expect(ask(plain)).toMatchObject({ status: 0, outputs: { left_to: PROOF, repeats: "" } });
    expect(ask(CHOSEN)).toMatchObject({ status: 0, outputs: { left_to: "", repeats: PROOF } });
    // (GitHub lists the asking run too, still going: it isn't asked about itself. Any other of the same content is, and here nobody answers.)
    const going = (id: number) => JSON.stringify([{ id, html_url: `https://run/${id}`, status: "in_progress", conclusion: null, run_attempt: 1, tree: plain }]);
    expect(ask(plain, "", going(31)).outputs).toEqual({ left_to: PROOF, repeats: "" });
    expect(ask(plain, "", going(32)).outputs).toEqual({ left_to: "", repeats: "" });
    const down = ask(plain, "echo 'HTTP 502' >&2; exit 1");
    expect([down.status, down.outputs, down.said.includes("No proof, so everything runs: it could not be found out")]).toEqual([0, { left_to: "", repeats: "" }, true]);
    // (what the trial's copy of the script on main answers, or one that breaks: no output, so everything runs)
    expect(script(step("asked").run!, { REPO, RUNNER_TEMP, HEAD_SHA: "h", BASE_SHA: "b", EVENT: "merge_group" }, { git: "exit 128" })).toMatchObject({ status: 128, outputs: {} });
  });
});

test("a run by hand does whatever the queue does, so its proof covers it: in none of the queue's jobs is something done, or done otherwise, in the queue alone", () => {
  const texts = (v: unknown): string[] => (typeof v === "string" ? [v] : v !== null && typeof v === "object" ? Object.values(v).flatMap(texts) : []);
  const looked: string[] = [], more: string[] = [], otherwise: string[] = [];
  const look = (file: string, only = (_: string): boolean => true): void => {
    looked.push(file);
    for (const [id, j] of Object.entries((Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as { jobs: Record<string, Job & { uses?: string }> }).jobs)) {
      if (!only(id)) continue;
      // Whether a job starts at all is the plan's to say (`missing`), and a step for a run by hand alone is one thing more in the proof. Anything else that looks at the
      // event turns this row red, for whoever adds it to weigh: what only the queue does has to run in every landing, so in none of the jobs a proof covers.
      for (const t of texts({ ...j, if: "" })) if (/merge_group|event_name|EVENT_NAME/.test(t)) (/^[^|]*github\.event_name == 'workflow_dispatch'[^|]*$/.test(t) ? more : otherwise).push(`${file} ${id}: ${t}`);
      if (j.uses?.startsWith("./")) look(j.uses.slice(2));
    }
  };
  look(".github/workflows/ci.yml", (id) => queueJobs().has(id) && id !== "changes" && id !== "gate");
  expect(looked.length).toBeGreaterThan(1);
  expect(more.length).toBeGreaterThan(0);
  expect(otherwise).toEqual([]);
});

describe("ci.yml starts", () => {
  const areas = (env: Record<string, string>) => script(step("areas").run!, { LEFT_TO: "", ONLY: "", SCOPE: "", BASE: "", PARKED_IN: "", AT_ONCE: "", ACCEPT_UNITS: "", AREAS: "", WHY_IN: "", REF_NAME: "x", GROUP_BASE: "HEAD", ...env }).outputs;
  const on = (o: Record<string, string>) => CI_AREA_NAMES.filter((a) => o[a] === "true");
  test("for a group with a proof, and a pull request the queue tests, no area: names and layout, what tells about the other kinds, and the gate", () => {
    for (const [EVENT, LEFT_TO] of [["merge_group", PROOF], ["pull_request", QUEUE]] as const) {
      const o = areas({ EVENT, LEFT_TO });
      expect([EVENT, on(o), o.acceptance_units, o.expected_jobs, o.scope]).toEqual([EVENT, [], "[]", '["changes","names"]', `NOTHING IS TESTED HERE BUT NAMES AND LAYOUT: that is left to ${LEFT_TO}`]);
      expect(planFor(NONE, [], EVENT).jobs.map((j) => j.id)).toEqual(["changes", "names", "unasked", "gate"]);
    }
  });
  test("for any other group everything, and the gate is told each of its jobs", () => {
    const o = areas({ EVENT: "merge_group" });
    expect(o.scope).toStartWith("FULL RUN: every area, 30 of 30 acceptance units");
    expect((JSON.parse(o.expected_jobs!) as string[]).sort()).toEqual([...queueJobs().keys()].filter((id) => id !== "gate").sort());
  });
});

describe("the gate", () => {
  const all = [jobs.gate!.needs!].flat(), full = [...queueJobs().keys()].filter((id) => id !== "gate"), RUNS = "https://github.com/waifucave/moss/actions/runs/";
  /** The gate over a run in which `ran` passed and every other job was skipped, but for `over`. */
  const gate = (env: Record<string, string>, ran: string[], over: Record<string, string> = {}) => script(jobs.gate!.steps!.at(-1)!.run!, {
    AT_ONCE: "", LEFT_TO: "", REPEATS: "", RUNS, RUN_ID: "99", EXPECTED: JSON.stringify(full), NEEDS: JSON.stringify(Object.fromEntries(all.map((id) => [id, { result: over[id] ?? (ran.includes(id) ? "success" : "skipped") }]))), ...env });
  const FEW = { EXPECTED: '["changes","names"]' }, FEW_RAN = ["changes", "names"];

  test("of a group with a proof is green because of that run alone, and names it", () => {
    const g = gate({ EVENT: "merge_group", LEFT_TO: PROOF, ...FEW }, FEW_RAN);
    expect([g.status, g.said.includes(`::notice title=gate::Green because of ${PROOF} alone, which tested exactly this content`)]).toEqual([0, true]);
  });
  test("is red when the tests were left out and no run is named, or names and layout did not pass", () => {
    for (const LEFT_TO of [QUEUE, "x", RUNS, `${RUNS}7a`, "https://github.com/elsewhere/moss/actions/runs/7"]) expect([LEFT_TO, gate({ EVENT: "merge_group", LEFT_TO, ...FEW }, FEW_RAN).status]).toEqual([LEFT_TO, 1]);
    for (const result of ["failure", "cancelled", "skipped"]) { const g = gate({ EVENT: "merge_group", LEFT_TO: PROOF, ...FEW }, FEW_RAN, { names: result }); expect([result, g.status, g.said.includes("Green because")]).toEqual([result, 1, false]); }
  });
  test("of a group without one is green only when each job a group starts has passed: one that was skipped, or a plan that is smaller or missing, is red", () => {
    expect(gate({ EVENT: "merge_group" }, full).status).toBe(0);
    for (const result of ["skipped", "failure", "cancelled"]) expect([result, gate({ EVENT: "merge_group" }, full, { acceptance: result }).status]).toEqual([result, 1]);
    expect(gate({ EVENT: "merge_group" }, FEW_RAN).status).toBe(1);
    expect(gate({ EVENT: "merge_group", ...FEW }, FEW_RAN).status).toBe(1);
    expect(gate({ EVENT: "merge_group", EXPECTED: "" }, full).status).toBe(1);
    expect(gate({ EVENT: "merge_group", EXPECTED: "[]" }, full).status).toBe(1);
    // (and it names them)
    expect(gate({ EVENT: "merge_group" }, full, { acceptance: "skipped", gallery: "failure" }).said).toContain("::error title=gate::of what this run was to test has not passed: gallery, acceptance\n");
  });
  test("of a pull request the queue tests is green and says that nothing was tested here; any other needs the jobs its change started", () => {
    const g = gate({ EVENT: "pull_request", LEFT_TO: QUEUE, ...FEW }, FEW_RAN);
    expect([g.status, g.said.includes(`This check tested nothing itself. It leaves that to ${QUEUE}.`)]).toEqual([0, true]);
    const EXPECTED = '["changes","names","typecheck"]';
    expect([gate({ EVENT: "pull_request", EXPECTED }, ["changes", "names", "typecheck"]).status, gate({ EVENT: "pull_request", EXPECTED }, FEW_RAN).status]).toEqual([0, 1]);
    // (and a run whose plan is missing or names nothing is red, on a pull request too)
    for (const none of ["", "[]"]) expect([none, gate({ EVENT: "pull_request", EXPECTED: none }, ["changes", "names", "typecheck"]).status]).toEqual([none, 1]);
  });
  test("of one landing in ten says whether the repeat agrees with its proof, and when not, what that means", () => {
    const yes = gate({ EVENT: "merge_group", REPEATS: PROOF }, full), no = gate({ EVENT: "merge_group", REPEATS: PROOF }, full, { gallery: "failure" });
    expect([yes.status, yes.said.includes(`Tested in full though ${PROOF} had tested exactly this content: both are green.`)]).toEqual([0, true]);
    expect([no.status, no.said.includes(`${PROOF} was green for exactly this content and this run is not.`), no.said.includes(`added 99 to ${LOOKED_FILE}`)]).toEqual([1, true, true]);
  });
  test("of a run by hand and of a push counts a skipped job as before", () => {
    for (const EVENT of ["workflow_dispatch", "push"]) expect([EVENT, gate({ EVENT, EXPECTED: "" }, FEW_RAN).status, gate({ EVENT, EXPECTED: "" }, FEW_RAN, { typecheck: "failure" }).status]).toEqual([EVENT, 0, 1]);
  });
});

test("what tells whoever lands about the kinds the gate doesn't ask for: main's copy, reading only, and nothing waits for it", () => {
  const job = jobs.unasked!;
  expect([job.if, job.permissions, job["continue-on-error"], "outputs" in job]).toEqual(["github.event_name == 'merge_group' || github.event_name == 'pull_request'", { contents: "read", actions: "read" }, true, false]);
  expect(job.steps![0]!.with!.ref).toBe("${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha }}");
  expect(Object.entries(jobs).filter(([, j]) => [j.needs ?? []].flat().includes("unasked")).map(([id]) => id)).toEqual([]);
});
