// The engine's own look never goes into a live folder's place (`<MOSS home>/scratch/<bot>/home/<Computer>`), known by its
// path's text, mount listed or not (src/fence/live-mounts.ts `livePlaceOf`): the git walk of the sandbox draw, the sweep of
// a bot's leftover temp files, and the file tools' fence for a path in a live folder (the other computer judges it). The
// acceptance run's `computers` unit traces the engine's own calls into the place and judges zero (scripts/acceptance/
// sync-open-trace.ts). The live folder here is a plain folder at its place: nothing is mounted.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitRunLaterPlaces } from "../../src/approvals/ordinary-paths";
import { livePlaceOf } from "../../src/fence/live-folder";
import { LiveMounts } from "../../src/fence/live-mounts";
import { sweepOwnTempFiles } from "../../src/fence/own-files";
import { fileToolFenceRefusal, type FileFence } from "../../src/runtime-sdk/turn-loop/file-fence";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function mossHome(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "live-place-")));
  dirs.push(root);
  const home = join(root, ".moss");
  mkdirSync(join(home, "scratch", "alpha", "home", "Beta"), { recursive: true });
  return home;
}

/** A bare repository by its content (`HEAD`, `objects`, `config`): the git walk holds one whole. */
function bareRepo(at: string): void {
  mkdirSync(join(at, "objects"), { recursive: true });
  writeFileSync(join(at, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(at, "config"), "[core]\n\tbare = true\n");
}

describe("livePlaceOf: by the path's text", () => {
  const H = "/u/.moss";
  test("a scratch folder's home/, a folder in it, anything under one", () => {
    expect(livePlaceOf(`${H}/scratch/alpha/home`, H, "linux")).toBe("home");
    expect(livePlaceOf(`${H}/scratch/alpha/home/Beta`, H, "linux")).toBe("point");
    expect(livePlaceOf(`${H}/scratch/alpha/home/Beta/project/notes.md`, H, "linux")).toBe("inside");
    expect(livePlaceOf(`${H}/scratch/_/s1/home/Beta/x`, H, "linux")).toBe("inside");
    expect(livePlaceOf(`${H}/scratch/_/s1/home`, H, "linux")).toBe("home");
  });
  test("elsewhere: undefined; `..` resolved; case folded where the volume folds it", () => {
    expect(livePlaceOf(`${H}/scratch/alpha`, H, "linux")).toBeUndefined();
    expect(livePlaceOf(`${H}/scratch/alpha/project/home/Beta`, H, "linux")).toBeUndefined();
    expect(livePlaceOf(`/elsewhere/scratch/alpha/home/Beta`, H, "linux")).toBeUndefined();
    expect(livePlaceOf(`${H}/scratch/alpha/home/Beta/../../project`, H, "linux")).toBeUndefined();
    expect(livePlaceOf(`${H}/Scratch/alpha/HOME/Beta/x`, H, "macos")).toBe("inside");
    expect(livePlaceOf(`${H}/Scratch/alpha/HOME/Beta/x`, H, "linux")).toBeUndefined();
  });
});

describe("the git walk of the sandbox draw stops at a live folder's place", () => {
  test("a repository in home/Beta is never looked at, mount listed or not; one beside it still is", () => {
    const home = mossHome();
    const bot = join(home, "scratch", "alpha");
    bareRepo(join(bot, "home", "Beta", "bare"));
    bareRepo(join(bot, "own-bare"));
    const r = gitRunLaterPlaces(bot, { home: join(home, ".."), mossHome: home, os: "linux" });
    expect(r.places).toContain(join(bot, "own-bare"));
    expect(r.places.some((p) => p.includes(join("home", "Beta")))).toBe(false);
    // The walk from the live folder itself: nothing.
    expect(gitRunLaterPlaces(join(bot, "home", "Beta"), { home: join(home, ".."), mossHome: home, os: "linux" }).places).toEqual([]);
  });
});

describe("the sweep of a bot's leftover temp files never enters a live folder's place", () => {
  test("a temp file in home/Beta stays; one in the bot's own folder goes", () => {
    const home = mossHome();
    const bot = join(home, "scratch", "alpha");
    const theirs = join(bot, "home", "Beta", "x.tmp-0123456789abcdef");
    const mine = join(bot, "y.tmp-0123456789abcdef");
    writeFileSync(theirs, "");
    writeFileSync(mine, "");
    sweepOwnTempFiles([bot], (d) => livePlaceOf(d, home, "linux") !== undefined);
    expect(existsSync(theirs)).toBe(true);
    expect(existsSync(mine)).toBe(false);
  });
});

describe("the file tools' fence leaves a path in a live folder to the environment that holds it", () => {
  test("never looked at here (the fence's check is not asked), never refused for being there", () => {
    const home = mossHome();
    const point = join(home, "scratch", "alpha", "home", "Beta");
    const live = new LiveMounts();
    live.add({ point, computer: "Beta", session: "s" });
    const asked: string[] = [];
    const fence: FileFence = { home, os: "linux", live, check: (op) => { asked.push(op.path); return { allowed: true }; } } as FileFence;
    const cwd = join(home, "scratch", "alpha");
    expect(fileToolFenceRefusal("Read", { file_path: join(point, "project", "notes.md") }, fence, cwd)).toBeUndefined();
    expect(fileToolFenceRefusal("Write", { file_path: join(point, "project", "new.md"), content: "x" }, fence, cwd)).toBeUndefined();
    expect(asked).toEqual([]);
    // A path of the bot's own is judged as before.
    expect(fileToolFenceRefusal("Read", { file_path: join(cwd, "own.md") }, fence, cwd)).toBeUndefined();
    expect(asked).toEqual([join(cwd, "own.md")]);
  });
});
