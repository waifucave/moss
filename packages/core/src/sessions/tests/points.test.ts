// A coding session's files gone back to how they were before a message (`session.goBack`): only files change, what would be lost is said
// first, and going back can itself be undone. Throwaway repositories only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BEFORE, FolderPoints, type PointsRoom } from "../work/points";

setDefaultTimeout(60_000);

const temps: string[] = [];
afterEach(() => { for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgSign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();

function setup(repo = true, keepMs?: number, room?: PointsRoom) {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "moss-points-")));
  temps.push(at);
  const [home, userHome] = [join(at, "moss"), join(at, "user")];
  const dir = join(userHome, "app");
  mkdirSync(dir, { recursive: true });
  mkdirSync(home);
  const write = (name: string, text: string) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), text); };
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
  write("a.txt", "one\ntwo\n");
  write(".gitignore", "kept/\n");
  if (repo) { git(dir, "init", "-q", "-b", "main"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first"); }
  let now = 1_000;
  const back: string[] = [];
  const points = new FolderPoints({ home, userHome, now: () => ++now, ...(keepMs === undefined ? {} : { keepMs }), ...(room === undefined ? {} : { room }), wentBack: (s) => back.push(s) });
  const objects = join(home, "run", "points", "s_1", "objects");
  /** What the session's points take, and in how many objects. */
  const takes = () => { const all = readdirSync(objects, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()); return { files: all.length, bytes: all.reduce((n, e) => n + statSync(join(e.parentPath, e.name)).size, 0) }; };
  return { dir, write, read, points, back, userHome, takes };
}

test("the list and shutdown wait for the newest requested point even if two answers finish together", async () => {
  const { dir, points } = setup();
  const held = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const keep = points.keep.bind(points);
  points.keep = async (id, folder, text) => { await held[Number(text)]!.promise; await keep(id, folder, text); };
  points.begin("s_1", dir, "0");
  const first = points.reading("s_1");
  points.begin("s_1", dir, "1");
  const second = points.reading("s_1");
  let closed = false, listed = false;
  const finish = points.finishReadings().then(() => { closed = true; });
  const list = points.list("s_1", dir).then(items => { listed = true; return items; });
  held[0]!.resolve();
  await first;
  expect(points.reading("s_1")).toBe(second);
  expect([closed, listed]).toEqual([false, false]);
  held[1]!.resolve();
  await finish;
  expect((await list)?.map(item => item.text)).toEqual(["1", "0"]);
  expect(points.reading("s_1")).toBeUndefined();
});

test("a point in a linked worktree keeps literal names, additions and deletions without changing either index", async () => {
  const s = setup();
  const tree = join(s.userHome, "linked");
  git(s.dir, "worktree", "add", "-q", "-b", "other", tree);
  const file = join(tree, "a [1].txt");
  writeFileSync(file, "first");
  rmSync(join(tree, "a.txt"));
  const before = git(tree, "write-tree");
  await s.points.keep("s_1", tree, "One change");
  const [point] = (await s.points.list("s_1", tree))!;
  writeFileSync(file, "second");
  writeFileSync(join(tree, "a.txt"), "back");
  const look = await s.points.look("s_1", tree, point!.id);
  expect(look.total).toBe(2);
  await s.points.back("s_1", tree, point!.id, look.now);
  expect(readFileSync(file, "utf8")).toBe("first");
  expect(existsSync(join(tree, "a.txt"))).toBe(false);
  expect([git(tree, "write-tree"), git(s.dir, "write-tree")]).toEqual([before, before]);
  expect(s.read("a.txt")).toBe("one\ntwo\n");
});

test("the two file scans keep the very same tree as the single scan through edits, renames, deletes and new files", async () => {
  const s = setup();
  const split = new FolderPoints({ ...s.points.deps, parallelIndexBytes: 0 });
  const tree = (id: string) => {
    const points = JSON.parse(readFileSync(join(s.points.deps.home, "run", "points", id, "points.json"), "utf8")) as { tree: string }[];
    return points.map(p => p.tree);
  };
  s.write("staged.txt", "for later");
  git(s.dir, "add", "staged.txt");
  const staged = git(s.dir, "write-tree");
  const keep = async () => {
    await s.points.keep("single", s.dir, "Keep");
    await split.keep("split", s.dir, "Keep");
    expect(tree("split")).toEqual(tree("single"));
  };
  await keep();
  s.write("a.txt", "revised");
  s.write("new/one [2].txt", "new");
  s.write("kept/ignored.txt", "ignored");
  rmSync(join(s.dir, "staged.txt"));
  await keep();
  rmSync(join(s.dir, "new/one [2].txt"));
  s.write("other.txt", "new");
  await keep();
  await keep();
  expect(new Set(tree("split")).size).toBe(3);
  expect(git(s.dir, "write-tree")).toBe(staged);
});

test("the files go back to before a message: changed ones, new ones and removed ones; what git ignores and git's own state stay", async () => {
  const s = setup();
  s.write("draft.txt", "not committed");
  git(s.dir, "add", "draft.txt");
  await s.points.keep("s_1", s.dir, "Rename it\nand more");
  s.write("a.txt", "one\nTWO\nthree\n");
  s.write("new/b.txt", "b\n");
  rmSync(join(s.dir, "draft.txt"));
  s.write("kept/log", "x");
  const [point] = (await s.points.list("s_1", s.dir))!;
  expect(point).toMatchObject({ text: "Rename it" });
  const staged = git(s.dir, "diff", "--cached", "--name-only");
  const look = await s.points.look("s_1", s.dir, point!.id);
  expect(look.files).toEqual([
    { path: "a.txt", what: "changes", added: 1, removed: 2 }, { path: "draft.txt", what: "comes-back", added: 1, removed: 0 }, { path: "new/b.txt", what: "goes", added: 0, removed: 1 },
  ]);
  expect(s.read("a.txt")).toBe("one\nTWO\nthree\n");
  expect(await s.points.back("s_1", s.dir, point!.id, look.now)).toEqual({ files: 3 });
  expect([s.read("a.txt"), s.read("draft.txt"), s.read("kept/log"), existsSync(join(s.dir, "new"))]).toEqual(["one\ntwo\n", "not committed", "x", false]);
  expect([git(s.dir, "diff", "--cached", "--name-only"), git(s.dir, "log", "--format=%s"), git(s.dir, "branch", "--show-current")]).toEqual([staged, "first", "main"]);
  expect(s.back).toEqual(["s_1"]);
});

test("what git ignored at the message stays, though it no longer does: neither counted nor removed, and going back can be undone", async () => {
  const s = setup();
  s.write(".gitignore", "kept/\n.env\n/out/\n");
  s.write("sub/.gitignore", "*.log\n");
  s.write(".env", "PLACE=garden\n");
  await s.points.keep("s_1", s.dir, "Tidy the ignore file");
  s.write(".gitignore", "kept/\n");
  rmSync(join(s.dir, "sub/.gitignore"));
  s.write("out/page.html", "built");
  s.write("sub/a.log", "line");
  s.write("new.txt", "new\n");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  const look = await s.points.look("s_1", s.dir, point);
  expect(look.files.map((f) => [f.path, f.what])).toEqual([[".gitignore", "changes"], ["new.txt", "goes"], ["sub/.gitignore", "comes-back"]]);
  expect(await s.points.back("s_1", s.dir, point, look.now)).toEqual({ files: 3 });
  const kept = () => [s.read(".env"), s.read("out/page.html"), s.read("sub/a.log")];
  expect([s.read(".gitignore"), s.read("new.txt"), ...kept()]).toEqual(["kept/\n.env\n/out/\n", undefined, "PLACE=garden\n", "built", "line"]);
  // What changes in them since is theirs alone, back and forth.
  s.write(".env", "PLACE=house\n");
  const before = (await s.points.list("s_1", s.dir))![0]!.id;
  const again = await s.points.look("s_1", s.dir, before);
  expect(again.files.map((f) => f.path)).toEqual([".gitignore", "new.txt", "sub/.gitignore"]);
  await s.points.back("s_1", s.dir, before, again.now);
  expect([s.read(".gitignore"), s.read("new.txt"), ...kept()]).toEqual(["kept/\n", "new\n", "PLACE=house\n", "built", "line"]);
});

test("a large file git ignored at the message isn't named either", async () => {
  const s = setup(true, undefined, { large: 1_000, atOnce: 10_000, total: 100_000 });
  s.write(".gitignore", "out/\n");
  await s.points.keep("s_1", s.dir, "Build it");
  s.write(".gitignore", "");
  s.write("out/big.bin", "x".repeat(2_000));
  const look = await s.points.look("s_1", s.dir, (await s.points.list("s_1", s.dir))![0]!.id);
  expect([look.files.map((f) => f.path), look.large, look.largeTotal]).toEqual([[".gitignore"], [], 0]);
});

test("the way round: a file the point has and git ignores now goes back when its words are kept, and is never written over when they aren't", async () => {
  const s = setup();
  s.write("notes.txt", "then\n");
  s.write("local.txt", "then\n");
  await s.points.keep("s_1", s.dir, "Ignore them");
  // One changed and ignored since: today's words are read, and kept before going back.
  s.write("notes.txt", "now\n");
  // The other was gone at a reading, and came again once it was ignored: no point has today's words.
  rmSync(join(s.dir, "local.txt"));
  await s.points.settle("s_1", s.dir);
  s.write(".gitignore", "kept/\nnotes.txt\nlocal.txt\n");
  s.write("local.txt", "mine\n");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  const look = await s.points.look("s_1", s.dir, point);
  expect(look.files.map((f) => [f.path, f.what])).toEqual([[".gitignore", "changes"], ["notes.txt", "changes"]]);
  await s.points.back("s_1", s.dir, point, look.now);
  expect([s.read(".gitignore"), s.read("notes.txt"), s.read("local.txt")]).toEqual(["kept/\n", "then\n", "mine\n"]);
  const before = (await s.points.list("s_1", s.dir))![0]!.id;
  await s.points.back("s_1", s.dir, before, (await s.points.look("s_1", s.dir, before)).now);
  expect(s.read("notes.txt")).toBe("now\n");
});

test("a file made again with its name in other letters goes back to its name of then, and forth again; a folder's name too", async () => {
  // On a disk that ignores case both names are one file; on another they are two, and the same comes of it.
  for (const [was, is] of [["readme.md", "README.md"], ["README.md", "readme.md"], ["docs/page.md", "Docs/page.md"], ["Docs/page.md", "docs/page.md"]] as const) {
    const s = setup();
    const names = () => { const all = readdirSync(s.dir, { recursive: true }).map((f) => String(f).replace(/\\/g, "/")); return [was, is].map((n) => all.includes(n)); };
    s.write(was, "then\n");
    await s.points.keep("s_1", s.dir, "Write it again");
    rmSync(join(s.dir, was.split("/")[0]!), { recursive: true });
    await s.points.settle("s_1", s.dir);
    s.write(is, "now\n");
    const point = (await s.points.list("s_1", s.dir))![0]!.id;
    const look = await s.points.look("s_1", s.dir, point);
    expect(look.files.map((f) => [f.path, f.what]).sort()).toEqual([[is, "goes"], [was, "comes-back"]].sort());
    await s.points.back("s_1", s.dir, point, look.now);
    expect([names(), s.read(was)]).toEqual([[true, false], "then\n"]);
    const before = (await s.points.list("s_1", s.dir))![0]!.id;
    await s.points.back("s_1", s.dir, before, (await s.points.look("s_1", s.dir, before)).now);
    expect([names(), s.read(is)]).toEqual([[false, true], "now\n"]);
  }
});

test("going back can be undone: the files as they were are a point of their own", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Change it");
  s.write("a.txt", "changed\n");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  await s.points.back("s_1", s.dir, point, (await s.points.look("s_1", s.dir, point)).now);
  const before = (await s.points.list("s_1", s.dir))![0]!;
  expect(before.text).toBe(BEFORE);
  await s.points.back("s_1", s.dir, before.id, (await s.points.look("s_1", s.dir, before.id)).now);
  expect(s.read("a.txt")).toBe("changed\n");
});

