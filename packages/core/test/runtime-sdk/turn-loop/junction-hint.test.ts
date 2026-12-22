// The line a failed git or bun command gets on Windows when it ran here against another computer's live folder.
import { describe, expect, test } from "bun:test";
import { junctionHint } from "../../../src/runtime-sdk/turn-loop/junction-hint";

const WIN = { windows: true, computers: ["Beta"] };
const GIT = "fatal: Invalid path '/Device': No such file or directory\nExit code 128";
const BUN = 'EBADF resolving root directory "home/Beta/project/day/r1/build"\nExit code 1';

describe("a hint after the failure, never a refusal before it", () => {
  test("git -C on a live folder: the same command by folder, ready to copy", () => {
    const h = junctionHint("git -C home/Beta/project/repo init -q && git -C home/Beta/project/repo add a.txt", GIT, WIN);
    expect(h).toContain("Run it on Beta instead");
    expect(h).toContain("`cd home/Beta/project/repo && git init -q && git add a.txt`");
    expect(h).not.toContain("\n");
  });

  test("bun build on files under a live folder: the folder, and the paths taken relative to it", () => {
    const h = junctionHint("bun build home/Beta/project/day/a.ts home/Beta/project/day/b.ts --outdir home/Beta/project/day/build", BUN, WIN);
    expect(h).toContain("`cd home/Beta/project/day && bun build a.ts b.ts --outdir build`");
  });

  test("only when it failed that way: another failure, a success, another system, another tool or a folder that isn't a live one add nothing", () => {
    const cmd = "git -C home/Beta/project/repo status";
    expect(junctionHint(cmd, "fatal: not a git repository", WIN)).toBeUndefined();
    expect(junctionHint(cmd, "", WIN)).toBeUndefined();
    expect(junctionHint(cmd, GIT, { ...WIN, windows: false })).toBeUndefined();
    expect(junctionHint("ls home/Beta/project", GIT, WIN)).toBeUndefined();
    expect(junctionHint("git -C home/Gamma/project/repo status", GIT, WIN)).toBeUndefined();
    expect(junctionHint("git status", GIT, WIN)).toBeUndefined();
    expect(junctionHint("git -C home/Beta status", GIT, WIN)).toBeUndefined();
  });

  test("the environment's name matches in any letter case and is written as the person has it", () => {
    expect(junctionHint("git -C home/beta/project/r status", GIT, WIN)).toContain("`cd home/beta/project/r && git status`");
  });
});
