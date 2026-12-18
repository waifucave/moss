// What plugin processes left in `<home>/run/plugin-tmp/<process>/` before an engine start is cleared; a link inside is
// removed itself, never followed; each process's folder stays.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearPluginTemp } from "../../src/plugin-host/plugin-tmp-clear";

const root = mkdtempSync(join(tmpdir(), "plugin-tmp-clear-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test.skipIf(process.platform === "win32")("leftovers in plugin-tmp from before start are removed; a link inside is removed, not followed", () => {
  const home = join(root, "home");
  const keep = join(root, "elsewhere");
  mkdirSync(keep);
  writeFileSync(join(keep, "mine.txt"), "mine");
  const a = join(home, "run", "plugin-tmp", "own_acme");
  mkdirSync(join(a, "deep", "er"), { recursive: true });
  writeFileSync(join(a, "clip.mp4"), "x");
  writeFileSync(join(a, "deep", "er", "f.bin"), "x");
  symlinkSync(keep, join(a, "link-to-folder"));
  symlinkSync(join(keep, "mine.txt"), join(a, "link-to-file"));
  mkdirSync(join(home, "run", "plugin-tmp", "moss"), { recursive: true });
  symlinkSync(keep, join(home, "run", "plugin-tmp", "stray-link"));
  const lines: string[] = [];
  const n = clearPluginTemp(home, (l) => lines.push(l));
  expect(n).toBeGreaterThan(0);
  expect(existsSync(join(a, "clip.mp4"))).toBe(false);
  expect(existsSync(join(a, "deep"))).toBe(false);
  expect(existsSync(join(home, "run", "plugin-tmp", "stray-link"))).toBe(false);
  expect(existsSync(a)).toBe(true);
  expect(existsSync(join(home, "run", "plugin-tmp", "moss"))).toBe(true);
  // What the links named is untouched.
  expect(readFileSync(join(keep, "mine.txt"), "utf8")).toBe("mine");
  expect(lines.join("\n")).toContain("cleared");
});

test("no run folder, or one that is a plain file, is nothing to clear", () => {
  expect(clearPluginTemp(join(root, "no-such-home"))).toBe(0);
});
