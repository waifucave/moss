// A session's folder carried whole (agents/carry.ts): temporary repositories, the copy compared with the folder it came from.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoredIn, packFolder, placeFolder, placeWorktree } from "../carry";

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-carry-"))); temps.push(d); return d; };
const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
const put = (dir: string, files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), t); } };
/** A repository on `fix` with something of every kind in it. */
function busy(home: string): string {
  const dir = join(home, "code", "app");
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  put(dir, { "a.txt": "one\n", "b.txt": "b\n", "gone.txt": "x\n", "src/c.txt": "c\n", ".gitignore": ".env\nnode_modules/\n" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  git(dir, "remote", "add", "origin", "https://me:hunter2@github.com/acme/app.git");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "fix");
  put(dir, { "d.txt": "d\n" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "second");
  put(dir, { "a.txt": "staged\n" });
  git(dir, "add", "a.txt");
  put(dir, { "a.txt": "staged and more\r\n", "b.txt": "changed\n", "src/new.txt": "new\n", "run.sh": "#!/bin/sh\n", ".env": "KEY=dummy", "node_modules/x/i.js": "x" });
  chmodSync(join(dir, "run.sh"), 0o755);
  symlinkSync("a.txt", join(dir, "link"));
  rmSync(join(dir, "gone.txt"));
  return dir;
}
const looks = (dir: string) => ({ status: git(dir, "status", "--porcelain=v1", "--branch"), staged: git(dir, "diff", "--cached"), unstaged: git(dir, "diff"), log: git(dir, "log", "--format=%H %s"), refs: git(dir, "for-each-ref", "refs/heads", "refs/remotes") });
/** Everything on the disk under a folder: path, time, bytes. (git renews the time of an object it is asked to make again: those
 *  are compared by their bytes alone.) */
const disk = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const p = join(e.parentPath, e.name); return `${p} ${p.includes("/.git/objects/") ? "" : statSync(p).mtimeMs} ${readFileSync(p).toString("base64")}`; }).sort();

async function carry(path: string, home: string) {
  const out = temp();
  const p = await packFolder(path, out, home);
  const placed = await placeFolder(p.carried, join(out, `${p.carried.pack}.pack`), join(temp(), "MOSS"));
  return { ...p, ...placed };
}

