// Every test process runs with a throwaway home (./throwaway-home.ts): `os.homedir()` and HOME are a fresh folder in this process's
// temp root, and the home the process started with stays guarded. On macOS and Linux; on Windows the file changes nothing.
import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { underTest } from "../src/auth/test-isolation";
import { guardedHomes } from "./real-home-fs-guard";
import { realHomeAtStart, realHomeFsGuardOn, throwawayHome, throwawayHomeCovered } from "./throwaway-home";

const fold = (p: string) => (process.platform === "linux" ? p : p.toLowerCase());

test("covered on macOS and Linux, not on Windows", () => {
  expect(throwawayHomeCovered).toBe(process.platform !== "win32");
});

test.skipIf(process.platform === "win32")("os.homedir() is this process's throwaway home, in its temp root, never the home it started with", () => {
  expect(underTest()).toBe(true);
  expect(throwawayHome).toBeDefined();
  expect(homedir()).toBe(throwawayHome!);
  expect(process.env.HOME).toBe(throwawayHome!);
  expect(throwawayHome!.startsWith(realpathSync(tmpdir()))).toBe(true);
  expect(fold(homedir())).not.toBe(fold(realHomeAtStart));
});

test.skipIf(process.platform === "win32")("the home the process started with is the one guarded", () => {
  if (process.env.MOSS_TEST_REAL_HOME_GUARD === "off") return;
  expect(guardedHomes()).toContain(fold(realHomeAtStart));
  expect(guardedHomes()).not.toContain(fold(throwawayHome!));
});

test.skipIf(process.platform !== "win32")("on Windows the home is the one the process started with, and nothing is guarded", () => {
  expect(throwawayHome).toBeUndefined();
  expect(homedir()).toBe(realHomeAtStart);
  expect(realHomeFsGuardOn).toBe(false);
  expect(guardedHomes()).toEqual([]);
});
