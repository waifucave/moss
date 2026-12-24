// When the integration branch's full run starts (full-run.ts): a set at a time, the next one when the last has ended. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Doors, due, LOOK_EVERY_MS, type ManualRun, startDue, TARGETS, waitForSet } from "./full-run";

const NOW = new Date("2026-12-23T12:00:00Z");
const FULL = TARGETS[0]!;
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const run = (hours: number, over: Partial<ManualRun> = {}): ManualRun => ({ path: ".github/workflows/ci.yml", display_title: "CI · all · all", head_sha: "old", status: "completed", conclusion: "success", created_at: ago(hours), ...over });
const asks = (runs: ManualRun[], event = "push", force = false) => due(FULL, runs, { tip: "tip", now: NOW, event, force }).start;

describe("whether the full run is due", () => {
  test("nothing of the set going: a push, the schedule and a set's end start it, however short ago the last one began, red or green, by hand or not", () => {
    for (const event of ["push", "schedule", "ended"]) {
      expect([event, asks([], event), asks([run(30)], event), asks([run(1.5)], event), asks([run(1.5, { conclusion: "failure" })], event)]).toEqual([event, true, true, true, true]);
    }
  });

  test("a set at a time: while another run of it is going, of whichever tip, it does not start; an own run or another branch's kind holds nothing up", () => {
    const phones = run(2, { path: ".github/workflows/ios.yml", display_title: "iOS apps · full", status: "in_progress", conclusion: null });
    for (const event of ["push", "schedule", "ended"]) expect([event, asks([run(2), phones], event)]).toEqual([event, false]);
    expect(asks([run(2), { ...phones, display_title: "iOS apps · quick" }, run(1, { display_title: "CI · all · own", status: "in_progress", conclusion: null })])).toBe(true);
  });

  test("never less often than before: its own last run over 11 hours ago, it starts beside a set that is still going", () => {
    const phones = run(2, { path: ".github/workflows/ios.yml", display_title: "iOS apps · full", status: "queued", conclusion: null });
    expect([asks([run(11.1), phones]), asks([run(10.9), phones]), asks([phones])]).toEqual([true, false, true]);
  });

  test("a set that ended starts nothing twice at one tip: not what passed or failed there, nor what a person stopped there; a push starts what was stopped", () => {
    expect(["success", "failure", "cancelled"].map((conclusion) => asks([run(1, { head_sha: "tip", conclusion })], "ended"))).toEqual([false, false, false]);
    expect(asks([run(1, { head_sha: "tip", conclusion: "cancelled" })], "push")).toBe(true);
  });

  test("a cancelled run is no run", () => {
    expect([asks([run(1, { conclusion: "cancelled" })]), asks([run(1, { conclusion: "cancelled" }), run(12)]), asks([run(1, { conclusion: "cancelled", head_sha: "tip" }), run(3, { head_sha: "tip" })])]).toEqual([true, true, false]);
  });

  test("one that is still going is left to end, however long ago it began", () => {
    for (const status of ["queued", "in_progress", "waiting", "pending"]) expect([status, asks([run(13, { status, conclusion: null })])]).toEqual([status, false]);
  });

  test("the tip's own run is enough; a scoped, own or single-area run is not a full one, nor another workflow's", () => {
    expect(asks([run(20, { head_sha: "tip" })])).toBe(false);
    for (const display_title of ["CI · all · own", "CI · all · scoped", "CI · acceptance · all"]) expect([display_title, asks([run(1, { display_title })])]).toEqual([display_title, true]);
    expect(asks([run(1, { path: ".github/workflows/ios.yml" })])).toBe(true);
  });

  test("a full run started to be kept is one: it is not ended by another, and the tip that has it gets no second", () => {
    const kept = { display_title: "CI · all · all · kept" };
    expect([asks([run(1, { ...kept, status: "in_progress", conclusion: null })]), asks([run(1, { ...kept, head_sha: "tip" })])]).toEqual([false, false]);
  });

  test("by hand it asks only whether the tip has its run, and with force nothing", () => {
    expect([asks([run(1)], "workflow_dispatch"), asks([run(1, { head_sha: "tip" })], "workflow_dispatch"), asks([run(1, { head_sha: "tip" })], "workflow_dispatch", true)]).toEqual([true, false, true]);
  });
});

