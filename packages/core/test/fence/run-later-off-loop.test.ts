// The look for what git runs later under a bot's write roots, made off the event loop (`gitRunLaterPlacesAsync`,
// `runLaterLookOffLoop`): it gives the synchronous look's answer exactly, it never holds the loop while it looks, and the
// draw that comes after it (a Windows command's, row 162) takes it and walks nothing. Temp folders only.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetScanListings, gitRunLaterPlaces, gitRunLaterPlacesAsync, scanFolderReads } from "../../src/approvals/ordinary-paths";
import { LiveMounts, liveMounts } from "../../src/fence/live-mounts";
import { runLaterLookOffLoop, scanComplete, shellRunLaterDenies } from "../../src/fence/sandbox-settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
beforeEach(() => forgetScanListings());
afterEach(() => { for (const p of liveMounts.points()) liveMounts.remove(p); });

const os: "windows" | "macos" | "linux" = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const home = "/nonexistent-home";
const posix = process.platform !== "win32";

function temp(prefix: string): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
}
const repo = (dir: string, config: string) => {
  mkdirSync(join(dir, ".git", "objects"), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, ".git", "config"), config);
};
/** A root of `dirs` folders (two deep), with repositories of each kind the look reads in it. */
function fixture(dirs: number): string {
  const root = temp("moss-off-loop-scan-");
  for (let i = 0; i < dirs; i++) mkdirSync(join(root, `t${i}`, "work"), { recursive: true });
  repo(join(root, "t1", "work"), "[core]\n\thooksPath = tools/hooks\n[include]\n\tpath = ../shared.gitconfig\n");
  writeFileSync(join(root, "t1", "work", "shared.gitconfig"), "[user]\n\tname = example\n"); // the include, beside the work tree
  // A linked worktree: a `.git` file naming its git directory, whose config names a hooks folder.
  mkdirSync(join(root, "gitdirs", "wt"), { recursive: true });
  writeFileSync(join(root, "gitdirs", "wt", "config"), "[core]\n\thooksPath = wt-hooks\n");
  mkdirSync(join(root, "t2", "work", "linked"), { recursive: true });
  writeFileSync(join(root, "t2", "work", "linked", ".git"), `gitdir: ${join(root, "gitdirs", "wt")}\n`);
  // A bare repository not named `*.git`, known by its content.
  mkdirSync(join(root, "t3", "bare", "objects"), { recursive: true });
  mkdirSync(join(root, "t3", "bare", "refs"), { recursive: true });
  writeFileSync(join(root, "t3", "bare", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(root, "t3", "bare", "config"), "[core]\n\tbare = true\n");
  // A submodule's git directory inside a repository.
  repo(join(root, "t4", "work"), "[core]\n");
  mkdirSync(join(root, "t4", "work", ".git", "modules", "sub", "objects"), { recursive: true });
  // A worktree whose git directory names its main repository in `commondir` (git's own layout).
  repo(join(root, "t5", "main"), "[core]\n\thooksPath = main-hooks\n");
  const wtDir = join(root, "t5", "main", ".git", "worktrees", "wt2");
  mkdirSync(wtDir, { recursive: true });
  writeFileSync(join(wtDir, "commondir"), "../..\n");
  writeFileSync(join(wtDir, "HEAD"), "ref: refs/heads/side\n");
  mkdirSync(join(root, "t6", "work", "linked2"), { recursive: true });
  writeFileSync(join(root, "t6", "work", "linked2", ".git"), `gitdir: ${wtDir}\n`);
  return root;
}
/** A live mount inside the root, with a repository in it, and (posix) a link that reaches it: never looked into. */
function withMount(root: string): string {
  const point = join(root, "t7", "home", "Studio");
  repo(join(point, "repo"), "[core]\n\thooksPath = never-looked-at\n");
  if (posix) symlinkSync(join(root, "t7", "home"), join(root, "t8-via"));
  liveMounts.add({ point, computer: "Studio", session: "s1" });
  return point;
}
const sorted = (r: { places: string[]; complete: boolean }) => ({ places: [...r.places].sort(), complete: r.complete });
/** The loop's turns while `fn` runs: how many, and the longest gap between two of them, in ms. */
async function loopTurns(fn: () => Promise<unknown>): Promise<{ turns: number; gap: number }> {
  let last = performance.now();
  let gap = 0;
  let turns = 0;
  const beat = setInterval(() => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; turns++; }, 2);
  try { await fn(); } finally { clearInterval(beat); }
  return { turns, gap: Math.max(gap, performance.now() - last) };
}

