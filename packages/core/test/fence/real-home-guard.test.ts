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
  test("the refusal: a path in the account's home is refused under test, a throwaway one and any path outside a test are not", () => {
    expect(realHomeRefusal(join(account, ".anything"))).toContain("real home");
    expect(realHomeRefusal(account)).toContain("real home");
    expect(realHomeRefusal(join(tmpdir(), "x"))).toBeUndefined();
    expect(realHomeRefusal(join(account, ".anything"), false)).toBeUndefined(); // not a test process
  });
  test("a throwaway home INSIDE the account's home (a CI runner's work folder) is not refused: only the real home's own places are", () => {
    const inside = join(account, "work", "_temp", "clv-acc-X", "beta-user");
    expect(realHomeRefusal(join(inside, ".config"), true, [join(account, "work", "_temp")])).toBeUndefined();
    expect(realHomeRefusal(join(account, ".config"), true, [join(account, "work", "_temp")])).toContain("real home");
    expect(realHomeRefusal(join(inside, ".config"), true, [])).toContain("real home"); // no throwaway root named: refused
  });
  test("makeHolderFolders, mkdirNoLinks and ensureEmptyFile make nothing there", () => {
    try {
      expect(makeHolderFolders([join(probe, "item")], [account])).toEqual([]);
      expect(existsSync(probe)).toBe(false);
      expect(() => mkdirNoLinks(join(probe, "deep"))).toThrow(/real home/);
      expect(() => ensureEmptyFile(join(probe, "f"))).toThrow(/real home/);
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
