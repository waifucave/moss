// When the integration branch's full run starts (full-run.ts): a set at a time, the next one when the last has ended. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, type Doors, due, FIRST, followSet, landingsWaiting, LOOK_EVERY_MS, type ManualRun, SET_BRANCH, startDue, TARGETS } from "./full-run";

const NOW = new Date("2026-12-23T12:00:00Z");
const FULL = TARGETS[0]!;
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const run = (hours: number, over: Partial<ManualRun> = {}): ManualRun => ({ id: 1, path: ".github/workflows/ci.yml", display_title: "CI · all · all", head_sha: "old", status: "completed", conclusion: "success", created_at: ago(hours), ...over });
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

const TITLES: Record<string, string> = { "ios.yml": "iOS apps · full" };
interface Landing { event: "merge_group" | "pull_request"; bases?: string[]; from: number; /** Its jobs have machines from this minute on. */ machines: number; until?: number }
/** GitHub over time, in minutes from NOW: the runs on the branch (tip `tip2`, and `moves[1]` from minute `moves[0]` on) and those asked for, which have their machines after `machines` minutes, end after
 *  `takes` and are listed only at the `lag`th look; the landings; the minutes in which it doesn't answer; and the workflows it refuses. */
function github(o: { runs?: ManualRun[]; lag?: number; machines?: number; takes?: number; landings?: Landing[]; silent?: number[]; refuses?: string[]; moves?: [number, string]; /** Whether the sets' branch is there, and may be moved. */ set?: "there" | "refused" } = {}) {
  let at = 0;
  const begun: { run: ManualRun; branch: string; from: number; looks: number }[] = [], started: string[] = [], said: string[] = [];
  const machines = o.machines ?? 5, takes = o.takes ?? 60, time = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
  const landings = (event: string) => (o.landings ?? []).map((l, i) => ({ ...l, id: 900 + i })).filter((l) => l.event === event && at >= l.from);
  let set = o.set === "there" ? "older" : undefined;
  const tipOf = (branch: string): string => (branch === SET_BRANCH ? set! : o.moves !== undefined && at >= o.moves[0] ? o.moves[1] : "tip2");
  const d: Doors = {
    now: () => new Date(NOW.getTime() + at * 60_000), sleep: (ms) => { at += ms / 60_000; }, say: (l) => { said.push(l); },
    gh: (args) => {
      if (args[0] === "workflow") {
        const file = args[2]!, input = (k: string) => args.find((x) => x.startsWith(`${k}=`))?.slice(k.length + 1);
        if (o.refuses?.includes(file)) throw new Error("HTTP 500");
        started.push(`${file}@${Math.round(at)}`);
        const branch = args[args.indexOf("--ref") + 1]!;
        begun.push({ branch, from: at, looks: o.lag ?? 0, run: { id: 100 + begun.length, path: `.github/workflows/${file}`, display_title: file === "ci.yml" ? `CI · ${input("only")} · ${input("scope") ?? "all"}` : TITLES[file] ?? file, head_sha: tipOf(branch), status: "", conclusion: null, created_at: time(at) } });
        return "";
      }
      if (o.silent?.includes(Math.round(at))) throw new Error("HTTP 502");
      if (args.some((x) => x.includes("/git/ref/"))) return `${tipOf(BRANCH)}\n`;
      if (args.some((x) => x.includes("/git/refs"))) {
        const makes = args.includes("POST");
        if (o.set === "refused" || makes === (set !== undefined)) throw new Error(makes ? "HTTP 403" : "HTTP 422");
        set = args.find((x) => x.startsWith("sha="))!.slice("sha=".length);
        return "";
      }
      const id = Number(/runs\/(\d+)\/jobs/.exec(args.join(" "))?.[1]);
      if (id >= 900) { const l = o.landings![id - 900]!; return JSON.stringify({ name: "names", completed_at: null, status: at >= l.machines ? "in_progress" : "queued", created_at: time(l.from) }); }
      if (id >= 100) { const b = begun[id - 100]!; // (its first job has a machine at once and says after two minutes which others it asks for)
        const first = JSON.stringify({ name: "changes", status: at >= b.from + 2 ? "completed" : "in_progress", created_at: time(b.from), completed_at: at >= b.from + 2 ? time(b.from + 2) : null });
        return at < b.from + 2 ? first : `${first}\n${JSON.stringify({ name: "typecheck", status: at >= b.from + machines ? "in_progress" : "queued", created_at: time(b.from + 2), completed_at: null })}`; }
      const event = args.find((x) => x.startsWith("event="))!.slice("event=".length);
      if (event !== "workflow_dispatch") return landings(event).map((l) => JSON.stringify({ id: l.id, head_branch: `land-${l.id}`, status: l.until !== undefined && at >= l.until ? "completed" : "queued", created_at: time(l.from), bases: l.bases ?? (event === "pull_request" ? ["main"] : []) })).join("\n");
      const branch = args.find((x) => x.startsWith("branch="))!.slice("branch=".length);
      return [...(branch === BRANCH ? o.runs ?? [] : []), ...begun.filter((b) => b.branch === branch && b.looks-- <= 0).map((b) => (at >= b.from + takes ? { ...b.run, status: "completed", conclusion: "success" } : { ...b.run, status: "in_progress" }))].map((r) => JSON.stringify(r)).join("\n");
    },
  };
  return { d, started, said, minutes: () => Math.round(at), versions: () => begun.map((b) => `${b.branch} ${b.run.head_sha}`) };
}
const setOf = (head_sha: string, over: Partial<ManualRun> = {}): ManualRun[] => TARGETS.map((t) => run(2, { path: `.github/workflows/${t.file}`, display_title: t.title ?? TITLES[t.file] ?? t.file, head_sha, ...over }));
const ask = (g: ReturnType<typeof github>, event: string, force = false) => { const r = startDue(g.d, { repo: "o/r", event, force }); return [r.started.length, r.failed.length, r.follow]; };
const follow = (g: ReturnType<typeof github>, minutes = 330) => followSet(g.d, { repo: "o/r", minutes });
const REST = TARGETS.slice(1).map((t) => t.file);

