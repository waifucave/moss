// The trial that starts an own run's short tests at once (short-first.ts): which jobs count as short, what it says when they are through, and that the run
// takes everything the ordinary own run does. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { atOnce, ownAreasFor, SHORT_MAC_JOBS } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import { planForOwn, readWorkflow } from "./plan";
import { AFTER_ANOTHER, type Doors, isShort, type Job, judge, readTypical, said, SENSITIVE, sensitiveParts, SHORT_MINUTES, typicalOf, watch } from "./short-first";

const root = join(import.meta.dir, "..", "..");
const T0 = Date.parse("2026-12-24T12:00:00Z");
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const job = (name: string, from: number | null, to: number | null, conclusion: string | null = to === null ? null : "success"): Job =>
  ({ name, status: to !== null ? "completed" : from === null ? "queued" : "in_progress", conclusion, created_at: at(-4), started_at: from === null ? null : at(from), completed_at: to === null ? null : at(to) });
const TYPICAL = { quick: 3, other: 14.9, long: 15, slow: 40 };

describe("what is short", () => {
  test("the middle value of the green runs decides, by the job's name with its leg; steps, reds and the jobs that only sum up are not in it", () => {
    expect(typicalOf(["a\tsuccess\t3\t1", "a\tsuccess\t30\t2", "a\tsuccess\t5\t3", "a\tfailure\t1\t4", "a :: step\tsuccess\t9\t1", "b 1/2\tsuccess\t4\t1", "b 1/2\tsuccess\t5\t2", "gate\tsuccess\t1\t1", "lane gate\tsuccess\t1\t1", "c\tskipped\t-1\t1"].join("\n")))
      .toEqual({ a: 5, "b 1/2": 4.5 });
    expect([isShort("other", TYPICAL), isShort("long", TYPICAL), isShort("new", TYPICAL)]).toEqual([true, false, undefined]);
  });

  test("a job that needs another's product can't start at once, so it counts as long: exactly those that ci.yml has wait", () => {
    const quick = ["changes", "typecheck", "workspaces-pr", "core-linux-own", "scripts"];
    const waits = Object.entries(readWorkflow("ci.yml").jobs).filter(([id, j]) => !["gate", "lane-gate"].includes(id) && [j.needs ?? []].flat().some((n) => !quick.includes(n)));
    expect(waits.map(([id]) => id).sort()).toEqual([...AFTER_ANOTHER].sort());
    for (const [, j] of waits) expect(isShort(j.name!.replace("${{ matrix.arch }}", "x64"), {})).toBe(false);
  });

  test("the table has the run's lasting jobs, and what the trial adds on Macs beside the units is short in it", () => {
    const t = readTypical();
    for (const n of ["typecheck", "scripts · linux", "core · linux 2/3", "cli · windows-x64", "acceptance · chain"]) expect([n, isShort(n, t)]).toEqual([n, true]);
    for (const n of Object.values(SHORT_MAC_JOBS)) expect([n, isShort(n!, t)]).toEqual([n, true]);
    expect(SHORT_MINUTES).toBe(15);
  });
});

describe("what a run's jobs say", () => {
  test("through when no short one is open; a long one, going or red, is named and not counted; a skipped one is no job", () => {
    const v = judge([job("quick", 0, 3), job("other", 1, 12), job("long", 0, null), job("slow", 0, 20, "failure"), job("unasked", null, 0, "skipped"), job("lane gate", null, null), job("short tests (wait for the long ones too - the sandbox)", 0, null)], TYPICAL, new Date(at(21)));
    expect([v.through, v.passed.length, v.red.length, v.long.length]).toEqual([true, 2, 0, 2]);
    expect(said(v, 12)).toEqual(["the short tests are through after 12 min: 2 of 2 finished ones passed", "red among the long ones already: slow", "long ones still going: long"]);
  });

  test("red, cancelled and cut off are red; one still waiting for a machine is open", () => {
    const v = judge([job("quick", 0, 3, "failure"), job("other", 0, 3, "cancelled"), job("x", null, null)], { ...TYPICAL, x: 1 }, new Date(at(4)));
    expect([v.red.map((j) => j.name), v.open.map((j) => j.name), v.through]).toEqual([["quick", "other"], ["x"], false]);
    expect(said(v, 4)[0]).toBe("1 short job(s) not through after 4 min: 0 of 2 finished ones passed, red: quick, other");
  });

  test("a job no run has measured is waited for until it has itself run as long as a long one", () => {
    const open = (min: number) => judge([job("new", 0, null)], TYPICAL, new Date(at(min))).open.length;
    expect([open(14), open(16)]).toEqual([1, 0]);
  });
});

test("the watcher looks once a minute, says a red one when it sees it, once, and ends when two looks agree that none is open", () => {
  const looks: (Job[] | Error)[] = [[], new Error("HTTP 502"), [job("quick", 0, null)], [job("quick", 0, 3, "failure"), job("other", 0, null)], [job("quick", 0, 3, "failure"), job("other", 0, 5)]];
  const lines: string[] = [];
  let i = 0;
  const d: Doors = { now: () => new Date(T0 + i * 60_000), sleep: () => { i++; }, say: (l) => { lines.push(l); }, jobs: () => { const l = looks[Math.min(i, looks.length - 1)]!; if (l instanceof Error) throw l; return l; } };
  const r = watch(d, { typical: TYPICAL, minutes: 50 });
  expect([r.minutes, r.verdict.through, r.verdict.red.map((j) => j.name)]).toEqual([9, true, ["quick"]]); // (with the four minutes before the watcher had a machine)
  expect(lines.filter((l) => l.includes("quick is red"))).toHaveLength(1);
  i = 0;
  const late = watch({ ...d, jobs: () => [job("quick", 0, null)] }, { typical: TYPICAL, minutes: 10 });
  expect([late.minutes, late.verdict.through, late.verdict.open.length]).toEqual([14, false, 1]);
});

