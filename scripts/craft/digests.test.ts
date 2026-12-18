// The files of an artifact's folder and their SHA-256, keyed by their path in it, nested folders included.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digests } from "./digests";

test("every file, by its /-separated path, with its SHA-256", () => {
  const dir = mkdtempSync(join(tmpdir(), "craft-digests-"));
  mkdirSync(join(dir, "snippets", "a"), { recursive: true });
  writeFileSync(join(dir, "b.js"), "");
  writeFileSync(join(dir, "snippets", "a", "x.js"), "abc");
  expect(digests(dir)).toEqual({
    "b.js": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "snippets/a/x.js": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
});