test("a file changed after the person looked: nothing is done", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Change it");
  s.write("a.txt", "changed\n");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  const { now } = await s.points.look("s_1", s.dir, point);
  s.write("a.txt", "changed again\n");
  await expect(s.points.back("s_1", s.dir, point, now)).rejects.toThrow("look again");
  expect(s.read("a.txt")).toBe("changed again\n");
});

test("what changed after the agent's turn is marked, whoever wrote it", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Change it");
  s.write("a.txt", "the agent's\n");
  s.write("both.txt", "the agent's\n");
  await s.points.settle("s_1", s.dir);
  s.write("both.txt", "the agent's\nand mine\n");
  s.write("mine.txt", "mine\n");
  await s.points.keep("s_1", s.dir, "And the rest");
  await s.points.settle("s_1", s.dir);
  s.write("later.txt", "mine too\n");
  const [last, first] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, first!.id);
  expect(look.files.map((f) => [f.path, f.after === true])).toEqual([["a.txt", false], ["both.txt", true], ["later.txt", true], ["mine.txt", true]]);
  expect(look.after).toBe(3);
  expect((await s.points.look("s_1", s.dir, last!.id)).files.map((f) => [f.path, f.after])).toEqual([["later.txt", true]]);
});

test("commits made since stay, and the files still go back", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Commit it");
  s.write("a.txt", "committed\n");
  git(s.dir, "commit", "-qam", "second");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  await s.points.back("s_1", s.dir, point, (await s.points.look("s_1", s.dir, point)).now);
  expect([s.read("a.txt"), git(s.dir, "log", "--format=%s")]).toEqual(["one\ntwo\n", "second\nfirst"]);
});

