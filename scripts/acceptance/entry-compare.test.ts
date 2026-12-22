// The release-shaped row's compare of one entry of daemon/: a file, or a folder of files and links. Temp folders only.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entryDifference } from "./entry-compare";

const root = mkdtempSync(join(tmpdir(), "moss-entry-compare-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
function app(exe: string, link = "Info.plist"): string {
  const dir = join(root, `a${n++}`, "MOSS Screen.app");
  mkdirSync(join(dir, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(dir, "Contents", "MacOS", "moss-screen"), exe);
  writeFileSync(join(dir, "Contents", "Info.plist"), "plist");
  symlinkSync(link, join(dir, "Contents", "link"));
  return dir;
}

test("files: the same bytes are the same, other bytes or a missing one are named", () => {
  const a = join(root, "f1"), b = join(root, "f2");
  writeFileSync(a, "x"); writeFileSync(b, "x");
  expect(entryDifference(a, b, "moss-core")).toBeUndefined();
  writeFileSync(b, "y");
  expect(entryDifference(a, b, "moss-core")).toBe("moss-core differs");
  expect(entryDifference(a, join(root, "none"), "moss-core")).toBe("moss-core is missing from the second");
});

test("a folder entry: the same files and links are the same; a changed file, an extra file and another link target are named by relative path", () => {
  expect(entryDifference(app("exe"), app("exe"), "MOSS Screen.app")).toBeUndefined();
  expect(entryDifference(app("exe"), app("other"), "MOSS Screen.app")).toBe("MOSS Screen.app/Contents/MacOS/moss-screen differs");
  const extra = app("exe");
  writeFileSync(join(extra, "Contents", "extra"), "x");
  expect(entryDifference(app("exe"), extra, "MOSS Screen.app")).toBe("MOSS Screen.app/Contents/extra is missing from the first");
  expect(entryDifference(app("exe"), app("exe", "elsewhere"), "MOSS Screen.app")).toBe("MOSS Screen.app/Contents/link is a link to another target");
});

test("a file where a folder is, and the other way, is named", () => {
  const f = join(root, "plain");
  writeFileSync(f, "x");
  expect(entryDifference(app("exe"), f, "MOSS Screen.app")).toBe("MOSS Screen.app is a folder in one place only");
});
