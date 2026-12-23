// When the integration branch's full run starts (full-run.ts): about every 11 hours, asked at each push and by the schedule. GitHub is a stand-in here.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Doors, due, type ManualRun, startDue, TARGETS } from "./full-run";

const NOW = new Date("2026-12-23T12:00:00Z");
const FULL = TARGETS[0]!;
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const run = (hours: number, over: Partial<ManualRun> = {}): ManualRun => ({ path: ".github/workflows/ci.yml", display_title: "CI · all · all", head_sha: "old", status: "completed", conclusion: "success", created_at: ago(hours), ...over });
const asks = (runs: ManualRun[], event = "push", force = false) => due(FULL, runs, { tip: "tip", now: NOW, event, force }).start;

describe("whether the full run is due", () => {
  test("a push and the schedule start it when the last one began more than 11 hours ago, red or green, by hand or not", () => {
    for (const event of ["push", "schedule"]) {
      expect([event, asks([], event), asks([run(11.1)], event), asks([run(10.9)], event), asks([run(10.9, { conclusion: "failure" })], event), asks([run(30), run(2)], event)]).toEqual([event, true, true, false, false, false]);
    }
  });

  test("a cancelled run is no run", () => {
    expect([asks([run(1, { conclusion: "cancelled" })]), asks([run(1, { conclusion: "cancelled" }), run(12)]), asks([run(1, { conclusion: "cancelled" }), run(3)])]).toEqual([true, true, false]);
  });

  test("one that is still going is left to end, however long ago it began", () => {
    for (const status of ["queued", "in_progress", "waiting", "pending"]) expect([status, asks([run(13, { status, conclusion: null })])]).toEqual([status, false]);
  });

  test("the tip's own run is enough; a scoped, own or single-area run is not a full one, nor another workflow's", () => {
    expect(asks([run(20, { head_sha: "tip" })])).toBe(false);
    for (const display_title of ["CI · all · own", "CI · all · scoped", "CI · acceptance · all"]) expect([display_title, asks([run(1, { display_title })])]).toEqual([display_title, true]);
    expect(asks([run(1, { path: ".github/workflows/ios.yml" })])).toBe(true);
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
  expect(startDue(g.d, { repo: "o/r", event: "push" })).toEqual({ started: [...TARGETS], failed: [] });
  expect(startDue(g.d, { repo: "o/r", event: "push" })).toEqual({ started: [], failed: [] });
  expect(g.dispatched).toEqual(TARGETS.map((t) => t.file));
  expect(g.said.filter((l) => l.includes("::"))).toEqual([]);
});

test("a workflow GitHub refuses to start is said, the others start, and the caller fails", () => {
  const g = github();
  const gh = g.d.gh;
  g.d.gh = (args) => { if (args[0] === "workflow" && args[2] === "deb-mount.yml") throw new Error("HTTP 500"); return gh(args); };
  const r = startDue(g.d, { repo: "o/r", event: "schedule" });
  expect([r.failed.map((t) => t.file), r.started.length]).toEqual([["deb-mount.yml"], TARGETS.length - 1]);
  expect(g.said).toContain("::error::deb-mount.yml could not be started: HTTP 500");
});

const WORKFLOWS = join(import.meta.dir, "..", "..", ".github", "workflows");

test("everything the twice-a-day workflow started before it asked here is still started", () => {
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
