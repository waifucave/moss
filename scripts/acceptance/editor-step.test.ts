import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EDITOR_STEPS, firstDifference, listing } from "./editor-step";

test("the rows are named for the editor and say what they hold", () => {
  expect(EDITOR_STEPS).toHaveLength(8);
  for (const s of EDITOR_STEPS) expect(s).toStartWith("editor: ");
});

test("a folder's listing names every file with its size and SHA-256, and tells a changed, added or removed file", () => {
  const dir = mkdtempSync(join(tmpdir(), "editor-listing-"));
  try {
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "node"), "n");
    writeFileSync(join(dir, "out", "a.js"), "a");
    const before = listing(dir);
    expect(before).toHaveLength(3);
    expect(firstDifference(before, listing(dir))).toBeUndefined();
    writeFileSync(join(dir, "out", "a.js"), "b");
    expect(firstDifference(before, listing(dir))).toContain("out/a.js");
    writeFileSync(join(dir, "out", "a.js"), "a");
    writeFileSync(join(dir, "out", "log.txt"), "x");
    expect(firstDifference(before, listing(dir))).toContain("out/log.txt");
    rmSync(join(dir, "node"));
    expect(firstDifference(before, listing(dir))).toContain("changed or gone: node");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
