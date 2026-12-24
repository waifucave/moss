// The computers unit's two parts on Windows (computers-parts.ts): every row of the unit in exactly one of them but the two each starts with,
// the job's list of parts is that one, and each part's table is held to its own rows.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPUTERS_PART_START, COMPUTERS_PARTS, COMPUTERS_UNIT_STEPS, computersPart, computersRows, rowsOfComputersPart } from "./computers-parts";
import { units } from "./shards";

test("the two parts together are the whole unit, each other row once", () => {
  expect([...COMPUTERS_UNIT_STEPS]).toEqual([...units().find((u) => u.id === "computers")!.rows]);
  const [a, b] = COMPUTERS_PARTS.map(rowsOfComputersPart);
  for (const row of COMPUTERS_UNIT_STEPS) expect([row, [a, b].filter((p) => p!.includes(row)).length]).toEqual([row, COMPUTERS_PART_START.includes(row) ? 2 : 1]);
  expect(a!.length + b!.length).toBe(COMPUTERS_UNIT_STEPS.length + COMPUTERS_PART_START.length);
  for (const p of [a, b]) expect(p!.length).toBeGreaterThan(COMPUTERS_PART_START.length);
});

test("no part named is the whole unit; a word that names none is refused", () => {
  expect(computersPart({})).toBeUndefined();
  expect(computersRows({ MOSS_ACCEPT_COMPUTERS_PART: "" })).toEqual([...COMPUTERS_UNIT_STEPS]);
  expect(computersRows({ MOSS_ACCEPT_COMPUTERS_PART: "b" })).toEqual(rowsOfComputersPart("b"));
  expect(() => computersPart({ MOSS_ACCEPT_COMPUTERS_PART: "c" })).toThrow("a and b");
});

test("the Windows job starts a runner for each part and names it; no other job takes a part", () => {
  const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { name?: string; env?: Record<string, string>; strategy?: { "fail-fast"?: boolean; matrix?: { part?: string[] } } }> }).jobs;
  const job = jobs["computers-windows"]!;
  expect(job.strategy?.matrix?.part).toEqual([...COMPUTERS_PARTS]);
  expect(job.strategy?.["fail-fast"]).toBe(false);
  expect(job.env?.MOSS_ACCEPT_COMPUTERS_PART).toBe("${{ matrix.part }}");
  expect(Object.entries(jobs).filter(([, j]) => JSON.stringify(j).includes("MOSS_ACCEPT_COMPUTERS_PART")).map(([id]) => id)).toEqual(["computers-windows"]);
});