test("a folder without git keeps none, nor does one whose repository is the whole home", async () => {
  const s = setup(false);
  await s.points.keep("s_1", s.dir, "Hello");
  expect(await s.points.list("s_1", s.dir)).toBeUndefined();
  git(s.userHome, "init", "-q");
  await s.points.keep("s_1", s.dir, "Hello");
  expect(await s.points.list("s_1", s.dir)).toBeUndefined();
});

test("one session's points aren't another's, and a point that isn't there is said as such", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Hello");
  expect(await s.points.list("s_2", s.dir)).toEqual([]);
  await expect(s.points.look("s_2", s.dir, "p1")).rejects.toThrow("aren't kept any more");
});

test("a folder that takes too long to read has no point, and the next message doesn't wait for it", async () => {
  const s = setup(true, 0);
  await s.points.keep("s_1", s.dir, "Hello");
  expect(await s.points.list("s_1", s.dir)).toEqual([]);
  const began = performance.now();
  await s.points.keep("s_1", s.dir, "Again");
  expect(performance.now() - began).toBeLessThan(5);
});

test("a lock left by a reading that was stopped is no obstacle", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Hello");
  writeFileSync(join(s.dir, "..", "..", "moss", "run", "points", "s_1", "index-timed.lock"), "");
  await s.points.keep("s_1", s.dir, "Again");
  expect((await s.points.list("s_1", s.dir))!.map((p) => p.text)).toEqual(["Again", "Hello"]);
});

