// The cache of the home's engine copy's code checks (src/update/code-check-cache.ts): a check that passed is not run again on the
// very same file of the very same placed copy; anything else runs it in full.
import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedCodeCheck } from "../../src/update/code-check-cache";

const root = mkdtempSync(join(tmpdir(), "moss-ccc-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

function setup(pass = true) {
  const dir = join(root, `d${n++}`);
  const file = join(dir, "moss-core");
  const record = join(dir, ".code-checks.json");
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, "engine");
  const runs: string[] = [];
  let copy: string | undefined = "1.0.0+7";
  const check = cachedCodeCheck((p, r) => { runs.push(`${p}|${r}`); return pass; }, record, () => copy);
  return { dir, file, record, runs, check, setCopy: (c: string | undefined) => { copy = c; } };
}

describe("the placed copy's code checks, cached", () => {
  test("an unchanged file of the same placed copy is checked once; the next asks run no check", () => {
    const s = setup();
    expect(s.check(s.file, "req")).toBe(true);
    expect(s.check(s.file, "req")).toBe(true);
    expect(s.check(s.file, "req")).toBe(true);
    expect(s.runs.length).toBe(1);
    expect(existsSync(s.record)).toBe(true);
  });

  test("a changed file, a replaced file, another requirement or a new install runs the full check again", () => {
    const s = setup();
    s.check(s.file, "req");
    appendFileSync(s.file, "x"); // changed in place
    s.check(s.file, "req");
    expect(s.runs.length).toBe(2);
    const other = join(s.dir, "other");
    writeFileSync(other, "enginex");
    renameSync(other, s.file); // replaced by another file of the same size
    s.check(s.file, "req");
    expect(s.runs.length).toBe(3);
    s.check(s.file, "another requirement");
    expect(s.runs.length).toBe(4);
    s.setCopy("1.0.0+8"); // a new install
    s.check(s.file, "another requirement");
    expect(s.runs.length).toBe(5);
    s.check(s.file, "another requirement");
    expect(s.runs.length).toBe(5);
  });

  test("a failed check is never recorded; no record, a broken one or no placed copy checks every time", () => {
    const failing = setup(false);
    expect(failing.check(failing.file, "req")).toBe(false);
    expect(failing.check(failing.file, "req")).toBe(false);
    expect(failing.runs.length).toBe(2);
    const s = setup();
    s.check(s.file, "req");
    writeFileSync(s.record, "not json");
    s.check(s.file, "req");
    expect(s.runs.length).toBe(2);
    rmSync(s.record);
    s.check(s.file, "req");
    expect(s.runs.length).toBe(3);
    s.setCopy(undefined);
    s.check(s.file, "req");
    s.check(s.file, "req");
    expect(s.runs.length).toBe(5);
  });

  test("a folder has no file identity: its check runs every time and nothing is recorded for it", () => {
    const s = setup();
    const folder = join(s.dir, "X.app");
    mkdirSync(join(folder, "Contents"), { recursive: true });
    writeFileSync(join(folder, "Contents", "Info.plist"), "x");
    expect(s.check(folder, "req")).toBe(true);
    expect(s.check(folder, "req")).toBe(true);
    expect(s.check(folder, "req")).toBe(true);
    expect(s.runs.length).toBe(3);
    expect(existsSync(s.record)).toBe(false);
  });
});
