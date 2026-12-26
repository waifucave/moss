// What is red on lane-int/moss (reds.ts): the last finished run of every kind, the rows its logs name, and since when. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TARGETS } from "./full-run";
import { asLanding, asSummary, asText, type Doors, readReds, rowsOf, UNASKED } from "./reds";

const T = "2026-12-24T09:15:43.1234567Z ";
const log = (...lines: string[]): string => lines.map((l) => T + l).join("\n");
const END = "##[error]Process completed with exit code 1.";

describe("the rows a log names", () => {
  test("the acceptance's: a row tried again counts as it ended, and one not told to its end is red too", () => {
    const { red, passed } = rowsOf(log("acceptance: step 7: PASS: opened", "acceptance: step 8: FAIL: the + isn't there [kept: x.png]", "acceptance: step 9: FAIL: once", "acceptance: step 9: PASS: opened", "acceptance: step 10: INCONCLUSIVE: no screen",
      "### acceptance: media — FAIL (2/4 rows)", "- a line of the summary"));
    expect(red).toEqual([{ row: "row 8", why: "the + isn't there [kept: x.png]" }, { row: "row 10", why: "INCONCLUSIVE: no screen" }]);
    expect([...passed]).toEqual(["row 7", "row 9"]);
  });

  test("a unit whose rows all passed and that is red all the same says why beside them", () => {
    expect(rowsOf(log("acceptance: step 93: PASS: ran", "### acceptance: addons — FAIL (1/1 rows)", "", "- the main thread was held 5.6 s", "- another")).red).toEqual([{ row: "beside its rows", why: "the main thread was held 5.6 s" }]);
  });

  test("a test's: its file, its name and the error above it, named once though the end repeats it", () => {
    const { red, passed } = rowsOf(log("##[group]test/a.test.ts:", "(pass) a > one [0.10ms]", "\u001b[31merror\u001b[0m: expect(received).toEqual(expected)", "(fail) a > two [19.07ms]", "(fail) a > three [120233.02ms]", "##[endgroup]", "1 tests failed:", "(fail) a > two [19.07ms]"));
    expect(red).toEqual([{ row: "test/a.test.ts: a > two", why: "expect(received).toEqual(expected)" }, { row: "test/a.test.ts: a > three", why: "no error line (a time limit?)" }]);
    expect(passed.has("test/a.test.ts: a > one")).toBe(true);
  });

  test("a phone test's, and the Windows mount's", () => {
    expect(rowsOf(log("<unknown>:0: error: -[UI.Audits testA] : Timed out", "Test Case '-[UI.Audits testA]' failed (4 seconds).", "x: error: -[UI.Audits testB] : Slow", "Test Case '-[UI.Audits testB]' failed (4 seconds).", "Test Case '-[UI.Audits testB]' passed (1 seconds).",
      "[wm] EXPECT FAILED: doors.silence: setup run again finishes")).red).toEqual([{ row: "UI.Audits testA", why: "Timed out" }, { row: "doors.silence", why: "setup run again finishes" }]);
  });

  test("a long reason is cut, and says so", () => {
    expect(rowsOf(log(`acceptance: step 1: FAIL: ${"x".repeat(900)}`)).red[0]!.why).toMatch(/^x{240} \(cut\)$/);
  });
});

