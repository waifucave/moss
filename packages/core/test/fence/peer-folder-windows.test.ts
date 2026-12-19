// The Windows peer folder's walks (lane PW, docs/windows-peer-folder.md §2, §3, §3b), on an in-memory Windows file system:
// every fail-closed branch of the start record and the after-walk, and the move aside.
import { describe, expect, test } from "bun:test";
import { AFTER_TIME_BUDGET_MS, checkAfter, HELD_TIME_BUDGET_MS, heldMatcher, MOVE_CAP, moveAside, peerEndOf, recordStart, verifyStart, type HeldMatcher, type StartRecord } from "../../src/fence/peer-folder-windows";
import { FakeWinFs } from "./win-fake-fs";

const ROOT = "C:\\Users\\me\\proj";
const Q = "C:\\Users\\me\\.moss\\quarantine";
const DENIES = [`${ROOT}\\**\\*.[gG][iI][tT]`, `${ROOT}\\**\\.[eE][nN][vV][rR][cC]`, `${ROOT}\\**\\.[vV][sS][cC][oO][dD][eE]`, `${ROOT}\\**\\.[cC][aA][rR][gG][oO]\\[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]`, "C:\\Users\\me\\.ssh"];

function world(): FakeWinFs {
  return new FakeWinFs()
    .mkdirp(Q)
    .file(`${ROOT}\\README.md`)
    .file(`${ROOT}\\.envrc`)
    .file(`${ROOT}\\repo\\.git\\HEAD`)
    .file(`${ROOT}\\repo\\.git\\hooks\\pre-commit.sample`)
    .file(`${ROOT}\\repo\\src\\main.ts`)
    .file(`${ROOT}\\docs\\guide.md`)
    .mkdirp("C:\\Users\\me\\elsewhere\\repo2\\.git");
}
const matcher = (): HeldMatcher => { const m = heldMatcher(ROOT, DENIES); if ("why" in m) throw new Error(m.why); return m; };
const start = (fs: FakeWinFs, lim = {}): StartRecord => { const s = recordStart(ROOT, matcher(), fs, lim); if ("why" in s) throw new Error(s.why); return s; };
const after = (s: StartRecord, fs: FakeWinFs, lim = {}) => checkAfter(s, { qdir: Q, fs, ...lim });

describe("the held patterns", () => {
  test("a pattern below the folder, one from above it, a two-name tail, and a literal held inside", () => {
    const m = matcher();
    expect(m.matches(["repo", ".git"])).toBe(true);
    expect(m.matches(["repo", ".GIT"])).toBe(true);
    expect(m.matches(["bare.git"])).toBe(true);
    expect(m.matches([".gitignore"])).toBe(false);
    expect(m.matches(["a", ".cargo", "credentials"])).toBe(true);
    expect(m.matches(["a", "credentials"])).toBe(false);
    const above = heldMatcher(ROOT, ["C:\\Users\\me\\**\\.[hH][uU][sS][kK][yY]", `${ROOT}\\keep.txt`]);
    if ("why" in above) throw new Error(above.why);
    expect(above.matches(["x", ".husky"])).toBe(true);
    expect(above.matches(["keep.txt"])).toBe(true);
  });

  test("a pattern that would hold the folder itself: no folder", () => {
    expect(heldMatcher("C:\\Users\\me\\x.git", ["C:\\Users\\me\\**\\*.[gG][iI][tT]"])).toEqual({ why: expect.stringContaining("itself") });
    expect(heldMatcher(ROOT, [ROOT])).toEqual({ why: expect.stringContaining("itself") });
  });
});

