import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepLastLook, readLastLook } from "../src/last-look";

const folder = mkdtempSync(join(tmpdir(), "last-look-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a window opens in the look the engine last said, and in the OS's own when there is none", () => {
  expect(readLastLook(folder)).toBe("system");
  keepLastLook(folder, "dark");
  expect(readLastLook(folder)).toBe("dark");
  keepLastLook(folder, "system");
  expect(readLastLook(folder)).toBe("system");
  writeFileSync(join(folder, "last-look.json"), "not json");
  expect(readLastLook(folder)).toBe("system");
});
