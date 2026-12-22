// `.git` in a bot's sandboxed shell is decided by the LEVEL, the same under every root, this computer's or another's (ruled 2026-12-15
// on the owner's standing rule: function wins at fully automatic, cards below). The draw (`shellRunLaterDenies`, and `botSandboxSettings`
// and the peer folder's `peerFolderDenies` over it):
//   * fully automatic: no hold on a `.git` or a bare repository: init, clone, commit, branch, remote and `push -u` work;
//   * below it: ordinary git works with no card (objects, refs, the index, logs, HEAD; a repository the command makes); what git
//     runs later is held where it is at the draw: the `hooks` folder and the `config` of each repository found under the roots,
//     so writing those in a repository that was there before still asks (the outside-the-sandbox card); where the look could not
//     go through everything, every `.git` is held whole again;
//   * no level given: every `.git` whole, as before.
// Everything else in the list is unchanged. The real shells (Seatbelt, bubblewrap) run these in shell-denies.e2e.test.ts (CI).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Level, Os } from "@waifucave/moss-protocol";
import { gitRunLaterPlaces } from "../../src/approvals/ordinary-paths";
import { MossFence } from "../../src/fence/fence";
import { liveMounts } from "../../src/fence/live-mounts";
import { pathWithin } from "../../src/fence/fold";
import { peerFolderDenies } from "../../src/fence/peer-floor";
import { botSandboxSettings, denyRegex, shellRunLaterDenies } from "../../src/fence/sandbox-settings";
import { hostOs } from "../../src/tree/names";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const posixTest = hostOs() === "windows" ? test.skip : test;

/** Whether a deny list holds `path`: a glob by its regex, a path by what it holds. */
const holds = (denies: readonly string[], path: string, os: Os): boolean =>
  denies.some((d) => (d.includes("*") ? denyRegex(d, os).test(path) : pathWithin(path, d, os)));
/** The `*.git` glob itself, in the spelling of any system. */
const isGitGlob = (d: string): boolean => d.endsWith("*.git") || d.endsWith("*.[gG][iI][tT]");

/** A write root with a repository that was there (`proj`, a working tree whose config names a hooks folder), a bare one by content, a
 *  folder with nothing in it, and a repository nine folders down (past what the look walks). */
function world(o: { deep?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "x-git-hold-")));
  temps.push(home);
  const root = join(home, "work");
  const repo = (git: string, config: string) => {
    for (const d of ["objects", "refs", "hooks", "info", "logs"]) mkdirSync(join(git, d), { recursive: true });
    writeFileSync(join(git, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(git, "config"), config);
  };
  repo(join(root, "proj", ".git"), "[core]\n\thooksPath = tools/hooks\n");
  // A submodule's git directory (with one of its own inside) and a linked worktree's, inside the repository's.
  repo(join(root, "proj", ".git", "modules", "sub"), "[core]\n\tworktree = ../../../sub\n");
  repo(join(root, "proj", ".git", "modules", "sub", "modules", "inner"), "[core]\n\tworktree = ../../../../../sub/inner\n");
  const wt = join(root, "proj", ".git", "worktrees", "wt1");
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, "HEAD"), "ref: refs/heads/side\n");
  writeFileSync(join(wt, "commondir"), "../..\n");
  mkdirSync(join(root, "proj", "tools", "hooks"), { recursive: true });
  repo(join(root, "mirror"), "[core]\n\tbare = true\n");
  mkdirSync(join(root, "empty"), { recursive: true });
  const deep = join(root, "a", "b", "c", "d", "e", "f", "g", "h");
  if (o.deep === true) repo(join(deep, ".git"), "[core]\n\trepositoryformatversion = 0\n");
  return { home, moss: join(home, ".moss"), root, deep };
}

const draw = (w: ReturnType<typeof world>, level: Level | undefined, roots: string[] = [w.root]) =>
  shellRunLaterDenies(roots, { userHome: w.home, mossHome: w.moss, os: hostOs(), pathFolders: [], ...(level === undefined ? {} : { level }) });

