// The time limits of the CI jobs: every job has one of its own, and none is within reach of the job's measured time
// (scripts/ci/job-limits.ts; a job that prints "78 of 78 passed" and is then cancelled by its limit must not be possible).
import { describe, expect, test } from "bun:test";
import { buildTable, FLAG_SHARE, fit, type Limit, matches, measure, newLimit, parseRows, readLimits, readTable, REGENERATE, TABLE_FILE } from "./job-limits";

const { limits } = readLimits();
const jobs = limits.filter((l) => l.kind === "job" && l.calls === undefined);
const ciJobs = jobs.filter((l) => l.key.startsWith("ci.yml:"));

describe("the limits of the jobs in ci.yml and the workflows it calls", () => {
  test("every job has an explicit timeout-minutes", () => {
    // the reader sees the called workflows' jobs under their callers (a job that only calls another workflow cannot have one)
    expect(ciJobs.length).toBeGreaterThan(60);
    expect(ciJobs.some((l) => l.key === "ci.yml:parity/linux")).toBe(true);
    expect(ciJobs.some((l) => l.key === "ci.yml:windows-fence/standard-user")).toBe(true);
    expect(ciJobs.filter((l) => l.minutes === undefined).map((l) => l.key)).toEqual([]);
  });

  test("no job's committed measured max is above 70% of its limit", () => {
    const table = readTable();
    expect(Object.keys(table).length).toBeGreaterThan(30);
    const byKey = new Map(jobs.map((l) => [l.key, l]));
    const over = Object.entries(table).flatMap(([key, max]) => {
      const l = byKey.get(key);
      // a job the workflows no longer have is not checked; the next regeneration drops it
      return l?.minutes !== undefined && max > FLAG_SHARE * l.minutes ? [`${key}: measured ${max} min of ${l.minutes} (more than ${Math.round(FLAG_SHARE * 100)}%); a limit of ${newLimit({ max, limit: l.minutes })} min follows the measured time with room. To refresh ${TABLE_FILE}: ${REGENERATE}`] : [];
    });
    expect(over).toEqual([]);
  });
});

describe("how the script reads the measured rows", () => {
  const job = (key: string, name: string, minutes: number | undefined): Limit => ({ key, kind: "job", file: "ci.yml", name, minutes });

  test("a matrix name, a cut name and two ids with one name", () => {
    expect(fit("acceptance · ${{ matrix.unit }}", "acceptance · setup")).toBeGreaterThan(0);
    expect(fit("acceptance · ${{ matrix.unit }}", "gate")).toBe(-1);
    const l = [job("a", "acceptance · ${{ matrix.unit }}", 45), job("b", "acceptance · computers (packaged: the engine as it is staged)", 60), job("c", "acceptance · ${{ matrix.unit }}", 45)];
    expect(matches(l, "acceptance · computers").map((x) => x.key)).toEqual(["a", "c"]);
    // GitHub cuts a long name and adds "...": the fixed name is the better fit than the matrix one
    expect(matches(l, "acceptance · computers (packaged: the engine as it is...").map((x) => x.key)).toEqual(["b"]);
  });

  test("a cancelled row at the limit is the limit; one below it is a superseded run, counted only as the least the job ran", () => {
    const rows = parseRows(["j\tsuccess\t10\t1", "j\tsuccess\t20\t2", "j\tcancelled\t30\t3", "j\tcancelled\t12\t4", "j\tcancelled\t-1\t5", "j\tskipped\t0\t6"].join("\n"));
    const [s] = measure([job("j", "j", 30)], rows);
    expect(s).toMatchObject({ done: 2, hit: 1, superseded: 1, max: 30, p90: 20, flagged: true });
    const [t] = measure([job("j", "j", 30)], rows.filter((r) => r.run !== "3"));
    expect(t).toMatchObject({ done: 2, hit: 0, superseded: 1, max: 20, flagged: false });
  });

  test("the new limit is the max x 1.5 rounded up, and never lower than the old one; the table keeps the larger max", () => {
    expect(newLimit({ max: 33, limit: 40 })).toBe(50);
    expect(newLimit({ max: 3, limit: 40 })).toBe(40);
    const s = measure([job("j", "j", 30)], parseRows("j\tsuccess\t12.2\t1"));
    expect(buildTable(s, { j: 20, k: 5 }, false)).toEqual({ j: 20, k: 5 });
    expect(buildTable(s, { j: 20, k: 5 }, true)).toEqual({ j: 13 });
  });
});