/** Words that don't shrink. */
const noise = (kb: number) => randomBytes(kb * 512).toString("hex");
const ROOM: PointsRoom = { large: 200 * 1024, atOnce: 400 * 1024, total: 1024 * 1024 };

test("a file over the bound isn't kept: it stays as it is when the files go back, and the look names it once it changed", async () => {
  const s = setup(true, undefined, ROOM);
  s.write("movie.bin", noise(300));
  await s.points.keep("s_1", s.dir, "Cut it");
  expect(s.takes().bytes).toBeLessThan(20 * 1024);
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  s.write("a.txt", "changed\n");
  expect(await s.points.look("s_1", s.dir, point)).toMatchObject({ large: [], largeTotal: 0, total: 1 });
  // Shorter now, so it would be kept: still never taken for one made since.
  s.write("movie.bin", "short");
  s.write("other.bin", noise(300));
  const look = await s.points.look("s_1", s.dir, point);
  expect(look).toMatchObject({ large: ["movie.bin", "other.bin"], largeTotal: 2, files: [{ path: "a.txt" }], total: 1 });
  await s.points.back("s_1", s.dir, point, look.now);
  expect([s.read("a.txt"), s.read("movie.bin"), s.read("other.bin")?.length]).toEqual(["one\ntwo\n", "short", 300 * 1024]);
});

test("a large file the repository holds already costs nothing and goes back as any other", async () => {
  const s = setup(true, undefined, ROOM);
  const [one, two] = [noise(300), noise(300)];
  s.write("art.bin", one);
  git(s.dir, "add", "-A"); git(s.dir, "commit", "-qm", "art");
  await s.points.keep("s_1", s.dir, "Another picture");
  s.write("art.bin", two);
  git(s.dir, "commit", "-qam", "two");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  const look = await s.points.look("s_1", s.dir, point);
  expect(look).toMatchObject({ large: [], files: [{ path: "art.bin", what: "changes" }] });
  await s.points.back("s_1", s.dir, point, look.now);
  expect(s.read("art.bin") === one).toBe(true);
  expect(s.takes().bytes).toBeLessThan(20 * 1024);
});

