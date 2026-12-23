// The parts of the link tests (link-tests.ts) against the folder they split and the jobs that run them: every test file runs in exactly one part,
// and each system's jobs run every part once.
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { testFiles } from "../platform-tests";
import { filesOf, LINK_TESTS, PART_NAMES } from "./link-tests";
import { fullInclude, readWorkflow } from "./plan";

const root = resolve(import.meta.dir, "..", "..");
type Step = { name?: string; run?: string; env?: Record<string, string> };
type JobOf = { strategy: { matrix: { part?: string[]; runner?: string[]; include?: unknown } }; steps: Step[] };
const jobs = readWorkflow().jobs as unknown as Record<string, JobOf>;

describe("the link tests' parts", () => {
  test("every test file under src/links is in exactly one part, and `all` is all of them", () => {
    const every = testFiles(root, LINK_TESTS);
    expect(every.length).toBeGreaterThan(30);
    expect(PART_NAMES.flatMap((p) => filesOf(root, p)).sort()).toEqual(every);
    expect(filesOf(root, "all")).toEqual(every);
  });

  test("a name that is no part is an error, never an empty run", () => {
    expect(() => filesOf(root, "nothing")).toThrow("has no test file");
  });

  test("Linux runs each part on each of its two machines, Windows all of them in one, and the macOS legs each part once", () => {
    expect(jobs.link!.strategy.matrix).toEqual({ runner: ["ubuntu-24.04", "ubuntu-24.04-arm"], part: [...PART_NAMES] });
    expect(jobs["link-windows"]!.strategy.matrix).toEqual({ runner: ["windows-latest"], part: ["all"] });
    for (const id of ["link", "link-windows"]) expect(jobs[id]!.steps.at(-1)!.run).toBe("bun scripts/ci/link-tests.ts ${{ matrix.part }}");
    const legs = fullInclude(jobs.macos!.strategy.matrix.include) as unknown as { parts: string; link?: string }[];
    for (const l of legs) expect(l.parts.split(" ").includes("link"), l.parts).toBe(l.link !== undefined);
    expect(legs.flatMap((l) => l.link?.split(" ") ?? []).sort()).toEqual([...PART_NAMES].sort());
    expect(jobs.macos!.steps.filter((s) => s.run === "bun scripts/ci/link-tests.ts ${{ matrix.link }}")).toHaveLength(1);
  });
});
