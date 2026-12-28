import { describe, expect, test } from "bun:test";
import { planForFiles, planForOwn, readWorkflow } from "./plan";
import { AFTER_ANOTHER, elapsed, judge, partsOf, readTypical, report, sensitiveParts, SHORT_MINUTES, typicalOf, type Job } from "./short-first";

const done = (name: string, conclusion = "success"): Job => ({ name, conclusion, status: "completed" });
const pending = (name: string): Job => ({ name, conclusion: null, status: "queued" });
const parts = { short: ["typecheck", "unit"], long: ["build"] };

describe("the two parts of an own run", () => {
  test("the time starts at the earliest job's creation even when all runners were busy", () => {
    const now = Date.parse("2026-12-24T11:10:30Z");
    const jobs = [{ ...pending("unit"), created_at: "2026-12-24T11:09:00Z" }, { ...done("changes"), created_at: "2026-12-24T11:00:00Z" }];
    expect(elapsed(jobs, now)).toStartWith("10.5 minutes");
    expect(elapsed([pending("unit")], now)).toBeUndefined();
    expect(elapsed([{ ...pending("unit"), created_at: "unknown" }, ...jobs], now)).toStartWith("10.5 minutes");
  });

  test("the median by leg counts green jobs only. New jobs stay short and jobs waiting for a package stay long", () => {
    const times = typicalOf(["a\tsuccess\t3", "a\tsuccess\t16", "a\tsuccess\t14.9", "a\tfailure\t1", "b\tsuccess\t14", "b\tsuccess\t16",
      "a :: step\tsuccess\t2", "gate\tsuccess\t1", "lane gate\tsuccess\t1", "short tests\tsuccess\t2", "c\tskipped\t-1"].join("\n"));
    expect(times).toEqual({ a: 14.9, b: 15 });
    expect(SHORT_MINUTES).toBe(15);
    expect(partsOf(["a", "b", "new", "stock ubuntu 26.04 sandbox", "packages installed · x", "short tests", "gate", "lane gate"], times))
      .toEqual({ short: ["a", "new"], long: ["b", "stock ubuntu 26.04 sandbox", "packages installed · x"] });
    expect(() => partsOf(["a", "a"], times)).toThrow();
  });

  test("a skipped alternative cannot hide the selected job. Missing and queued results are pending even if everything visible passed", () => {
    const jobs = [done("typecheck", "skipped"), done("unit"), done("unasked", "skipped")];
    for (const seen of [[], jobs, [...jobs, pending("typecheck")]]) {
      const v = judge(parts, seen);
      expect(v.short.open).toContain("typecheck");
      expect(report(v)[0]).toStartWith("short part incomplete");
    }
    const v = judge(parts, [...jobs, done("typecheck"), pending("build")]);
    expect(v.short).toEqual({ passed: 2, open: [], red: [] });
    expect(report(v)[0]).toStartWith("short part green, long part still running");
    expect(report(v).join("\n")).toContain("build");
  });

  test("a short failure is named while the next job is queued. A long failure has its own result", () => {
    for (const result of ["failure", "cancelled", "neutral", "timed_out"]) {
      const v = judge(parts, [done("unit", result), pending("typecheck")]);
      expect(report(v)).toContain(`short job red: unit (${result})`);
      expect(v.short.open).toEqual(["typecheck"]);
    }
    expect(judge(parts, [done("unit"), done("unit")]).short.red).toEqual(["unit (ran twice)"]);
    expect(report(judge(parts, [done("typecheck"), done("unit"), done("build", "failure")]))[0]).toStartWith("short part green, long part red");
  });

  test("the summary calls out changes that must wait for long checks", () => {
    expect(sensitiveParts(undefined)).toHaveLength(6);
    expect(sensitiveParts(["packages/core/src/fence/example.ts", "packages/core/src/approvals/example.ts"])).toEqual(["the sandbox", "permission cards"]);
    expect(sensitiveParts(["ui.css"])).toEqual([]);
  });
});