test("more than one reading takes: the largest wait, the rest is kept", async () => {
  const s = setup(true, undefined, ROOM);
  for (const [n, kb] of [["a.bin", 190], ["b.bin", 180], ["c.bin", 150]] as const) s.write(n, noise(kb));
  await s.points.keep("s_1", s.dir, "Look at them");
  const point = (await s.points.list("s_1", s.dir))![0]!.id;
  for (const n of ["a.bin", "b.bin", "c.bin"]) rmSync(join(s.dir, n));
  expect(await s.points.look("s_1", s.dir, point)).toMatchObject({ large: ["a.bin"], files: [{ path: "b.bin", what: "comes-back" }, { path: "c.bin", what: "comes-back" }] });
});

test("a file that changes at every message: what the points take stays under the total, the oldest go, and those that stay still go back", async () => {
  const s = setup(true, undefined, ROOM);
  for (let i = 0; i < 24; i++) {
    s.write("build.out", `${i} ${noise(190)}`);
    await s.points.keep("s_1", s.dir, `Message ${i}`);
    await s.points.settle("s_1", s.dir);
  }
  await s.points.tidy("s_1", s.dir);
  expect(s.takes().bytes).toBeLessThanOrEqual(ROOM.total);
  const list = (await s.points.list("s_1", s.dir))!;
  expect(list.length).toBeGreaterThan(2);
  expect(list[0]!.text).toBe("Message 23");
  const oldest = list.at(-1)!;
  await s.points.back("s_1", s.dir, oldest.id, (await s.points.look("s_1", s.dir, oldest.id)).now);
  expect(s.read("build.out")!.split(" ")[0]).toBe(oldest.text.split(" ")[1]);
  // Nothing of the repository's own was touched.
  expect(git(s.dir, "fsck", "--full")).toBe("");
  expect(git(s.dir, "log", "--format=%s")).toBe("first");
});

test("what no point needs is cleared away once the session is quiet", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Hello");
  const before = s.takes().files;
  s.write("a.txt", "looked at, and gone again\n");
  await s.points.look("s_1", s.dir, "p1");
  expect(s.takes().files).toBeGreaterThan(before);
  s.write("a.txt", "one\ntwo\n");
  await s.points.look("s_1", s.dir, "p1");
  await s.points.tidy("s_1", s.dir);
  expect(s.takes().files).toBeLessThanOrEqual(before);
});

test("where a file comes back a folder stands with something git ignores: said, and nothing is done", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "Make it a folder");
  rmSync(join(s.dir, "a.txt"));
  s.write("a.txt/new.txt", "x");
  s.write("a.txt/kept/log", "x");
  const look = await s.points.look("s_1", s.dir, "p1");
  await expect(s.points.back("s_1", s.dir, "p1", look.now)).rejects.toThrow("Move that away first");
  expect([s.read("a.txt/new.txt"), s.read("a.txt/kept/log")]).toEqual(["x", "x"]);
});

test("a file edited in the second it was committed in, to as many letters, goes back to the edit", async () => {
  const s = setup();
  // The times stand still, so the row says the same on any disk: the file and git's index are of one second.
  git(s.dir, "config", "core.trustctime", "false");
  const second = Math.floor(Date.now() / 1000) - 100, index = join(s.dir, ".git", "index");
  utimesSync(join(s.dir, "a.txt"), second, second);
  git(s.dir, "update-index", "--refresh");
  s.write("a.txt", "ONE\ntwo\n");
  utimesSync(join(s.dir, "a.txt"), second, second);
  utimesSync(index, second, second);
  expect(git(s.dir, "--no-optional-locks", "status", "--short")).toBe("M a.txt");
  await s.points.keep("s_1", s.dir, "Go on");
  s.write("a.txt", "the agent's own words\n");
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  expect(s.read("a.txt")).toBe("ONE\ntwo\n");
});

test("a folder that was moved and is a link now comes back with its files, whether what it leads to goes or stays", async () => {
  for (const before of [false, true]) {
    const s = setup();
    s.write("d/x.txt", "x\n");
    if (before) s.write("e/x.txt", "another\n");
    await s.points.keep("s_1", s.dir, "Move it");
    if (before) rmSync(join(s.dir, "d"), { recursive: true });
    else renameSync(join(s.dir, "d"), join(s.dir, "e"));
    symlinkSync("e", join(s.dir, "d"));
    const [point] = (await s.points.list("s_1", s.dir))!;
    const look = await s.points.look("s_1", s.dir, point!.id);
    expect(look.files.map((f) => [f.path, f.what])).toEqual([["d", "goes"], ["d/x.txt", "comes-back"], ...(before ? [] : [["e/x.txt", "goes"]])]);
    await s.points.back("s_1", s.dir, point!.id, look.now);
    expect([lstatSync(join(s.dir, "d")).isDirectory(), s.read("d/x.txt"), s.read("e/x.txt")]).toEqual([true, "x\n", before ? "another\n" : undefined]);
  }
});