describe("the first check: before this, a bot's git writes were held whole at every level", () => {
  posixTest("with no level every `.git` is held whole: objects, refs, HEAD, the index (so `git commit` could not run in the sandbox)", () => {
    const w = world();
    const d = draw(w, undefined);
    const os = hostOs();
    for (const p of ["proj/.git/objects/ab/cdef", "proj/.git/refs/heads/main", "proj/.git/HEAD", "proj/.git/index", "proj/.git/logs/HEAD", "empty/new/.git/config", "x.git/HEAD"]) {
      expect([p, holds(d, join(w.root, p), os)]).toEqual([p, true]);
    }
  });
});

describe("at fully automatic nothing of a `.git` is held", () => {
  posixTest("a repository that was there, a bare one, a new one and a deep one: init, commit, branch, remote and push -u have room", () => {
    const w = world();
    const d = draw(w, "automatic");
    const os = hostOs();
    for (const p of ["proj/.git/config", "proj/.git/hooks/pre-commit", "proj/.git/HEAD", "proj/.git/objects/ab/cdef", "proj/.git/refs/heads/main", "proj/.git/index",
      "mirror/config", "mirror/hooks/x", "empty/new/.git/config", "empty/new/.git/hooks/x", "a/b/c/d/e/f/g/h/.git/hooks/x", "x.git/config"]) {
      expect([p, holds(d, join(w.root, p), os)]).toEqual([p, false]);
    }
    expect(d.some(isGitGlob)).toBe(false);
  });

  posixTest("what a repository's config names for hooks is held still (core.hooksPath), and the other run-later names are as they were", () => {
    const w = world();
    const d = draw(w, "automatic");
    const os = hostOs();
    expect(holds(d, join(w.root, "proj", "tools", "hooks", "pre-commit"), os)).toBe(true);
    for (const p of ["proj/.vscode/tasks.json", "proj/.envrc", "proj/Made.app/Contents/x", "proj/.idea/x"]) expect([p, holds(d, join(w.root, p), os)]).toEqual([p, true]);
  });
});

describe("below fully automatic ordinary git works and only hooks and config of a repository that was there are held", () => {
  for (const level of ["ask-risky", "accept-edits", "read-only"] as const) {
    posixTest(`${level}: a working tree's hooks and config, a bare repository's, and a linked one's are held; objects, refs, HEAD, the index, logs and a new repository's are free`, () => {
      const w = world();
      const d = draw(w, level);
      const os = hostOs();
      for (const p of ["proj/.git/config", "proj/.git/config.worktree", "proj/.git/hooks/pre-commit", "proj/.git/hooks", "mirror/config", "mirror/hooks/x"]) {
        expect([level, p, holds(d, join(w.root, p), os)]).toEqual([level, p, true]);
      }
      for (const p of ["proj/.git/HEAD", "proj/.git/objects/ab/cdef", "proj/.git/refs/heads/main", "proj/.git/index", "proj/.git/logs/HEAD", "proj/.git/COMMIT_EDITMSG", "proj/.git/info/exclude",
        "mirror/HEAD", "mirror/objects/ab/cdef", "empty/new/.git/config", "empty/new/.git/hooks/x", "empty/new/.git/HEAD"]) {
        expect([level, p, holds(d, join(w.root, p), os)]).toEqual([level, p, false]);
      }
      // The names glob is gone: a repository the command makes is the command's.
      expect(d.some(isGitGlob)).toBe(false);
    });
  }

  posixTest("a repository the look could not reach (nine folders down) puts every `.git` whole again, as before", () => {
    const w = world({ deep: true });
    const d = draw(w, "ask-risky");
    const os = hostOs();
    expect(d.some(isGitGlob)).toBe(true);
    for (const p of ["proj/.git/HEAD", "empty/new/.git/config", "a/b/c/d/e/f/g/h/.git/objects/ab"]) expect([p, holds(d, join(w.root, p), os)]).toEqual([p, true]);
  });

  posixTest("the other run-later denies are exactly what they were, at every level", () => {
    const w = world();
    // Without the deep repository, so the look completes and the names glob is the only thing a level takes away.
    rmSync(join(w.root, "a"), { recursive: true, force: true });
    const base = draw(w, undefined);
    // What a level takes away is the git directories held whole (the names glob, and a bare repository found by its content).
    const rest = base.filter((x) => !isGitGlob(x) && x !== join(w.root, "mirror"));
    expect(rest.length).toBeGreaterThan(10);
    for (const level of ["automatic", "ask-risky", "accept-edits"] as const) {
      const d = draw(w, level);
      expect([level, rest.filter((x) => !d.includes(x))]).toEqual([level, []]);
    }
  });
});

