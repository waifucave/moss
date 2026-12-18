// A home's real path is read once per process (src/real-home.ts); a home not made yet is read again next time.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetRealHomes, realHome } from "../src/real-home";

const dirs: string[] = [];
afterEach(() => { forgetRealHomes(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test("the real path is read once and kept; one not made yet throws and is read again once it is there", () => {
  const root = mkdtempSync(join(tmpdir(), "moss-real-home-"));
  dirs.push(root);
  const home = join(root, "home");
  expect(() => realHome(home)).toThrow();
  mkdirSync(home);
  const real = realHome(home);
  expect(real).toBe(realpathSync(home));
  // Kept: moved away, the first answer stands for the rest of the process.
  renameSync(home, join(root, "moved"));
  expect(realHome(home)).toBe(real);
});