test("a set begins with its big run; the other kinds start once every job of it has a machine, and who follows waits for them all", () => {
  const g = github({ runs: setOf("old"), machines: 8 });
  expect(ask(g, "push")).toEqual([1, 0, true]);
  expect(g.started).toEqual(["ci.yml@0"]);
  expect(follow(g)).toEqual({ ended: true, failed: [] });
  // (asked every three minutes: 9 is the first look after the machines came, and the last of them ends an hour later)
  expect([g.started.slice(1), g.minutes()]).toEqual([REST.map((f) => `${f}@9`), 69]);
  // The branch has not moved: nothing starts, and nobody waits.
  expect(ask(g, "ended")).toEqual([0, 0, false]);
});

test("one set proves one version: the branch moves while the big run waits for machines, and the other kinds still start on the big run's version", () => {
  for (const set of [undefined, "there"] as const) {
    const g = github({ runs: setOf("old"), machines: 8, moves: [4, "tip3"], ...(set === undefined ? {} : { set }) });
    ask(g, "push");
    expect(follow(g)).toEqual({ ended: true, failed: [] });
    expect(g.versions()).toEqual([`${BRANCH} tip2`, ...REST.map(() => `${SET_BRANCH} tip2`)]);
    // The next set is the newer version's.
    expect(ask(g, "ended")).toEqual([1, 0, true]);
    expect(g.versions().at(-1)).toBe(`${BRANCH} tip3`);
  }
});

test("where the sets' branch can't be moved no kind is left out: they run on the shared branch, and that is said", () => {
  const g = github({ runs: setOf("old"), machines: 8, moves: [4, "tip3"], set: "refused" });
  ask(g, "push");
  expect(follow(g)).toEqual({ ended: true, failed: [] });
  expect(g.versions()).toEqual([`${BRANCH} tip2`, ...REST.map(() => `${BRANCH} tip3`)]);
  expect(g.said).toContain(`::warning::${SET_BRANCH} could not be put at tip2 (HTTP 403)`);
});