test("a link git ignores, where a file's folder was, stays with what it leads to", async () => {
  const s = setup();
  s.write("d/x.txt", "x\n");
  await s.points.keep("s_1", s.dir, "Move it");
  s.write("kept/there.txt", "mine\n");
  s.write(".gitignore", "kept/\n/d\n");
  rmSync(join(s.dir, "d"), { recursive: true });
  symlinkSync("kept", join(s.dir, "d"));
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  expect([lstatSync(join(s.dir, "d")).isSymbolicLink(), s.read("kept/there.txt")]).toEqual([true, "mine\n"]);
});

test.skipIf(process.platform === "win32")("a disk that is full at the last step isn't said to have done nothing, and the agent hears of the files", async () => {
  // (Not on Windows: git's stand-in is a shell script.)
  const s = setup(), bin = join(s.userHome, "bin"), path = process.env.PATH!;
  await s.points.keep("s_1", s.dir, "Work");
  s.write("a.txt", "A\n");
  s.write("new", "new\n");
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" update-index "*) echo "fatal: Out of diskspace" >&2; exit 128 ;; esac\nexec "${Bun.which("git", { PATH: path })}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try { await expect(s.points.back("s_1", s.dir, point!.id, look.now)).rejects.toThrow("The disk is full, so not every file could be put back."); }
  finally { process.env.PATH = path; }
  expect([s.back, s.read("a.txt"), s.read("new")]).toEqual([["s_1"], "one\ntwo\n", undefined]);
});

test("a session begun before the index's time was kept reads its folder anew, and its earlier points still go back", async () => {
  const s = setup();
  await s.points.keep("s_1", s.dir, "One");
  const at = join(s.points.deps.home, "run", "points", "s_1");
  renameSync(join(at, "index-timed"), join(at, "index"));
  s.write("a.txt", "two\n");
  await s.points.keep("s_1", s.dir, "Two");
  expect(existsSync(join(at, "index"))).toBe(false);
  const point = (await s.points.list("s_1", s.dir))!.at(-1)!, look = await s.points.look("s_1", s.dir, point.id);
  await s.points.back("s_1", s.dir, point.id, look.now);
  expect(s.read("a.txt")).toBe("one\ntwo\n");
});

test("on a disk that tells letters apart, an ignored link stays when one of the same name in other letters goes", async () => {
  const s = setup();
  s.write("D/x.txt", "x\n");
  if (existsSync(join(s.dir, "d"))) return expect(existsSync(join(s.dir, "d", "x.txt"))).toBe(true);
  await s.points.keep("s_1", s.dir, "Move it");
  rmSync(join(s.dir, "D"), { recursive: true });
  s.write("kept/there.txt", "mine\n");
  s.write(".gitignore", "kept/\n/D\n");
  symlinkSync("kept", join(s.dir, "D"));
  symlinkSync("kept", join(s.dir, "d"));
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  expect(look.files.map((f) => [f.path, f.what])).toEqual([[".gitignore", "changes"], ["d", "goes"]]);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  expect(lstatSync(join(s.dir, "D")).isSymbolicLink()).toBe(true);
});

// (Not on Windows: there a folder that is read only still takes new files.)
test.skipIf(process.platform === "win32")("where not every file can be written, it says so and where the files as they were are", async () => {
  const s = setup();
  s.write("d/a", "a\n");
  await s.points.keep("s_1", s.dir, "Work");
  s.write("d/a", "A\n");
  s.write("new", "new\n");
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  chmodSync(join(s.dir, "d"), 0o555);
  await expect(s.points.back("s_1", s.dir, point!.id, look.now).finally(() => chmodSync(join(s.dir, "d"), 0o755))).rejects.toThrow(`Not every file could be put back. The files as they were are kept: choose "${BEFORE}" to have them again.`);
  expect(s.back).toEqual(["s_1"]);
  const [last] = (await s.points.list("s_1", s.dir))!;
  expect(last!.text).toBe(BEFORE);
  const again = await s.points.look("s_1", s.dir, last!.id);
  await s.points.back("s_1", s.dir, last!.id, again.now);
  expect([s.read("d/a"), s.read("new")]).toEqual(["A\n", "new\n"]);
});