describe("same checks, different start order", () => {
  const { jobs } = readWorkflow() as unknown as { jobs: Record<string, { needs?: string | string[]; steps?: { run: string; if?: string }[]; [k: string]: unknown }> };
  const twins = { "typecheck-own": "typecheck", "workspaces-pr": "workspaces-at-once", "core-linux-own": "core-linux-at-once", "scripts-own": "scripts" };
  test("full runs start the long jobs beside the Linux checks. Both gates still require them", () => {
    for (const event of ["workflow_dispatch", "merge_group"] as const) {
      const full = planForFiles(undefined, event);
      const selected = new Set(full.jobs.map((j) => j.id));
      for (const id of ["machine", "macos", "acceptance", "typecheck", "scripts"]) {
        expect(selected.has(id), id).toBe(true);
        expect([jobs[id]!.needs ?? []].flat().filter((n) => selected.has(n)), id).toEqual(["changes"]);
        for (const gate of ["gate", "lane-gate"]) expect(jobs[gate]!.needs).toContain(id);
      }
      for (const name of ["typecheck", "scripts · linux"]) expect(full.names.filter((n) => n === name)).toHaveLength(1);
      expect(full.checks).toBeLessThanOrEqual(180);
    }
  });
  test("the dedicated Linux x64 workspace check owns that suite once, in either start order", () => {
    const command = "scripts/with-private-secret-service.sh bun scripts/workspaces.ts run test";
    const step = jobs.machine!.steps!.find((s) => s.run === command);
    expect(step?.if).toBe("env.WORKSPACES == 'true' && runner.os == 'Linux' && (matrix.target != 'linux-x64' || needs.changes.outputs.workspaceslinux != 'true')");
    for (const atOnce of [false, true]) {
      const p = planForOwn(["apps/desktop/src/main/index.ts"], { force: ["workspaces", "app"], atOnce });
      expect(p.own.outputs.workspaceslinux).toBe(true);
      expect(p.own.areas.workspaces).toBe(true);
      expect(p.jobs.find((j) => j.id === "machine")?.checks).toBe(3);
      const id = atOnce ? "workspaces-at-once" : "workspaces-pr";
      expect(p.jobs.filter((j) => j.id.startsWith("workspaces")).map((j) => j.id)).toEqual([id]);
      expect(jobs[id]!.steps!.filter((s) => s.run === command)).toHaveLength(1);
      for (const gate of ["gate", "lane-gate"]) expect(jobs[gate]!.needs).toContain(id);
    }
    expect(planForOwn(undefined).own.outputs.workspaceslinux).toBe(false);
  });

  test("the four jobs share all their steps and limits, stay in both gates and hold up no Mac", () => {
    for (const [id, twin] of Object.entries(twins)) {
      const { if: before, ...plain } = jobs[id]!;
      const { if: after, ...early } = jobs[twin]!;
      expect(early).toEqual(plain);
      expect(before).toContain("at_once != 'true'");
      expect(after).toContain("at_once == 'true'");
      for (const gate of ["gate", "lane-gate"]) expect(jobs[gate]!.needs).toContain(twin);
    }
    const needsProduct = Object.entries(jobs).filter(([id, j]) => !["gate", "lane-gate"].includes(id)
      && [j.needs ?? []].flat().some((n) => !["changes", ...Object.keys(twins)].includes(n)));
    expect(needsProduct.map(([id]) => id).sort()).toEqual([...AFTER_ANOTHER].sort());
  });

  test("every selected matrix leg runs exactly once, including the two Windows sessions, parity and the single core reader", () => {
    const read = () => "export const x = 1;\n";
    for (const files of [undefined, [".github/workflows/ci.yml"], ["packages/core/src/sessions/example.ts"], ["packages/cli/src/example.ts"],
      ["plugins/moss/plugins/shell/client/example.tsx"], ["packages/core/test/example.linux.test.ts"], ["scripts/ci/example.test.ts"], ["docs/example.md"]]) {
      const opts = { read, texts: { base: read, head: read } };
      const plain = planForOwn(files, opts), early = planForOwn(files, { ...opts, atOnce: true });
      expect(early.own).toEqual(plain.own);
      expect(early.names.toSorted()).toEqual([...plain.names, "short tests"].sort());
      expect(new Set(early.names).size).toBe(plain.checks + 1);
      expect([early.macos, early.windows]).toEqual([plain.macos, plain.windows]);
      expect(early.jobs.filter((j) => Object.hasOwn(twins, j.id))).toEqual([]);
      const split = partsOf(early.names);
      expect(split.short.length + split.long.length).toBe(plain.checks - 2);
    }
    const all = planForOwn([".github/workflows/ci.yml"], { atOnce: true });
    const t = readTypical();
    for (const label of ["startup task", "own session"]) {
      const legs = all.names.filter((n) => n.includes(label));
      expect(legs.length).toBeGreaterThan(1);
      for (const name of legs) expect(t[name], name).toBeGreaterThan(0);
    }
    expect(all.names.filter((n) => n.includes("parity · macos"))).toHaveLength(1);
    expect(all.names.filter((n) => n.includes("${{") || n.includes("undefined"))).toEqual([]);
  });

  test("the final gate refuses an absent, skipped, pending or failed selected job in either part", () => {
    const script = jobs.gate!.steps!.at(-1)!.run;
    const run = (result?: string) => Bun.spawnSync(["bash", "-e", "-c", script], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, AT_ONCE: "true", EXPECTED: '["short-tests","machine"]',
        NEEDS: JSON.stringify({ "short-tests": { result: "success" }, typecheck: { result: "skipped" }, ...(result ? { machine: { result } } : {}) }) },
    }).exitCode;
    expect(run("success")).toBe(0);
    for (const state of [undefined, "skipped", "cancelled", "failure", "in_progress"]) expect(run(state)).not.toBe(0);
  });
});
