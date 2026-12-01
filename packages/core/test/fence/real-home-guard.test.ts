// A test process never makes a folder or a file in the account's real home (lane MQ, mq-17: the owner's `~/.oh-my-zsh` and `iTerm2/Scripts` were made by a compiled
// entry run with the real HOME, through `makeHolderFolders`). The three makers refuse it under the test preload, and the preload watches the real home at exit.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { ensureEmptyFile, mkdirNoLinks } from "../../src/fence/fenced-process";
import { makeHolderFolders } from "../../src/fence/holder-folders";
import { realHomeRefusal } from "../../src/fence/real-home-guard";
import { existing, newlyMade, watchedNames } from "../real-home-watch";

const account = realpathSync(userInfo().homedir);
const probe = join(account, ".moss-guard-probe-never-made");
const cleanup = () => { try { rmSync(probe, { recursive: true }); } catch { /* not there: good */ } };

describe("no maker creates anything in the account's real home under test", () => {
  test("the refusal: judged by the HOME the maker works for: the account's own home refuses a path in it under test; any other home, and any process that is not a test, does not", () => {
    expect(realHomeRefusal(join(account, ".anything"), account, true)).toContain("real home");
    expect(realHomeRefusal(account, account, true)).toContain("real home");
    expect(realHomeRefusal(join(tmpdir(), "x"), join(tmpdir(), "h"), true)).toBeUndefined();
    expect(realHomeRefusal(join(account, ".anything"), account, false)).toBeUndefined(); // not a test process
    expect(realHomeRefusal(join(account, ".anything"), undefined, true)).toBeUndefined(); // no home named: the generic helper is not guarded
  });
  test("a throwaway home INSIDE the account's home (a CI runner's work folder under /home/runner) is another home: its places are not refused, whatever env the process carries (the first guard judged by path and refused a peer's commands)", () => {
    const inside = join(account, "work", "_temp", "clv-acc-X", "beta-user");
    expect(realHomeRefusal(join(inside, ".config"), inside, true)).toBeUndefined();
    expect(realHomeRefusal(join(account, ".config"), account, true)).toContain("real home");
    // and through the makers, in a real folder made inside a temp root that happens to be under the account home when it is:
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-guard-inside-")));
    expect(() => mkdirNoLinks(join(root, ".config"), root)).not.toThrow();
    expect(() => ensureEmptyFile(join(root, ".zshenv"), root)).not.toThrow();
  });
  test("makeHolderFolders, mkdirNoLinks and ensureEmptyFile make nothing in the account's home when they work for it", () => {
    try {
      expect(makeHolderFolders([join(probe, "item")], [account])).toEqual([]);
      expect(existsSync(probe)).toBe(false);
      expect(() => mkdirNoLinks(join(probe, "deep"), account)).toThrow(/real home/);
      expect(() => ensureEmptyFile(join(probe, "f"), account)).toThrow(/real home/);
      expect(existsSync(probe)).toBe(false);
    } finally { cleanup(); }
  });
  test("a throwaway home is made in, as always", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-guard-throwaway-")));
    expect(makeHolderFolders([join(home, ".a", "b", "item")], [home])).toEqual([join(home, ".a"), join(home, ".a", "b")]);
    mkdirNoLinks(join(home, ".c", "d"));
    expect(existsSync(join(home, ".c", "d"))).toBe(true);
  });
  test("the preload's watch names what a process made among the places the fence makes first (a throwaway home stands in for the real one)", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-guard-watch-")));
    mkdirSync(join(home, ".config"));
    const before = existing(watchedNames(home));
    expect(newlyMade(home, before)).toEqual([]);
    mkdirSync(join(home, ".oh-my-zsh"));
    mkdirSync(join(home, ".cargo"));
    expect(newlyMade(home, before)).toEqual([join(home, ".cargo"), join(home, ".oh-my-zsh")]);
  });
});