test("a new repository inside, a file that can't be read and git's own warning of line ends don't keep a message from having its point", async () => {
  const s = setup();
  git(s.dir, "config", "core.autocrlf", "input");
  git(s.dir, "config", "core.safecrlf", "true");
  mkdirSync(join(s.dir, "inner"));
  git(join(s.dir, "inner"), "init", "-q");
  s.write("inner/f", "f\n");
  s.write("table.csv", "a\r\nb\r\n");
  s.write("closed", "closed\n");
  chmodSync(join(s.dir, "closed"), 0o000);
  await s.points.keep("s_1", s.dir, "Go on");
  s.write("a.txt", "changed\n");
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  expect(look.files.map((f) => f.path)).toEqual(["a.txt"]);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  chmodSync(join(s.dir, "closed"), 0o600);
  expect([s.read("a.txt"), s.read("inner/f"), s.read("closed")]).toEqual(["one\ntwo\n", "f\n", "closed\n"]);
});

test("where only some of the repository's files are checked out, a new file beside the others is kept and goes back too; the others stay out", async () => {
  const s = setup();
  s.write("in/x", "x\n");
  s.write("out/y", "y\n");
  git(s.dir, "add", "-A"); git(s.dir, "commit", "-q", "-m", "more"); git(s.dir, "sparse-checkout", "set", "in");
  s.write("out/new", "new\n");
  await s.points.keep("s_1", s.dir, "Go on");
  s.write("out/new", "changed\n");
  s.write("in/x", "changed\n");
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  expect(look.files.map((f) => [f.path, f.what])).toEqual([["in/x", "changes"], ["out/new", "changes"]]);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  expect([s.read("in/x"), s.read("out/new"), s.read("out/y")]).toEqual(["x\n", "new\n", undefined]);
});

// (Not on Windows: its files have no such mark.)
test.skipIf(process.platform === "win32")("a file only the person may open comes back so, changed or gone meanwhile, also from a point after the one that read it", async () => {
  const s = setup();
  for (const f of ["changed.env", "gone.env"]) { s.write(f, "PLACE=garden\n"); chmodSync(join(s.dir, f), 0o600); }
  await s.points.keep("s_1", s.dir, "One");
  await s.points.keep("s_1", s.dir, "Two");
  s.write("changed.env", "PLACE=pond\n");
  rmSync(join(s.dir, "gone.env"));
  const [point] = (await s.points.list("s_1", s.dir))!;
  const look = await s.points.look("s_1", s.dir, point!.id);
  await s.points.back("s_1", s.dir, point!.id, look.now);
  for (const f of ["changed.env", "gone.env"]) expect([s.read(f), statSync(join(s.dir, f)).mode & 0o777]).toEqual(["PLACE=garden\n", 0o600]);
});

// (Not on Windows: git's stand-in is a shell script.)
test.skipIf(process.platform === "win32")("with a git from before 2.31, which says an option it doesn't know as if it were an answer", async () => {
  const s = setup(), bin = join(s.userHome, "bin"), path = process.env.PATH!;
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" --path-format=absolute "*) echo "--path-format=absolute" ;; esac\nexec "${Bun.which("git", { PATH: path })}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${path}`;
  try {
    mkdirSync(join(s.dir, "part"));
    await s.points.keep("s_1", join(s.dir, "part"), "Go on");
    expect((await s.points.list("s_1", join(s.dir, "part")))?.map((p) => p.text)).toEqual(["Go on"]);
  } finally { process.env.PATH = path; }
});

// (These three not on Windows: its files have no such mark.)
test.skipIf(process.platform === "win32")("a private file of a turn comes back private from the point made as the person went back, though no message ever read it", async () => {
  // (Also in a folder of very many files, where only what a reading finds new is known.)
  for (const aloneMax of [undefined, 0]) for (const settled of [true, false]) {
    const s = setup(), points = new FolderPoints({ ...s.points.deps, ...(aloneMax === undefined ? {} : { aloneMax }) });
    await points.keep("s_1", s.dir, "Make a key");
    s.write("key.env", "PLACE=garden\n");
    chmodSync(join(s.dir, "key.env"), 0o600);
    if (settled) await points.settle("s_1", s.dir);
    const to = async (at: number) => { const p = (await points.list("s_1", s.dir))!.at(at)!; await points.back("s_1", s.dir, p.id, (await points.look("s_1", s.dir, p.id)).now); };
    await to(-1);
    expect(s.read("key.env")).toBeUndefined();
    await to(0);
    expect([s.read("key.env"), statSync(join(s.dir, "key.env")).mode & 0o777]).toEqual(["PLACE=garden\n", 0o600]);
  }
});