describe("a folder carried", () => {
  test("staged, unstaged and new files, the branch and its history arrive as they were; the folder itself isn't written", async () => {
    const home = temp();
    const dir = busy(home);
    const before = looks(dir);
    const files = disk(dir);
    const c = await carry(join(dir, "src"), home);
    expect(disk(dir)).toEqual(files);
    const there = looks(c.top);
    expect({ ...there, status: there.status.split("...")[0] }).toEqual({ ...before, status: before.status.split("...")[0]! });
    expect([c.path.endsWith("/app/src"), readFileSync(join(c.top, "a.txt"), "utf8"), statSync(join(c.top, "run.sh")).mode & 0o111, readlinkSync(join(c.top, "link")), existsSync(join(c.top, "gone.txt"))]).toEqual([true, "staged and more\r\n", 0o111, "a.txt", false]);
    expect(await ignoredIn(join(dir, "src"), home)).toEqual({ top: dir, names: [".env", "node_modules/"] });
    expect([existsSync(join(c.top, ".env")), git(c.top, "remote", "get-url", "origin").trim()]).toEqual([false, "https://github.com/acme/app.git"]);
    expect(git(c.top, "fsck", "--no-dangling").trim()).toBe("");
  });

  test("it says whether the folder changed since it was read: a file, what is staged, the branch", async () => {
    const home = temp();
    const dir = busy(home);
    const p = await packFolder(dir, temp(), home);
    expect(await p.same()).toBe(true);
    put(dir, { "b.txt": "changed again\n" });
    expect(await p.same()).toBe(false);
    put(dir, { "b.txt": "changed\n" });
    expect(await p.same()).toBe(true);
    git(dir, "add", "b.txt");
    expect(await p.same()).toBe(false);
  });

  test("a worktree becomes a repository of its own; a detached commit, one with no commits and a shallow clone stay what they are", async () => {
    const home = temp();
    const dir = busy(home);
    git(dir, "worktree", "add", "-q", "-b", "moss/w", join(home, "w"), "main");
    put(join(home, "w"), { "w.txt": "w\n" });
    const w = await carry(join(home, "w"), home);
    expect([git(w.top, "branch", "--show-current").trim(), git(w.top, "status", "--porcelain"), statSync(join(w.top, ".git")).isDirectory()]).toEqual(["moss/w", "?? w.txt\n", true]);
    git(join(home, "w"), "switch", "-q", "--detach");
    const d = await carry(join(home, "w"), home);
    expect([git(d.top, "branch", "--show-current"), git(d.top, "rev-parse", "HEAD")]).toEqual(["", git(join(home, "w"), "rev-parse", "HEAD")]);
    const empty = join(home, "empty");
    mkdirSync(empty);
    git(empty, "init", "-q", "-b", "start");
    put(empty, { "a.txt": "a\n", "b.txt": "b\n" });
    git(empty, "add", "a.txt");
    const e = await carry(empty, home);
    expect(git(e.top, "status", "--porcelain=v1", "--branch")).toBe(git(empty, "status", "--porcelain=v1", "--branch"));
    git(home, "clone", "-q", "--depth=1", "-b", "fix", `file://${dir}`, join(home, "shallow"));
    const s = await carry(join(home, "shallow"), home);
    expect(git(s.top, "log", "--format=%s").trim()).toBe("second");
  });

  test("a folder with no repository arrives whole, with none made; a second copy takes another name", async () => {
    const home = temp();
    put(join(home, "notes"), { "a.txt": "a", ".gitignore": "b.txt\n", "b.txt": "b" });
    const out = temp();
    const p = await packFolder(join(home, "notes"), out, home);
    const under = join(temp(), "MOSS");
    const at = [];
    for (let i = 0; i < 2; i++) at.push((await placeFolder(p.carried, join(out, `${p.carried.pack}.pack`), under)).top);
    expect(at.map((x) => x.slice(under.length))).toEqual(["/notes", "/notes-2"]);
    expect(readdirSync(at[0]!).sort()).toEqual([".gitignore", "a.txt", "b.txt"]);
    expect(readdirSync(under).sort()).toEqual(["notes", "notes-2"]);
  });

  test("where a clone of it is, the copy is a worktree of that clone; the clone's own folder and branches stay; undone, nothing is left", async () => {
    const home = temp();
    const dir = busy(home);
    const there = temp();
    const clone = join(there, "MOSS", "app");
    git(there, "clone", "-q", "-b", "main", `file://${dir}`, clone);
    put(clone, { "mine.txt": "mine" });
    const was = [git(clone, "status", "--porcelain"), git(clone, "branch", "--list"), git(clone, "rev-parse", "HEAD")];
    const out = temp();
    const p = await packFolder(dir, out, home);
    const place = () => placeWorktree(p.carried, join(out, `${p.carried.pack}.pack`), clone, join(there, "MOSS", "worktrees", "app"));
    const w = await place();
    const { status, staged, unstaged, log } = looks(w.top);
    const from = looks(dir);
    expect({ status: status.split("...")[0], staged, unstaged, log }).toEqual({ status: from.status.split("...")[0]!, staged: from.staged, unstaged: from.unstaged, log: from.log });
    expect([w.branch, readFileSync(join(w.top, "a.txt"), "utf8"), git(clone, "status", "--porcelain"), git(clone, "rev-parse", "HEAD")]).toEqual(["fix", "staged and more\r\n", was[0]!, was[2]!]);
    const second = await place();
    expect(second.branch).toBe("fix-moved");
    await second.undo();
    await w.undo();
    expect([git(clone, "status", "--porcelain"), git(clone, "branch", "--list"), git(clone, "rev-parse", "HEAD")]).toEqual(was as [string, string, string]);
    expect(readdirSync(join(there, "MOSS", "worktrees", "app"))).toEqual([]);
  });

  test("files a filter keeps elsewhere are carried as they are on the disk", async () => {
    const home = temp();
    const dir = busy(home);
    put(dir, { ".gitattributes": "*.bin filter=lfs -text\n", "big.bin": "the real bytes\n" });
    const c = await carry(dir, home);
    expect(readFileSync(join(c.top, "big.bin"), "utf8")).toBe("the real bytes\n");
  });

  test("a merge under way and a repository inside are refused, saying so; a damaged pack leaves nothing", async () => {
    const home = temp();
    const dir = busy(home);
    writeFileSync(join(dir, ".git", "MERGE_HEAD"), `${git(dir, "rev-parse", "HEAD")}`);
    await expect(packFolder(dir, temp(), home)).rejects.toThrow("A merge or a rebase is under way");
    rmSync(join(dir, ".git", "MERGE_HEAD"));
    const out = temp();
    const p = await packFolder(dir, out, home);
    const file = join(out, `${p.carried.pack}.pack`);
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)]! ^= 0xff;
    writeFileSync(join(out, "damaged"), bytes);
    const under = join(temp(), "MOSS");
    await expect(placeFolder(p.carried, join(out, "damaged"), under)).rejects.toThrow("The copy couldn't be written there.");
    expect(readdirSync(under)).toEqual([]);
    mkdirSync(join(dir, "inner"));
    git(join(dir, "inner"), "init", "-q");
    put(join(dir, "inner"), { "x.txt": "x" });
    git(join(dir, "inner"), "add", ".");
    git(join(dir, "inner"), "commit", "-q", "-m", "x");
    await expect(packFolder(dir, temp(), home)).rejects.toThrow("another repository inside it");
  });
});
