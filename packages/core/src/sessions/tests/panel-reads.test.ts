// The session panels' reads: a real git folder's changes (a changed file, a new one, a deleted one, a binary one, a
// symlink shown as its target, the bounds), a folder that isn't a repository, the outputs folder's names, the context
// use from the last measured turn, and the connectors' counts. Temp folders only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import type { SessionRecord } from "../../contracts/session-host";
import { DIFF_FILE_MAX_LINES, folderDiff, folderDiffLines } from "../diff";
import { gitReads, personGit } from "../work/git";
import { keepContext, windowOf } from "../context-kept";
import { phoneDiff, sessionPanelMethods } from "../panel-reads";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `moss-a-${name}-`)));
  temps.push(d);
  return d;
};
const git = (dir: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
};
const USER = { caller: { kind: "user", client: "app" } } as never;

function repo(): string {
  const dir = temp("diff");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "kept.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(dir, "gone.txt"), "bye\n");
  writeFileSync(join(dir, "pic.bin"), Buffer.from([0, 1, 2, 3]));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  writeFileSync(join(dir, "kept.txt"), "one\nTWO\nthree\nfour\n");
  rmSync(join(dir, "gone.txt"));
  writeFileSync(join(dir, "pic.bin"), Buffer.from([0, 9, 9, 9]));
  writeFileSync(join(dir, "new.md"), "# New\nhello\n");
  return dir;
}