describe("the git directories inside a repository's own", () => {
  posixTest("below fully automatic a submodule's (and its own submodule's) and a linked worktree's hooks and config are held; their objects and refs are free; at fully automatic none is", () => {
    const w = world();
    rmSync(join(w.root, "a"), { recursive: true, force: true });
    const os = hostOs();
    const risky = draw(w, "ask-risky");
    for (const p of ["proj/.git/modules/sub/hooks/x", "proj/.git/modules/sub/config", "proj/.git/modules/sub/modules/inner/hooks/x", "proj/.git/modules/sub/modules/inner/config",
      "proj/.git/worktrees/wt1/config.worktree", "proj/.git/worktrees/wt1/hooks/x"]) {
      expect([p, holds(risky, join(w.root, p), os)]).toEqual([p, true]);
    }
    for (const p of ["proj/.git/modules/sub/objects/ab/cd", "proj/.git/modules/sub/refs/heads/main", "proj/.git/modules/sub/HEAD", "proj/.git/modules/sub/modules/inner/objects/ab", "proj/.git/worktrees/wt1/HEAD", "proj/.git/worktrees/wt1/index"]) {
      expect([p, holds(risky, join(w.root, p), os)]).toEqual([p, false]);
    }
    const auto = draw(w, "automatic");
    for (const p of ["proj/.git/modules/sub/hooks/x", "proj/.git/modules/sub/config", "proj/.git/modules/sub/modules/inner/hooks/x", "proj/.git/worktrees/wt1/config.worktree"]) {
      expect([p, holds(auto, join(w.root, p), os)]).toEqual([p, false]);
    }
  });
});

