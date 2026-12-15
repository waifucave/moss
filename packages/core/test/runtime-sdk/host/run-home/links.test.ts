// The run home's links (`run-home/links.ts`): plain symlinks off Windows; on Windows a junction for a folder and, for a file,
// a symlink, else a hard link, else a copy; and a removal that never goes through a link. The Windows branch runs here on any OS
// by naming the platform and handing it a `symlink` that refuses a file link the way a standard user's does.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RunHomeError } from "../../../../src/runtime-sdk/host/run-home/errors";
import { isLinkEntrySync, placeLink, removeRunTree, type LinkOps } from "../../../../src/runtime-sdk/host/run-home/links";

const roots: string[] = [];
afterAll(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const bed = (): string => {
  const r = realpathSync(mkdtempSync(join(tmpdir(), "rh-links-")));
  roots.push(r);
  return r;
};
const eperm = (): never => { throw Object.assign(new Error("operation not permitted"), { code: "EPERM" }); };

/** A standard user's symlink: a junction (made here as a directory link) works; a file link is refused. */
function standardUser(calls: Array<[string, string, string | undefined]> = []): LinkOps {
  return {
    platform: "win32",
    symlink: (async (target: string, at: string, type?: string) => {
      calls.push([target, at, type]);
      if (type !== "junction") return eperm();
      symlinkSync(target, at, "dir");
    }) as LinkOps["symlink"],
  };
}

describe("off Windows: a plain symlink, as it always was", () => {
  test("the target is linked as given, a relative one too", async () => {
    const dir = bed();
    writeFileSync(join(dir, "a.md"), "a");
    mkdirSync(join(dir, "d"));
    await placeLink(join(dir, "d"), join(dir, "dl"), { persistent: true }, { platform: "linux" });
    await placeLink("./a.md", join(dir, "al"), {}, { platform: "darwin" });
    expect(readlinkSync(join(dir, "dl"))).toBe(join(dir, "d"));
    expect(readlinkSync(join(dir, "al"))).toBe("./a.md");
  });
});

describe("Windows, as a standard user (a file symlink is refused)", () => {
  test("a folder is a junction to its absolute path", async () => {
    const dir = bed();
    mkdirSync(join(dir, "sdk", "tasks"), { recursive: true });
    const calls: Array<[string, string, string | undefined]> = [];
    await placeLink(join(dir, "sdk", "tasks"), join(dir, "tasks"), { persistent: true }, standardUser(calls));
    expect(calls).toEqual([[join(dir, "sdk", "tasks"), join(dir, "tasks"), "junction"]]);
    writeFileSync(join(dir, "tasks", "x"), "written through");
    expect(readFileSync(join(dir, "sdk", "tasks", "x"), "utf8")).toBe("written through");
  });

  test("a file falls to a hard link: the same file", async () => {
    const dir = bed();
    writeFileSync(join(dir, "rule.md"), "one");
    await placeLink(join(dir, "rule.md"), join(dir, "linked.md"), {}, standardUser());
    expect(lstatSync(join(dir, "linked.md")).isSymbolicLink()).toBe(false);
    expect(statSync(join(dir, "linked.md")).ino).toBe(statSync(join(dir, "rule.md")).ino);
  });

  test("a relative file target is its sibling", async () => {
    const dir = bed();
    mkdirSync(join(dir, "run"));
    writeFileSync(join(dir, "run", "WINTER.md"), "generated");
    await placeLink("./WINTER.md", join(dir, "run", "CLAUDE.md"), {}, standardUser());
    expect(readFileSync(join(dir, "run", "CLAUDE.md"), "utf8")).toBe("generated");
  });

  test("a file where no hard link can be made is a copy", async () => {
    const dir = bed();
    writeFileSync(join(dir, "rule.md"), "one");
    await placeLink(join(dir, "rule.md"), join(dir, "copied.md"), {}, { ...standardUser(), link: (async () => eperm()) as LinkOps["link"] });
    expect(readFileSync(join(dir, "copied.md"), "utf8")).toBe("one");
    expect(statSync(join(dir, "copied.md")).ino).not.toBe(statSync(join(dir, "rule.md")).ino);
  });

  test("a user who may make a symlink gets one", async () => {
    const dir = bed();
    writeFileSync(join(dir, "rule.md"), "one");
    await placeLink(join(dir, "rule.md"), join(dir, "s.md"), {}, { platform: "win32", symlink: (async (t: string, p: string) => symlinkSync(t, p)) as LinkOps["symlink"] });
    expect(lstatSync(join(dir, "s.md")).isSymbolicLink()).toBe(true);
  });

  test("a persistent folder that cannot be junctioned is refused, never copied; a skill folder is copied", async () => {
    const dir = bed();
    mkdirSync(join(dir, "sdk", "tasks"), { recursive: true });
    mkdirSync(join(dir, "sdk", "skills", "x"), { recursive: true });
    writeFileSync(join(dir, "sdk", "skills", "x", "SKILL.md"), "skill");
    const noJunction: LinkOps = { platform: "win32", symlink: (async () => eperm()) as LinkOps["symlink"] };
    const error = await placeLink(join(dir, "sdk", "tasks"), join(dir, "tasks"), { persistent: true }, noJunction).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RunHomeError);
    expect((error as RunHomeError).code).toBe("run_home_link_unavailable");
    expect(existsSync(join(dir, "tasks"))).toBe(false);
    await placeLink(join(dir, "sdk", "skills", "x"), join(dir, "x"), {}, noJunction);
    expect(readFileSync(join(dir, "x", "SKILL.md"), "utf8")).toBe("skill");
  });

  test("an error that is not a refusal for want of a privilege is not hidden", async () => {
    const dir = bed();
    writeFileSync(join(dir, "rule.md"), "one");
    const boom: LinkOps = { platform: "win32", symlink: (async () => { throw Object.assign(new Error("gone"), { code: "ENOSPC" }); }) as LinkOps["symlink"] };
    expect(await placeLink(join(dir, "rule.md"), join(dir, "b.md"), {}, boom).catch((e: unknown) => (e as { code?: string }).code)).toBe("ENOSPC");
  });
});

