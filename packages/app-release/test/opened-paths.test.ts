// What is dropped on an app's icon or opened with it (src/opened-paths.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { OPENED_MAX, OpenedPaths, pathsIn, sorted } from "../src/opened-paths";

const dir = mkdtempSync(join(tmpdir(), "moss-opened-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = join(dir, "a b.txt"), folder = join(dir, "project");
writeFileSync(file, "x");
mkdirSync(folder);

describe("a start's arguments", () => {
  test("full paths and file addresses are taken, once; the program, flags and other words are not", () => {
    expect(pathsIn([join(dir, "MOSS"), "--no-sandbox", file, pathToFileURL(file).href, folder, "notes.txt", "https://example.org/a", `--user-data-dir=${dir}`])).toEqual([file, folder]);
    expect(pathsIn([join(dir, "MOSS")])).toEqual([]);
    expect(pathsIn(["x", "file:%zz"])).toEqual([]);
  });
  test("no more than the bound", () => {
    expect(pathsIn(["x", ...Array.from({ length: 100 }, (_, i) => join(dir, `${i}`))])).toHaveLength(OPENED_MAX);
  });
});

test("files and folders apart; what isn't there is left out", () => {
  expect(sorted([file, folder, join(dir, "gone")])).toEqual({ files: [file], folders: [folder] });
});

test("what the Mac says one by one is handed over once", () => {
  const got: string[][] = [], due: (() => void)[] = [];
  const o = new OpenedPaths((p) => got.push(p), (fn) => { due.push(fn); });
  o.add([file]); o.add([folder]); o.add([file]); o.add([]);
  expect(due).toHaveLength(1);
  due.shift()!();
  expect(got).toEqual([[file, folder]]);
  o.add([]);
  expect(due).toHaveLength(0);
  o.add([file]);
  due.shift()!();
  expect(got).toEqual([[file, folder], [file]]);
});