interface J { name: string; conclusion: string | null; log?: string; failed?: string[] }
interface R { branch?: string; title?: string; file?: string; sha: string; hour: number; conclusion: string | null; status?: string; jobs?: J[] }
const WIN = "CI · acceptance-windows · all";
function github(runs: R[], o: { bad?: number; compare?: Record<string, { sha: string; parents: string[]; title: string }[]> } = {}): Doors & { asked: string[] } {
  let bad = o.bad ?? 0;
  const asked: string[] = [];
  return {
    asked, sleep: () => {},
    gh: (args) => {
      asked.push(args.join(" "));
      const path = args.find((x) => x.startsWith("repos/"))!;
      if (path.endsWith("/actions/runs")) {
        if (!args.includes("page=1")) return "";
        const branch = args.find((x) => x.startsWith("branch="))!.slice("branch=".length);
        return runs.flatMap((r, i) => (r.branch ?? "lane-int/moss") !== branch ? [] : JSON.stringify({ id: i + 1, path: `.github/workflows/${r.file ?? "ci.yml"}`, display_title: r.title ?? WIN, head_sha: r.sha, status: r.status ?? "completed", conclusion: r.conclusion, created_at: new Date(Date.UTC(2026, 11, 24, r.hour)).toISOString(), html_url: `https://x/runs/${i + 1}` })).join("\n");
      }
      const pair = /\/compare\/([^?]+)/.exec(path)?.[1];
      if (pair !== undefined) { if (o.compare?.[pair] === undefined) throw new Error("HTTP 404"); return o.compare[pair].map((c) => JSON.stringify(c)).join("\n"); }
      if (path.includes("/logs")) return runs.flatMap((r) => r.jobs ?? [])[Number(/jobs\/(\d+)\//.exec(path)![1]) - 1]!.log ?? "";
      if (bad-- > 0) throw new Error("HTTP 502");
      const id = Number(/runs\/(\d+)\//.exec(path)![1]), first = runs.slice(0, id - 1).flatMap((r) => r.jobs ?? []).length;
      return (runs[id - 1]!.jobs ?? []).map((j, i) => JSON.stringify({ id: first + i + 1, name: j.name, conclusion: j.conclusion, failed: j.failed ?? (j.conclusion === "failure" ? ["Acceptance"] : []) })).join("\n");
    },
  };
}
const red = (...rows: number[]): J => ({ name: "acceptance-windows · media", conclusion: "failure", log: log(...rows.map((n) => `acceptance: step ${n}: FAIL: no ${n}`), END) });
const ok = (name = "acceptance-windows · media"): J => ({ name, conclusion: "success" });
const windows = (d: Doors) => readReds(d, "o/r").find((k) => k.name.includes(WIN))!;

describe("the last finished run of every kind", () => {
  test("each kind once, in the order it is started; one never run is said, and is not red", () => {
    const kinds = readReds(github([{ sha: "aaaaaaaaaaaa", hour: 9, conclusion: "success" }]), "o/r");
    expect(kinds).toHaveLength(TARGETS.length);
    expect(kinds.filter((k) => k.run !== undefined).map((k) => k.name)).toEqual([`ci.yml (${WIN})`]);
    expect(asText(kinds)).toContain("Nothing is red in the last finished runs of lane-int/moss.");
    expect(asText(kinds)).toContain("none   deb-mount.yml: no finished run found");
    expect(asSummary(kinds)).toContain("No finished run found: ci.yml (CI · all · all)");
  });

  test("one still going, a cancelled one and another kind's are not it; one started to be kept is", () => {
    const k = windows(github([
      { sha: "going", hour: 12, conclusion: null, status: "in_progress" }, { sha: "ended", hour: 11, conclusion: "cancelled" }, { sha: "other", hour: 10, conclusion: "failure", title: "CI · all · own" },
      { sha: "kept", hour: 9, conclusion: "success", title: `${WIN} · kept` }, { sha: "older", hour: 8, conclusion: "failure", jobs: [red(1)] },
    ]));
    expect([k.run?.head_sha, k.reds]).toEqual(["kept", []]);
  });

  test("a red row is red since the oldest run in a row that had it, and passed at the one before; its neighbour has its own", () => {
    const k = windows(github([
      { sha: "s5", hour: 9, conclusion: "failure", jobs: [red(207, 208)] },
      { sha: "s4", hour: 8, conclusion: "failure", jobs: [{ ...red(207), log: log("acceptance: step 207: FAIL: no", "acceptance: step 208: PASS: yes") }] },
      { sha: "s3", hour: 7, conclusion: "failure", jobs: [{ name: "acceptance-windows · media", conclusion: "cancelled" }] },
      { sha: "s2", hour: 6, conclusion: "failure", jobs: [red(207)] },
      { sha: "s1", hour: 5, conclusion: "failure", jobs: [ok(), { ...red(1), name: "another" }] },
      { sha: "s0", hour: 4, conclusion: "failure", jobs: [red(207)] },
    ]));
    expect(k.reds.map((r) => [r.job, r.row, r.why, r.since.sha, r.since.runs, r.green?.sha])).toEqual([["acceptance-windows · media", "row 207", "no 207", "s2", 3, "s1"], ["acceptance-windows · media", "row 208", "no 208", "s5", 1, "s4"]]);
    expect(asText([k])).toContain("red since s2 (2026-12-24 06:00 UTC, 3 runs); passed at s1 (2026-12-24 05:00 UTC)");
  });

  test("the changes that came in between are named once for all reds that share them: the branch's own line, not what a join brought", () => {
    const runs: R[] = [{ sha: "s9", hour: 9, conclusion: "failure", jobs: [red(1, 2)] }, { sha: "s1", hour: 5, conclusion: "success", jobs: [ok()] }];
    const commits = [{ sha: "s2", parents: ["s1"], title: "One `fix` @someone" }, { sha: "x1", parents: ["s0"], title: "work on a branch" }, { sha: "s9", parents: ["s2", "x1"], title: "Join the branch" }];
    const k = windows(github(runs, { compare: { "s1...s9": commits } }));
    expect(k.between).toEqual([{ green: "s1", red: "s9", changes: [{ sha: "s9", title: "Join the branch" }, { sha: "s2", title: "One `fix` @someone" }] }]);
    expect(asText([k])).toContain("       2 changes came in after s1, up to s9:\n         s9 Join the branch\n         s2 One `fix` @someone\n");
    expect(asSummary([k])).toContain("- s2 `One 'fix' @someone`");
    // Not read is said, never "none"; and a red no run passed before has no such list.
    expect(asText([windows(github(runs))])).toContain("what came in between s1 and s9 could not be read");
    expect(windows(github(runs.slice(0, 1))).between).toEqual([]);
  });

  test("red in every run there is: that is said, not a commit it passed at", () => {
    const k = windows(github([{ sha: "s2", hour: 9, conclusion: "failure", jobs: [red(1)] }, { sha: "s1", hour: 8, conclusion: "failure", jobs: [red(1)] }]));
    expect([k.reds[0]!.since.sha, k.reds[0]!.green]).toEqual(["s1", undefined]);
    expect(asText([k])).toContain("no earlier run that passed it was found");
  });

  test("a job whose log names no row is red as a whole; the job that only counts the others is left out", () => {
    const k = windows(github([
      { sha: "s2", hour: 9, conclusion: "failure", jobs: [{ name: "joined", conclusion: "failure", failed: ["Watch the screen"], log: log("[joined] sound=false (437 Hz)", "[joined] result=fail", END) }, { name: "long", conclusion: "cancelled" }, { name: "skipped", conclusion: "skipped" }, { name: "gate", conclusion: "failure", failed: ["Every job passed, or was not needed"] }] },
      { sha: "s1", hour: 8, conclusion: "success", jobs: [ok("joined"), ok("long")] },
    ]));
    expect(k.reds.map((r) => [r.job, r.row, r.why, r.green?.sha])).toEqual([["joined", "Watch the screen", "[joined] sound=false (437 Hz)", "s1"], ["long", "the job", "it ended as cancelled (its time limit, or stopped)", "s1"]]);
  });

  test("a run that is red without a red job is still red", () => {
    expect(windows(github([{ sha: "s", hour: 9, conclusion: "startup_failure" }])).reds.map((r) => [r.job, r.why])).toEqual([["the run", "it ended as startup_failure and no job says why"]]);
  });

  test("a list GitHub doesn't answer at first is asked for again; one it never answers is an error, never a green", () => {
    const runs: R[] = [{ sha: "s", hour: 9, conclusion: "failure", jobs: [red(1)] }];
    expect(windows(github(runs, { bad: 2 })).reds).toHaveLength(1);
    expect(() => windows(github(runs, { bad: 3 }))).toThrow("HTTP 502");
  });

  test("rows that only follow another are named in one line, and a log's words are never markup", () => {
    const k = windows(github([{ sha: "s", hour: 9, conclusion: "failure", jobs: [{ ...red(), log: log("acceptance: step 1: FAIL: <b>`@someone`</b>", "acceptance: step 2: FAIL: (follows step 1's failure, so likely only a consequence of it) no", "acceptance: step 3: FAIL: (follows step 2's failure, so likely only a consequence of it) no") }] }]));
    expect(asText([k])).toContain("likely only because of what is above: row 2, row 3");
    expect(asSummary([k])).toContain("`row 1`: `<b>'@someone'</b>`<br>");
    expect(asText([k])).not.toContain("follows step");
  });

  test("it only reads", () => {
    const d = github([{ sha: "s", hour: 9, conclusion: "failure", jobs: [red(1)] }]);
    readReds(d, "o/r");
    expect(d.asked.filter((a) => !/^api (--method GET |--paginate )?repos\//.test(a))).toEqual([]);
  });
});

test("a landing's summary names the last finished run of every kind main's gate does not ask for, its commit and what was red; ci.yml's full run is not among them", () => {
  const kinds = readReds(github([{ sha: "s2aaaaaaaaaa", hour: 9, conclusion: "failure", jobs: [red(1)] }, { sha: "s9", hour: 9, conclusion: "failure", title: "CI · all · all", jobs: [red(2)] }]), "o/r", UNASKED);
  expect(kinds.map((k) => k.name)).toEqual(TARGETS.slice(1).map((t) => (t.title === undefined ? t.file : `${t.file} (${t.title})`)));
  const text = asLanding(kinds);
  expect(text).toContain(`1 of ${UNASKED.length} were red: ci.yml (${WIN}). This holds nothing up.`);
  expect(text).toContain("at s2aaaaaaaa, 2026-12-24 09:00 UTC\n  - `acceptance-windows · media` `row 1`: `no 1`");
  expect(text).toContain("- ios.yml (iOS apps · full): no finished run found");
});

test("the all-day workflow reads the last results whenever it starts runs, with the right to read alone", () => {
  type Job = { needs?: string; if?: string; permissions?: Record<string, string>; steps: { run?: string }[] };
  const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "../../.github/workflows/nightly-lane-int.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
  const job = jobs["last-results"]!;
  expect([job.needs, job.permissions]).toEqual(["dispatch", { actions: "read", contents: "read" }]);
  expect(job.if).toContain("needs.dispatch.outputs.started");
  expect(job.steps.at(-1)!.run).toBe('bun scripts/ci/reds.ts --repo "$REPO" --summary "$GITHUB_STEP_SUMMARY" --fail');
});

test("a set's second step runs on a branch of its own: its results are read with the others, the newest of either branch", () => {
  const d = github([
    { sha: "new", branch: "lane-int/all-day", hour: 5, conclusion: "failure", jobs: [{ name: "acceptance-windows · chain", conclusion: "failure", log: "" }] },
    { sha: "old", hour: 1, conclusion: "success" },
  ]);
  const kind = readReds(d, "o/r").find((k) => k.name.includes(WIN))!;
  expect([kind.run?.head_sha, kind.reds.length]).toEqual(["new", 1]);
});
