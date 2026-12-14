// Every test process runs with a throwaway home (./throwaway-home.ts): `os.homedir()` and HOME are a fresh folder in this process's
// temp root; the account's home stays guarded, and so does the home the process started with when that is the account's. On macOS and Linux; on Windows the file changes nothing.
import { describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { underTest } from "../src/auth/test-isolation";
import { accountHomeFolders } from "../src/fence/real-home-guard";
import { guardedHomes, homesToGuard } from "./real-home-fs-guard";
import { realHomeAtStart, realHomeFsGuardOn, throwawayHome, throwawayHomeCovered } from "./throwaway-home";

const fold = (p: string) => (process.platform === "linux" ? p : p.toLowerCase());

test("covered on macOS and Linux; on Windows the home is the one the process started with, and nothing is guarded", () => {
  expect(throwawayHomeCovered).toBe(process.platform !== "win32");
  if (throwawayHomeCovered) return;
  expect(throwawayHome).toBeUndefined();
  expect(homedir()).toBe(realHomeAtStart);
  expect(realHomeFsGuardOn).toBe(false);
  expect(guardedHomes()).toEqual([]);
});

test.skipIf(process.platform === "win32")("os.homedir() is this process's throwaway home, in its temp root, never the home it started with", () => {
  expect(underTest()).toBe(true);
  expect(throwawayHome).toBeDefined();
  expect(homedir()).toBe(throwawayHome!);
  expect(process.env.HOME).toBe(throwawayHome!);
  expect(throwawayHome!.startsWith(realpathSync(tmpdir()))).toBe(true);
  expect(fold(homedir())).not.toBe(fold(realHomeAtStart));
});

test.skipIf(process.platform === "win32")("the account's home is guarded; the home the process started with is guarded exactly when the rule says so", () => {
  if (process.env.MOSS_TEST_REAL_HOME_GUARD === "off") return;
  const accounts = accountHomeFolders();
  for (const a of accounts) expect(guardedHomes()).toContain(fold(a));
  expect(guardedHomes().sort()).toEqual([...new Set(homesToGuard(realHomeAtStart, accounts).flatMap((h) => [h, realpathOr(h)]).map(fold))].sort());
  const started = guardedHomes().includes(fold(realHomeAtStart));
  const isAccount = accounts.some((a) => fold(a) === fold(realHomeAtStart) || fold(realpathOr(a)) === fold(realpathOr(realHomeAtStart)));
  expect(started).toBe(accounts.length === 0 || isAccount);
  expect(guardedHomes()).not.toContain(fold(throwawayHome!));
});

function realpathOr(p: string): string { try { return realpathSync(p); } catch { return p; } }

describe("homesToGuard: which homes a run guards", () => {
  const same = (p: string) => p;
  test("the run started in the account's home: guarded, with the account's", () => {
    expect(homesToGuard("/u/me", ["/u/me"], same)).toEqual(["/u/me"]);
  });
  test("the run started in another folder and the account's home is known: only the account's", () => {
    expect(homesToGuard("/tmp/preset", ["/u/me", "/real/me"], same)).toEqual(["/u/me", "/real/me"]);
  });
  test("the account's home is unknown: the start home is guarded", () => {
    expect(homesToGuard("/u/me", [], same)).toEqual(["/u/me"]);
  });
  test("the same real path counts as the same home (a link, a case variant on macOS)", () => {
    expect(homesToGuard("/link/me", ["/u/me"], (p) => (p === "/link/me" ? "/u/me" : p))).toEqual(["/link/me", "/u/me"]);
    // Case variants are one folder where the disk ignores case (macOS), two where it does not (Linux).
    expect(homesToGuard("/U/ME", ["/u/me"], same)).toEqual(process.platform === "linux" ? ["/u/me"] : ["/U/ME", "/u/me"]);
  });
});