describe("removing a run folder never goes through a link", () => {
  test("Windows walk: a linked folder and a hard-linked file are removed as themselves, their targets stay", async () => {
    const dir = bed();
    mkdirSync(join(dir, "sdk", "tasks", "t"), { recursive: true });
    writeFileSync(join(dir, "sdk", "tasks", "t", "keep"), "keep");
    mkdirSync(join(dir, "sdk", "skills", "x"), { recursive: true });
    writeFileSync(join(dir, "sdk", "skills", "x", "SKILL.md"), "skill");
    writeFileSync(join(dir, "sdk", "rule.md"), "rule");
    const run = join(dir, "run");
    mkdirSync(join(run, "skills"), { recursive: true });
    mkdirSync(join(run, "plain", "deeper"), { recursive: true });
    writeFileSync(join(run, "plain", "deeper", "f"), "f");
    const ops = standardUser();
    await placeLink(join(dir, "sdk", "tasks"), join(run, "tasks"), { persistent: true }, ops);
    await placeLink(join(dir, "sdk", "skills", "x"), join(run, "skills", "x"), {}, ops);
    await placeLink(join(dir, "sdk", "rule.md"), join(run, "rule.md"), {}, ops);
    writeFileSync(join(run, "copy.md"), "copy");
    chmodSync(join(run, "copy.md"), 0o444);
    await removeRunTree(run, { platform: "win32" });
    expect(existsSync(run)).toBe(false);
    expect(readFileSync(join(dir, "sdk", "tasks", "t", "keep"), "utf8")).toBe("keep");
    expect(readFileSync(join(dir, "sdk", "skills", "x", "SKILL.md"), "utf8")).toBe("skill");
    expect(readFileSync(join(dir, "sdk", "rule.md"), "utf8")).toBe("rule");
  });

  test("a folder that is already gone is not an error", async () => {
    const dir = bed();
    await removeRunTree(join(dir, "nothing"), { platform: "win32" });
    await removeRunTree(join(dir, "nothing"), { platform: "linux" });
  });

  test("elsewhere: rm -rf removes the links and never their targets", async () => {
    const dir = bed();
    mkdirSync(join(dir, "sdk", "tasks"), { recursive: true });
    writeFileSync(join(dir, "sdk", "tasks", "keep"), "keep");
    mkdirSync(join(dir, "run"));
    symlinkSync(join(dir, "sdk", "tasks"), join(dir, "run", "tasks"));
    await removeRunTree(join(dir, "run"), { platform: "linux" });
    expect(existsSync(join(dir, "run"))).toBe(false);
    expect(readFileSync(join(dir, "sdk", "tasks", "keep"), "utf8")).toBe("keep");
  });
});

describe("is this entry a link", () => {
  test("a link and a junction are; a plain folder, a file and a missing path are not", async () => {
    const dir = bed();
    mkdirSync(join(dir, "real"));
    writeFileSync(join(dir, "f"), "f");
    await placeLink(join(dir, "real"), join(dir, "j"), {}, standardUser());
    symlinkSync(join(dir, "f"), join(dir, "s"));
    for (const platform of ["win32", "linux"] as const) {
      expect([platform, isLinkEntrySync(join(dir, "j"), { platform })]).toEqual([platform, true]);
      expect([platform, isLinkEntrySync(join(dir, "s"), { platform })]).toEqual([platform, true]);
      expect([platform, isLinkEntrySync(join(dir, "real"), { platform })]).toEqual([platform, false]);
      expect([platform, isLinkEntrySync(join(dir, "f"), { platform })]).toEqual([platform, false]);
      expect([platform, isLinkEntrySync(join(dir, "nothing"), { platform })]).toEqual([platform, false]);
    }
  });
});