describe("the parts whose long tests come before a change goes in", () => {
  test("each of them by one of its files, more than one at a time, every one without a diff, none for a window's look", () => {
    const of = (f: string) => sensitiveParts([f]);
    expect([of("packages/core/src/links/a.ts"), of("vendor/srt-win/src/main.rs"), of("packages/core/src/daemon-parts.ts"), of("packages/core/src/plugin-host/mux.ts"), of("packages/core/src/approvals/broker.ts"), of("packages/core/src/sessions/store.ts")].flat())
      .toEqual(Object.keys(SENSITIVE));
    expect(sensitiveParts(["packages/core/src/fence/a.ts", "packages/core/src/approvals/a.ts"])).toEqual(["the sandbox", "permission cards"]);
    expect([sensitiveParts(undefined).length, sensitiveParts(["plugins/moss/plugins/shell/src/app.css", "docs/a.md"])]).toEqual([Object.keys(SENSITIVE).length, []]);
  });

  test("every path of the list exists", () => {
    for (const p of Object.values(SENSITIVE).flat()) expect([p, p.endsWith("-") ? readdirSync(join(root, dirname(p))).some((f) => f.startsWith(basename(p))) : existsSync(join(root, p))]).toEqual([p, true]);
  });
});

describe("the run", () => {
  const read = () => "export const x = 1;\n";
  const both = (files: string[], units?: string[]) => [false, true].map((on) => planForOwn(files, { read, texts: { base: read, head: read }, atOnce: on, ...(units !== undefined ? { units } : {}) })) as [ReturnType<typeof planForOwn>, ReturnType<typeof planForOwn>];
  const TWIN: Record<string, string> = { typecheck: "typecheck-at-once", "workspaces-pr": "workspaces-at-once", "core-linux-own": "core-linux-at-once", scripts: "scripts-at-once" };
  const CASES = [["packages/core/src/sessions/store.ts"], ["packages/cli/src/main.ts"], ["plugins/moss/plugins/shell/src/app.css"], ["scripts/acceptance/ui-steps.ts"], [".github/workflows/ci.yml"], ["packages/core/test/sessions/rename.test.ts"], ["apps/desktop/electron-builder.yml"]];

  test("takes every job and leg the ordinary own run takes, the quick Linux ones under the ids no Mac waits for, and `short tests` beside them", () => {
    for (const files of CASES) {
      const [plain, now] = both(files);
      for (const j of plain.jobs) { const n = now.jobs.find((x) => x.id === (TWIN[j.id] ?? j.id)); expect([files[0], j.id, (n?.checks ?? 0) >= j.checks, (n?.macos ?? 0) >= j.macos]).toEqual([files[0], j.id, true, true]); }
      expect([files[0], now.jobs.filter((j) => TWIN[j.id] !== undefined), now.jobs.some((j) => j.id === "short-tests"), plain.jobs.some((j) => j.id === "short-tests" || j.id.endsWith("-at-once"))]).toEqual([files[0], [], true, false]);
    }
  });

  test("a twin is the job it stands for, step by step, and nothing with a Mac waits for one", () => {
    const { jobs } = readWorkflow("ci.yml") as unknown as { jobs: Record<string, Record<string, unknown>> };
    for (const [id, twin] of Object.entries(TWIN)) for (const k of ["name", "needs", "runs-on", "timeout-minutes", "strategy", "env", "steps"]) expect([twin, k, jobs[twin]![k]]).toEqual([twin, k, jobs[id]![k]]);
    const waiting = Object.entries(jobs).filter(([id, j]) => !["gate", "lane-gate"].includes(id) && [j.needs ?? []].flat().some((n) => Object.values(TWIN).includes(String(n))));
    expect(waiting.map(([id]) => id)).toEqual([]);
    for (const g of ["gate", "lane-gate"]) expect(jobs[g]!.needs).toEqual(expect.arrayContaining(Object.values(TWIN)));
  });

  test("on all systems, as far as it is short: the CLI's Windows job and the core's Windows unit tests, and a unit's Mac twin only when that is short", () => {
    const [plain, now] = both(["packages/cli/src/update.ts"]);
    expect([plain, now].map((p) => ["cli-windows", "windows-fence"].map((id) => p.jobs.some((j) => j.id === id)))).toEqual([[false, false], [true, true]]);
    const own = ownAreasFor(["scripts/acceptance/ui-steps.ts"], { read, texts: { base: read, head: read } });
    const short = Object.fromEntries(ON_GITHUB.map((u) => [`acceptance · ${u}`, u === "media" ? 21 : 9]));
    expect(atOnce(own, ["scripts/acceptance/ui-steps.ts"], short).mac.units).toEqual(ON_GITHUB.filter((u) => u !== "media"));
    expect(own.mac.units.length).toBeLessThan(ON_GITHUB.length - 1);
  });
});
