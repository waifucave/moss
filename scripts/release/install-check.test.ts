// How install-check.ts's Windows rows are shared out over ci.yml's runners (the rows themselves run on a Windows runner only).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WIN_PARTS, WIN_SECTIONS, winSections } from "./install-check";

type Job = { needs?: string | string[]; strategy?: { matrix?: { include?: Array<{ part?: string }> } }; steps?: Array<{ run?: string }> };
const ci = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> };

describe("install-check.ts win: the parts", () => {
  test("a run without --part takes every section, in order", () => {
    expect(winSections()).toEqual(WIN_SECTIONS);
    expect(WIN_SECTIONS).toEqual(["installed", "one-copy-over", "one-copy-step", "one-copy-alone", "removed"]);
  });

  test("every section is in exactly one part", () => {
    expect(Object.values(WIN_PARTS).flat().sort()).toEqual([...WIN_SECTIONS].sort());
  });

  test("ci.yml runs each part once, from the one build", () => {
    const jobs = ["installers-windows", "installers-windows-one-copy"].map((id) => ci.jobs[id]!);
    expect(jobs.flatMap((j) => j.strategy!.matrix!.include!.map((leg) => leg.part!)).sort()).toEqual(Object.keys(WIN_PARTS).sort());
    for (const j of jobs) {
      expect(j.needs).toContain("installers-windows-build");
      expect(j.steps!.some((s) => s.run === "bun scripts/release/install-check.ts ${{ matrix.os }} --part ${{ matrix.part }}")).toBe(true);
    }
  });
});
