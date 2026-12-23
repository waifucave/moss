// A session's folder carried whole (agents/carry.ts): temporary repositories, the copy compared with the folder it came from.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ignoredIn, packFolder, placeFolder, placeWorktree } from "../carry";
import { personGit } from "../../sessions/work/git";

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

  describe("from a computer whose git writes \\r\\n (Git for Windows)", () => {
    /** A person's home with these settings of their git, and what it says of a folder: its status and each changed file's lines. */
    const person = (settings: string) => {
      const home = temp();
      writeFileSync(join(home, ".gitconfig"), `[user]\n\tname = t\n\temail = t@example.invalid\n[core]\n${settings}`);
      const as = async <T,>(work: () => Promise<T>): Promise<T> => { const was = process.env.HOME; process.env.HOME = home; try { return await work(); } finally { if (was === undefined) delete process.env.HOME; else process.env.HOME = was; } };
      const own = (dir: string, ...args: string[]) => as(async () => { const r = await personGit(dir, args); if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err}`); return r.out; });
      return { as, own, says: async (dir: string) => [await own(dir, "status", "--porcelain"), await own(dir, "diff", "--numstat")] };
    };
    const read = (dir: string, f: string) => readFileSync(join(dir, f), "latin1");
    const BYTES = "\x89PNG\r\n\0\r\n";
    /** On Windows: a file as committed, an edited one, a script, a new one; a binary; and two that keep \r\n everywhere. */
    async function windows(settings: string, attributes = "") {
      const w = person(settings);
      const dir = join(temp(), "app");
      mkdirSync(dir);
      await w.own(dir, "init", "-q", "-b", "main");
      put(dir, { "kept.txt": "kept\r\nso\r\n" });
      await w.own(dir, "-c", "core.autocrlf=false", "-c", "core.eol=lf", "add", "kept.txt");
      await w.own(dir, "commit", "-q", "-m", "kept with its line ends");
      put(dir, { ".gitattributes": `${attributes}*.bat text eol=crlf\n`, "same.txt": "one\r\ntwo\r\n", "edited.txt": "one\r\ntwo\r\nthree\r\n", "run.sh": "#!/bin/sh\r\necho hi\r\n", "start.bat": "echo hi\r\n" });
      writeFileSync(join(dir, "pic.bin"), Buffer.from(BYTES, "latin1"));
      chmodSync(join(dir, "run.sh"), 0o755);
      await w.own(dir, "add", ".gitattributes", "same.txt", "edited.txt", "run.sh", "start.bat", "pic.bin");
      await w.own(dir, "commit", "-q", "-m", "first");
      put(dir, { "edited.txt": "one\r\nTWO\r\nthree\r\n", "new.txt": "new\r\n" });
      return { ...w, dir };
    }
    const CHANGED = [" M edited.txt\n?? new.txt\n", "1\t1\tedited.txt\n"];
    const asOnAMac = (top: string) => {
      expect(["same.txt", "edited.txt", "run.sh", "new.txt"].map((f) => read(top, f))).toEqual(["one\ntwo\n", "one\nTWO\nthree\n", "#!/bin/sh\necho hi\n", "new\n"]);
      expect(["kept.txt", "start.bat", "pic.bin"].map((f) => read(top, f))).toEqual(["kept\r\nso\r\n", "echo hi\r\n", BYTES]);
      expect(statSync(join(top, "run.sh")).mode & 0o111).toBe(0o111);
    };

    test("on a Mac only what the person changed is changed, and a script starts; binaries and files kept with \\r\\n stay", async () => {
      const w = await windows("\tautocrlf = true\n");
      expect(await w.says(w.dir)).toEqual(CHANGED);
      const files = disk(w.dir);
      const out = temp(), mac = person("\tautocrlf = false\n");
      const p = await w.as(() => packFolder(w.dir, out, temp()));
      const c = await mac.as(() => placeFolder(p.carried, join(out, `${p.carried.pack}.pack`), join(temp(), "MOSS")));
      asOnAMac(c.top);
      expect(await mac.says(c.top)).toEqual(CHANGED);
      expect(disk(w.dir)).toEqual(files);
      expect(await w.as(() => p.same())).toBe(true);
    });

    test("likewise as a worktree of a clone there; the clone stays as it was", async () => {
      const w = await windows("\tautocrlf = true\n");
      const out = temp(), mac = person("\tautocrlf = false\n");
      const clone = join(temp(), "app");
      await mac.own(temp(), "clone", "-q", w.dir, clone);
      const p = await w.as(() => packFolder(w.dir, out, temp()));
      const c = await mac.as(() => placeWorktree(p.carried, join(out, `${p.carried.pack}.pack`), clone, join(temp(), "worktrees")));
      asOnAMac(c.top);
      expect([await mac.says(c.top), await mac.says(clone)]).toEqual([CHANGED, ["", ""]]);
    });

    test("where the repository itself says what is text, and only its text files had \\r\\n", async () => {
      const w = await windows("\tautocrlf = false\n\teol = crlf\n", "* text=auto\n");
      expect(await w.says(w.dir)).toEqual(CHANGED);
      const out = temp(), mac = person("\tautocrlf = false\n\teol = lf\n");
      const p = await w.as(() => packFolder(w.dir, out, temp()));
      const c = await mac.as(() => placeFolder(p.carried, join(out, `${p.carried.pack}.pack`), join(temp(), "MOSS")));
      asOnAMac(c.top);
      expect(await mac.says(c.top)).toEqual(CHANGED);
    });

    test("to another computer whose git writes them too, every byte stays", async () => {
      const w = await windows("\tautocrlf = true\n");
      const out = temp(), other = person("\tautocrlf = true\n");
      const p = await w.as(() => packFolder(w.dir, out, temp()));
      const c = await other.as(() => placeFolder(p.carried, join(out, `${p.carried.pack}.pack`), join(temp(), "MOSS")));
      const all = ["same.txt", "edited.txt", "run.sh", "new.txt", "kept.txt", "start.bat", "pic.bin"];
      expect(all.map((f) => read(c.top, f))).toEqual(all.map((f) => read(w.dir, f)));
      expect(await other.says(c.top)).toEqual(CHANGED);
    });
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