describe("a folder the look can't read is a look that didn't finish", () => {
  posixTest("an unreadable subfolder brings back every `.git` whole below fully automatic; the deliberate skips (node_modules) do not", () => {
    if (process.getuid?.() === 0) return; // a folder with no permissions is readable to the superuser: nothing to prove
    const w = world();
    rmSync(join(w.root, "a"), { recursive: true, force: true });
    const os = hostOs();
    mkdirSync(join(w.root, "node_modules", "p"), { recursive: true });
    expect(draw(w, "ask-risky").some(isGitGlob)).toBe(false);
    const locked = join(w.root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      // Another list of roots, so the first look (kept for a few seconds) is not the one answered.
      const extra = join(w.home, "extra");
      mkdirSync(extra);
      const d = draw(w, "ask-risky", [w.root, extra]);
      expect(d.some(isGitGlob)).toBe(true);
      expect(holds(d, join(w.root, "empty", "new", ".git", "config"), os)).toBe(true);
      // At fully automatic nothing of a `.git` is held, readable or not.
      expect(draw(w, "automatic").some(isGitGlob)).toBe(false);
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

describe("a root the look can't stand in", () => {
  posixTest("a root that isn't there leaves the look complete; one whose own stat is refused (no search permission on its parent) makes it incomplete", () => {
    if (process.getuid?.() === 0) return; // the superuser searches any folder: nothing to prove
    const w = world();
    const missing = join(w.home, "not-made-yet");
    const first = draw(w, "ask-risky", [w.root, missing]);
    expect(first.some(isGitGlob)).toBe(false);
    const fenced = join(w.home, "no-search");
    mkdirSync(join(fenced, "inside"), { recursive: true });
    chmodSync(fenced, 0o000);
    try {
      const d = draw(w, "ask-risky", [w.root, join(fenced, "inside")]);
      expect(d.some(isGitGlob)).toBe(true);
    } finally {
      chmodSync(fenced, 0o755);
    }
  });
});

describe("every system's draw", () => {
  for (const os of ["macos", "linux", "windows"] as const) {
    test(`${os}: the names glob goes at fully automatic and below it when no repository is in the way, and stays with no level`, () => {
      const root = "/r";
      const o = { userHome: "/u", mossHome: "/u/.moss", os, pathFolders: [] as string[] };
      expect(shellRunLaterDenies([root], o).some(isGitGlob)).toBe(true);
      for (const level of ["automatic", "ask-risky"] as const) expect([os, level, shellRunLaterDenies([root], { ...o, level }).some(isGitGlob)]).toEqual([os, level, false]);
    });
  }
});

describe("the same rule where it is drawn from: the bot's sandbox and a peer's folder", () => {
  posixTest("botSandboxSettings: the level reaches the draw (automatic frees the `.git`; ask-risky holds hooks and config of the repository that is there)", () => {
    const w = world();
    mkdirSync(w.moss, { recursive: true });
    mkdirSync(join(w.home, "tmp"), { recursive: true });
    const fence = new MossFence({ os: hostOs(), home: w.home, mossHome: w.moss, temp: join(w.home, "tmp") });
    const settings = (level: Level) => botSandboxSettings(fence.policy(), { mossHome: w.moss, userHome: w.home, level, grantedWrite: [w.root], pathFolders: [], ownFolders: [] });
    const os = hostOs();
    const auto = settings("automatic").filesystem?.denyWrite ?? [];
    const risky = settings("ask-risky").filesystem?.denyWrite ?? [];
    expect([holds(auto, join(w.root, "proj/.git/hooks/x"), os), holds(auto, join(w.root, "proj/.git/config"), os)]).toEqual([false, false]);
    expect([holds(risky, join(w.root, "proj/.git/hooks/x"), os), holds(risky, join(w.root, "proj/.git/config"), os), holds(risky, join(w.root, "proj/.git/HEAD"), os)]).toEqual([true, true, false]);
  });

  posixTest("peerFolderDenies, a command another environment runs in a folder here: the call's level decides, none given holds whole as before", () => {
    const w = world();
    const f = { userHome: w.home, mossHome: w.moss, os: hostOs(), pathFolders: [] as string[] };
    const os = hostOs();
    expect(holds(peerFolderDenies(w.root, f, "automatic"), join(w.root, "proj/.git/config"), os)).toBe(false);
    const risky = peerFolderDenies(w.root, f, "ask-risky");
    expect([holds(risky, join(w.root, "proj/.git/config"), os), holds(risky, join(w.root, "proj/.git/objects/ab"), os)]).toEqual([true, false]);
    expect(holds(peerFolderDenies(w.root, f), join(w.root, "proj/.git/objects/ab"), os)).toBe(true);
  });
});

describe("a `.git` file's gitdir is read only where the look itself may go", () => {
  /** A root `work` with `a/.git` a file naming `target`, and the target's config (it names `evilhooks`: seen in the places only if the target was read). */
  function withGitFile(target: (w: ReturnType<typeof world>) => string, extra?: (w: ReturnType<typeof world>) => void) {
    const w = world();
    const work = join(w.home, "work2");
    mkdirSync(join(work, "a"), { recursive: true });
    const t = target({ ...w, root: work });
    mkdirSync(join(t, "hooks"), { recursive: true });
    writeFileSync(join(t, "config"), "[core]\n\thooksPath = evilhooks\n");
    writeFileSync(join(t, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(work, "a", ".git"), `gitdir: ${t}\n`);
    extra?.({ ...w, root: work });
    const look = () => gitRunLaterPlaces(work, { home: w.home, mossHome: w.moss, os: hostOs(), git: "hooks-config", roots: [work] });
    return { w, work, t, look };
  }

  posixTest("a target inside a live folder's place (by its text) is not read, and the look is incomplete", () => {
    const { look } = withGitFile((w) => join(w.moss, "scratch", "_", "s1", "home", "Beta", "proj", ".git"));
    const r = look();
    expect(r.complete).toBe(false);
    expect(r.places.some((p) => p.includes("evilhooks"))).toBe(false);
  });

  posixTest("a target under a live mount's point is not read, and the look is incomplete", () => {
    const point = { value: "" };
    const { look, work } = withGitFile((w) => { point.value = join(w.root, "mnt"); return join(w.root, "mnt", "proj", ".git"); });
    liveMounts.add({ point: point.value, computer: "Beta", session: "s1" } as never);
    try {
      const r = look();
      expect(r.complete).toBe(false);
      expect(r.places.some((p) => p.includes("evilhooks"))).toBe(false);
    } finally {
      liveMounts.remove(point.value);
    }
    void work;
  });

  posixTest("a target outside every root the look is made over is not read, and the look is incomplete; one inside the root is read as before", () => {
    const outside = withGitFile((w) => join(w.home, "elsewhere", "real.git"));
    const r = outside.look();
    expect(r.complete).toBe(false);
    expect(r.places.some((p) => p.includes("evilhooks"))).toBe(false);
    const inside = withGitFile((w) => join(w.root, "store", "real.git"));
    const ok = inside.look();
    expect(ok.complete).toBe(true);
    expect(ok.places.some((p) => p.includes("evilhooks"))).toBe(true);
  });
});

describe("the scan reads nothing a bot-writable repository leads into a live folder", () => {
  /** A root `work4` with a link `lnk` to a live mount's point (its `proj/.git` holds a config naming `evilhooks`): one repository by `kind`
   *  whose gitdir, commondir, include, hooks folder or `.git` itself goes through the link. */
  function through(kind: "gitdir" | "commondir" | "include" | "hooksPath" | "dotgit-link" | "config-link" | "worktree-config-link" | "root-dotgit-link") {
    const w = world();
    const mnt = join(w.home, "mnt");
    mkdirSync(join(mnt, "proj", ".git", "hooks"), { recursive: true });
    writeFileSync(join(mnt, "proj", ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(mnt, "proj", ".git", "config"), "[core]\n\thooksPath = evilhooks\n");
    writeFileSync(join(mnt, "gitfile"), `gitdir: ${join(w.home, "work4", "real.git")}\n`);
    const work = join(w.home, "work4");
    mkdirSync(join(work, "a"), { recursive: true });
    symlinkSync(mnt, join(work, "lnk"));
    const via = join(work, "lnk", "proj", ".git");
    writeFileSync(join(mnt, "evil-config"), "[core]\n\thooksPath = evilhooks\n");
    if (kind === "root-dotgit-link") symlinkSync(join(work, "lnk", "proj", ".git"), join(work, ".git"));
    else if (kind === "gitdir") writeFileSync(join(work, "a", ".git"), `gitdir: ${via}\n`);
    else if (kind === "dotgit-link") symlinkSync(join(work, "lnk", "gitfile"), join(work, "a", ".git"));
    else {
      mkdirSync(join(work, "a", ".git", "hooks"), { recursive: true });
      writeFileSync(join(work, "a", ".git", "HEAD"), "ref: refs/heads/main\n");
      if (kind === "commondir") { writeFileSync(join(work, "a", ".git", "config"), "[core]\n"); writeFileSync(join(work, "a", ".git", "commondir"), `${via}\n`); }
      if (kind === "include") writeFileSync(join(work, "a", ".git", "config"), `[include]\n\tpath = ${join(via, "config")}\n`);
      if (kind === "config-link") symlinkSync(join(work, "lnk", "evil-config"), join(work, "a", ".git", "config"));
      if (kind === "worktree-config-link") { writeFileSync(join(work, "a", ".git", "config"), "[core]\n"); symlinkSync(join(work, "lnk", "evil-config"), join(work, "a", ".git", "config.worktree")); }
      if (kind === "hooksPath") writeFileSync(join(work, "a", ".git", "config"), `[core]\n\thooksPath = ${join(work, "lnk", "hooks")}\n`);
    }
    liveMounts.add({ point: mnt, computer: "Beta", session: "s1" } as never);
    const look = () => gitRunLaterPlaces(work, { home: w.home, mossHome: w.moss, os: hostOs(), git: "hooks-config", roots: [work] });
    return { w, work, look, done: () => liveMounts.remove(mnt) };
  }

  for (const kind of ["gitdir", "commondir", "include", "hooksPath", "dotgit-link", "config-link", "worktree-config-link", "root-dotgit-link"] as const) {
    posixTest(`${kind}: a path that leads through a link into a live mount is not read, the look is incomplete, and every .git is held whole below fully automatic`, () => {
      const t = through(kind);
      try {
        const r = t.look();
        expect([kind, r.complete]).toEqual([kind, false]);
        expect(r.places.some((p) => p.includes("evilhooks"))).toBe(false);
        const draw = shellRunLaterDenies([t.work], { userHome: t.w.home, mossHome: t.w.moss, os: hostOs(), pathFolders: [], level: "ask-risky" });
        expect([kind, draw.some(isGitGlob)]).toEqual([kind, true]);
      } finally {
        t.done();
      }
    });
  }
});