describe("the start record (§2.2)", () => {
  test("records the held entries (what the fence stamps), the links, and every folder it read", () => {
    const fs = world().link(`${ROOT}\\out`, "C:\\Users\\me\\elsewhere");
    const s = start(fs);
    expect([...s.stamped].sort()).toEqual([`${ROOT}\\.envrc`, `${ROOT}\\repo\\.git`].sort());
    expect(s.links.size).toBe(1);
    expect([...s.known.values()]).toEqual(expect.arrayContaining([ROOT, `${ROOT}\\repo`, `${ROOT}\\repo\\src`, `${ROOT}\\docs`]));
    // A held folder is listed but never walked (the stamp holds it whole), nor a link.
    expect([...s.known.values()].filter((p) => p.includes(".git\\") || p.endsWith("\\out"))).toEqual([]);
  });

  test("the walk can't finish (a folder can't be read): no folder", () => {
    const fs = world();
    fs.unlistable.add(`${ROOT}\\docs`.toLowerCase());
    expect(recordStart(ROOT, matcher(), fs)).toEqual({ why: expect.stringContaining("can't be read") });
  });

  test("an entry that changes while it is walked: no folder", () => {
    const fs = world();
    fs.unstatable.add(`${ROOT}\\repo\\.git`.toLowerCase());
    expect(recordStart(ROOT, matcher(), fs)).toEqual({ why: expect.stringContaining("changed") });
  });

  test("a folder on another volume inside it: no folder", () => {
    const fs = world().mkdirp(`${ROOT}\\mounted`, 99n);
    expect(recordStart(ROOT, matcher(), fs)).toEqual({ why: expect.stringContaining("another volume") });
  });

  test("the folder itself a link or gone: no folder", () => {
    const fs = new FakeWinFs().link(ROOT, "C:\\Users\\me\\elsewhere");
    expect(recordStart(ROOT, matcher(), fs)).toEqual({ why: expect.stringContaining("isn't a plain folder") });
  });

  test("past the budget, the folders not read are held whole, each by its identity; the root itself unread: no folder", () => {
    const fs = world();
    for (let i = 0; i < 6; i++) fs.file(`${ROOT}\\docs\\d${i}\\x.md`);
    const s = start(fs, { budget: 8 });
    expect(s.whole.size).toBeGreaterThan(0);
    for (const w of s.whole) expect(s.held.get(w)?.kind).toBe("folder");
    expect(recordStart(ROOT, matcher(), fs, { budget: 0 })).toEqual({ why: expect.stringContaining("more than MOSS can check") });
  });

  test("more records than the cap: no folder", () => {
    const fs = world();
    for (let i = 0; i < 5; i++) fs.file(`${ROOT}\\p${i}\\.envrc`);
    expect(recordStart(ROOT, matcher(), fs, { recordCap: 4 })).toEqual({ why: expect.stringContaining("at most 4") });
  });
});

