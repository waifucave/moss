// The look for what git runs later under a bot's write roots, made off the event loop (`gitRunLaterPlacesAsync`,
// `runLaterLookOffLoop`): it gives the synchronous look's answer exactly, it never holds the loop while it looks, and the
// draw that comes after it (a Windows command's, row 162) takes it and walks nothing. Temp folders only.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetScanListings, gitRunLaterPlaces, gitRunLaterPlacesAsync, scanFolderReads } from "../../src/approvals/ordinary-paths";
import { runLaterLookOffLoop, scanComplete, shellRunLaterDenies } from "../../src/fence/sandbox-settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
beforeEach(() => forgetScanListings());

const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
const home = "/nonexistent-home";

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
  writeFileSync(join(root, "t1", "work", "shared.gitconfig"), "[user]\n\tname = probe\n"); // the include, beside the work tree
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
  return root;
}
const sorted = (r: { places: string[]; complete: boolean }) => ({ places: [...r.places].sort(), complete: r.complete });

describe("the repository look off the event loop", () => {
  test("gives the synchronous look's answer exactly, at each level's git holding, and within a small budget too", async () => {
    const root = fixture(40);
    for (const git of ["whole", "hooks-config", "none"] as const) {
      for (const left of [6_000, 30]) {
        forgetScanListings();
        const sync = gitRunLaterPlaces(root, { home, os, git }, { left });
        forgetScanListings();
        const off = await gitRunLaterPlacesAsync(root, { home, os, git }, { left });
        expect(sorted(off)).toEqual(sorted(sync));
      }
    }
    // And with what the synchronous look kept (the two share the kept listings).
    gitRunLaterPlaces(root, { home, os, git: "hooks-config" });
    const kept = await gitRunLaterPlacesAsync(root, { home, os, git: "hooks-config" });
    forgetScanListings();
    expect(sorted(kept)).toEqual(sorted(gitRunLaterPlaces(root, { home, os, git: "hooks-config" })));
  });

  test("row 162: the look over a big root never holds the loop for 1 s, and the draw after it takes its answer and walks nothing", async () => {
    const root = fixture(2_500);
    const mossHome = temp("moss-off-loop-home-");
    const look = { userHome: home, mossHome, os, ownBudgetRoots: [] as string[], git: "whole" as const };
    // The loop's turns while the look runs: the longest gap between two of them.
    let last = performance.now();
    let gap = 0;
    let turns = 0;
    const beat = setInterval(() => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; turns++; }, 5);
    const readsBefore = scanFolderReads();
    try {
      await runLaterLookOffLoop([root], look);
    } finally {
      clearInterval(beat);
    }
    expect(scanFolderReads() - readsBefore).toBeGreaterThan(2_000); // it looked through the root
    expect(gap).toBeLessThan(1_000);
    expect(turns).toBeGreaterThan(0);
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
  }, 60_000);
});