describe("session.diff's folder read", () => {
  test("one diff reads a rename, counts and hunks together, and untracked files still appear", async () => {
    const dir = repo();
    git(dir, "mv", "pic.bin", "renamed picture.bin");
    writeFileSync(join(dir, "renamed picture.bin"), Buffer.from([0, 1, 2, 3]));
    let scans = 0;
    gitReads.told = (cwd, command) => { if (cwd === dir && command === "diff") scans++; };
    const result = await folderDiff(dir).finally(() => { delete gitReads.told; });
    expect(scans).toBe(1);
    expect(result.files.find(f => f.path === "renamed picture.bin")).toMatchObject({ status: "renamed", from: "pic.bin" });
    expect(result.files.find(f => f.path === "kept.txt")?.hunks?.[0]?.lines.at(-1)?.text).toBe("four");
    expect(result.files.find(f => f.path === "new.md")?.added).toBe(2);
  });

  test("a changed, a deleted, a binary and a new file, with hunks and line numbers; base is the branch", async () => {
    const dir = repo();
    const d = await folderDiff(dir);
    expect(d.base).toBe("main");
    expect(d.target).toBe("working tree");
    expect(d.notice).toBeUndefined();
    const by = Object.fromEntries(d.files.map((f) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual(["gone.txt", "kept.txt", "new.md", "pic.bin"]);
    expect(by["kept.txt"]).toMatchObject({ status: "modified", added: 2, removed: 1 });
    const lines = by["kept.txt"]!.hunks![0]!.lines;
    expect(lines).toEqual([
      { kind: "context", old: 1, new: 1, text: "one" },
      { kind: "del", old: 2, text: "two" },
      { kind: "add", new: 2, text: "TWO" },
      { kind: "context", old: 3, new: 3, text: "three" },
      { kind: "add", new: 4, text: "four" },
    ]);
    expect(by["gone.txt"]).toMatchObject({ status: "deleted", added: 0, removed: 1 });
    expect(by["pic.bin"]).toMatchObject({ status: "modified", binary: true });
    expect(by["pic.bin"]!.hunks).toBeUndefined();
    expect(by["new.md"]).toMatchObject({ status: "added", added: 2, removed: 0 });
    expect(by["new.md"]!.hunks![0]!.lines.map((l) => l.text)).toEqual(["# New", "hello"]);
  });

  test("each file has its own lines beside one that became a link, one in a conflict and names with quotes and blanks; whatever the repository's config says of patches", async () => {
    const dir = temp("kinds");
    git(dir, "init", "-q", "-b", "main");
    for (const [k, v] of [["diff.noprefix", "true"], ["diff.suppressBlankEmpty", "true"], ["diff.submodule", "log"]] as const) git(dir, "config", k, v);
    const odd = process.platform === "win32" ? "日本 語 😀.txt" : '日本 "語"\t😀.txt';
    for (const f of ["a", "both", "c", odd, "z b/z"]) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), `${f}\n\nend\n`); }
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first");
    git(dir, "switch", "-qc", "other"); writeFileSync(join(dir, "both"), "theirs\n"); git(dir, "commit", "-qam", "theirs");
    git(dir, "switch", "-q", "main"); writeFileSync(join(dir, "both"), "ours\n"); git(dir, "commit", "-qam", "ours");
    expect(() => git(dir, "merge", "other")).toThrow();
    rmSync(join(dir, "a"));
    symlinkSync("c", join(dir, "a"));
    for (const f of ["c", odd, "z b/z"]) writeFileSync(join(dir, f), `${f} new\n\nend\n`);
    const files = (await folderDiff(dir)).files, of = (path: string) => { const f = files.find((x) => x.path === path)!; return [f.status, f.hunks?.flatMap((h) => h.lines.map((l) => `${l.kind} ${l.old ?? "-"} ${l.new ?? "-"} ${l.text}`))]; };
    expect(files.map((f) => f.path).sort()).toEqual(["a", "both", "c", odd, "z b/z"].sort());
    for (const f of ["c", odd, "z b/z"]) expect(of(f)).toEqual(["modified", [`del 1 - ${f}`, `add - 1 ${f} new`, "context 2 2 ", "context 3 3 end"]]);
    expect(of("a")).toEqual(["modified", ["del 1 - a", "del 2 - ", "del 3 - end", "add - 1 c"]]);
    expect(of("both")[1]).toContain("add - 4 theirs");
  });
  test("a renamed file keeps to its own lines beside another whose name is the end of its new one", async () => {
    const dir = temp("renamed"), text = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join("");
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "src")); mkdirSync(join(dir, "web", "src"), { recursive: true });
    writeFileSync(join(dir, "util.ts"), text); writeFileSync(join(dir, "src", "util.ts"), "one\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first");
    git(dir, "mv", "util.ts", "web/src/util.ts");
    writeFileSync(join(dir, "web", "src", "util.ts"), text.replace("line 0", "first")); writeFileSync(join(dir, "src", "util.ts"), "two\n");
    const files = (await folderDiff(dir)).files.map((f) => [f.path, f.status, f.hunks?.flatMap((h) => h.lines.filter((l) => l.kind !== "context").map((l) => l.text))]);
    expect(files).toEqual([["src/util.ts", "modified", ["one", "two"]], ["web/src/util.ts", "renamed", ["line 0", "first"]]]);
  });
  test("a new symlink is shown as its target's path, never followed; a file past the bound is listed without lines and said", async () => {
    const dir = repo();
    const secret = join(temp("outside"), "secret.txt");
    writeFileSync(secret, "NOT-TO-BE-READ\n");
    symlinkSync(secret, join(dir, "link.txt"));
    writeFileSync(join(dir, "big.txt"), Array.from({ length: DIFF_FILE_MAX_LINES + 5 }, (_, i) => `line ${i}`).join("\n"));
    const d = await folderDiff(dir);
    const link = d.files.find((f) => f.path === "link.txt")!;
    expect(JSON.stringify(link)).not.toContain("NOT-TO-BE-READ");
    expect(link.hunks![0]!.lines[0]!.text).toBe(secret);
    expect(d.files.find((f) => f.path === "big.txt")).toMatchObject({ status: "added", tooLarge: true });
    expect(d.notice).toContain("too big to show here");
  });

  test("a folder that was deleted, and a computer without git, are said as such", async () => {
    const dir = temp("gone");
    git(dir, "init", "-q", "-b", "main");
    // (On a Mac MOSS finds Apple's git beside the PATH.)
    if (process.platform !== "darwin") {
      const path = process.env.PATH;
      process.env.PATH = temp("nothing");
      try { expect((await folderDiff(dir)).notice).toBe("git isn't installed on this environment. Install it there first."); } finally { process.env.PATH = path; }
    }
    rmSync(dir, { recursive: true, force: true });
    expect(await folderDiff(dir)).toMatchObject({ files: [], notice: "This folder isn't there any more." });
  });
  test("a folder that isn't a git repository answers no files and says why; a repository with no commits shows its files as added", async () => {
    const plain = temp("plain");
    writeFileSync(join(plain, "a.txt"), "x\n");
    expect(await folderDiff(plain)).toEqual({ base: "", target: "working tree", targets: [], files: [], notice: "This folder isn't a git repository, so there are no changes to compare." });
    const fresh = temp("fresh");
    git(fresh, "init", "-q");
    writeFileSync(join(fresh, "first.txt"), "hi\n");
    const d = await folderDiff(fresh);
    expect(d.base).toBe("no commits yet");
    expect(d.files).toEqual([expect.objectContaining({ path: "first.txt", status: "added", added: 1 })]);
  });

  test("the folder's own config can't run a program: fsmonitor and an external diff are not used", async () => {
    const dir = repo();
    const marker = join(temp("marker"), "ran");
    const hook = join(dir, ".git", "evil.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    git(dir, "config", "core.fsmonitor", hook);
    git(dir, "config", "diff.external", hook);
    await folderDiff(dir);
    expect(await Bun.file(marker).exists()).toBe(false);
  });

  test("the user's global config, their home's attributes file and a clean filter they name are not used", async () => {
    const dir = repo();
    const home = temp("user-home");
    const marker = join(temp("marker"), "ran");
    const filter = join(home, "filter.sh");
    writeFileSync(filter, `#!/bin/sh\ntouch ${marker}\ncat\n`, { mode: 0o755 });
    const attributes = join(home, "attributes");
    writeFileSync(attributes, "* filter=evil\n");
    // The global config defines the filter and names an attributes file; the home's default attributes file names it too.
    writeFileSync(join(home, ".gitconfig"), `[filter "evil"]\n\tclean = ${filter}\n[core]\n\tattributesFile = ${attributes}\n`);
    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".config", "git", "attributes"), "* filter=evil\n");
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      const d = await folderDiff(dir);
      expect(d.files.find((f) => f.path === "kept.txt")).toMatchObject({ status: "modified", added: 2, removed: 1 });
      // The home's default attributes file alone, with the filter defined in the repository's own config: still unused.
      const dir2 = repo();
      git(dir2, "config", "filter.evil.clean", filter);
      await folderDiff(dir2);
    } finally {
      process.env.HOME = was;
    }
    expect(await Bun.file(marker).exists()).toBe(false);
  });
});

