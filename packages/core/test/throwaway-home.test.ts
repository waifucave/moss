// Every test process runs with a throwaway home (./throwaway-home.ts): `os.homedir()` and HOME are a fresh folder in this process's
// temp root, and the home the process started with stays guarded.
import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { underTest } from "../src/auth/test-isolation";
import { guardedHomes } from "./real-home-fs-guard";
import { realHomeAtStart, throwawayHome } from "./throwaway-home";

const switched = process.env.MOSS_TEST_THROWAWAY_HOME !== "off";
const fold = (p: string) => (process.platform === "linux" ? p : p.toLowerCase());

test("os.homedir() is this process's throwaway home, in its temp root, never the home it started with", () => {
  if (!switched) return;
  expect(underTest()).toBe(true);
  expect(throwawayHome).toBeDefined();
  expect(homedir()).toBe(throwawayHome!);
  expect(process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"]).toBe(throwawayHome!);
  expect(throwawayHome!.startsWith(realpathSync(tmpdir()))).toBe(true);
  expect(fold(homedir())).not.toBe(fold(realHomeAtStart));
});

test("the home the process started with is the one guarded", () => {
  if (process.env.MOSS_TEST_REAL_HOME_GUARD === "off") return;
  expect(guardedHomes()).toContain(fold(realHomeAtStart));
  if (switched) expect(guardedHomes()).not.toContain(fold(throwawayHome!));
});
