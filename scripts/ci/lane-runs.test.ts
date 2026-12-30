// scripts/ci/lane-runs.ts: a newer head cancels the lane's queued runs on older heads, and the workflow a lane's own run covers is dispatched.
// Nothing here reaches GitHub: `gh` is a stand-in that answers from a list and records what it was asked to cancel.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cancelOlder, COVERED, coveredFor, coveredList, coveredPaths, dispatchCovered, ENDS_WITHIN_MS, halfFinished, isLaneRef, jobCounts, makeRoom, ORDINARY, readCovered, staleBy, supersededRuns, type RunInfo, type TitledRun } from "./lane-runs";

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
      if (args.includes("POST")) { const id = Number(args.find((a) => a.endsWith("cancel"))!.match(/runs\/(\d+)\/(?:force-)?cancel/)![1]); if (failCancel.has(id)) throw new Error("HTTP 409"); return ""; }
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
    expect(calls.filter((c) => c.includes("POST")).map((c) => c.match(/runs\/(\d+)\/(?:force-)?cancel/)![1])).toEqual(["1", "2"]);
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
    expect(calls.filter((c) => c.includes("POST")).map((c) => c.match(/runs\/(\d+)\/(?:force-)?cancel/)![1])).toEqual(["2"]);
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

describe("what `lane start` ends from the computer that pushes", () => {
  const titled = (id: number, status: string, title: string, over: Partial<TitledRun> = {}): TitledRun => ({ ...run(id, status, OLD, "2026-12-15T21:00:00Z", title.startsWith("CI") ? "CI" : title), display_title: title, ...over });
  const why = (r: TitledRun, starts: string[] = ["all"], ref = "lane/x") => staleBy(r, { ref, sha: NEW, starts });

  test("an own run and a quick iPhone run of an older head end, in progress or waiting", () => {
    for (const status of ["queued", "pending", "waiting", "in_progress"]) for (const title of ["CI · all · own", "iOS apps · quick"]) expect([title, status, why(titled(1, status, title), [])]).toEqual([title, status, "ends"]);
  });

  test("a run by hand of the kind that is started now ends too, whatever its scope or units; one of another kind that is under way goes on", () => {
    expect(["CI · all · scoped", "CI · all · all"].map((t) => why(titled(1, "in_progress", t)))).toEqual(["ends", "ends"]);
    expect([why(titled(1, "in_progress", "CI · acceptance-windows · all"), ["acceptance-windows"]), why(titled(1, "in_progress", "CI · acceptance-windows · all"), ["all"])]).toEqual(["ends", undefined]);
  });

  test("the phones', the pictures' and the Windows runs of an older head: one that waits for a machine ends, one under way is left to its own workflow's next run", () => {
    for (const title of ["iOS apps · full", "Android apps", "pictures", "wm-win-mount-rows"]) expect([title, why(titled(1, "queued", title)), why(titled(1, "in_progress", title))]).toEqual([title, "waits", undefined]);
  });

  test("nothing ends a run that was started with keep, a finished one, one of the same head, or another branch's", () => {
    for (const title of ["CI · all · own · kept", "CI · acceptance-windows · all · kept", "iOS apps · quick · kept", "Android apps · kept"]) for (const status of ["queued", "in_progress"]) expect([title, why(titled(1, status, title), ["all", "acceptance-windows"])]).toEqual([title, undefined]);
    const own = "CI · all · own";
    expect([why(titled(1, "completed", own)), why(titled(1, "in_progress", own, { head_sha: NEW })), why(titled(1, "in_progress", own, { head_branch: "lane/y" })), why(titled(1, "in_progress", own, { head_branch: "lane-int/moss" }))]).toEqual([undefined, undefined, undefined, undefined]);
  });

  /** GitHub with these runs: what was asked of it, and what it refuses. */
  const fake = (runs: TitledRun[], o: { jobs?: Record<number, string[]>; refuses?: string[] } = {}) => {
    const calls: string[] = [];
    const gh = (args: string[]): string => {
      calls.push(args.join(" "));
      if (o.refuses?.some((x) => args.join(" ").includes(x))) throw new Error("HTTP 409");
      if (args.includes("POST")) return "";
      const id = args.map((a) => /\/runs\/(\d+)\/jobs$/.exec(a)?.[1]).find((x) => x !== undefined);
      return id !== undefined ? (o.jobs?.[Number(id)] ?? ["queued -", "queued -"]).join("\n") : runs.map((r) => JSON.stringify(r)).join("\n");
    };
    return { gh, asked: () => calls.filter((c) => c.includes("POST")).map((c) => /runs\/(\d+\/[a-z-]+)/.exec(c)![1]), calls };
  };

  test("main, the integration branch, the sets' branch and the merge queue: nothing ends and GitHub isn't asked", () => {
    for (const ref of ["main", "lane-int/moss", "lane-int/all-day", "gh-readonly-queue/main/pr-4-abc"]) {
      const g = fake([titled(1, "queued", "CI · all · own", { head_branch: ref })]);
      expect([ref, why(titled(1, "queued", "CI · all · own", { head_branch: ref }), ["all"], ref), makeRoom(g.gh, { ref, sha: NEW, starts: ["all"] }, () => {}), g.calls]).toEqual([ref, undefined, 0, []]);
    }
  });

  test("one look at the list; what ends is ended at once, with no job of it asking for a machine first; one line each", () => {
    const g = fake([titled(1, "in_progress", "CI · all · own"), titled(2, "queued", "Android apps"), titled(3, "in_progress", "iOS apps · full"), titled(4, "queued", "CI · all · own · kept")]);
    const said: string[] = [];
    expect(makeRoom(g.gh, { ref: "lane/x", sha: NEW, starts: ["all"] }, (l) => said.push(l))).toBe(2);
    expect(g.asked()).toEqual(["1/force-cancel", "2/force-cancel"]);
    expect(g.calls.filter((c) => c.includes("branch="))).toHaveLength(1);
    expect(said).toEqual([`ended run 1 (CI · all · own, head ${OLD.slice(0, 9)}, in_progress): ${NEW.slice(0, 9)} takes its place`, `ended run 2 (Android apps, head ${OLD.slice(0, 9)}, queued): ${NEW.slice(0, 9)} takes its place`]);
  });

  test("a waiting run of another workflow with half of its jobs done is kept; one that was ended already and waits only for its last word is freed", () => {
    const g = fake([titled(1, "queued", "Android apps"), titled(2, "queued", "iOS apps · full")], { jobs: { 1: ["completed success", "queued -"], 2: ["completed cancelled", "completed cancelled", "queued -"] } });
    const said: string[] = [];
    expect(makeRoom(g.gh, { ref: "lane/x", sha: NEW }, (l) => said.push(l))).toBe(1);
    expect(g.asked()).toEqual(["2/force-cancel"]);
    expect(said[0]).toContain("kept run 1");
  });

  test("where GitHub refuses the quick end, the ordinary one is asked; what it doesn't answer only warns", () => {
    const own = titled(1, "in_progress", "CI · all · own");
    const g = fake([own], { refuses: ["force-cancel"] });
    expect([makeRoom(g.gh, { ref: "lane/x", sha: NEW }, () => {}), g.asked()]).toEqual([1, ["1/force-cancel", "1/cancel"]]);
    for (const refuses of [["cancel"], ["branch="]]) {
      const said: string[] = [];
      expect(makeRoom(fake([own], { refuses }).gh, { ref: "lane/x", sha: NEW }, (l) => said.push(l))).toBe(0);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain("warning");
    }
  });
});