describe("the repository look off the event loop", () => {
  test("gives the synchronous look's answer exactly: each level's git holding, a small budget, the kept listings, a worktree's commondir, a live mount", async () => {
    const root = fixture(40);
    const point = withMount(root);
    for (const git of ["whole", "hooks-config", "none"] as const) {
      for (const left of [6_000, 30]) {
        forgetScanListings();
        const sync = gitRunLaterPlaces(root, { home, os, git }, { left });
        forgetScanListings();
        const off = await gitRunLaterPlacesAsync(root, { home, os, git }, { left });
        expect(sorted(off)).toEqual(sorted(sync));
        expect(off.places.some((x) => x.startsWith(point))).toBe(false); // nothing in the mount is looked at
      }
    }
    // And with what the synchronous look kept (the two share the kept listings).
    gitRunLaterPlaces(root, { home, os, git: "hooks-config" });
    const kept = await gitRunLaterPlacesAsync(root, { home, os, git: "hooks-config" });
    forgetScanListings();
    expect(sorted(kept)).toEqual(sorted(gitRunLaterPlaces(root, { home, os, git: "hooks-config" })));
  });

  test("a path's tree path off the loop is the synchronous one's, through a link and (macOS) another case; nothing under the mount is looked at", async () => {
    if (!posix) return;
    const root = temp("moss-off-loop-tree-");
    const point = join(root, "scratch", "home", "Studio");
    mkdirSync(point, { recursive: true });
    symlinkSync(join(root, "scratch", "home"), join(root, "via"));
    const m = new LiveMounts();
    m.add({ point, computer: "Studio", session: "s1" });
    const seen: string[] = [];
    const fs = { lstat: (p: string) => (seen.push(p), lstat(p)), readlink: (p: string) => readlink(p) };
    const syncFs = { lstat: (p: string) => lstatSync(p), readlink: (p: string) => readlinkSync(p) };
    const paths = [join(root, "via", "Studio", "a", "b.txt"), join(root, "scratch", "home", "Studio"), join(root, "scratch", "other.txt"), join(root, "scratch", "HOME", "studio", "x")];
    for (const p of paths) {
      for (const o of ["macos", "linux"] as const) expect(await m.treePathOfAsync(p, o, fs)).toBe(m.treePathOf(p, o, syncFs));
    }
    expect(await m.treePathOfAsync(paths[0]!, os, fs)).toBe("home/Studio/a/b.txt");
    expect(seen.some((p) => p.startsWith(point))).toBe(false);
    expect(await new LiveMounts().treePathOfAsync(paths[0]!, os)).toBeUndefined(); // no mount, nothing walked
  });

  test("two commands within the look's time give one walk: the second finds the look kept and waits for nothing", async () => {
    const root = fixture(200);
    const mossHome = temp("moss-off-loop-home-");
    const look = { userHome: home, mossHome, os, ownBudgetRoots: [] as string[], git: "whole" as const };
    const r0 = scanFolderReads();
    await runLaterLookOffLoop([root], look);
    const r1 = scanFolderReads();
    expect(r1 - r0).toBeGreaterThan(200);
    await runLaterLookOffLoop([root], look);
    expect(scanFolderReads()).toBe(r1);
    // The draw after it still takes the kept look.
    shellRunLaterDenies([root], { userHome: home, mossHome, os, pathFolders: [] });
    expect(scanFolderReads()).toBe(r1);
  });

  test("row 162: the look over a big root holds the loop far less than the synchronous walk of it does, and the draw after it takes its answer and walks nothing", async () => {
    const root = fixture(2_500);
    const mossHome = temp("moss-off-loop-home-");
    // The synchronous walk of the same root, timed (what a draw with nothing kept holds the loop for).
    forgetScanListings();
    const t0 = performance.now();
    gitRunLaterPlaces(root, { home, os, git: "whole" });
    const syncMs = performance.now() - t0;
    forgetScanListings();
    const look = { userHome: home, mossHome, os, ownBudgetRoots: [] as string[], git: "whole" as const };
    // What the machine does beside it only adds to the longest hold, so of three looks the one held least is the look's own. Each is a fresh one (a look
    // is kept by what it was asked; a folder that is none of its roots changes nothing in it), and the last is the one the draw below takes.
    let turns = 0, gap = Infinity;
    for (const ownBudgetRoots of [[temp("moss-off-loop-first-")], [temp("moss-off-loop-second-")], look.ownBudgetRoots]) {
      forgetScanListings();
      const readsBefore = scanFolderReads(), one = await loopTurns(() => runLaterLookOffLoop([root], { ...look, ownBudgetRoots }));
      expect(scanFolderReads() - readsBefore).toBeGreaterThan(2_000); // it looked through the root
      if (one.gap < gap) ({ turns, gap } = one);
    }
    // The loop turned all through it (a walk on the loop lets no timer fire until it ends), never held for 1 s, and,
    // where the synchronous walk is long enough to measure, held far less than that walk holds it.
    expect(turns).toBeGreaterThanOrEqual(5);
    expect(gap).toBeLessThan(1_000);
    if (syncMs >= 300) expect(gap).toBeLessThan(syncMs / 2);
    // The draw (its denies), at once: the look's answer, nothing read.
    const readsAtDraw = scanFolderReads();
    const denies = shellRunLaterDenies([root], { userHome: home, mossHome, os, pathFolders: [] });
    expect(scanFolderReads()).toBe(readsAtDraw);
    expect(denies).toContain(join(root, "t1", "work", "tools", "hooks"));
    expect(denies).toContain(join(root, "t1", "work", "shared.gitconfig"));
    expect(denies).toContain(join(root, "t3", "bare"));
    expect(scanComplete()).toBe(true);
    // A draw over roots no look was made for looks itself, as before (what the sandbox holds is decided the same way).
    const other = temp("moss-off-loop-other-");
    const readsCold = scanFolderReads();
    shellRunLaterDenies([root, other], { userHome: home, mossHome, os, pathFolders: [] });
    expect(scanFolderReads()).toBeGreaterThan(readsCold);
  }, 120_000);
});
