// A coding session's files gone back to how they were before a message (`session.goBack`): only files change, what would be lost is said
// first, and going back can itself be undone. Throwaway repositories only.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BEFORE, FolderPoints } from "../work/points";

setDefaultTimeout(60_000);

const temps: string[] = [];
afterEach(() => { for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@localhost", "-c", "commit.gpgSign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();

function setup(repo = true, keepMs?: number) {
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
  const points = new FolderPoints({ home, userHome, now: () => ++now, ...(keepMs === undefined ? {} : { keepMs }), wentBack: (s) => back.push(s) });
  return { dir, write, read, points, back, userHome };
}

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

test("what the person changed while no agent worked is said to be theirs", async () => {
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
  expect(look.files.map((f) => [f.path, f.yours === true])).toEqual([["a.txt", false], ["both.txt", true], ["later.txt", true], ["mine.txt", true]]);
  expect(look.yours).toBe(3);
  expect((await s.points.look("s_1", s.dir, last!.id)).files.map((f) => [f.path, f.yours])).toEqual([["later.txt", true]]);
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
  writeFileSync(join(s.dir, "..", "..", "moss", "run", "points", "s_1", "index.lock"), "");
  await s.points.keep("s_1", s.dir, "Again");
  expect((await s.points.list("s_1", s.dir))!.map((p) => p.text)).toEqual(["Again", "Hello"]);
});