/** GitHub: it lists a started run only at the `lag`th look after it took it. */
function github(lag = 0) {
  const titles: Record<string, string> = { "ios.yml": "iOS apps · full" };
  const runs: ManualRun[] = [];
  const late: { run: ManualRun; looks: number }[] = [];
  const dispatched: string[] = [], said: string[] = [];
  const d: Doors = {
    now: () => NOW, sleep: () => {}, say: (l) => { said.push(l); },
    gh: (args) => {
      if (args[1]?.includes("/git/ref/")) return "tip2\n";
      if (args[0] === "workflow") {
        const file = args[2]!, input = (k: string) => args.find((x) => x.startsWith(`${k}=`))?.slice(k.length + 1);
        dispatched.push(file);
        late.push({ looks: lag, run: { path: `.github/workflows/${file}`, display_title: file === "ci.yml" ? `CI · ${input("only")} · ${input("scope") ?? "all"}` : titles[file] ?? file, head_sha: "tip", status: "queued", conclusion: null, created_at: NOW.toISOString() } });
        return "";
      }
      for (const l of [...late]) if (l.looks-- <= 0) { runs.push(l.run); late.splice(late.indexOf(l), 1); }
      return runs.map((r) => JSON.stringify(r)).join("\n");
    },
  };
  return { d, dispatched, said };
}

test("two pushes shortly after each other start one set: the first ends only when GitHub lists what it started", () => {
  const g = github(3);
  expect(startDue(g.d, { repo: "o/r", event: "push" })).toEqual({ started: [...TARGETS], failed: [], follow: true });
  expect(startDue(g.d, { repo: "o/r", event: "push" })).toEqual({ started: [], failed: [], follow: false });
  expect(g.dispatched).toEqual(TARGETS.map((t) => t.file));
  expect(g.said.filter((l) => l.includes("::"))).toEqual([]);
});

/** GitHub with these runs on the branch, whose tip is `tip2`; `answers`: what each look finds, the last one from then on. */
function looks(answers: (ManualRun[] | Error)[]) {
  const said: string[] = [], started: string[] = [];
  let slept = 0, i = 0;
  const d: Doors = {
    now: () => new Date(NOW.getTime() + slept), sleep: (ms) => { slept += ms; }, say: (l) => { said.push(l); },
    gh: (args) => {
      if (args[1]?.includes("/git/ref/")) return "tip2\n";
      if (args[0] === "workflow") { started.push(args[2]!); return ""; }
      const a = answers[Math.min(i++, answers.length - 1)]!;
      if (a instanceof Error) throw a;
      return a.map((r) => JSON.stringify(r)).join("\n");
    },
  };
  return { d, said, started, minutes: () => slept / 60_000 };
}
const setOf = (head_sha: string, over: Partial<ManualRun> = {}): ManualRun[] => TARGETS.map((t) => run(2, { path: `.github/workflows/${t.file}`, display_title: t.title ?? t.file, head_sha, ...over }));

test("a set has ended: the next one starts on the tip when the branch has moved, all of it and somebody waits for it; when it has not, nothing starts and nobody waits", () => {
  const moved = looks([setOf("old")]);
  expect(startDue(moved.d, { repo: "o/r", event: "ended" })).toEqual({ started: [...TARGETS], failed: [], follow: true });
  expect(moved.started).toEqual(TARGETS.map((t) => t.file));
  const still = looks([setOf("tip2")]);
  expect(startDue(still.d, { repo: "o/r", event: "ended" })).toEqual({ started: [], failed: [], follow: false });
});

test("a waiter that ran out of time asks too: nothing starts beside the set still going, and it is waited for on", () => {
  const g = looks([[...setOf("old").slice(1), run(6, { status: "in_progress", conclusion: null })]]);
  expect(startDue(g.d, { repo: "o/r", event: "ended" })).toEqual({ started: [], failed: [], follow: true });
  expect(startDue(g.d, { repo: "o/r", event: "push" }).follow).toBe(false); // (a push leaves that to whoever waits already)
});

test("the waiter looks every three minutes until no run of the set is going; a look GitHub doesn't answer is no end; its time has a bound", () => {
  const going = setOf("old", { status: "in_progress", conclusion: null }), one = [...setOf("old").slice(1), going[0]!];
  const g = looks([going, new Error("HTTP 502"), one, one, setOf("old")]);
  expect([waitForSet(g.d, { repo: "o/r", minutes: 330 }), g.minutes()]).toEqual([true, 12]);
  expect(g.said.filter((l) => l.includes("still going"))).toHaveLength(2);
  const long = looks([going]);
  expect([waitForSet(long.d, { repo: "o/r", minutes: 30 }), long.minutes(), LOOK_EVERY_MS / 60_000, long.started]).toEqual([false, 30, 3, []]);
});