test("two pushes shortly after each other start one set: the first ends only when GitHub lists what it started", () => {
  const g = github({ runs: setOf("old"), lag: 3 });
  expect([ask(g, "push"), ask(g, "push")]).toEqual([[1, 0, true], [0, 0, false]]);
  expect(g.said.filter((l) => l.includes("::"))).toEqual([]);
});

test("a set started by hand asks for all of it at once, whoever lands", () => {
  const g = github({ landings: [{ event: "merge_group", from: 0, machines: 60 }] });
  expect(ask(g, "workflow_dispatch")).toEqual([TARGETS.length, 0, true]);
  expect(g.started).toEqual(TARGETS.map((t) => `${t.file}@0`));
});

describe("a landing goes first", () => {
  test("while the queue's group, or a pull request into main, waits for a machine no set starts; whoever follows asks again when it has them", () => {
    for (const event of ["merge_group", "pull_request"] as const) {
      const g = github({ runs: setOf("old"), landings: [{ event, from: -5, machines: 20 }] });
      expect([event, ask(g, "push"), g.started]).toEqual([event, [0, 0, true], []]);
      expect([follow(g), g.minutes()]).toEqual([{ ended: true, failed: [] }, 21]);
      expect(ask(g, "ended")).toEqual([1, 0, true]);
    }
  });

  test("the kinds of a set not asked for yet wait behind one that comes meanwhile; what the set tests stays the same", () => {
    const g = github({ machines: 4, landings: [{ event: "merge_group", from: 5, machines: 40, until: 90 }] });
    ask(g, "push");
    expect(follow(g).ended).toBe(true);
    expect(g.started).toEqual(["ci.yml@0", ...REST.map((f) => `${f}@42`)]);
    expect(g.said.filter((l) => l.startsWith("a landing goes first"))).toEqual([`a landing goes first: the merge queue's group land-900 (run 900) waits for machines; ${REST.length} kinds of the set wait behind it`]);
  });

  test("one with its machines, a pull request into another branch, one that ended, and one GitHub forgot hold nothing up", () => {
    const one = (l: Partial<Landing>) => landingsWaiting(github({ landings: [{ event: "pull_request", from: -10, machines: 60, ...l }] }).d, "o/r").length;
    expect([one({}), one({ machines: -8 }), one({ bases: ["cowork/output-integration"] }), one({ until: -1 }), one({ from: -7 * 60 })]).toEqual([1, 0, 0, 0, 0]);
    // The seconds GitHub always takes to hand out a machine are no wait; a run whose base GitHub doesn't say is a landing.
    expect([one({ from: 0 }), one({ bases: [] })]).toEqual([0, 1]);
  });

  test("GitHub doesn't say whether one waits: nothing starts, and it is asked again", () => {
    const g = github({ runs: setOf("old"), landings: [] }), gh = g.d.gh;
    g.d.gh = (args) => { if (args.includes("event=merge_group")) throw new Error("HTTP 502"); return gh(args); };
    expect([ask(g, "push"), g.started]).toEqual([[0, 0, true], []]);
  });
});

test("a set whose second step was never taken gets it before a new one begins, but a kind that can't be started doesn't hold the next set up", () => {
  const g = github({ runs: [run(1, { head_sha: "old" }), ...setOf("older", { created_at: ago(5) }).slice(1)] });
  expect([ask(g, "push"), g.started]).toEqual([[0, 0, true], []]);
  follow(g);
  expect(g.started).toEqual(REST.map((f) => `${f}@0`));
  const bad = github({ refuses: ["deb-mount.yml"] });
  ask(bad, "push");
  expect(follow(bad)).toEqual({ ended: true, failed: [TARGETS.find((t) => t.file === "deb-mount.yml")!] });
  expect(bad.said.filter((l) => l.startsWith("::error::"))).toEqual(["::error::deb-mount.yml could not be started: HTTP 500"]);
  expect(bad.started).toHaveLength(TARGETS.length - 1);
});