test.skipIf(process.platform === "win32")("whose a file is comes from the point gone back to, not from older ones: a committed private one, and one after the point that first had it is gone", async () => {
  for (const aloneMax of [undefined, 0]) {
    const s = setup(), points = new FolderPoints({ ...s.points.deps, ...(aloneMax === undefined ? {} : { aloneMax }) });
    s.write("new.env", "PLACE=garden\n");
    chmodSync(join(s.dir, "new.env"), 0o600);
    // (In a folder of very many files only those a reading finds new are known.)
    const files = aloneMax === undefined ? ["a.txt", "new.env"] : ["new.env"];
    if (aloneMax === undefined) chmodSync(join(s.dir, "a.txt"), 0o600);
    await points.keep("s_1", s.dir, "One");
    await points.keep("s_1", s.dir, "Two");
    const kept = join(s.points.deps.home, "run", "points", "s_1", "points.json");
    writeFileSync(kept, JSON.stringify((JSON.parse(readFileSync(kept, "utf8")) as unknown[]).slice(1)));
    for (const f of files) rmSync(join(s.dir, f));
    const [point] = (await points.list("s_1", s.dir))!, look = await points.look("s_1", s.dir, point!.id);
    await points.back("s_1", s.dir, point!.id, look.now);
    for (const f of files) expect([f, statSync(join(s.dir, f)).mode & 0o777]).toEqual([f, 0o600]);
  }
});

test.skipIf(process.platform === "win32")("a file the person opened to others stays open, changed or gone meanwhile; one they closed stays closed", async () => {
  const s = setup(), files = ["changed", "gone", "closed"], mode = (f: string) => (statSync(join(s.dir, f)).mode & 0o077) === 0;
  for (const f of files) s.write(f, "then\n");
  for (const f of ["changed", "gone"]) chmodSync(join(s.dir, f), 0o600);
  await s.points.keep("s_1", s.dir, "One");
  for (const f of ["changed", "gone"]) chmodSync(join(s.dir, f), 0o644);
  chmodSync(join(s.dir, "closed"), 0o600);
  await s.points.keep("s_1", s.dir, "Two");
  for (const f of ["changed", "closed"]) s.write(f, "now\n");
  rmSync(join(s.dir, "gone"));
  const point = (await s.points.list("s_1", s.dir))!.at(-1)!, look = await s.points.look("s_1", s.dir, point.id);
  await s.points.back("s_1", s.dir, point.id, look.now);
  expect(files.map((f) => [s.read(f), mode(f)])).toEqual([["then\n", false], ["then\n", false], ["then\n", true]]);
});

// (Not on Windows: no name there holds a colon.)
test.skipIf(process.platform === "win32")("a folder with a colon in its name goes back as any other", async () => {
  const s = setup(), dir = join(s.userHome, "A:B");
  renameSync(s.dir, dir);
  await s.points.keep("s_1", dir, "Go on");
  writeFileSync(join(dir, "a.txt"), "changed\n");
  const [point] = (await s.points.list("s_1", dir))!;
  const look = await s.points.look("s_1", dir, point!.id);
  expect(look.files).toEqual([{ path: "a.txt", what: "changes", added: 2, removed: 1 }]);
  await s.points.back("s_1", dir, point!.id, look.now);
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\ntwo\n");
});

test("MOSS's own checkout: how long a message waits for its point, the first and a later one", async () => {
  const top = git(import.meta.dir, "rev-parse", "--show-toplevel");
  const at = realpathSync(mkdtempSync(join(tmpdir(), "moss-points-")));
  temps.push(at);
  const points = new FolderPoints({ home: at, userHome: join(at, "nobody"), now: () => 1 });
  const took: number[] = [];
  for (const text of ["first", "second", "third"]) { const began = performance.now(); await points.keep("s_1", top, text); took.push(Math.round(performance.now() - began)); }
  const began = performance.now();
  await points.tidy("s_1", top);
  console.log(`[points] ${process.platform}: ${git(top, "ls-files").split("\n").length} files: a message waits ${took[0]} ms, then ${took[1]} and ${took[2]} ms; clearing away takes ${Math.round(performance.now() - began)} ms`);
  expect((await points.list("s_1", top))!.length).toBe(3);
});