describe("what ends by GitHub's own groups, with no job", () => {
  type Wf = { on: { push?: unknown; workflow_dispatch?: { inputs?: Record<string, { type: string; default: unknown }> } }; "run-name"?: string; concurrency: { group: string; "cancel-in-progress": unknown }; jobs: Record<string, { if?: string; needs?: unknown }> };
  const wf = (f: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", f), "utf8")) as Wf;

  test("a push joins the group of the own run of the head before it, on lane branches alone, and asks for no machine; the new head's own run is in another", () => {
    const push = wf("push-ends-older.yml");
    expect(push.on).toEqual({ push: { branches: ["lane/**"] } });
    expect(push.concurrency).toEqual({ group: "CI-${{ github.ref }}-all-own-${{ github.event.before }}", "cancel-in-progress": true });
    expect(Object.values(push.jobs).map((j) => j.if)).toEqual(["${{ false }}"]);
    // ci.yml's name is `CI`, a run by hand on a branch has no head_ref, and an own run's group ends in its head.
    expect((wf("ci.yml") as unknown as { name: string }).name).toBe("CI");
    expect(wf("ci.yml").concurrency.group).toStartWith("${{ github.workflow }}-${{ github.head_ref || github.ref }}-${{ github.event.inputs.only }}${{ github.event.inputs.only == 'all' && github.event.inputs.scope == 'own' && format('-own-{0}', github.sha) || '' }}${{ github.event.inputs.keep == 'true' && format('-kept-{0}', github.run_id) || '' }}");
  });

  test("a newer run by hand of the phones', the pictures' and the Windows workflows ends the older one on its branch, unless that was started with keep, whose title says so", () => {
    for (const f of ["ios.yml", "ios-engine.yml", "android.yml", "android-engine.yml", "phone-core.yml", "pictures.yml", "pictures-code.yml", "wm-win-mount-rows.yml", "local-model.yml"]) {
      const w = wf(f);
      expect([f, w.on.workflow_dispatch!.inputs!.keep]).toEqual([f, { description: expect.any(String), type: "boolean", default: false } as never]);
      expect([f, w.concurrency["cancel-in-progress"], /github\.ref/.test(w.concurrency.group), w.concurrency.group.includes("inputs.keep"), w.concurrency.group.includes("github.run_id")]).toEqual([f, true, true, true, true]);
      expect([f, w["run-name"]]).toEqual([f, expect.stringContaining("· kept") as never]);
    }
  });

  test("a run by hand that was ended asks for no machine to say so; a pull request's and the merge queue's verdict comes whatever happened", () => {
    expect(wf("ci.yml").jobs["lane-gate"]!.if).toBe("${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}");
    for (const [f, job] of [["ci.yml", "gate"], ["ios.yml", "ios"], ["ios-engine.yml", "ios-engine"]] as const) expect([f, wf(f).jobs[job]!.if]).toEqual([f, "${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') }}"]);
  });

  test("the titles are the ones the workflows give", () => {
    expect(wf("ci.yml")["run-name"]).toBe("${{ github.event_name == 'workflow_dispatch' && format('CI · {0} · {1}{2}', inputs.only, inputs.scope, inputs.keep && ' · kept' || '') || '' }}");
    expect(wf("ios.yml")["run-name"]).toBe("${{ github.event_name == 'workflow_dispatch' && format('{0}{1}', inputs.quick && 'iOS apps · quick' || inputs.tall_card_repeat && 'iOS apps · the tall card' || 'iOS apps · full', inputs.keep && ' · kept' || '') || '' }}");
    expect(ORDINARY).toEqual(["CI · all · own", "iOS apps · quick"]);
  });
});

describe("the workflows that run beside a lane's own run and the round", () => {
  const wf = (f: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", f), "utf8")) as { on: { workflow_dispatch?: { inputs?: Record<string, unknown> } | null }; permissions?: Record<string, string>; jobs: Record<string, { if?: string; needs?: string | string[]; permissions?: Record<string, string>; outputs?: Record<string, string>; "timeout-minutes"?: number; steps?: { name?: string; if?: string; run?: string; env?: Record<string, string> }[] }> };
  const RUN = { id: 1, path: ".github/workflows/local-model.yml", display_title: "local-model", status: "completed", conclusion: "success" as string | null, created_at: "2026-12-30T10:00:00Z", html_url: "https://example.com/1" };
  const lines = (runs: unknown[]) => runs.map((r) => JSON.stringify(r)).join("\n");
  /** The clock a wait goes by, and what GitHub lists at each look. */
  const looks = (at: (minute: number) => unknown[] | Error) => {
    let now = 0, asked = 0;
    const gh = (): string => { asked++; const r = at(now / 60_000); if (r instanceof Error) throw r; return lines(r); };
    return { gh, w: { now: () => now, sleep: async (ms: number) => { now += ms; } }, asked: () => asked, minutes: () => now / 60_000 };
  };
  const read = async (at: (minute: number) => unknown[] | Error, files = ["local-model.yml"]) => {
    const l = looks(at);
    return { ...(await readCovered(l.gh, { ref: "lane/x", sha: NEW, files }, l.w, () => {})), minutes: l.minutes(), asked: l.asked() };
  };

  test("a change starts the ones whose paths it touches: the local model's also for the bots' turns and MOSS's own agent", () => {
    for (const f of ["packages/core/src/local-model/pictures.ts", "scripts/ci/local-model-e2e.ts", ".github/workflows/local-model.yml", "packages/core/src/runtime-sdk/turn-loop/driver.ts", "packages/core/src/agents/moss-code/backend.ts"]) expect([f, coveredFor([f])]).toEqual([f, ["local-model.yml"]]);
    expect(coveredFor(["packages/core/src/sessions/reply-files.ts", "scripts/ci/plan.ts", "docs/not-a-file-anywhere.md"])).toEqual([]);
    expect(coveredFor(["packages/protocol/src/visible-text.ts"])).toEqual(["phone-core.yml"]);
    expect(coveredFor(["native/screen/macos/Sources/ScreenCore/Injector.swift"])).toEqual(["spike-screen.yml"]);
    expect(coveredFor(["apps/ios/MOSS/licences.json"])).toEqual(["phone-licences.yml"]);
    expect(coveredFor(["packaging/moss.rb.tmpl"])).toEqual(["deb-mount.yml", "fedora-mount.yml", "package-manifests.yml"]);
    expect(coveredFor(["bun.lock"])).toEqual(["local-ports-apparmor.yml", "deb-mount.yml"]);
    // Three quarters of an hour of Windows machines: the round's alone.
    expect(coveredFor(["native/mount/src/main.rs"])).not.toContain("wm-win-mount-rows.yml");
    expect(coveredFor(["native/mount/src/main.rs"], { round: true })).toContain("wm-win-mount-rows.yml");
    // Nobody can tell what changed: all of them.
    expect([coveredFor(undefined).length, coveredFor(undefined, { round: true }).length]).toEqual([COVERED.length - 1, COVERED.length]);
  });

  test("each can be started by hand, takes what it is given with a lane's start, and names its paths", () => {
    for (const c of COVERED) {
      const doc = wf(c.file);
      expect([c.file, "workflow_dispatch" in doc.on, coveredPaths(c.file).length > 0]).toEqual([c.file, true, true]);
      for (const input of Object.keys(c.lane ?? {})) expect([c.file, input in (doc.on.workflow_dispatch?.inputs ?? {})]).toEqual([c.file, true]);
    }
    expect(wf("phone-core.yml").jobs.ios!.if).toBe("${{ !inputs.linux_only }}");
  });

  test("started once for a head, with a lane's inputs or whole for the round; a failure to start is a warning, and nothing starts on a branch that is not a lane's", () => {
    const calls: string[] = [], said: string[] = [];
    let have: unknown[] = [], refuses = false;
    const gh = (args: string[]): string => { calls.push(args.join(" ")); if (!args.includes("POST")) return lines(have); if (refuses) throw new Error("no"); return ""; };
    const start = (over: object = {}) => dispatchCovered(gh, { ref: "lane/x", sha: NEW, changed: ["packages/protocol/src/x.ts"], ...over }, (l) => said.push(l));
    expect(start()).toEqual(["phone-core.yml"]);
    expect(calls.at(-1)).toContain("workflows/phone-core.yml/dispatches -f ref=lane/x -f inputs[linux_only]=true");
    expect(start({ round: true })).toEqual(["phone-core.yml"]);
    expect(calls.at(-1)).not.toContain("inputs");
    have = [{ ...RUN, path: ".github/workflows/phone-core.yml", status: "in_progress", conclusion: null }];
    expect(start()).toEqual([]);
    have = [{ ...RUN, path: ".github/workflows/phone-core.yml", conclusion: "cancelled" }];
    expect(start()).toEqual(["phone-core.yml"]);
    refuses = true;
    expect(start()).toEqual([]);
    expect(said.at(-1)).toContain("could not dispatch phone-core.yml");
    calls.length = 0;
    expect(start({ ref: "lane-int/moss" })).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("green only when each ended green: the newest run that wasn't ended from outside counts", async () => {
    expect(await read(() => [RUN])).toMatchObject({ wrong: [], minutes: 0, asked: 1 });
    expect((await read(() => [{ ...RUN, conclusion: "failure" }])).wrong).toEqual(["local-model.yml (the local model on every system, and no internet): failure (https://example.com/1)"]);
    // Red, and then run again: the later one counts; one that was ended counts for nothing.
    const again = { ...RUN, id: 2, created_at: "2026-12-30T11:00:00Z" };
    expect((await read(() => [again, { ...RUN, conclusion: "failure" }])).wrong).toEqual([]);
    expect((await read(() => [{ ...RUN, conclusion: "failure" }, { ...again, conclusion: "cancelled" }])).wrong).toHaveLength(1);
    // Two of them: one green doesn't stand for the other.
    expect((await read(() => [RUN], ["local-model.yml", "deb-mount.yml"])).wrong).toEqual(["deb-mount.yml (the Debian package's folders and keyring): no run of it on this head, so it has not run"]);
    expect(await read(() => [], [])).toMatchObject({ wrong: [], asked: 0 });
  });

  test("one that runs is waited for; one that never started, was ended, tested nothing, never ends or can't be read is not green", async () => {
    expect(await read((m) => [m < 12 ? { ...RUN, status: "in_progress", conclusion: null } : RUN])).toMatchObject({ wrong: [], minutes: 12 });
    // Seen a little late.
    expect(await read((m) => (m < 3 ? [] : [RUN]))).toMatchObject({ wrong: [], minutes: 3 });
    for (const runs of [[], [{ ...RUN, conclusion: "cancelled" }], [{ ...RUN, display_title: "local-model · release" }]]) {
      const r = await read(() => runs);
      expect([r.wrong.length, r.wrong[0]?.includes("so it has not run"), r.minutes]).toEqual([1, true, 5]);
    }
    expect((await read(() => [{ ...RUN, conclusion: "skipped" }])).wrong).toHaveLength(1);
    expect(await read(() => [{ ...RUN, status: "queued", conclusion: null }])).toMatchObject({ wrong: [expect.stringContaining("not ended yet")], minutes: 75 });
    expect((await read(() => new Error("HTTP 502"))).wrong[0]).toContain("could not be read (HTTP 502)");
    expect((await read((m) => (m < 2 ? new Error("HTTP 502") : [RUN]))).wrong).toEqual([]);
  });

  test("a list that was never said is not an empty one", () => {
    expect([coveredList("[]"), coveredList('["local-model.yml"]')]).toEqual([[], ["local-model.yml"]]);
    for (const none of [undefined, "", "no", "{}", '["not-a-workflow.yml"]']) expect(coveredList(none)).toBeUndefined();
  });

  test("both gates of a lane's run and the round ask, may read runs, and have the time to wait", () => {
    const LANE = "${{ github.event_name == 'workflow_dispatch' && github.event.inputs.only == 'all' && startsWith(github.ref_name, 'lane/') }}";
    const ci = wf("ci.yml"), round = wf("round.yml");
    expect(ci.jobs.changes!.outputs!.covered).toBe("${{ steps.beside.outputs.covered }}");
    for (const [job, list, when] of [[ci.jobs.gate!, "${{ needs.changes.outputs.covered }}", LANE], [ci.jobs["lane-gate"]!, "${{ needs.changes.outputs.covered }}", LANE], [round.jobs.round!, "${{ needs.beside.outputs.covered }}", "${{ !cancelled() }}"]] as const) {
      const step = job.steps!.find((s) => s.run?.includes("lane-runs.ts read-covered"))!;
      expect([step.env!.COVERED, step.if, job.permissions!.actions]).toEqual([list, when, "read"]);
      expect(job["timeout-minutes"]! * 60_000).toBeGreaterThan(ENDS_WITHIN_MS);
    }
    for (const id of ["gate", "lane-gate"]) expect(ci.jobs[id]!.steps!.at(-1)).toMatchObject({ name: "Every job passed, or was not needed", if: "${{ !cancelled() }}" });
    expect(round.jobs.round!.needs).toEqual(["plan", "beside", "leg"]);
    expect(round.jobs.beside!.steps!.at(-1)!.run).toContain("dispatch-covered --round");
    // Of the round's jobs that one alone may start anything.
    expect(Object.entries(round.jobs).filter(([, j]) => j.permissions?.actions === "write").map(([id]) => id)).toEqual(["beside"]);
  });
});