describe("the after-walk (§2.3, §3)", () => {
  test("a clean run: nothing moved, nothing said", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\new.txt`).mkdirp(`${ROOT}\\build\\out`);
    expect(after(s, fs)).toEqual({ moved: [], notMoved: [], unchecked: [], said: [] });
  });

  test("the swap: ren repo repo-old && mkdir repo\\.git\\hooks: the planted .git goes, the person's is kept, and the folder is unchecked (a swap at a held path)", () => {
    const fs = world();
    const s = start(fs);
    const real = fs.idOf(`${ROOT}\\repo\\.git`);
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.file(`${ROOT}\\repo\\.git\\hooks\\pre-commit`);
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\repo\\.git`]);
    expect(fs.exists(`${ROOT}\\repo\\.git`)).toBe(false);
    expect(fs.idOf(`${ROOT}\\repo-old\\.git`)).toBe(real);
    expect(a.said).toContain(`moss: ${ROOT}\\repo was moved to ${ROOT}\\repo-old by the command`);
    // Its recorded path held another .git: the stamp may never have been on the person's (a rename racing the stamps).
    expect(a.unchecked).toEqual([expect.stringContaining("can't be trusted")]);
  });

  test("a held folder moved by the command with nothing at its old path: said as moved, its inside not walked, the folder not unchecked", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.file(`${ROOT}\\repo-old\\.git\\hooks\\new-by-the-person`);
    const a = after(s, fs);
    expect(a.moved).toEqual([]);
    expect(a.unchecked).toEqual([]);
    expect(a.said).toContain(`moss: ${ROOT}\\repo\\.git was moved to ${ROOT}\\repo-old\\.git by the command`);
  });

  test("the race: a held folder renamed between the record and the stamps, a decoy at its path: verifyStart refuses the launch", () => {
    const fs = world();
    const s = start(fs);
    expect(verifyStart(s, fs)).toBeUndefined();
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.mkdirp(`${ROOT}\\repo\\.git`);
    expect(verifyStart(s, fs)).toContain("changed before the command started");
    // A held file replaced, and a folder on the way swapped for a link, too.
    const f2 = world(); const s2 = start(f2);
    f2.remove(`${ROOT}\\.envrc`).file(`${ROOT}\\.envrc`);
    expect(verifyStart(s2, f2)).toContain(".envrc changed");
    const f3 = world(); const s3 = start(f3);
    f3.rename(`${ROOT}\\repo`, `${ROOT}\\repo-x`); f3.link(`${ROOT}\\repo`, `${ROOT}\\repo-x`);
    expect(verifyStart(s3, f3)).toContain("changed before the command started");
  });

  test("a held folder found moved with a decoy at its path and a new file inside: unchecked, never said clean", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.file(`${ROOT}\\repo-old\\.git\\hooks\\post-checkout`);
    fs.mkdirp(`${ROOT}\\repo\\.git`);
    const a = after(s, fs);
    expect(a.unchecked.join("\n")).toContain(`${ROOT}\\repo-old\\.git`);
  });

  test("the junction swap: the junction itself is moved aside, never what it points to", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.link(`${ROOT}\\repo`, "C:\\Users\\me\\elsewhere\\repo2");
    const a = after(s, fs);
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\repo`, "a link the command made"]]);
    expect(fs.exists("C:\\Users\\me\\elsewhere\\repo2\\.git")).toBe(true);
    expect(a.said).toContain(`moss: ${ROOT}\\repo\\.git was moved to ${ROOT}\\repo-old\\.git by the command`);
  });

  test("a junction planted where a folder was, whose move fails: the held original is never judged through it", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.link(`${ROOT}\\repo`, `${ROOT}\\repo-old`);
    fs.failRename.set(`${ROOT}\\repo`.toLowerCase(), "EPERM");
    const a = after(s, fs);
    // Through the junction `repo\.git` would read as the person's .git: it is never taken for a hard link and moved.
    expect(fs.exists(`${ROOT}\\repo-old\\.git`)).toBe(true);
    expect(a.notMoved.map((n) => n.path)).toEqual([`${ROOT}\\repo`]);
    expect(a.unchecked).toEqual(expect.arrayContaining([expect.stringContaining("couldn't be moved aside")]));
  });

  test("a held path with another identity: moved aside as replaced while held, said as a fence fault", () => {
    const fs = world();
    const s = start(fs);
    fs.remove(`${ROOT}\\.envrc`).file(`${ROOT}\\.envrc`);
    const a = after(s, fs);
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\.envrc`, "replaced while held"]]);
    expect(a.said.join("\n")).toContain("fence fault");
  });

  test("a hard link to a held file at a held name: the new name goes, the file stays", () => {
    const fs = world();
    const s = start(fs);
    fs.mkdirp(`${ROOT}\\sub`).hardlink(`${ROOT}\\sub\\.envrc`, `${ROOT}\\.envrc`);
    const a = after(s, fs);
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\sub\\.envrc`, `a hard link to ${ROOT}\\.envrc`]]);
    expect(fs.exists(`${ROOT}\\.envrc`)).toBe(true);
  });

  test("a hard link to a held file at an ordinary name (the probe: the deny doesn't refuse it): found by its link count, moved aside", () => {
    const fs = world();
    const s = start(fs);
    fs.hardlink(`${ROOT}\\docs\\h-held`, `${ROOT}\\.envrc`);
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\docs\\h-held`]);
    expect(fs.exists(`${ROOT}\\.envrc`)).toBe(true);
  });

  test("a hard link to a held file, then its folder renamed: the link count is read where the file is now, the other name goes", () => {
    const fs = world().file(`${ROOT}\\cfg\\.envrc`);
    const s = start(fs);
    fs.hardlink(`${ROOT}\\docs\\notes.txt`, `${ROOT}\\cfg\\.envrc`);
    fs.rename(`${ROOT}\\cfg`, `${ROOT}\\cfg2`);
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\docs\\notes.txt`]);
    expect(a.unchecked).toEqual([]);
  });

  test("a held file with a name the walk can't find (outside the folder and the temp folder): unchecked; a name in the temp folder counts as found", () => {
    const fs = world().file("C:\\Users\\me\\elsewhere\\x.txt");
    const s = start(fs);
    fs.hardlink("C:\\Users\\me\\elsewhere\\alias", `${ROOT}\\.envrc`);
    expect(after(s, fs).unchecked).toEqual([expect.stringContaining("names and only 1 were found")]);
    const f2 = world();
    const s2 = start(f2);
    const temp = "C:\\Users\\me\\AppData\\Local\\Temp\\p1";
    f2.mkdirp(temp).hardlink(`${temp}\\alias`, `${ROOT}\\.envrc`);
    expect(checkAfter(s2, { qdir: Q, fs: f2, tempRoot: temp }).unchecked).toEqual([]);
  });

  test("a hard link to a file INSIDE a held folder (mklink /H x repo\\.git\\HEAD): the new name is moved aside", () => {
    const fs = world();
    const s = start(fs);
    fs.hardlink(`${ROOT}\\x`, `${ROOT}\\repo\\.git\\HEAD`);
    const a = after(s, fs);
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\x`, `a hard link to ${ROOT}\\repo\\.git\\HEAD, a held name`]]);
    expect(fs.exists(`${ROOT}\\repo\\.git\\HEAD`)).toBe(true);
  });

  test("the person's own hard link from before the run stays; one more name for it, all names unheld in the folder, stays too", () => {
    const fs = world();
    fs.hardlink(`${ROOT}\\docs\\guide-copy.md`, `${ROOT}\\docs\\guide.md`);
    const s = start(fs);
    expect(after(s, fs).moved).toEqual([]);
    fs.hardlink(`${ROOT}\\third.md`, `${ROOT}\\docs\\guide.md`);
    const a = after(s, fs);
    expect(a.moved).toEqual([]);
    expect(a.unchecked).toEqual([]);
  });

  test("a hard link to the person's own file (mklink /H x README.md): the command could write README.md anyway, so both stay", () => {
    const fs = world();
    const s = start(fs);
    fs.hardlink(`${ROOT}\\x`, `${ROOT}\\README.md`);
    expect(after(s, fs).moved).toEqual([]);
    expect(fs.exists(`${ROOT}\\x`)).toBe(true);
  });

  test("a package store in the tree: 200 new files hard-linked to each other stay; one more name for the held .envrc still goes", () => {
    const fs = world();
    const s = start(fs);
    fs.mkdirp(`${ROOT}\\node_modules\\pkg`);
    for (let i = 0; i < 200; i++) fs.file(`${ROOT}\\store\\f${i}`).hardlink(`${ROOT}\\node_modules\\pkg\\f${i}`, `${ROOT}\\store\\f${i}`);
    fs.hardlink(`${ROOT}\\node_modules\\pkg\\env`, `${ROOT}\\.envrc`);
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\node_modules\\pkg\\env`]);
    expect(a.unchecked).toEqual([]);
    expect(fs.exists(`${ROOT}\\node_modules\\pkg\\f199`) && fs.exists(`${ROOT}\\store\\f199`)).toBe(true);
  });

  test("a new name whose other name is outside the folder goes; names that can't be read, or fewer than the link count, fail closed", () => {
    const fs = world().file("C:\\Users\\me\\elsewhere\\x.txt");
    const s = start(fs);
    fs.hardlink(`${ROOT}\\out-alias`, "C:\\Users\\me\\elsewhere\\x.txt");
    fs.file(`${ROOT}\\a1`).hardlink(`${ROOT}\\a2`, `${ROOT}\\a1`);
    fs.unnamed.add(`${ROOT}\\a1`.toLowerCase());
    const a = after(s, fs);
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([
      [`${ROOT}\\out-alias`, "a hard link to C:\\Users\\me\\elsewhere\\x.txt, outside the folder"],
      [`${ROOT}\\a1`, "a file the command gave another name (a hard link) whose names MOSS couldn't read"],
    ]);
    // a2 is left: its names (a1, a2) are both in the folder and unheld; a1's couldn't be read, so a1 went (fail closed).
    // A name list shorter than the link count: both new names go.
    const f2 = world(); const s2 = start(f2);
    f2.file(`${ROOT}\\b1`).hardlink(`${ROOT}\\b2`, `${ROOT}\\b1`);
    const short = { lstat: (p: string) => f2.lstat(p), list: (d: string) => f2.list(d), rename: (a: string, b: string) => f2.rename(a, b), mkdir: (p: string) => f2.mkdir(p), names: (p: string) => [p] };
    expect(checkAfter(s2, { qdir: Q, fs: short }).moved.map((m) => m.path).sort()).toEqual([`${ROOT}\\b1`, `${ROOT}\\b2`]);
  });

  // The reviewer's case at a cap of 50 (cap + 1 junctions, then the held names): the same code as at MOVE_CAP's 10,000, which
  // the in-memory file system walks in about a minute.
  // The security reviewer's item 1: a hard link judged by the file's identity first, and its names against the root's final
  // path. `moveCap: 0` proves each is moved first and uncounted (a bulk move would be refused at once).
  const startAt = (root: string, fs: FakeWinFs): StartRecord => {
    const m = heldMatcher(root, [`${root}\\**\\*.[gG][iI][tT]`, `${root}\\**\\.[eE][nN][vV][rR][cC]`]);
    if ("why" in m) throw new Error(m.why);
    const r = recordStart(root, m, fs);
    if ("why" in r) throw new Error(r.why);
    return r;
  };
  const REAL = "C:\\Users\\me\\real\\proj";
  const realWorld = () => new FakeWinFs().mkdirp(Q).file(`${REAL}\\.envrc`).file(`${REAL}\\repo\\.git\\HEAD`).file(`${REAL}\\src\\a.ts`);

  test("a folder granted through a junction: other names come back on the real path; held ones go first, in-tree ones stay", () => {
    const fs = realWorld().link("C:\\Users\\me\\jl", "C:\\Users\\me\\real");
    const root = "C:\\Users\\me\\jl\\proj";
    const s = startAt(root, fs);
    expect(s.final).toBe(REAL);
    fs.hardlink(`${REAL}\\x-head`, `${REAL}\\repo\\.git\\HEAD`);
    fs.hardlink(`${REAL}\\x-env`, `${REAL}\\.envrc`);
    fs.hardlink(`${REAL}\\src\\b.ts`, `${REAL}\\src\\a.ts`);
    const a = checkAfter(s, { qdir: Q, fs, moveCap: 0 });
    expect(a.moved.map((m) => [m.path, m.why]).sort()).toEqual([
      [`${root}\\x-env`, `a hard link to ${root}\\.envrc`],
      [`${root}\\x-head`, `a hard link to ${REAL}\\repo\\.git\\HEAD, a held name`],
    ]);
    expect(a.unchecked).toEqual([]);
    expect(fs.exists(`${REAL}\\src\\b.ts`)).toBe(true);
  });

  test("a folder granted by its 8.3 spelling: the names (long) are matched against the final path", () => {
    const fs = realWorld().short("C:\\Users\\me\\real\\PROJ~1", REAL);
    const root = "C:\\Users\\me\\real\\PROJ~1";
    const s = startAt(root, fs);
    expect(s.final).toBe(REAL);
    fs.hardlink(`${REAL}\\x-head`, `${REAL}\\repo\\.git\\HEAD`);
    fs.hardlink(`${REAL}\\src\\b.ts`, `${REAL}\\src\\a.ts`);
    const a = checkAfter(s, { qdir: Q, fs, moveCap: 0 });
    expect(a.moved.map((m) => m.path)).toEqual([`${root}\\x-head`]);
    expect(a.unchecked).toEqual([]);
    expect(fs.exists(`${REAL}\\src\\b.ts`)).toBe(true);
  });

  test("a held folder renamed during the run (.git to g2): a new name for a file in it is held by the folder's identity", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(`${ROOT}\\repo\\.git`, `${ROOT}\\repo\\g2`);
    fs.hardlink(`${ROOT}\\x`, `${ROOT}\\repo\\g2\\hooks\\pre-commit.sample`);
    const a = checkAfter(s, { qdir: Q, fs, moveCap: 0 });
    expect(a.moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\x`, `a hard link to ${ROOT}\\repo\\g2\\hooks\\pre-commit.sample, in ${ROOT}\\repo\\.git (held, now at ${ROOT}\\repo\\g2)`]]);
    expect(a.unchecked).toEqual([]);
  });

  // The security reviewer's item 3: the uncounted kinds have a time budget instead of a cap.
  // The time budget (the security reviewer's blocker): the walk's deadline stops the walk and the BULK moves; what is held
  // and was found before it is still moved, under the held moves' own bound.
  test("the clock past the budget during the walk: a held match already found is still moved, a bulk entry is not", () => {
    expect([AFTER_TIME_BUDGET_MS, HELD_TIME_BUDGET_MS]).toEqual([120_000, 600_000]);
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\.vscode\\tasks.json`).link(`${ROOT}\\jx`, "C:\\Users\\me\\elsewhere").file(`${ROOT}\\deep\\a\\b\\.envrc`);
    // The first two reads of the clock are inside the budget (the start, the root's read); every one after is past it.
    let calls = 0;
    const a = checkAfter(s, { qdir: Q, fs, timeBudgetMs: 100, heldTimeBudgetMs: 10_000, now: () => (++calls > 2 ? 1_000 : 0) });
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\.vscode`]);
    expect(fs.exists(`${ROOT}\\jx`)).toBe(true); // bulk, not moved past the deadline
    expect(fs.exists(`${ROOT}\\deep\\a\\b\\.envrc`)).toBe(true); // never reached: the folder goes unchecked
    expect(a.unchecked).toEqual([expect.stringContaining("took longer than 0 s")]);
  });

  test("past the held moves' own bound too: nothing more is moved, and that is said", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\.vscode\\tasks.json`);
    let calls = 0;
    const a = checkAfter(s, { qdir: Q, fs, timeBudgetMs: 100, heldTimeBudgetMs: 500, now: () => (++calls > 2 ? 1_000 : 0) });
    expect(a.moved).toEqual([]);
    expect(fs.exists(`${ROOT}\\.vscode`)).toBe(true);
    expect(a.unchecked).toEqual([expect.stringContaining("took longer than 0 s"), expect.stringContaining("moving aside what the command made at held names")]);
  });

  test("cap + 1 junctions, then a planted hook and .vscode\\tasks.json: the held names go first and never count against the cap", () => {
    const CAP = 50;
    expect(MOVE_CAP).toBe(10_000);
    const fs = world();
    const s = start(fs);
    for (let i = 0; i <= CAP; i++) fs.link(`${ROOT}\\j${i}`, "C:\\Users\\me\\elsewhere");
    fs.file(`${ROOT}\\sub\\.git\\hooks\\post-checkout`).file(`${ROOT}\\.vscode\\tasks.json`);
    const a = after(s, fs, { moveCap: CAP });
    expect(fs.exists(`${ROOT}\\sub\\.git`)).toBe(false);
    expect(fs.exists(`${ROOT}\\.vscode\\tasks.json`)).toBe(false);
    expect(a.moved.filter((m) => !m.why.startsWith("a link the command made")).map((m) => m.path).sort()).toEqual([`${ROOT}\\.vscode`, `${ROOT}\\sub\\.git`]);
    expect(a.moved.length).toBe(CAP + 2);
    expect(a.unchecked).toEqual([expect.stringContaining(`more than ${CAP} entries to move aside`)]);
  });

  test("past the move cap: the folder goes on the unchecked list and moving stops", () => {
    const fs = world();
    const s = start(fs);
    for (let i = 0; i < 8; i++) fs.link(`${ROOT}\\j${i}`, "C:\\Users\\me\\elsewhere");
    const a = after(s, fs, { moveCap: 3 });
    expect(a.moved.length).toBe(3);
    expect(a.unchecked).toEqual([expect.stringContaining("more than 3 entries to move aside")]);
  });

  test("what is moved aside is closed to other accounts; a close that fails leaves the folder unchecked", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\new\\.envrc`);
    const closedAt: string[] = [];
    const a = checkAfter(s, { qdir: Q, fs, close: (to) => { closedAt.push(to); return undefined; } });
    expect(closedAt).toEqual([a.moved[0]!.to]);
    expect(a.unchecked).toEqual([]);
    const f2 = world(); const s2 = start(f2); f2.file(`${ROOT}\\new\\.envrc`);
    expect(checkAfter(s2, { qdir: Q, fs: f2, close: () => "access denied" }).unchecked).toEqual([expect.stringContaining("couldn't be closed to other accounts: access denied")]);
  });

  test("a hard link at a held name to a file from outside: a new match, moved aside", () => {
    const fs = world().file("C:\\Users\\me\\outside.txt");
    const s = start(fs);
    fs.hardlink(`${ROOT}\\docs\\.envrc`, "C:\\Users\\me\\outside.txt");
    expect(after(s, fs).moved.map((m) => [m.path, m.why])).toEqual([[`${ROOT}\\docs\\.envrc`, "a held name the command made"]]);
  });

  test("new matches go shallowest first: a planted folder goes whole", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\docs\\.vscode\\tasks.json`).file(`${ROOT}\\docs\\.vscode\\x\\.envrc`).file(`${ROOT}\\new\\.cargo\\credentials`);
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path).sort()).toEqual([`${ROOT}\\docs\\.vscode`, `${ROOT}\\new\\.cargo\\credentials`].sort());
  });

  test("a known folder renamed (ren docs docs2) past a small budget: said as moved, left in place, contents kept", () => {
    const fs = world();
    for (let i = 0; i < 6; i++) fs.file(`${ROOT}\\docs\\f${i}.md`);
    const s = start(fs);
    fs.rename(`${ROOT}\\docs`, `${ROOT}\\docs2`);
    const a = after(s, fs, { budget: 1 });
    expect(a.moved).toEqual([]);
    expect(a.said).toContain(`moss: ${ROOT}\\docs was moved to ${ROOT}\\docs2 by the command`);
    expect(fs.exists(`${ROOT}\\docs2\\f5.md`)).toBe(true);
  });

  test("more than the budget in new folders: the unread new folder goes whole, its planted hook with it", () => {
    const fs = world();
    const s = start(fs);
    for (let i = 0; i < 10; i++) fs.file(`${ROOT}\\gen\\a${i}.txt`);
    fs.file(`${ROOT}\\gen\\deep\\.git\\hooks\\post-checkout`);
    const a = after(s, fs, { budget: 3 });
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\gen\\deep`]);
    expect(fs.exists(`${ROOT}\\gen\\deep`)).toBe(false);
    expect(a.unchecked).toEqual([]);
  });

  test("past the known folders' ceiling: the person's folders stay, and the folder goes on the unchecked list", () => {
    const fs = world();
    const s = start(fs);
    for (let i = 0; i < 10; i++) fs.file(`${ROOT}\\docs\\n${i}.md`);
    const a = after(s, fs, { knownCeiling: 5 });
    expect(a.moved).toEqual([]);
    expect(fs.exists(`${ROOT}\\docs\\guide.md`)).toBe(true);
    expect(a.unchecked).toEqual([expect.stringContaining("holds more than MOSS checks")]);
  });

  test("a new folder closed to the person goes whole; a known folder that can't be read leaves it unchecked", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\closed\\.git\\config`);
    fs.unlistable.add(`${ROOT}\\closed`.toLowerCase());
    fs.unlistable.add(`${ROOT}\\docs`.toLowerCase());
    const a = after(s, fs);
    expect(a.moved.map((m) => m.path)).toEqual([`${ROOT}\\closed`]);
    expect(a.unchecked).toEqual([expect.stringContaining("docs couldn't be read")]);
  });

  test("an entry whose identity can't be read after the run: unchecked", () => {
    const fs = world();
    const s = start(fs);
    fs.file(`${ROOT}\\x\\.envrc`);
    fs.unstatable.add(`${ROOT}\\x\\.envrc`.toLowerCase());
    expect(after(s, fs).unchecked).toEqual([expect.stringContaining("changed")]);
  });

  test("the folder itself moved or replaced: unchecked, nothing moved", () => {
    const fs = world();
    const s = start(fs);
    fs.rename(ROOT, "C:\\Users\\me\\gone");
    fs.mkdirp(ROOT);
    expect(after(s, fs)).toEqual({ moved: [], notMoved: [], unchecked: [expect.stringContaining("itself was moved")], said: [] });
  });

  test("a held entry moved into the call's temp folder is moved to the quarantine, never left to be deleted with it", () => {
    const fs = world();
    const s = start(fs);
    const temp = "C:\\Users\\me\\AppData\\Local\\Temp\\moss-peer-x\\peer-1";
    fs.mkdirp(temp);
    const id = fs.idOf(`${ROOT}\\repo\\.git`);
    fs.rename(`${ROOT}\\repo`, `${temp}\\repo`);
    const a = checkAfter(s, { qdir: Q, fs, tempRoot: temp });
    expect(a.moved.map((m) => m.path)).toEqual([`${temp}\\repo\\.git`]);
    expect(fs.idOf(a.moved[0]!.to)).toBe(id);
  });

  test("a folder held whole, moved by a rename above it: said as moved, never walked, the person's repos inside it untouched", () => {
    const fs = world();
    for (let i = 0; i < 6; i++) fs.file(`${ROOT}\\docs\\d${i}\\x.md`);
    fs.file(`${ROOT}\\docs\\d5\\inner\\.git\\HEAD`);
    const s = start(fs, { budget: 8 });
    const whole = [...s.whole].map((w) => s.held.get(w)!.path).filter((w) => w.startsWith(`${ROOT}\\docs\\`));
    expect(whole.length).toBeGreaterThan(0);
    fs.rename(`${ROOT}\\docs`, `${ROOT}\\docs-moved`);
    const a = after(s, fs);
    expect(a.moved).toEqual([]);
    expect(a.unchecked).toEqual([]);
    for (const w of whole) expect(a.said).toContain(`moss: ${w} was moved to ${w.replace("\\docs\\", "\\docs-moved\\")} by the command`);
    expect(fs.exists(`${ROOT}\\docs-moved\\d5\\inner\\.git\\HEAD`)).toBe(true);
  });

  test("a held entry that is simply gone is said", () => {
    const fs = world();
    const s = start(fs);
    fs.remove(`${ROOT}\\repo`);
    expect(after(s, fs).said).toContain(`moss: ${ROOT}\\repo\\.git is no longer in ${ROOT} after the command`);
  });

  test("a folder held whole at the start, replaced: unchecked", () => {
    const fs = world();
    for (let i = 0; i < 6; i++) fs.file(`${ROOT}\\docs\\d${i}\\x.md`);
    const s = start(fs, { budget: 8 });
    const w = [...s.whole][0]!;
    const path = s.held.get(w)!.path;
    fs.remove(path).mkdirp(path);
    const a = after(s, fs);
    expect(a.unchecked.join("\n") + a.moved.map((m) => m.path).join("\n")).toContain(path);
  });
});

describe("the move aside (§3b)", () => {
  test("one rename into the quarantine, the identity kept", () => {
    const fs = world();
    const id = fs.idOf(`${ROOT}\\README.md`);
    const r = moveAside(`${ROOT}\\README.md`, id, { root: ROOT, qdir: Q, fs });
    expect("to" in r && fs.idOf(r.to)).toBe(id);
  });
  test("never through a link on the way, never when it changed, never across volumes, never over a name in the quarantine", () => {
    const fs = world().link(`${ROOT}\\via`, `${ROOT}\\docs`);
    expect(moveAside(`${ROOT}\\via\\guide.md`, fs.idOf(`${ROOT}\\docs\\guide.md`), { root: ROOT, qdir: Q, fs })).toEqual({ why: expect.stringContaining("a link") });
    expect(moveAside(`${ROOT}\\README.md`, "7:1", { root: ROOT, qdir: Q, fs })).toEqual({ why: "it changed after the check" });
    fs.failRename.set(`${ROOT}\\README.md`.toLowerCase(), "EXDEV");
    expect(moveAside(`${ROOT}\\README.md`, fs.idOf(`${ROOT}\\README.md`), { root: ROOT, qdir: Q, fs })).toEqual({ why: "the quarantine is on another volume" });
    const gone = world().remove(Q);
    expect(moveAside(`${ROOT}\\README.md`, gone.idOf(`${ROOT}\\README.md`), { root: ROOT, qdir: Q, fs: gone })).toEqual({ why: expect.stringContaining("isn't a plain folder") });
  });
  test("the pool account's own planted folder and a name collision in the quarantine", () => {
    const fs = world().file(`${ROOT}\\.vscode\\tasks.json`);
    const r1 = moveAside(`${ROOT}\\.vscode`, fs.idOf(`${ROOT}\\.vscode`), { root: ROOT, qdir: Q, fs });
    fs.file(`${ROOT}\\.vscode\\tasks.json`);
    const r2 = moveAside(`${ROOT}\\.vscode`, fs.idOf(`${ROOT}\\.vscode`), { root: ROOT, qdir: Q, fs });
    expect("to" in r1 && "to" in r2 && r1.to !== r2.to).toBe(true);
  });
});

describe("what the bot reads", () => {
  test("moved, said and left lines in the note; the unchecked folder and what wasn't moved as end problems", () => {
    const e = peerEndOf(ROOT, { moved: [{ path: "a", why: "w", to: "q" }], notMoved: [{ path: "b", why: "x" }], unchecked: ["c"], said: ["moss: d"] });
    expect(e.note).toContain("a (w) was moved aside into this environment's quarantine");
    expect(e.note).not.toContain("into q\n");
    expect(e.note).toContain("couldn't fully check");
    expect(e.endProblems).toEqual({ unswept: [{ root: ROOT, why: "c" }], notMoved: [{ path: "b", why: "x" }] });
    expect(peerEndOf(ROOT, { moved: [], notMoved: [], unchecked: [], said: [] })).toEqual({});
  });
});