test("a workflow GitHub refuses to start is said, the others start, and the caller fails", () => {
  const g = github();
  const gh = g.d.gh;
  g.d.gh = (args) => { if (args[0] === "workflow" && args[2] === "deb-mount.yml") throw new Error("HTTP 500"); return gh(args); };
  const r = startDue(g.d, { repo: "o/r", event: "schedule" });
  expect([r.failed.map((t) => t.file), r.started.length]).toEqual([["deb-mount.yml"], TARGETS.length - 1]);
  expect(g.said).toContain("::error::deb-mount.yml could not be started: HTTP 500");
});

test("who started runs waits for their end in a job of its own and then asks as `ended`; a push can ask meanwhile, and a red result holds nothing up", () => {
  type Job = { needs?: string; if?: string; concurrency?: unknown; "timeout-minutes": number; steps: { run?: string; env?: Record<string, string> }[] };
  const w = Bun.YAML.parse(readFileSync(join(WORKFLOWS, "nightly-lane-int.yml"), "utf8")) as { on: { workflow_dispatch: { inputs: Record<string, unknown> } }; concurrency?: unknown; jobs: Record<string, Job> };
  const next = w.jobs["next-set"]!, start = w.jobs.dispatch!;
  expect([w.concurrency, start.concurrency, next.concurrency]).toEqual([undefined, { group: "full-run-lane-int", "cancel-in-progress": false }, { group: "full-run-lane-int-next", "cancel-in-progress": true }]);
  expect([next.needs, next.if]).toEqual(["dispatch", "${{ !cancelled() && needs.dispatch.outputs.follow == 'true' }}"]);
  const wait = /--wait (\d+)/.exec(next.steps.at(-2)!.run!)!;
  expect(Number(wait[1])).toBeLessThan(next["timeout-minutes"] - 10);
  expect(next.steps.at(-1)!.run).toBe('gh workflow run nightly-lane-int.yml --repo "$REPO" --ref lane-int/moss -f ended=true');
  expect(Object.keys(w.on.workflow_dispatch.inputs)).toContain("ended");
  // Asked as `ended`, never as a manual run, which starts beside one still going.
  expect(start.steps.at(-1)!.env!.EVENT).toBe("${{ github.event.inputs.ended == 'true' && 'ended' || github.event_name }}");
});

const WORKFLOWS = join(import.meta.dir, "..", "..", ".github", "workflows");

test("everything the all-day workflow started before it asked here is still started", () => {
  expect(TARGETS.map((t) => `${t.file}${t.title?.startsWith("CI") ? ` ${t.title}` : ""}`)).toEqual([
    "ci.yml CI · all · all", "ci.yml CI · acceptance-windows · all", "ios.yml", "ios-engine.yml", "phone-core.yml", "wm-win-mount-rows.yml", "android.yml", "android-engine.yml",
    "deb-mount.yml", "fedora-mount.yml", "local-ports-apparmor.yml", "services-dry-run.yml", "screen-joined.yml",
  ]);
});

test("a workflow that says nightly-lane-int.yml starts it is a target, and one that can be started by hand", () => {
  const says = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml") && f !== "nightly-lane-int.yml" && readFileSync(join(WORKFLOWS, f), "utf8").includes("nightly-lane-int.yml"));
  expect(says.length).toBeGreaterThan(10);
  expect(says.sort()).toEqual([...new Set(TARGETS.map((t) => t.file))].sort());
  for (const f of says) expect([f, "workflow_dispatch" in (Bun.YAML.parse(readFileSync(join(WORKFLOWS, f), "utf8")) as { on: object }).on]).toEqual([f, true]);
});

test("the titles asked for are the ones the workflows give their runs", () => {
  const text = (f: string) => readFileSync(join(WORKFLOWS, f), "utf8");
  expect(text("ci.yml")).toContain("format('CI · {0} · {1}{2}', inputs.only, inputs.scope");
  expect(text("ios.yml")).toMatch(/^run-name: .*iOS apps · .*full/m);
});