describe("the session panels' reads", () => {
  const view = (o: Partial<SessionView> = {}): SessionView => ({ id: "s_code", kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, model: "anthropic/claude-sonnet-5-5", root: "home/Studio/work", ...o }) as SessionView;
  const turn = (seq: number, contextTokens?: number): SessionRecord => ({ type: "turn_ended", seq, sessionId: "s_code", ts: seq, end: { reason: "end_turn", usage: { inputTokens: 100, outputTokens: 10, ...(contextTokens === undefined ? {} : { contextTokens }) } } }) as unknown as SessionRecord;

  function methods(o: { view?: SessionView; awaiting?: string; records?: SessionRecord[]; folder?: string; home?: string; window?: number; place?: { limit: number; room: number }; compacting?: "now" | "waits" } = {}) {
    const records = o.records ?? [];
    return sessionPanelMethods({
      home: o.home ?? temp("home"),
      view: (id) => (id === "s_code" ? (o.view ?? view()) : undefined),
      awaiting: (id) => id === o.awaiting,
      history: (_id, { afterSeq, limit }) => records.filter((r) => r.seq > afterSeq).slice(0, limit),
      length: () => records.length,
      localFolder: (root) => (o.folder !== undefined ? { path: o.folder } : { reason: `The session's folder is on Laptop (${root}).` }),
      contextWindowOf: () => o.window, compactPlaceOf: () => o.place, compactingOf: () => o.compacting,
      connectorsOf: async () => ({ total: 3, needSignIn: 1 }),
    }) as Record<string, (params: unknown, ctx: unknown) => Promise<unknown>>;
  }

  test("where the person's git writes files with other line ends (Git for Windows' own setting), only what they changed is a change, in a folder and in a worktree of it", async () => {
    const home = temp("crlf-home");
    writeFileSync(join(home, ".gitconfig"), "[core]\n\tautocrlf = true\n[user]\n\tname = t\n\temail = t@example.invalid\n");
    const was = process.env.HOME;
    process.env.HOME = home;
    try {
      const top = temp("crlf"), dir = join(top, "work"), tree = join(top, "tree");
      mkdirSync(dir);
      const own = async (...args: string[]) => { const r = await personGit(dir, args); if (!r.ok) throw new Error(`git ${args.join(" ")}: ${r.err}`); };
      await own("init", "-q", "-b", "main");
      writeFileSync(join(dir, "notes.txt"), "one\r\ntwo\r\nthree\r\n");
      writeFileSync(join(dir, "other.txt"), "a\r\nb\r\n");
      await own("add", ".");
      await own("commit", "-q", "-m", "first");
      await own("worktree", "add", "-q", "-b", "moss/x", tree);
      expect(readFileSync(join(tree, "notes.txt"), "utf8")).toBe("one\r\ntwo\r\nthree\r\n");
      for (const at of [dir, tree]) {
        expect((await folderDiff(at)).files).toEqual([]);
        writeFileSync(join(at, "notes.txt"), "one\r\nTWO\r\nthree\r\n");
        writeFileSync(join(at, "other.txt"), "a\r\nb\r\n");
        writeFileSync(join(at, "new.txt"), "new\r\nlines\r\n");
        const d = await folderDiff(at);
        expect(d.files.map((f) => [f.path, f.added, f.removed])).toEqual([["notes.txt", 1, 1], ["new.txt", 2, 0]]);
        expect(d.files.flatMap((f) => (f.hunks ?? []).flatMap((h) => h.lines.map((l) => `${l.kind}:${l.text}`)))).toEqual(["context:one", "del:two", "add:TWO", "context:three", "add:new", "add:lines"]);
        expect(await folderDiffLines(at, { path: "notes.txt", from: 1, to: 3 })).toEqual({ lines: ["one", "TWO", "three"], total: 3 });
      }
    } finally {
      if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
    }
  });

  test("a large patch keeps its counts and fits the phone frame", () => {
    const lines = Array.from({ length: 1200 }, () => ({ kind: "add" as const, text: "x".repeat(900) }));
    const result = phoneDiff({ base: "main", target: "working tree", targets: [], files: [
      { path: "long", status: "added", added: 1200, removed: 0, hunks: [{ header: "@@", lines }] },
    ] });
    expect(result.files[0]).toMatchObject({ added: 1200, tooLarge: true });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(1024 * 1024);
  });

  test("a phone searches nested names and text with its own cursor and the session's read rules", async () => {
    const root = "home/Studio/work", file = root + "/src/plan.md";
    const body = Buffer.from("Start here\nPlan A\nPlan B\n");
    const stat = (path: string) => ({
      path, type: path === root || path === root + "/src" ? "dir" as const : "file" as const,
      size: body.length, modifiedAt: 123, executable: false,
    });
    const phone = { caller: { kind: "user", client: "ios", device: "phone00000000000000" } } as const;
    const read: string[] = [];
    const m = sessionPanelMethods({
      home: temp("search"), view: () => view(), history: () => [], length: () => 0, localFolder: () => ({ reason: "none" }),
      access: {
        self: "Studio",
        refused: async (_, path) => path.endsWith("secret-plan.md") ? "private" : undefined,
        tree: {
          resolve: (path) => ({ computer: "Studio", path, area: "home" }),
          stat: async (path, opts) => {
            expect(opts.noFollow).toBe(true);
            if (path.endsWith("link-plan.md")) throw new Error("link");
            return stat(path);
          },
          list: async (path) => path === root ? [stat(root + "/src"), stat(root + "/secret-plan.md"), stat(root + "/link-plan.md")] : [stat(file)],
          readPart: async (path, opts) => {
            expect(opts.noFollow).toBe(true);
            read.push(path);
            return { encoding: "base64", data: body.toString("base64") };
          },
        },
      },
    });
    const find = m["session.findFiles"]!, query = { id: "s_code", query: "plan", mode: "both", limit: 1 };
    const first = await find(query, phone) as { hits: unknown[]; next: string };
    expect(first.hits).toEqual([{ path: "src/plan.md", folder: false }]);
    expect(read).toEqual([]);
    await expect(find({ ...query, cursor: first.next }, { ...phone })).rejects.toThrow("ended");
    const more = await find({ ...query, cursor: first.next, limit: 30 }, phone);
    expect(more).toEqual({ hits: [
      { path: "src/plan.md", folder: false, line: 2, text: "Plan A" },
      { path: "src/plan.md", folder: false, line: 3, text: "Plan B" },
    ], cut: true });
    expect(read).toEqual([file]);
    await expect(find({ ...query, cursor: first.next }, phone)).rejects.toThrow("ended");
    await expect(find({ ...query, path: "../other" }, phone)).rejects.toThrow();
    await expect(find(query, { caller: { kind: "session", sessionId: "s_code", sessionKind: "coding" } })).rejects.toThrow("only the user");
  });

  test("the phone sees allowed folder entries and diffs, and never receives a ruled-out file", async () => {
    const dir = repo();
    const seen: string[] = [];
    const phone = { caller: { kind: "user", client: "ios", device: "phone00000000000000" } } as const;
    const root = "home/Studio/work";
    const stat = (path: string) => ({
      path, type: path === root ? "dir" as const : "file" as const, size: 3, modifiedAt: 123, executable: false,
    });
    const m = sessionPanelMethods({
      home: dir, view: () => view(), history: () => [], length: () => 0, localFolder: () => ({ path: dir }),
      access: {
        self: "Studio",
        refused: async (_, path) => path.endsWith("kept.txt") || path.endsWith("new.md") ? "private" : undefined,
        tree: {
          resolve: (path) => ({ computer: "Studio", path: join(dir, path.slice(root.length)), area: "home" }),
          stat: async (path, opts) => {
            expect(opts.noFollow).toBe(true);
            if (path.endsWith("link")) throw new Error("link");
            return stat(path);
          },
          list: async () => [stat(root + "/kept.txt"), stat(root + "/pic.bin")],
          readPart: async (path, opts) => {
            expect(opts.noFollow).toBe(true);
            seen.push(path);
            return { encoding: "base64", data: "YWJj" };
          },
        },
      },
    });
    const files = (path: string) => m["session.files"]!({ id: "s_code", path, offset: 0 }, phone);
    expect(await files("")).toEqual({ entries: [{ name: "pic.bin", folder: false }] });
    for (const path of ["../other", "/other", "kept.txt", "link"]) await expect(files(path)).rejects.toBeDefined();
    expect(await files("pic.bin")).toMatchObject({ data: "YWJj" });
    expect(seen).toEqual([root + "/pic.bin"]);
    const result = await m["session.diff"]!({ id: "s_code" }, phone) as { files: { path: string }[] };
    expect(result.files.map((file) => file.path).sort()).toEqual(["gone.txt", "pic.bin"]);
  });

  test("a save into a folder on another environment is judged there, as the session's, and a refusal comes back in that environment's own words", async () => {
    const dir = repo(), root = "home/Laptop/work", phone = { caller: { kind: "user", client: "android", device: "phone00000000000000" } } as const;
    const why = "Laptop doesn't let another environment do this at its level";
    let text = "one", level: "read-only" | "automatic" = "read-only";
    const asked: unknown[] = [];
    const m = sessionPanelMethods({
      home: dir, view: () => view({ root, level: "ask" }), history: () => [], length: () => 0, localFolder: () => ({ reason: "on Laptop" }),
      access: {
        self: "Studio", refused: async () => undefined,
        tree: {
          resolve: (path) => ({ computer: "Laptop", path, area: "home" }),
          stat: async (path) => ({ path, type: "file", size: text.length, modifiedAt: 5, executable: false }),
          list: async () => [], readPart: async () => ({ encoding: "base64", data: "" }),
          write: async (_path, data, opts) => {
            asked.push({ as: opts.as, level: opts.level });
            if (level === "read-only") throw new ContractError("refused", why);
            text = data.encoding === "base64" ? Buffer.from(data.data, "base64").toString() : data.text;
          },
        },
      },
    });
    const save = () => m["session.saveFile"]!({ id: "s_code", path: "a.txt", data: Buffer.from("mine").toString("base64"), was: { size: 3, modified: 5 } }, phone);
    await expect(save()).rejects.toThrow(why);
    expect(text).toBe("one");
    level = "automatic";
    expect(await save()).toMatchObject({ saved: true, size: 4 });
    expect(text).toBe("mine");
    expect(asked).toEqual(Array(2).fill({ as: { kind: "session", sessionId: "s_code", sessionKind: "coding" }, level: "ask" }));
  });

  test("a file whose id could be read only after the yes is the same file: the save goes through", async () => {
    const dir = repo(), root = "home/Laptop/work", phone = { caller: { kind: "user", client: "android", device: "phone00000000000000" } } as const;
    for (const [before, after, saved] of [[undefined, "7", true], ["7", undefined, true], ["7", "8", false]] as const) {
      let id: string | undefined = before, written = false;
      const m = sessionPanelMethods({
        home: dir, view: () => view({ root }), history: () => [], length: () => 0, localFolder: () => ({ reason: "on Laptop" }),
        access: {
          self: "Studio", refused: async () => undefined,
          tree: {
            resolve: (path) => ({ computer: "Laptop", path, area: "home" }),
            stat: async (path) => ({ path, type: "file", size: 3, modifiedAt: 5, executable: false, ...(id === undefined ? {} : { id }) }),
            list: async () => [], readPart: async () => ({ encoding: "base64", data: "" }),
            write: async (_path, _data, opts) => { id = after; await opts.afterAnswer!(); written = true; },
          },
        },
      });
      expect(await m["session.saveFile"]!({ id: "s_code", path: "a.txt", data: "bWluZQ==", was: { size: 3, modified: 5 } }, phone)).toEqual(saved ? { saved: true, size: 3, modified: 5 } : { saved: false, why: "changed" });
      expect(written).toBe(saved);
    }
  });

  test("a phone saves the file it opened, never one that changed since unless the person chose to, and never a private one, a link or a path outside", async () => {
    const dir = repo(), root = "home/Studio/work", phone = { caller: { kind: "user", client: "android", device: "phone00000000000000" } } as const;
    const files = new Map([["a.txt", { text: "one", at: 5 }], ["kept.txt", { text: "mine", at: 5 }]]);
    const name = (path: string) => path.slice(root.length + 1);
    const written: string[] = [];
    const m = sessionPanelMethods({
      home: dir, view: () => view(), history: () => [], length: () => 0, localFolder: () => ({ path: dir }),
      access: {
        self: "Studio", refused: async (_, path) => (path.endsWith("kept.txt") ? "private" : undefined),
        tree: {
          resolve: (path) => ({ computer: "Studio", path: join(dir, path.slice(root.length)), area: "home" }),
          stat: async (path, opts) => {
            expect(opts.noFollow).toBe(true);
            if (path.endsWith("link")) throw new Error("link");
            if (path === root || path.endsWith("folder")) return { path, type: "dir", size: 0, modifiedAt: 1, executable: false };
            const f = files.get(name(path));
            return f === undefined ? null : { path, type: "file", size: f.text.length, modifiedAt: f.at, executable: false };
          },
          list: async () => [], readPart: async () => ({ encoding: "base64", data: "" }),
          write: async (path, data) => {
            written.push(path);
            files.set(name(path), { text: data.encoding === "base64" ? Buffer.from(data.data, "base64").toString() : data.text, at: 6 });
          },
        },
      },
    });
    const save = (path: string, text: string, was?: { size: number; modified: number }) => m["session.saveFile"]!({ id: "s_code", path, data: Buffer.from(text).toString("base64"), ...(was === undefined ? {} : { was }) }, phone);
    expect(await save("a.txt", "one two", { size: 3, modified: 5 })).toEqual({ saved: true, size: 7, modified: 6 });
    expect(files.get("a.txt")!.text).toBe("one two");
    // It changed since it was opened: nothing is written until the person says so.
    expect(await save("a.txt", "mine", { size: 3, modified: 5 })).toEqual({ saved: false, why: "changed" });
    expect(files.get("a.txt")!.text).toBe("one two");
    expect(await save("a.txt", "mine")).toEqual({ saved: true, size: 4, modified: 6 });
    expect(await save("b.txt", "new", { size: 3, modified: 5 })).toEqual({ saved: false, why: "gone" });
    // Emptied is a change too.
    expect(await save("a.txt", "", { size: 4, modified: 6 })).toEqual({ saved: true, size: 0, modified: 6 });
    const before = written.length;
    for (const path of ["../other", "/other", "kept.txt", "link", "folder", ".git/config"]) await expect(save(path, "x")).rejects.toBeDefined();
    await expect(m["session.saveFile"]!({ id: "s_code", path: "a.txt", data: "not base64" }, phone)).rejects.toBeDefined();
    await expect(m["session.saveFile"]!({ id: "s_code", path: "a.txt", data: "YQ==" }, { caller: { kind: "session", sessionId: "s_code", sessionKind: "coding" } })).rejects.toThrow("only the user");
    expect(written.length).toBe(before);
  });

  test("session.diff: the session's folder here; another environment's, or no folder, says why; an unknown session is not found", async () => {
    const dir = repo();
    const here = (await methods({ folder: dir })["session.diff"]!({ id: "s_code" }, USER)) as { files: unknown[] };
    expect(here.files.length).toBe(4);
    expect(await methods()["session.diff"]!({ id: "s_code" }, USER)).toEqual({ base: "", target: "working tree", targets: [], files: [], notice: "The session's folder is on Laptop (home/Studio/work)." });
    expect(await methods({ view: view({ root: undefined }) })["session.diff"]!({ id: "s_code" }, USER)).toMatchObject({ files: [], notice: "This session has no folder, so it has no changes to show." });
    await expect(methods()["session.diff"]!({ id: "s_other" }, USER)).rejects.toThrow("no session s_other");
  });

  test("a phone reads only the stored thumbnails of the requested step", async () => {
    const records = ["one", "two"].map((callId, i) => ({ type: "driver", seq: 3 + i, sessionId: "s_code", ts: 5,
      event: { type: "picture_preview", callId, n: 1, name: "plot.jpg", preview: "/9j/2Q==" } })) as SessionRecord[];
    const ask = methods({ records })["session.toolPreview"]!;
    expect(await ask({ id: "s_code", call: "two", after: 2 }, USER)).toEqual({ items: [{ n: 1, name: "plot.jpg", preview: "/9j/2Q==" }] });
    expect(await ask({ id: "s_code", call: "three", after: 2 }, USER)).toEqual({ items: [] });
  });

  test("session.outputs: the outputs folder's files, newest first, with their kinds and how many more", async () => {
    const home = temp("outhome");
    const dir = join(home, "outputs", "s_code");
    mkdirSync(dir, { recursive: true });
    for (const [i, n] of ["report.md", "chart.png", "data.csv", ".hidden"].entries()) {
      writeFileSync(join(dir, n), "x");
      utimesSync(join(dir, n), 1_000 + i, 1_000 + i);
    }
    mkdirSync(join(dir, "folder"));
    expect(await methods({ home })["session.outputs"]!({ id: "s_code", limit: 2 }, USER)).toEqual({ items: [{ id: "data.csv", name: "data.csv", kind: "file" }, { id: "chart.png", name: "chart.png", kind: "image" }], more: 1 });
    expect(await methods({ home: temp("empty") })["session.outputs"]!({ id: "s_code" }, USER)).toEqual({ items: [], more: 0 });
  });

  test("session.context with parts: what the agent said fills it, against the place it is made short at; the names only when asked for", async () => {
    const home = temp("context");
    const parts = { messages: 40_000, systemPrompt: 1_000, systemTools: 2_000, mcpTools: 3_000, memoryFiles: 2_000, skills: 1_000, mcpInstructions: 0, agents: 1_000 };
    const fill = { window: 200_000, tokens: 50_000, measured: true, parts, deferred: { systemTools: 0, mcpTools: 9_000 }, items: { mcpTools: [{ name: "find", tokens: 3_000, server: "issues" }], deferredMcpTools: [], memoryFiles: [], agents: [], skills: [] } };
    keepContext(home, "s_code", fill, 77);
    const place = { limit: 150_000, room: 25_000 };
    const read = (o: Parameters<typeof methods>[0], p: object = {}) => methods({ home, window: 200_000, records: [turn(0, 50_100)], place, ...o })["session.context"]!({ id: "s_code", ...p }, USER);
    expect(await read({})).toEqual({ used: 0.25, tokens: 50_000, window: 200_000, place, at: 77, measured: true });
    expect(await read({}, { parts: true })).toMatchObject({ tokens: 50_000, fill: { parts, deferred: fill.deferred, items: fill.items } });
    // Being made short, and made short: while no turn has run since.
    expect(await read({ compacting: "waits" })).toMatchObject({ compacting: "waits" });
    const short = (seq: number, outcome: string) => ({ type: "driver", seq, sessionId: "s_code", ts: seq, event: { type: "compaction", phase: "ended", outcome } }) as unknown as SessionRecord;
    keepContext(home, "s_code", { ...fill, tokens: 9_000, measured: false }, 90);
    expect(await read({ records: [turn(0, 50_100), short(1, "compacted")] })).toMatchObject({ tokens: 9_000, measured: false, compactedAt: 1 });
    expect(await read({ records: [turn(0, 50_100), short(1, "failed")] })).not.toHaveProperty("compactedAt");
    // An agent that says no more after it: the number of before no longer holds.
    keepContext(home, "s_code", null, 91);
    expect(await read({ records: [turn(0, 50_100), short(1, "compacted")] })).toEqual({ reported: false });
    expect(await read({ records: [turn(0, 50_100), short(1, "compacted"), turn(2, 8_000)] })).toMatchObject({ tokens: 8_000, place });
  });

  test("session.context: the last measured turn against the model's window; a bot's is null without a window or a measured turn, a coding session's or an agent's says its agent reported none", async () => {
    const records = [turn(0, 40_000), turn(1, 50_000), turn(2)];
    expect(await methods({ records, window: 200_000 })["session.context"]!({ id: "s_code" }, USER)).toEqual({ used: 0.25, tokens: 50_000, window: 200_000 });
    const bot = view({ kind: "bot" as SessionView["kind"] });
    expect(await methods({ view: bot, records, window: 200_000 })["session.context"]!({ id: "s_code" }, USER)).toEqual({ used: 0.25, tokens: 50_000, window: 200_000 });
    expect(await methods({ view: bot, records })["session.context"]!({ id: "s_code" }, USER)).toBeNull();
    expect(await methods({ view: bot, records: [turn(0)], window: 200_000 })["session.context"]!({ id: "s_code" }, USER)).toBeNull();
    // A coding session or an agent: never nothing; its agent's silence is said.
    for (const kind of ["coding", "agent"] as const) {
      const v = view({ kind });
      expect(await methods({ view: v, records })["session.context"]!({ id: "s_code" }, USER)).toEqual({ reported: false });
      expect(await methods({ view: v, records: [turn(0)], window: 200_000 })["session.context"]!({ id: "s_code" }, USER)).toEqual({ reported: false });
      expect(await methods({ view: v, records: [], window: 200_000 })["session.context"]!({ id: "s_code" }, USER)).toEqual({ reported: false });
    }
  });

  test("session.diff from a plugin's own connection needs files too: a third-party layer with conversation.read alone is refused, the bundled diff panel is served", async () => {
    const dir = repo();
    const grants: Record<string, string[]> = { "acme/diffy": ["conversation.read"], "moss/panel-diff": ["conversation.read", "files"] };
    const m = sessionPanelMethods({
      home: temp("home"),
      view: (id) => (id === "s_code" ? view() : undefined),
      history: () => [],
      length: () => 0,
      localFolder: () => ({ path: dir }),
      grantsOf: (id) => grants[id] ?? [],
    }) as Record<string, (params: unknown, ctx: unknown) => Promise<unknown>>;
    const as = (pluginId: string) => ({ caller: { kind: "plugin", pluginId } });
    await expect(m["session.diff"]!({ id: "s_code" }, as("acme/diffy"))).rejects.toMatchObject({ code: -32011, message: expect.stringContaining("needs the capability files as well") });
    expect(((await m["session.diff"]!({ id: "s_code" }, as("moss/panel-diff"))) as { files: unknown[] }).files.length).toBe(4);
    // The user's own clients are as they were.
    expect(((await m["session.diff"]!({ id: "s_code" }, USER)) as { files: unknown[] }).files.length).toBe(4);
  });

  test("a session's window is what its runtime said of the model it runs on, else the catalog's", () => {
    const catalog = (m: string) => (m === "a/known" ? 1_000_000 : undefined);
    expect(windowOf({ model: "a/known", window: 200_000 }, "a/known", catalog)).toBe(200_000);
    expect(windowOf({ model: "a/other", window: 200_000 }, "a/known", catalog)).toBe(1_000_000);
    expect(windowOf({ model: "a/other", window: 200_000 }, "a/new", catalog)).toBeUndefined();
    // On another environment by its own default: only what was said is known.
    expect(windowOf({ model: "a/other", window: 200_000 }, undefined, catalog)).toBe(200_000);
    expect(windowOf(undefined, "a/known", catalog)).toBe(1_000_000);
    expect(windowOf(undefined, undefined, catalog)).toBeUndefined();
  });

  test("session.connectors: the counts the daemon gives", async () => {
    expect(await methods()["session.connectors"]!({ id: "s_code" }, USER)).toEqual({ total: 3, needSignIn: 1 });
  });
  test("session.programs names the editors and terminals installed here, and session.folderOpen opens the folder in one", async () => {
    const dir = temp("folder"), apps = temp("apps");
    mkdirSync(join(apps, "Zed.app"));
    const did: string[][] = [];
    const make = (platform: NodeJS.Platform) => sessionPanelMethods({ home: temp("home"), view: () => view(), history: () => [], length: () => 0, localFolder: () => ({ path: dir }),
      programs: { platform, apps: [apps], which: (c) => (c === "code" ? "/usr/bin/code" : null), start: async (file, args) => { did.push([file, ...args]); } } });
    expect(await make("darwin")["session.programs"]!({}, USER)).toEqual({ programs: [{ id: "zed", name: "Zed" }] });
    expect(await make("linux")["session.programs"]!({}, USER)).toEqual({ programs: [{ id: "vscode", name: "VS Code" }] });
    await make("darwin")["session.folderOpen"]!({ id: "s_code", program: "zed" }, USER);
    await make("darwin")["session.folderOpen"]!({ id: "s_code", program: "zed" }, { caller: { kind: "user", client: "ios", device: "phone" } });
    await make("linux")["session.folderOpen"]!({ id: "s_code", program: "vscode" }, USER);
    expect(did).toEqual([["/usr/bin/open", "-a", join(apps, "Zed.app"), dir], ["/usr/bin/open", "-a", join(apps, "Zed.app"), dir], ["/usr/bin/code", dir]]);
    await expect(make("darwin")["session.folderOpen"]!({ id: "s_code", program: "cursor" }, USER)).rejects.toMatchObject({ message: "That program isn't installed here any more." });
  });
  test("session.folderOpen: the session's folder is shown here; one that is on another computer, or gone, is refused, and so is another device", async () => {
    const dir = temp("folder");
    const did: [string, boolean][] = [];
    let where: { path: string } | { reason: string } = { path: dir };
    const m = sessionPanelMethods({ home: temp("home"), view: (id) => (id === "s_code" ? view() : undefined), history: () => [], length: () => 0, localFolder: () => where, open: async (path, reveal) => { did.push([path, reveal]); } }) as Record<string, (params: unknown, ctx: unknown) => Promise<unknown>>;
    const call = (ctx: unknown = USER) => m["session.folderOpen"]!({ id: "s_code" }, ctx);
    expect(await call()).toEqual({ ok: true });
    await expect(call({ caller: { ...(USER as { caller: object }).caller, device: "a-phone" } })).rejects.toMatchObject({ message: "A session's folder can only be opened from the app on its own environment." });
    where = { path: join(dir, "gone") };
    await expect(call()).rejects.toMatchObject({ message: "This session's folder isn't there any more." });
    where = { reason: "another computer's" };
    await expect(call()).rejects.toMatchObject({ message: "This session's folder isn't on this environment." });
    expect(did).toEqual([[dir, false]]);
  });
  test("session.outputOpen: a file the list gives is opened, or shown in its folder; any other name is refused, and so is another device", async () => {
    const home = temp("home"), dir = join(home, "outputs", "s_code");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report.html"), "x");
    writeFileSync(join(dir, ".hidden"), "x");
    mkdirSync(join(dir, "folder"));
    writeFileSync(join(home, "outputs", "other.txt"), "x");
    const did: [string, boolean][] = [];
    const m = sessionPanelMethods({ home, view: (id) => (id === "s_code" ? view() : undefined), history: () => [], length: () => 0, localFolder: () => ({ path: dir }), open: async (path, reveal) => { did.push([path, reveal]); } }) as Record<string, (params: unknown, ctx: unknown) => Promise<unknown>>;
    const call = (output: string, action = "open", ctx: unknown = USER) => m["session.outputOpen"]!({ id: "s_code", output, action }, ctx);
    expect(await call("report.html")).toEqual({ ok: true });
    await call("report.html", "reveal");
    expect(did).toEqual([[join(dir, "report.html"), false], [join(dir, "report.html"), true]]);
    for (const name of [".hidden", "folder", "../other.txt", "gone.txt"]) await expect(call(name)).rejects.toMatchObject({ message: `${name} isn't there any more.` });
    await expect(call("report.html", "open", { caller: { ...(USER as { caller: object }).caller, device: "a-phone" } })).rejects.toMatchObject({ message: "A session's file can only be opened from the app on its own environment." });
    expect(did).toHaveLength(2);
  });
  test("session.nextMessages: what was made for the session, none where nothing makes them, and only for the person", async () => {
    const deps = (nextMessages?: { of(id: string): Promise<string[]> }) => ({ home: temp("next"), view: () => view(), history: () => [], length: () => 0, localFolder: () => ({ reason: "none" }), ...(nextMessages ? { nextMessages } : {}) });
    const ask = (m: ReturnType<typeof sessionPanelMethods>, ctx: never = USER) => m["session.nextMessages"]!({ id: "s_code" }, ctx);
    const made = sessionPanelMethods(deps({ of: async (id) => [`Go on with ${id}`] }));
    expect(await ask(made)).toEqual({ messages: ["Go on with s_code"] });
    expect(await ask(sessionPanelMethods(deps()))).toEqual({ messages: [] });
    await expect((async () => ask(made, { caller: { kind: "session", session: "s_code" } } as never))()).rejects.toThrow();
  });

  describe("a bot listed before its conversation's copy arrives", () => {
    const m = () => methods({ awaiting: "s_bot_wait" });
    const id = { id: "s_bot_wait" };
    test("session.diff on that bot answers an empty diff", async () => {
      expect(await m()["session.diff"]!(id, USER)).toMatchObject({ base: "", targets: [], files: [] });
    });
    test("session.outputs on that bot answers none", async () => {
      expect(await m()["session.outputs"]!(id, USER)).toEqual({ items: [], more: 0 });
    });
    test("session.context on that bot answers null", async () => {
      expect(await m()["session.context"]!(id, USER)).toBeNull();
    });
    test("session.connectors on that bot answers none", async () => {
      expect(await m()["session.connectors"]!(id, USER)).toEqual({ total: 0, needSignIn: 0 });
    });
    test("a session nobody has still answers not_found", async () => {
      for (const name of ["session.diff", "session.outputs", "session.context", "session.connectors"]) {
        await expect(m()[name]!({ id: "s_nobody" }, USER)).rejects.toMatchObject({ message: "no session s_nobody", data: { code: "not_found" } });
      }
    });
  });
});
