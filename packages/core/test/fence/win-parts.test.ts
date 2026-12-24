// The parts of the Windows fence's end-to-end rows (win-parts.ts): every row of every file is in exactly one part, no part is empty, the
// workflow starts a runner for every part, and what the files register is what their text says (the number a part's run is held to).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FENCE_FILES, FENCE_PARTS, type FenceFile, filesOf, partsOf, rowNames, SUITE } from "./win-parts";

const core = join(import.meta.dir, "..", "..");
const sliced = FENCE_FILES.filter((f) => f.path.endsWith(".e2e.test.ts"));
interface FenceJob { strategy?: { matrix?: { part?: string[] } } }
const jobs = (Bun.YAML.parse(readFileSync(join(core, "..", "..", ".github", "workflows", "windows-fence.yml"), "utf8")) as { jobs: Record<string, FenceJob> }).jobs;
const matrixOf = (job: string) => jobs[job]?.strategy?.matrix?.part ?? [];

describe("the parts hold every row once", () => {
  test("each file's rows, by name, over all its parts", () => {
    for (const f of sliced) {
      const names = rowNames(f.path);
      expect(new Set(names).size, `${f.path} has two rows of one name`).toBe(names.length);
      const counted = FENCE_PARTS.flatMap((p) => filesOf(p)).filter((x) => x.path === f.path).reduce((n, x) => n + x.rows, 0);
      expect({ file: f.path, rows: counted }).toEqual({ file: f.path, rows: names.length });
      expect(filesOf("all").find((x) => x.path === f.path)?.rows).toBe(names.length);
    }
  });

  test("no part is empty, and an unknown one is refused", () => {
    for (const p of FENCE_PARTS) expect(filesOf(p).reduce((n, f) => n + f.rows, 0), p).toBeGreaterThan(0);
    expect(() => filesOf("suite-z")).toThrow('no part "suite-z"');
  });

  test("every file that asks for its part's rows is on the list, and the other way round", () => {
    const asking = readdirSync(import.meta.dir).filter((n) => n.endsWith(".e2e.test.ts") && readFileSync(join(import.meta.dir, n), "utf8").includes("partRows(")).map((n) => `test/fence/${n}`);
    expect(asking.sort()).toEqual(sliced.map((f) => f.path).sort());
    for (const f of sliced) expect(readFileSync(join(core, f.path), "utf8"), f.path).toContain(`partRows("${f.marker}")`);
  });

  test("a slice begins at one row that is there, and the slices keep the rows' order", () => {
    const file = (slices: FenceFile["slices"]): FenceFile => ({ path: "x", marker: "x", timeoutMs: 1, fails: "x", slices });
    const rows = ["one", "two", "three", "two more"];
    expect(partsOf(file([{ part: "a" }, { from: "three", part: "b" }]), rows)).toEqual(["a", "a", "b", "b"]);
    expect(partsOf(file([{ part: "a" }, { from: "three", part: "b" }, { from: "two more", part: "a" }]), rows)).toEqual(["a", "a", "b", "a"]);
    expect(() => partsOf(file([{ part: "a" }, { from: "four", part: "b" }]), rows)).toThrow("begins 0 rows");
    expect(() => partsOf(file([{ part: "a" }, { from: "two", part: "b" }]), rows)).toThrow("begins 2 rows");
    expect(() => partsOf(file([{ part: "a" }, { from: "two more", part: "b" }, { from: "three", part: "a" }]), rows)).toThrow("out of the rows' order");
  });
});

test("the workflow starts every part: the suite's as the runner's own user, all of them in both of the standard user's passes", () => {
  expect(matrixOf("e2e")).toEqual(FENCE_PARTS.filter((p) => filesOf(p).some((f) => f.marker === SUITE)));
  expect(matrixOf("standard-user")).toEqual([...FENCE_PARTS]);
  expect(matrixOf("standard-user-interactive")).toEqual([...FENCE_PARTS]);
});

test("the files register the rows their text shows", async () => {
  // (Their rows are all skipped here; what each registers is said by its own "[rows]" line.)
  const { MOSS_WIN_FENCE_PART: _, MOSS_WIN_FENCE_E2E: __, ...env } = process.env;
  const run = Bun.spawn([process.execPath, "test", ...sliced.map((f) => `./${f.path}`)], { cwd: core, env, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  const said = new Map([...`${out}\n${err}`.matchAll(/^\[rows\] (\S+) · part all: (\d+) of (\d+) rows:/gm)].map((m) => [m[1]!, [Number(m[2]), Number(m[3])]]));
  expect(Object.fromEntries(said)).toEqual(Object.fromEntries(sliced.map((f) => [f.marker, [rowNames(f.path).length, rowNames(f.path).length]])));
}, 60_000);
