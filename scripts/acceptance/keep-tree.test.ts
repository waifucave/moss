import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepTree } from "./keep-tree";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
function folder(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "keep-tree-")));
  made.push(d);
  return d;
}

test("a home's transcripts are kept file by file, a bot's folder and the `_` folder alike, the SQLite files left out", () => {
  const root = folder();
  const from = join(root, "transcripts");
  mkdirSync(join(from, "moss"), { recursive: true });
  mkdirSync(join(from, "_"), { recursive: true });
  writeFileSync(join(from, "moss", "s1.ndjson"), '{"type":"turn_end"}\n');
  writeFileSync(join(from, "moss", "s1.meta.json"), "{}");
  writeFileSync(join(from, "_", "s2.ndjson"), '{"type":"user"}\n');
  writeFileSync(join(from, "index.db"), "x");
  writeFileSync(join(from, "index.db-wal"), "x");
  writeFileSync(join(from, "other.db-shm"), "x");
  const kept = keepTree(from, join(root, "kept"));
  expect(kept.files).toBe(3);
  expect(kept.notes).toEqual([]);
  expect(readFileSync(join(root, "kept", "moss", "s1.ndjson"), "utf8")).toBe('{"type":"turn_end"}\n');
  expect(existsSync(join(root, "kept", "_", "s2.ndjson"))).toBe(true);
  expect(readdirSync(join(root, "kept")).sort()).toEqual(["_", "moss"]);
});

test("a folder the home doesn't have is said, and nothing is made for it", () => {
  const root = folder();
  const kept = keepTree(join(root, "transcripts"), join(root, "kept"));
  expect(kept).toEqual({ files: 0, bytes: 0, notes: [`no folder at ${join(root, "transcripts")}`] });
  expect(existsSync(join(root, "kept"))).toBe(false);
});

test("past the cap the rest are counted and said, not copied; a link is not followed", () => {
  const root = folder();
  const from = join(root, "transcripts");
  mkdirSync(from, { recursive: true });
  for (const n of ["a", "b", "c"]) writeFileSync(join(from, `${n}.ndjson`), "x".repeat(100));
  writeFileSync(join(root, "outside.txt"), "not the home's");
  // (Windows makes a link only with a privilege a runner may lack: the cap is checked there all the same.)
  if (process.platform !== "win32") symlinkSync(join(root, "outside.txt"), join(from, "link.ndjson"));
  const kept = keepTree(from, join(root, "kept"), 250);
  expect(kept.files).toBe(2);
  expect(kept.bytes).toBe(200);
  expect(kept.notes).toEqual([`1 file(s) under ${from} not kept: past 250 bytes in all`]);
  expect(existsSync(join(root, "kept", "link.ndjson"))).toBe(false);
});