test("who follows looks every three minutes until no run of the set is going; a look GitHub doesn't answer is no end; its time has a bound, and then it is followed on", () => {
  const g = github({ takes: 10, machines: 0, silent: [15] });
  ask(g, "push");
  expect([follow(g).ended, g.started.at(-1), g.minutes(), LOOK_EVERY_MS / 60_000]).toEqual([true, "local-model.yml@3", 18, 3]); // (over at 13, not answered at 15)
  const long = github({ runs: setOf("old", { status: "in_progress", conclusion: null }) });
  expect([follow(long, 30), long.minutes(), long.started]).toEqual([{ ended: false, failed: [] }, 30, []]);
  expect([ask(long, "ended"), ask(long, "push")]).toEqual([[0, 0, true], [0, 0, false]]); // (a push leaves that to whoever follows already)
});

test("a workflow GitHub refuses to start is said, and the caller fails", () => {
  const g = github({ refuses: ["deb-mount.yml"] });
  expect(ask(g, "workflow_dispatch")).toEqual([TARGETS.length - 1, 1, true]);
  expect(g.said).toContain("::error::deb-mount.yml could not be started: HTTP 500");
});

test("who started runs waits for their end in a job of its own and then asks as `ended`; a push can ask meanwhile, and a red result holds nothing up", () => {
  type Job = { needs?: string; if?: string; concurrency?: unknown; "timeout-minutes": number; steps: { run?: string; env?: Record<string, string> }[] };
  const w = Bun.YAML.parse(readFileSync(join(WORKFLOWS, "nightly-lane-int.yml"), "utf8")) as { on: { workflow_dispatch: { inputs: Record<string, unknown> } }; concurrency?: unknown; jobs: Record<string, Job> };
  const next = w.jobs["next-set"]!, start = w.jobs.dispatch!;
  expect([w.concurrency, start.concurrency, next.concurrency]).toEqual([undefined, { group: "full-run-lane-int", "cancel-in-progress": false }, { group: "full-run-lane-int-next", "cancel-in-progress": true }]);
  // It moves the sets' branch, and is the only one here that may write.
  expect(Object.entries(w.jobs).filter(([, j]) => (j as { permissions?: { contents?: string } }).permissions?.contents === "write").map(([id]) => id)).toEqual(["next-set"]);
  expect([next.needs, next.if]).toEqual(["dispatch", "${{ !cancelled() && needs.dispatch.outputs.follow == 'true' }}"]);
  const wait = /--follow (\d+)/.exec(next.steps.at(-2)!.run!)!;
  expect(Number(wait[1])).toBeLessThan(next["timeout-minutes"] - 10);
  expect(next.steps.at(-1)!.run).toBe('gh workflow run nightly-lane-int.yml --repo "$REPO" --ref lane-int/moss -f ended=true');
  expect((next.steps.at(-1) as { if?: string }).if).toBe("${{ !cancelled() }}");
  expect(FIRST.title).toBe("CI · all · all");
  expect(Object.keys(w.on.workflow_dispatch.inputs)).toContain("ended");
  // Asked as `ended`, never as a manual run, which starts beside one still going.
  expect(start.steps.at(-1)!.env!.EVENT).toBe("${{ github.event.inputs.ended == 'true' && 'ended' || github.event_name }}");
});

const WORKFLOWS = join(import.meta.dir, "..", "..", ".github", "workflows");

test("everything the all-day workflow started before it asked here is still started", () => {
  expect(TARGETS.map((t) => `${t.file}${t.title?.startsWith("CI") ? ` ${t.title}` : ""}`)).toEqual([
    "ci.yml CI · all · all", "ci.yml CI · acceptance-windows · all", "ios.yml", "ios-engine.yml", "phone-core.yml", "wm-win-mount-rows.yml", "android.yml", "android-engine.yml",
    "deb-mount.yml", "fedora-mount.yml", "local-ports-apparmor.yml", "services-dry-run.yml", "screen-joined.yml",
    // Since 2026-12-24: the model MOSS runs itself, it was red on every branch for hours with nobody told.
    "local-model.yml",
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
