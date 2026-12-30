// A coding session's work (`sessions/work/`): what its folder is compared with, unfolding lines, switching a branch without
// losing anything, its pull requests from recorded answers of GitHub, how often GitHub is asked, its tasks and their steps,
// and the same calls from the person's other computer. Temporary repositories and a bare one in GitHub's place; the GitHub
// CLI is a stand-in that gives recorded answers, never the real one.
import { keepEditLines, stretch } from "../../diffs/edit-lines";
import { afterAll, describe, expect, test } from "bun:test";
import { FolderPoints } from "../work/points";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionTask, type SessionView, type SessionWork, type SessionWorkCall } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import type { SessionRecord } from "../../contracts/session-host";
import { backgroundOutputOf, reportingTasks } from "../../agents/moss-code/backend";
import { metaParentCall } from "../../agents/subagents";
import { folderCounts, folderDiff, folderDiffLines } from "../diff";
import { switchBranch } from "../work/branches";
import { createPr } from "../work/create-pr";
import { WorkFeed, type WorkHost } from "../work/feed";
import { askGithub, askQuery, type GhRunner, madePrs, makesPr } from "../work/github";
import { AGAIN_MS, ASK_GAP_MS, CHECKS_EVERY_MS, OPEN_EVERY_MS, PullRequests, type PullsTimer } from "../work/pulls";
import * as gitRuns from "../work/git";
import { localTierShippedByRepository } from "../../runtime-sdk/host/run-home/settings";
import { branchesOf, githubRepoOf, repoOf } from "../work/repo";
import { askComputer, mountSessionWork, sessionWork, type SessionWorkDeps } from "../work/rpc";
import { SeenChanges } from "../work/seen";
import { StepReader } from "../work/steps";
import { SessionTasks, serverIn } from "../work/tasks";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `moss-a-${name}-`)));
  temps.push(d);
  return d;
};
const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};
const commit = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", message);
};

/** A clone whose `origin` reads as a GitHub repository, with a bare folder in GitHub's place; on branch `fix`, one commit in. */
function clone(): { dir: string; bare: string } {
  const bare = temp("bare");
  git(bare, "init", "-q", "--bare", "-b", "main");
  const dir = temp("clone");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
  git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
  commit(dir, "a.txt", Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n") + "\n", "first");
  git(dir, "push", "-q", "-u", "origin", "main");
  git(dir, "remote", "set-head", "origin", "main");
  git(dir, "switch", "-q", "-c", "fix");
  commit(dir, "a.txt", readFileSync(join(dir, "a.txt"), "utf8").replace("line 20\n", "line twenty\n"), "Say twenty");
  return { dir, bare };
}

/** One pull request as GitHub's GraphQL answers it. */
const node = (o: { number: number; state?: string; isDraft?: boolean; checks?: string; owner?: string; closedAt?: string; title?: string; head?: string }) => ({
  number: o.number, title: o.title ?? `PR ${o.number}`, url: `https://github.com/acme/app/pull/${o.number}`, state: o.state ?? "OPEN", isDraft: o.isDraft ?? false,
  createdAt: "2026-01-02T00:00:00Z", closedAt: o.closedAt ?? null, ...(o.head === undefined ? {} : { headRefOid: o.head }), headRepositoryOwner: { login: o.owner ?? "acme" }, repository: { nameWithOwner: "acme/app" },
  commits: { nodes: [{ commit: { statusCheckRollup: o.checks === undefined ? null : { state: o.checks } } }] },
});
const answer = (nodes: unknown[][], remaining = 4_900) => ({ ok: true, err: "", out: JSON.stringify({ data: { rateLimit: { remaining, resetAt: "2026-01-02T01:00:00Z" }, ...Object.fromEntries(nodes.map((n, i) => [`a${i}`, { pullRequests: { nodes: n } }])) } }) });
const ASK = { owner: "acme", name: "app", branch: "fix", heads: ["acme"] };

/** A repository of its own with one commit on `main`. */
const repository = (name: string): string => {
  const dir = temp(name);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "a.txt", "a\n", "first");
  return dir;
};

describe("reading a repository", () => {
  test("twelve that ask at once share two readings of three programs each; one asked after a commit has that commit", async () => {
    const dir = repository("asked");
    // Its own folder's alone: a session another file left behind may read its folder meanwhile.
    let reads = 0;
    gitRuns.gitReads.told = (d) => { if (d === dir) reads++; };
    const all = await Promise.all(Array.from({ length: 12 }, () => repoOf(dir))).finally(() => { delete gitRuns.gitReads.told; });
    expect(reads).toBe(6);
    expect(new Set(all.map((r) => `${r?.branch} ${r?.head}`)).size).toBe(1);
    // One is under way as the commit is made: who asks after it isn't given that one.
    const early = repoOf(dir);
    commit(dir, "new.txt", "new\n", "new");
    const head = git(dir, "rev-parse", "HEAD").trim();
    expect((await repoOf(dir))?.head).toBe(head);
    await early;
  });
  test("its branch and commit are git's own: on a branch, one with a slash, a commit alone, a worktree, and before the first commit", async () => {
    const dir = repository("heads"), head = git(dir, "rev-parse", "HEAD").trim();
    expect(await repoOf(dir)).toMatchObject({ branch: "main", head });
    git(dir, "switch", "-qc", "fix/cart");
    expect(await repoOf(dir)).toMatchObject({ branch: "fix/cart", head });
    git(dir, "switch", "-q", "--detach");
    const alone = await repoOf(dir);
    expect([alone?.branch, alone?.head]).toEqual([undefined, head]);
    const tree = join(temp("trees"), "one");
    git(dir, "worktree", "add", "-q", "-b", "beside", tree);
    expect(await repoOf(tree)).toMatchObject({ branch: "beside", head, worktree: true });
    const empty = temp("empty");
    git(empty, "init", "-q", "-b", "main");
    const none = await repoOf(empty);
    expect([none?.branch, none?.head]).toEqual(["main", undefined]);
  });
});

describe("what a session's changes are compared with", () => {
  test("a branch opens against the one it left, commits and uncommitted work together; the other choices are its own branch and its last commit", async () => {
    const { dir } = clone();
    writeFileSync(join(dir, "new.txt"), "a\nb\n");
    const d = await folderDiff(dir);
    expect([d.base, d.target, d.targets, d.bases]).toEqual(["main", "working tree", ["working tree", "last commit"], ["main", "fix"]]);
    expect(d.files.map((f) => [f.path, f.added, f.removed])).toEqual([["a.txt", 1, 1], ["new.txt", 2, 0]]);
    expect((await folderDiff(dir, undefined, { base: "fix" })).files.map((f) => f.path)).toEqual(["new.txt"]);
    expect((await folderDiff(dir, undefined, { target: "last commit" })).files.map((f) => f.path)).toEqual(["a.txt"]);
    // The row's counts are the panel's.
    expect(await folderCounts(dir, (await repoOf(dir))!)).toEqual({ base: "main", added: 3, removed: 1, files: 2, uncommitted: 1 });
  });

  test("what main gained since isn't shown as removed; on main itself, commits not pushed yet count", async () => {
    const { dir } = clone();
    git(dir, "switch", "-q", "main");
    commit(dir, "later.txt", "x\n", "later");
    const ahead = await folderDiff(dir);
    expect([ahead.base, ahead.files.map((f) => f.path)]).toEqual(["origin/main", ["later.txt"]]);
    git(dir, "push", "-q", "origin", "main");
    expect(await folderDiff(dir)).toMatchObject({ base: "main", files: [] });
    git(dir, "switch", "-q", "fix");
    expect((await folderDiff(dir)).files.map((f) => f.path)).toEqual(["a.txt"]);
  });

  test("a base that isn't there gives the usual comparison and says so; a word that is no branch never reaches git", async () => {
    const { dir } = clone();
    for (const base of ["gone", "--output=x", "HEAD~1"]) {
      const d = await folderDiff(dir, undefined, { base });
      expect([d.base, d.notice]).toEqual(["main", `${base} isn't there to compare with now, so this is the usual comparison.`]);
    }
    expect(existsSync(join(dir, "x"))).toBe(false);
  });

  test("a file's mark stays while its changes do, and changes with them", async () => {
    const { dir } = clone();
    const mark = async () => (await folderDiff(dir)).files[0]!.mark;
    const first = await mark();
    expect(first).toBeString();
    expect(await mark()).toBe(first);
    writeFileSync(join(dir, "a.txt"), "other\n");
    expect(await mark()).not.toBe(first);
  });

  test("the lines between the changes unfold, from the folder or the commit; only of a file that changed", async () => {
    const { dir } = clone();
    expect(await folderDiffLines(dir, { path: "a.txt", from: 1, to: 3 })).toEqual({ lines: ["line 1", "line 2", "line 3"], total: 40 });
    writeFileSync(join(dir, "a.txt"), "short\n");
    expect(await folderDiffLines(dir, { path: "a.txt", from: 1, to: 9 })).toEqual({ lines: ["short"], total: 1 });
    expect((await folderDiffLines(dir, { path: "a.txt", target: "last commit", from: 20, to: 20 })).lines).toEqual(["line twenty"]);
    writeFileSync(join(dir, "same.txt"), "x\n");
    git(dir, "add", "same.txt"); git(dir, "commit", "-q", "-m", "same");
    for (const path of ["../a.txt", "/etc/hosts", ".git/config"]) await expect(folderDiffLines(dir, { path, from: 1, to: 2 })).rejects.toThrow("isn't among these changes");
    await expect(folderDiffLines(dir, { path: "same.txt", base: "fix", from: 1, to: 2 })).rejects.toThrow("isn't among these changes");
    await expect(folderDiffLines(dir, { path: "a.txt", from: 1, to: 2 }, async () => false)).rejects.toThrow("isn't among these changes");
  });
});

describe("switching a branch", () => {
  test("goes to a branch here, to one only the remote has, and to a new one; what isn't committed comes along", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "main:shared");
    git(dir, "fetch", "-q", "origin");
    writeFileSync(join(dir, "note.txt"), "mine\n");
    expect(branchesOf((await repoOf(dir))!).map((b) => [b.name, b.remote === true]).sort()).toEqual([["fix", false], ["main", false], ["shared", true]]);
    for (const [branch, create] of [["main", false], ["shared", false], ["fresh/one", true]] as const) {
      expect(await switchBranch(dir, branch, create)).toEqual({ branch });
      expect([git(dir, "branch", "--show-current"), readFileSync(join(dir, "note.txt"), "utf8")]).toEqual([branch, "mine\n"]);
    }
  });

  test("changes that don't fit stay as they are, and the person is told which: edited, untracked and ignored files", async () => {
    const { dir } = clone();
    writeFileSync(join(dir, "a.txt"), "my work\n");
    await expect(switchBranch(dir, "main")).rejects.toThrow("Changes you haven't committed don't fit main: a.txt. Nothing changed. Commit them first.");
    expect([git(dir, "branch", "--show-current"), readFileSync(join(dir, "a.txt"), "utf8")]).toEqual(["fix", "my work\n"]);
    git(dir, "checkout", "-q", "a.txt");
    git(dir, "switch", "-q", "main");
    commit(dir, "local.env", "theirs\n", "env");
    git(dir, "switch", "-q", "fix");
    writeFileSync(join(dir, "local.env"), "mine\n");
    await expect(switchBranch(dir, "main")).rejects.toThrow("files that would replace ones here that git doesn't track: local.env");
    writeFileSync(join(dir, ".git", "info", "exclude"), "local.env\n");
    await expect(switchBranch(dir, "main")).rejects.toThrow("Nothing changed");
    expect(readFileSync(join(dir, "local.env"), "utf8")).toBe("mine\n");
  });

  test("commits made on no branch aren't left behind: a branch is named for them first; where a branch or a tag has them it switches", async () => {
    const dir = repository("alone");
    git(dir, "switch", "-q", "--detach");
    expect(await switchBranch(dir, "main")).toEqual({ branch: "main" });
    git(dir, "switch", "-q", "--detach");
    commit(dir, "a.txt", "mine\n", "mine");
    await expect(switchBranch(dir, "main")).rejects.toThrow("The commits made here are on no branch: to keep them, make a new branch here first, then switch.");
    expect([git(dir, "branch", "--show-current"), readFileSync(join(dir, "a.txt"), "utf8")]).toEqual(["", "mine\n"]);
    git(dir, "tag", "kept");
    expect(await switchBranch(dir, "main")).toEqual({ branch: "main" });
    git(dir, "switch", "-q", "--detach", "kept");
    git(dir, "tag", "-d", "kept");
    expect(await switchBranch(dir, "mine", true)).toEqual({ branch: "mine" });
    expect(await switchBranch(dir, "main")).toEqual({ branch: "main" });
    expect(git(dir, "log", "--format=%s", "mine")).toBe("mine\nfirst");
  });

  test("a program the repository runs after a switch fails: it has switched, and says so", async () => {
    const dir = repository("hook");
    git(dir, "branch", "next");
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(dir, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    expect(await switchBranch(dir, "next")).toEqual({ branch: "next" });
    expect(git(dir, "branch", "--show-current")).toBe("next");
  });

  test("a new branch git can't keep beside one there is, is refused with that one's name", async () => {
    const dir = repository("beside");
    git(dir, "branch", "fix");
    git(dir, "branch", "try/one");
    await expect(switchBranch(dir, "fix/cart", true)).rejects.toThrow("There is a branch called fix, and git can't keep fix/cart beside it. Choose another name.");
    await expect(switchBranch(dir, "try", true)).rejects.toThrow("There is a branch called try/one, and git can't keep try beside it. Choose another name.");
    expect(git(dir, "branch", "--show-current")).toBe("main");
    // One only the remote has: git would write its files before it finds that out.
    const cloned = clone().dir;
    git(cloned, "push", "-q", "origin", "main:fix/cart");
    git(cloned, "fetch", "-q", "origin");
    await expect(switchBranch(cloned, "fix/cart")).rejects.toThrow("There is a branch called fix here, and git can't keep fix/cart beside it. Nothing changed. Rename or remove fix first.");
    expect([git(cloned, "branch", "--show-current"), git(cloned, "status", "--porcelain")]).toEqual(["fix", ""]);
  });

  test("while a rebase is under way that is what is said, not to make a branch; another folder or any other ref that has the commits is enough to switch, a stash is not", async () => {
    const dir = repository("steps");
    git(dir, "switch", "-qc", "next"); commit(dir, "a.txt", "next\n", "next");
    git(dir, "switch", "-q", "main"); commit(dir, "a.txt", "main\n", "main");
    git(dir, "switch", "-q", "next");
    expect(() => git(dir, "rebase", "main")).toThrow();
    for (const create of [false, true]) await expect(switchBranch(dir, create ? "new" : "main", create)).rejects.toThrow("Another git step is under way in this folder. Nothing changed. Finish it first.");
    git(dir, "rebase", "--abort");
    // Bisecting stands on a commit too, and git switches from there.
    git(dir, "bisect", "start", "-q", "next", "main");
    expect(await switchBranch(dir, "main")).toEqual({ branch: "main" });
    git(dir, "bisect", "reset", "next");
    for (const hold of [() => git(dir, "worktree", "add", "-q", "--detach", join(temp("beside"), "one")), () => git(dir, "update-ref", "refs/pull/1/head", "HEAD")]) {
      git(dir, "switch", "-q", "--detach");
      commit(dir, "a.txt", `${Math.random()}\n`, "alone");
      await expect(switchBranch(dir, "main")).rejects.toThrow("The commits made here are on no branch");
      writeFileSync(join(dir, "a.txt"), "put aside\n");
      git(dir, "stash");
      await expect(switchBranch(dir, "main")).rejects.toThrow("The commits made here are on no branch");
      git(dir, "stash", "drop", "-q");
      hold();
      expect(await switchBranch(dir, "main")).toEqual({ branch: "main" });
    }
  });

  test("a broken branch is said as such: the others aren't told to be gone, and nothing is left behind", async () => {
    const dir = repository("broken");
    git(dir, "branch", "next");
    writeFileSync(join(dir, ".git", "refs", "heads", "broken"), `${"1".repeat(40)}\n`);
    await expect(switchBranch(dir, "next")).rejects.toThrow("git couldn't read this repository's branches: one of them is broken, perhaps. Nothing changed. git fsck there says which.");
    git(dir, "switch", "-q", "--detach");
    commit(dir, "a.txt", "mine\n", "mine");
    await expect(switchBranch(dir, "next")).rejects.toThrow("git couldn't say whether a branch holds the commits made here, so the folder stays where it is.");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("mine\n");
  });

  // (Not on Windows: git's stand-in is a shell script.)
  test.skipIf(process.platform === "win32")("where git can't say what a switch would leave behind, or what it did, that is said and nothing is promised", async () => {
    const dir = repository("unsaid"), bin = temp("bin"), path = process.env.PATH!;
    git(dir, "branch", "next");
    commit(dir, "a.txt", "main\n", "more");
    const without = async (command: string) => {
      writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" ${command} "*) exit 128 ;; esac\nexec "${Bun.which("git", { PATH: path })}" "$@"\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${path}`;
      try { return await switchBranch(dir, "next").then((r) => r.branch, (err: Error) => err.message); } finally { process.env.PATH = path; }
    };
    git(dir, "switch", "-q", "--detach");
    expect(await without("rev-list")).toBe("git couldn't say whether a branch holds the commits made here, so the folder stays where it is. Make a new branch here first, then switch.");
    expect(git(dir, "branch", "--show-current")).toBe("");
    git(dir, "switch", "-q", "main");
    writeFileSync(join(dir, "a.txt"), "mine\n");
    expect(await without("status")).toBe("Changes you haven't committed don't fit next: a.txt. Commit them first. The folder couldn't be read before, so look at its changes before you go on.");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("mine\n");
  });

  test("git that stops in the middle of a switch isn't said to have changed nothing", async () => {
    const dir = repository("halfway");
    git(dir, "switch", "-qc", "next");
    for (const f of ["b.txt", "c.bin", "d.txt"]) writeFileSync(join(dir, f), `${f}\n`);
    writeFileSync(join(dir, ".gitattributes"), "*.bin filter=away\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "more"); git(dir, "switch", "-q", "main");
    git(dir, "config", "filter.away.smudge", "false"); git(dir, "config", "filter.away.required", "true");
    const said = await switchBranch(dir, "next").catch((err: Error) => err.message), left = git(dir, "status", "--porcelain");
    expect(git(dir, "branch", "--show-current")).toBe("main");
    expect(said).toBe(left === "" ? "git didn't switch to next. Nothing changed." : "git stopped on the way to next: the folder is still on main, and files of next may be among its changes. git stash -u there puts all changes aside, where nothing is lost.");
  });

  test("a branch another folder has open, one that isn't there and a name git doesn't take are refused in plain words", async () => {
    const { dir } = clone();
    git(dir, "worktree", "add", "-q", join(temp("other"), "w"), "main");
    await expect(switchBranch(dir, "main")).rejects.toThrow("main is open in another folder");
    await expect(switchBranch(dir, "gone")).rejects.toThrow("gone isn't there any more");
    await expect(switchBranch(dir, "--detach", true)).rejects.toThrow("git doesn't take that as a branch name");
    await expect(switchBranch(dir, "fix", true)).rejects.toThrow("already a branch called fix");
  });
});

describe("what GitHub says of a branch", () => {
  test("a repository's address in each form, and none for another host", () => {
    for (const url of ["https://github.com/acme/app.git", "https://github.com/acme/app", "git@github.com:acme/app.git", "git@github.com-work:acme/app.git", "ssh://git@github.com/acme/app.git"]) expect([url, githubRepoOf(url)]).toEqual([url, { owner: "acme", name: "app" }]);
    for (const url of ["https://gitlab.com/acme/app", "https://github.com.evil.example/acme/app", "/srv/app.git", "https://github.com/acme"]) expect([url, githubRepoOf(url)]).toEqual([url, undefined]);
  });

  test("how much a pull request changes, and its checks in numbers: how many there are, are over and failed", async () => {
    const of = (contexts: unknown) => ({ ...node({ number: 5 }), additions: 14_005, deletions: 1_106, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts } } }] } });
    const gh: GhRunner = async () => answer([[of({ checkRunCountsByState: [{ state: "SUCCESS", count: 98 }, { state: "FAILURE", count: 8 }, { state: "QUEUED", count: 17 }], statusContextCountsByState: [{ state: "ERROR", count: 1 }] }), of(null)]]);
    const r = await askGithub(gh, [ASK]);
    expect(r.ok && r.found.get("acme/app#fix")!.map((p) => [p.added, p.removed, p.counts])).toEqual([[14_005, 1_106, { total: 124, done: 107, failed: 9 }], [14_005, 1_106, undefined]]);
  });

  test("the state of each pull request and of its checks; another person's fork with a branch of that name is left out", async () => {
    const gh: GhRunner = async () => answer([[node({ number: 5, checks: "PENDING" }), node({ number: 4, isDraft: true, checks: "FAILURE" }), node({ number: 3, state: "MERGED", checks: "SUCCESS", closedAt: "2026-01-03T00:00:00Z" }), node({ number: 2, state: "CLOSED" }), node({ number: 1, owner: "stranger" })]]);
    const r = await askGithub(gh, [ASK]);
    expect(r.ok && r.found.get("acme/app#fix")!.map((p) => [p.number, p.state, p.checks])).toEqual([[5, "open", "running"], [4, "draft", "failed"], [3, "merged", "passed"], [2, "closed", undefined]]);
  });

  test("many branches are one question, their names sent as values", () => {
    const q = askQuery([ASK, { ...ASK, branch: 'x"){evil' }]);
    expect(q.query).not.toContain("evil");
    expect(q.variables).toEqual({ o0: "acme", n0: "app", b0: "fix", o1: "acme", n1: "app", b1: 'x"){evil' });
  });

  test("a pull request is asked about by its number in the same question, whoever's branch it is from", async () => {
    const other = { ...node({ number: 13, owner: "stranger" }), url: "https://github.com/acme/tools/pull/13", repository: { nameWithOwner: "acme/tools" } };
    const asks = [ASK, { owner: "acme", name: "tools", number: 13 }, { owner: "acme", name: "tools", number: 14 }];
    const q = askQuery(asks);
    expect([q.variables, q.query.includes("pullRequest(number:$p1)")]).toEqual([{ o0: "acme", n0: "app", b0: "fix", o1: "acme", n1: "tools", p1: 13, o2: "acme", n2: "tools", p2: 14 }, true]);
    const r = await askGithub(async () => ({ ok: true, err: "", out: JSON.stringify({ data: { a0: { pullRequests: { nodes: [] } }, a1: { pullRequest: other }, a2: null } }) }), asks);
    expect(r.ok && [...r.found].map(([k, p]) => [k, p.map((x) => x.number)])).toEqual([["acme/app#fix", []], ["acme/tools!13", [13]], ["acme/tools!14", []]]);
  });

  test("a command that makes a pull request, and the addresses it prints", () => {
    expect(["gh pr create --fill", "cd ../tools && gh -R acme/tools pr create -t x", "gh pr new", "gh pr view 3", "echo gh; npm pr create", "git push"].map(makesPr)).toEqual([true, true, true, false, false, false]);
    expect(madePrs("Creating pull request for fix into main in acme/tools\n\nhttps://github.com/acme/tools/pull/13\n  https://github.com/acme/tools/pull/13\nsee https://github.com/acme/app/pull/2 for more\nhttps://github.com/acme/app/issues/4\nhttps://example.com/acme/app/pull/5\n")).toEqual(["https://github.com/acme/tools/pull/13"]);
  });

  test("no GitHub CLI, no sign-in and the hourly limit are told apart; one repository that can't be read doesn't spoil the rest", async () => {
    const of = async (r: Awaited<ReturnType<GhRunner>>) => { const a = await askGithub(async () => r, [ASK]); return a.ok ? "ok" : a.why; };
    expect(await of({ ok: false, out: "", err: "", missing: true })).toBe("signed-out");
    expect(await of({ ok: false, out: "", err: "To get started with GitHub CLI, please run:  gh auth login" })).toBe("signed-out");
    expect(await of({ ok: false, out: "", err: "gh: API rate limit exceeded for user ID 1 (HTTP 403)" })).toBe("limited");
    expect(await of({ ok: false, out: "", err: "error connecting to api.github.com" })).toBe("failed");
    const part = await askGithub(async () => ({ ...answer([[], [node({ number: 7 })]]), ok: false, err: "gh: Could not resolve to a Repository" }), [{ ...ASK, name: "gone" }, ASK]);
    expect(part.ok && [part.found.get("acme/gone#fix"), part.found.get("acme/app#fix")!.length]).toEqual([[], 1]);
  });
});

/** A clock whose timers fire as it is moved on. */
function clock() {
  let now = 1_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let n = 0;
  const timer: PullsTimer = { set: (fn, ms) => { timers.set(++n, { at: now + ms, fn }); return n; }, clear: (h) => { timers.delete(h as number); } };
  return {
    timer, now: () => now, waiting: () => timers.size,
    async go(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (next === undefined) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      now = end;
    },
  };
}

describe("how often GitHub is asked", () => {
  const setup = (say: (asks: number) => Awaited<ReturnType<GhRunner>>) => {
    const c = clock();
    const asked: number[] = [];
    const pulls = new PullRequests({ gh: async (_a, o) => { asked.push(Object.keys((JSON.parse(o.input!) as { variables: object }).variables).length / 3); return say(asked.length); }, changed: () => {}, now: c.now, timer: c.timer });
    return { c, asked, pulls };
  };

  test("a hundred sessions' branches are three questions, half a minute apart", async () => {
    const { c, asked, pulls } = setup(() => answer([]));
    for (let i = 0; i < 100; i++) pulls.note({ ...ASK, branch: `b${i}` }, "sha");
    await c.go(0);
    expect(asked).toEqual([40]);
    await c.go(ASK_GAP_MS - 1);
    expect(asked).toEqual([40]);
    await c.go(ASK_GAP_MS + 1);
    expect(asked).toEqual([40, 40, 20]);
  });

  test("a branch with no pull request is asked about when it is pushed, or when its turn ended a minute on: never on a clock", async () => {
    const { c, asked, pulls } = setup(() => answer([[]]));
    pulls.note(ASK, "one");
    await c.go(24 * 3600_000);
    expect([asked.length, c.waiting()]).toEqual([1, 0]);
    pulls.note(ASK, "one");
    await c.go(AGAIN_MS);
    expect(asked.length).toBe(1);
    pulls.note(ASK, "one", true);
    await c.go(0);
    pulls.note(ASK, "two");
    await c.go(ASK_GAP_MS);
    expect(asked.length).toBe(3);
  });

  test("an open one is asked again every ten minutes, every minute while its checks run, and not at all once it is merged", async () => {
    const says = [node({ number: 1, checks: "PENDING" }), node({ number: 1, checks: "SUCCESS" }), node({ number: 1, state: "MERGED", closedAt: "2026-01-03T00:00:00Z" })];
    const { c, asked, pulls } = setup((n) => answer([[says[Math.min(n, 3) - 1]]]));
    pulls.note(ASK, "one");
    await c.go(0);
    await c.go(CHECKS_EVERY_MS);
    expect([asked.length, pulls.of("acme/app#fix")[0]!.checks]).toEqual([2, "passed"]);
    await c.go(OPEN_EVERY_MS - 1);
    expect(asked.length).toBe(2);
    await c.go(1);
    expect([asked.length, pulls.of("acme/app#fix")[0]!.state]).toEqual([3, "merged"]);
    pulls.note(ASK, "one", true);
    await c.go(24 * 3600_000);
    expect(asked.length).toBe(3);
  });

  test("the hourly limit, or little of it left, holds every question until it starts over", async () => {
    const limited = setup(() => ({ ok: false, out: "", err: "API rate limit exceeded" }));
    limited.pulls.note(ASK, "one");
    await limited.c.go(29 * 60_000);
    expect(limited.asked.length).toBe(1);
    const low = setup(() => answer([[]], 500));
    low.pulls.note(ASK, "one");
    await low.c.go(0);
    low.pulls.note(ASK, "two");
    await low.c.go(60 * 60_000);
    expect(low.asked.length).toBe(1);
  });

  test("a branch no session has any more is let go", async () => {
    const { c, asked, pulls } = setup(() => answer([[node({ number: 1 })]]));
    pulls.note(ASK, "one");
    await c.go(0);
    pulls.keep(new Set());
    await c.go(24 * 3600_000);
    expect([asked.length, pulls.of("acme/app#fix"), c.waiting()]).toEqual([1, [], 0]);
  });
});

/** A signed-in GitHub CLI: what it was told to make, and the answers it gives. */
function ghStandIn(o: { signedIn?: boolean; create?: { ok: boolean; out: string; err: string }; nodes?: () => unknown[] } = {}) {
  const calls: { args: string[]; input?: string }[] = [];
  const gh: GhRunner = async (args, x) => {
    calls.push({ args, ...(x.input === undefined ? {} : { input: x.input }) });
    if (args[0] === "auth") return { ok: o.signedIn !== false, out: "", err: "" };
    if (args[0] === "pr") return o.create ?? { ok: true, out: "https://github.com/acme/app/pull/9\n", err: "" };
    const asked = (JSON.parse(x.input!) as { variables: Record<string, string | number> }).variables;
    const at = Object.keys(asked).filter((k) => /^[bp]/.test(k)).map((k) => (k.startsWith("b") ? { pullRequests: { nodes: o.nodes?.() ?? [] } }
      : { pullRequest: { ...node({ number: asked[k] as number }), url: `https://github.com/${asked[`o${k.slice(1)}`]}/${asked[`n${k.slice(1)}`]}/pull/${asked[k]}`, repository: { nameWithOwner: `${asked[`o${k.slice(1)}`]}/${asked[`n${k.slice(1)}`]}` } } }));
    return { ok: true, err: "", out: JSON.stringify({ data: { rateLimit: { remaining: 4_900, resetAt: "2026-01-02T01:00:00Z" }, ...Object.fromEntries(at.map((a, i) => [`a${i}`, a])) } }) };
  };
  return { gh, calls, made: () => calls.filter((c) => c.args[0] === "pr") };
}

describe("making a pull request", () => {
  test("publishes the branch and makes it from its own commit, and what isn't committed stays out", async () => {
    const { dir, bare } = clone();
    writeFileSync(join(dir, "draft.txt"), "later\n");
    const s = ghStandIn({ nodes: () => [node({ number: 9, title: "Say twenty", checks: "PENDING" })] });
    const pulls = new PullRequests({ gh: s.gh, changed: () => {} });
    expect(await createPr(dir, {}, { gh: s.gh, pulls })).toEqual({ number: 9, repo: "acme/app", title: "Say twenty", url: "https://github.com/acme/app/pull/9", state: "open", checks: "running" });
    expect(git(bare, "rev-parse", "fix")).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(bare, "ls-tree", "--name-only", "fix")).toBe("a.txt");
    expect(s.made().map((c) => [c.args.slice(2, 10), c.input])).toEqual([[["--repo", "acme/app", "--head", "fix", "--base", "main", "--title", "Say twenty"], ""]]);
    pulls.close();
  });

  test("into a branch that is only on GitHub, with the commits it doesn't have", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "main:dev");
    git(dir, "fetch", "-q", "origin");
    const s = ghStandIn({ nodes: () => [node({ number: 9, title: "Say twenty" })] });
    const pulls = new PullRequests({ gh: s.gh, changed: () => {} });
    expect(await createPr(dir, { base: "dev" }, { gh: s.gh, pulls })).toMatchObject({ number: 9, title: "Say twenty" });
    expect(s.made().map((c) => c.args.slice(6, 10))).toEqual([["--base", "dev", "--title", "Say twenty"]]);
    pulls.close();
  });

  test("several commits take the session's title and are listed; the caller's own words win", async () => {
    const { dir } = clone();
    commit(dir, "b.txt", "b\n", "Add b");
    const s = ghStandIn();
    const x = { gh: s.gh, pulls: new PullRequests({ gh: s.gh, changed: () => {} }) };
    await createPr(dir, { sessionTitle: "Twenty and b" }, x);
    await createPr(dir, { title: "Mine", body: "Words", draft: true }, x);
    expect(s.made().map((c) => [c.args[c.args.indexOf("--title") + 1], c.input, c.args.includes("--draft")])).toEqual([["Twenty and b", "- Say twenty\n- Add b", false], ["Mine", "Words", true]]);
    x.pulls.close();
  });

  test("no sign-in, nothing committed, on main itself, or not on GitHub: refused with the reason, and nothing is published", async () => {
    const out = ghStandIn({ signedIn: false });
    const x = { gh: out.gh, pulls: new PullRequests({ gh: out.gh, changed: () => {} }) };
    const { dir, bare } = clone();
    await expect(createPr(dir, {}, x)).rejects.toThrow("You aren't signed in to GitHub");
    git(dir, "switch", "-q", "-c", "empty", "origin/main");
    await expect(createPr(dir, {}, x)).rejects.toThrow("Nothing is committed on empty yet");
    git(dir, "switch", "-q", "main");
    await expect(createPr(dir, {}, x)).rejects.toThrow("The folder is on main itself");
    git(dir, "switch", "-q", "fix");
    git(dir, "remote", "set-url", "origin", bare);
    await expect(createPr(dir, {}, x)).rejects.toThrow("isn't on GitHub");
    expect([git(bare, "branch", "--list"), out.made().length]).toEqual(["* main", 0]);
  });

  test("a remote with newer commits on the branch is said as such, and GitHub is asked for nothing", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "fix");
    git(dir, "commit", "-q", "--amend", "-m", "Rewritten");
    const s = ghStandIn();
    await expect(createPr(dir, {}, { gh: s.gh, pulls: new PullRequests({ gh: s.gh, changed: () => {} }) })).rejects.toThrow("GitHub has newer commits on fix. Pull them first.");
    expect(s.made().length).toBe(0);
  });
});

const view = (o: Partial<SessionView> = {}): SessionView => ({ id: "s_code", kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 2, root: "home/Studio/work", ...o }) as SessionView;
const driver = (seq: number, event: Record<string, unknown>, id = "s_code"): SessionRecord => ({ type: "driver", seq, sessionId: id, ts: seq * 10, event }) as unknown as SessionRecord;

/** A session host as the work needs it, over plain views and records. */
function hostOf(views: SessionView[], records: Record<string, SessionRecord[]> = {}) {
  const watchers = new Set<(v: SessionView) => void>();
  const taps = new Set<(e: { record: SessionRecord; view: SessionView }) => void>();
  const branches = new Map<string, readonly string[]>();
  const linked = new Map<string, readonly string[]>();
  const cleared = new Map<string, number>();
  const stopped: string[] = [];
  const work = new Map<string, SessionWork>();
  const tasks = new SessionTasks(() => 100);
  const host: WorkHost & NonNullable<SessionWorkDeps["host"]> = {
    list: () => views.map((v) => ({ ...v })), get: (id) => views.find((v) => v.id === id),
    watch: (fn) => { watchers.add(fn); return () => watchers.delete(fn); }, tap: (fn) => { taps.add(fn); return () => taps.delete(fn); },
    setWork: (id, w) => { if (w === undefined) work.delete(id); else work.set(id, w); },
    workBranches: (id) => branches.get(id) ?? [], setWorkBranches: (id, b) => { branches.set(id, b); }, linkedPrs: (id) => linked.get(id) ?? [], setLinkedPrs: (id, u) => { linked.set(id, u); const v = views.find((x) => x.id === id); if (v !== undefined) for (const fn of watchers) fn({ ...v }); },
    history: (id, o) => (records[id] ?? []).filter((r) => r.seq > o.afterSeq).slice(0, o.limit), length: (id) => (records[id] ?? []).length,
    tasks, tasksClearedAt: (id) => cleared.get(id) ?? 0, clearTasks: (id) => { tasks.clear(id); cleared.set(id, 1_000); }, stop: async (id) => { stopped.push(id); },
  };
  return { host, work, branches, linked, stopped, tasks, record: (record: SessionRecord) => { for (const fn of taps) fn({ record, view: views.find((v) => v.id === record.sessionId)! }); }, say: (id: string, patch: Partial<SessionView>) => { const v = views.find((x) => x.id === id)!; Object.assign(v, patch); for (const fn of watchers) fn({ ...v }); } };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(10); expect(ok()).toBe(true); };

describe("a session's row", () => {
  test("says its branch, repository, counts and pull requests; follows a turn's work and a switch made in a terminal", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "fix");
    const s = ghStandIn({ nodes: () => [node({ number: 9, checks: "SUCCESS" }), node({ number: 2, state: "CLOSED", closedAt: "2020-01-01T00:00:00Z" })] });
    // It began long after number 2, an older branch of the same name, was closed.
    const h = hostOf([view({ startedAt: Date.parse("2026-01-01T00:00:00Z") })]);
    const pulls: PullRequests = new PullRequests({ gh: s.gh, changed: () => feed.pullsChanged() });
    const feed = new WorkFeed({ host: h.host, pulls, folderOf: () => dir, firstLookMs: 0, gapMs: 0, settleMs: 5 });
    feed.start();
    await until(() => h.work.get("s_code")?.prs !== undefined);
    expect(h.work.get("s_code")).toEqual({ branch: "fix", repository: "acme/app", changes: 1, added: 1, removed: 1, prs: [{ number: 9, repo: "acme/app", title: "PR 9", url: "https://github.com/acme/app/pull/9", state: "open", checks: "passed" }] });
    h.say("s_code", { status: "prompting" });
    writeFileSync(join(dir, "more.txt"), "1\n2\n");
    h.say("s_code", { status: "idle" });
    await until(() => h.work.get("s_code")?.changes === 2);
    expect([h.work.get("s_code")!.added, h.branches.get("s_code")]).toEqual([3, ["fix"]]);
    // The branch its turn ended on keeps its pull request when the folder moves on.
    git(dir, "switch", "-q", "main");
    await until(() => h.work.get("s_code")?.branch === "main");
    expect(h.work.get("s_code")!.prs?.map((p) => p.number)).toEqual([9]);
    feed.close();
  });

  test("what its merged pull requests held: their last commit, of its own ones only; a row doesn't carry it", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "fix");
    const [held, open] = ["a".repeat(40), "b".repeat(40)];
    const s = ghStandIn({ nodes: () => [node({ number: 3, state: "MERGED", closedAt: "2026-01-03T00:00:00Z", head: held }), node({ number: 4, head: open }), node({ number: 5, state: "MERGED", closedAt: "2026-01-03T00:00:00Z", head: "--all" })] });
    const h = hostOf([view()]);
    const pulls: PullRequests = new PullRequests({ gh: s.gh, changed: () => feed.pullsChanged() });
    const feed = new WorkFeed({ host: h.host, pulls, folderOf: () => dir, firstLookMs: 0, gapMs: 0, settleMs: 5 });
    feed.start();
    await until(() => h.work.get("s_code")?.prs !== undefined);
    expect(feed.mergedHeads(h.host.get("s_code")!, (await repoOf(dir))!)).toEqual([held]);
    expect(JSON.stringify(h.work.get("s_code"))).not.toContain(held);
    feed.close();
  });

  test("a tool call's change waits for the next reading's time; a turn's end and a switch made in a terminal don't", async () => {
    const { dir } = clone();
    const h = hostOf([view()]);
    const feed = new WorkFeed({ host: h.host, pulls: new PullRequests({ gh: ghStandIn().gh, changed: () => {} }), folderOf: () => dir, firstLookMs: 0, gapMs: 60_000, settleMs: 5 });
    feed.start();
    await until(() => h.work.get("s_code")?.changes === 1);
    h.say("s_code", { status: "prompting" });
    writeFileSync(join(dir, "more.txt"), "1\n2\n");
    h.record(driver(1, { type: "tool_result" }));
    await Bun.sleep(100);
    expect(h.work.get("s_code")!.changes).toBe(1);
    h.say("s_code", { status: "idle" });
    await until(() => h.work.get("s_code")?.changes === 2);
    git(dir, "switch", "-q", "main");
    await until(() => h.work.get("s_code")?.branch === "main");
    feed.close();
  });

  test("a pull request its agent made elsewhere is linked to it, one from its own branch is only its own; the person takes a link away", async () => {
    const { dir } = clone();
    git(dir, "push", "-q", "origin", "fix");
    const h = hostOf([view({ status: "prompting" }), view({ id: "s_other", root: "home/Studio/work" })]);
    const s = ghStandIn({ nodes: () => [node({ number: 9 })] });
    const pulls: PullRequests = new PullRequests({ gh: s.gh, changed: () => feed.pullsChanged() });
    const feed = new WorkFeed({ host: h.host, pulls, folderOf: () => dir, firstLookMs: 60_000, gapMs: 0, settleMs: 5 });
    feed.start();
    const ran = (seq: number, id: string, command: string, output: string) => { h.record(driver(seq, { type: "agent_tool_call", id, title: command, status: "pending", rawInput: { command } })); h.record(driver(seq + 1, { type: "agent_tool_call_update", id, status: "completed", output })); };
    ran(1, "look", "gh pr view 3 --json url", "https://github.com/acme/tools/pull/3\n");
    ran(3, "own", "gh pr create --fill", "https://github.com/acme/app/pull/9\n");
    ran(5, "there", "cd ../tools && gh pr create --fill", "https://github.com/acme/tools/pull/13\n");
    expect(h.linked).toEqual(new Map([["s_code", ["https://github.com/acme/app/pull/9", "https://github.com/acme/tools/pull/13"]]]));
    const said = (id: string) => (h.work.get(id)?.prs ?? []).map((p) => [p.repo, p.number, p.linked]);
    await until(() => said("s_code").length === 2);
    expect([said("s_code"), said("s_other"), s.calls.length]).toEqual([[["acme/app", 9, undefined], ["acme/tools", 13, true]], [["acme/app", 9, undefined]], 1]);
    h.host.setLinkedPrs("s_code", []);
    expect(said("s_code")).toEqual([["acme/app", 9, undefined]]);
    feed.close();
  });

  test("a session whose branch was never pushed, or on main, asks GitHub nothing; a folder with no git says nothing", async () => {
    const { dir } = clone();
    const plain = temp("plain");
    const s = ghStandIn();
    const h = hostOf([view(), view({ id: "s_plain", root: "home/Studio/plain" }), view({ id: "s_old", archived: true })]);
    const pulls = new PullRequests({ gh: s.gh, changed: () => {} });
    const feed = new WorkFeed({ host: h.host, pulls, folderOf: (v) => (v.id === "s_plain" ? plain : dir), firstLookMs: 0 });
    await feed.look("s_code");
    await feed.look("s_plain");
    git(dir, "switch", "-q", "main");
    await feed.look("s_code");
    expect([s.calls, [...h.work.keys()], h.work.get("s_code")!.branch]).toEqual([[], ["s_code"], "main"]);
    feed.close();
  });
});

describe("the calls", () => {
  const USER = { caller: { kind: "user", client: "app" } } as never;
  function service(o: { views?: SessionView[]; dir?: string; records?: Record<string, SessionRecord[]>; gh?: ReturnType<typeof ghStandIn>; more?: Partial<SessionWorkDeps> } = {}) {
    const h = hostOf(o.views ?? [view()], o.records);
    const gh = o.gh ?? ghStandIn();
    const pulls = new PullRequests({ gh: gh.gh, changed: () => {} });
    const folder = (v: SessionView) => (o.dir !== undefined && v.computer === "Studio" ? o.dir : undefined);
    const feed = new WorkFeed({ host: h.host, pulls, folderOf: folder });
    const w = sessionWork({ view: h.host.get, localFolder: () => (o.dir === undefined ? { reason: "This environment has no folder tree." } : { path: o.dir }), self: () => "Studio", host: h.host, feed, pulls, gh: gh.gh, ...o.more });
    return { h, gh, feed, w, call: (m: SessionWorkCall, p: object = {}, ctx = USER) => w.handlers[m]!({ id: "s_code", ...p }, ctx) as Promise<any> };
  }

  test("the overview's changes, and that a pull request could be made: signed in, a branch of its own with commits, none open", async () => {
    const { dir } = clone();
    writeFileSync(join(dir, "n.txt"), "1\n");
    expect(await service({ dir }).call("session.changes")).toEqual({ label: "fix", base: "main", repository: "acme/app", added: 2, removed: 1, files: 2, uncommitted: 1, prs: [], canCreatePr: true });
    expect((await service({ dir, gh: ghStandIn({ signedIn: false }) }).call("session.changes")).canCreatePr).toBe(false);
    expect(await service({ dir: temp("none") }).call("session.changes")).toBeNull();
    expect(await service({ dir: temp("none") }).call("session.branches")).toEqual({ branches: [] });
  });

  test("what the named calls of a turn changed, from what is kept beside the session; a plugin needs the files capability", async () => {
    const home = temp("home");
    keepEditLines(home, "s_code", "c1", 0, { path: "a.txt", patch: stretch("one\n", "ONE\n", { old: 1, new: 1 }) }, 1);
    const s = service({ more: { home, grantsOf: () => ["conversation.read"] } });
    expect(await s.call("session.turnChanges", { calls: ["c1", "c2"] })).toEqual({ edits: [{ call: "c1", path: "a.txt", hunks: [{ header: "@@ -1,1 +1,1 @@", lines: [{ kind: "del", old: 1, text: "one" }, { kind: "add", new: 1, text: "ONE" }] }] }], dropped: false });
    await expect(s.call("session.turnChanges", { calls: ["c1"] }, { caller: { kind: "plugin", pluginId: "acme.x" } } as never)).rejects.toThrow("needs the capability files");
  });

  test("a file marked as seen stays so until it changes, after a restart too; it can be taken back", async () => {
    const { dir } = clone();
    const home = temp("home");
    const s = () => service({ dir, more: { seen: new SeenChanges(home) } });
    const file = async () => (await s().call("session.diff")).files[0];
    const { mark, seen } = await file();
    expect(seen).toBeUndefined();
    await s().call("session.markSeen", { path: "a.txt", mark, seen: true });
    expect((await file()).seen).toBe(true);
    await s().call("session.markSeen", { path: "a.txt", mark, seen: false });
    expect((await file()).seen).toBeUndefined();
    await s().call("session.markSeen", { path: "a.txt", mark, seen: true });
    writeFileSync(join(dir, "a.txt"), "again\n");
    expect((await file()).seen).toBeUndefined();
  });

  test("a branch isn't switched while an agent works in that folder, this session or another", async () => {
    const { dir } = clone();
    for (const views of [[view({ status: "prompting" })], [view(), view({ id: "s_two", status: "prompting" })]]) {
      await expect(service({ dir, views }).call("session.switchBranch", { branch: "main" })).rejects.toThrow("An agent is working in this folder");
    }
    // Another folder's agent is no reason to wait, one in another part of the same repository is.
    const other = repository("elsewhere");
    mkdirSync(join(dir, "part"));
    const two = (root: string) => service({ dir, views: [view(), view({ id: "s_two", status: "prompting", root })], more: { localFolder: (r) => ({ path: r.endsWith("elsewhere") ? other : r.endsWith("part") ? join(dir, "part") : dir }) } });
    await expect(two("home/Studio/part").call("session.switchBranch", { branch: "main" })).rejects.toThrow("An agent is working in this folder");
    const s = two("home/Studio/elsewhere");
    expect(await s.call("session.switchBranch", { branch: "main" })).toEqual({ branch: "main" });
    expect(s.h.work.get("s_code")!.branch).toBe("main");
  });

  test("the files go back to before a message, never while an agent works in that folder", async () => {
    const { dir } = clone();
    const home = temp("home");
    const points = new FolderPoints({ home, userHome: tmpdir().concat("-nobody"), now: () => 1 });
    await points.keep("s_code", dir, "Rename it");
    writeFileSync(join(dir, "a.txt"), "other\n");
    const s = service({ dir, more: { points: () => points } });
    const { points: [point] } = await s.call("session.points");
    expect(point).toMatchObject({ text: "Rename it" });
    const { now, files } = await s.call("session.pointLook", { point: point.id });
    expect(files).toMatchObject([{ path: "a.txt", what: "changes" }]);
    const busy = service({ dir, views: [view(), view({ id: "s_two", status: "prompting" })], more: { points: () => points } });
    await expect(busy.call("session.goBack", { point: point.id, now })).rejects.toThrow("An agent is working in this folder");
    expect(await s.call("session.goBack", { point: point.id, now })).toEqual({ files: 1 });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toContain("line twenty");
    expect(await service({}).call("session.points")).toEqual({ git: false, points: [] });
  });

  test("only the person acts: a session, a bot's and a plugin's connection are refused each press", async () => {
    const { dir } = clone();
    const s = service({ dir });
    for (const caller of [{ kind: "session", sessionId: "s_code", sessionKind: "coding" }, { kind: "session", sessionId: "b_a", sessionKind: "bot", bot: "a" }, { kind: "plugin", pluginId: "acme/x" }, { kind: "peer", device: "d", asKind: "user" }]) {
      for (const [m, p] of [["session.switchBranch", { branch: "main" }], ["session.createPr", {}], ["session.openPage", { url: "http://localhost:5173/" }], ["session.markSeen", { path: "a.txt", mark: "m", seen: true }], ["session.stopTask", {}], ["session.clearTasks", {}], ["session.points", {}], ["session.pointLook", { point: "p1" }], ["session.goBack", { point: "p1", now: "x" }]] as const) await expect(s.call(m, p, { caller } as never)).rejects.toThrow("only the user");
    }
    expect([git(dir, "branch", "--show-current"), s.gh.made().length]).toEqual(["fix", 0]);
  });

  test("its tasks: commands, its agent's own agents and the sessions it started, with failed steps; stopping one, all, and clearing", async () => {
    const child = view({ id: "s_child", title: "Tests", parent: "s_code", status: "prompting", startedAt: 50 });
    const done = view({ id: "s_done", title: "Docs", startedBy: { kind: "session", session: "s_code" }, startedAt: 10, updatedAt: 40 });
    const s = service({
      views: [view({ subagents: [{ id: "c1", name: "Explore", state: "done", startedAt: 5, endedAt: 30 }] }), child, done, view({ id: "s_other" })],
      records: {
        s_code: [driver(0, { type: "agent_tool_call", id: "x1", title: "Read a", status: "pending", subagent: "c1" }), driver(1, { type: "agent_tool_call_update", id: "x1", status: "failed" }), driver(2, { type: "agent_tool_call", id: "own", title: "Mine", status: "pending" })],
        s_child: [driver(0, { type: "agent_tool_call", id: "t1", title: "bun test", status: "pending" }), driver(1, { type: "agent_tool_call_update", id: "t1", status: "failed" }), driver(2, { type: "agent_tool_call", id: "t2", title: "Edit", displayTitle: "Edit a.ts", status: "pending" })],
      },
    });
    const ended: string[] = [];
    s.h.tasks.started("s_code", "cmd1", { kind: "command", title: "Dev server\nmore", stop: () => { ended.push("cmd1"); s.h.tasks.ended("s_code", "cmd1"); } });
    s.h.tasks.started("s_code", "cmd2", { kind: "command", title: "Build", step: "call-7" });
    s.h.tasks.ended("s_code", "cmd2", true);
    const all = await s.call("session.tasks");
    expect(all.tasks.map((t: any) => t.step)).toEqual([undefined, undefined, "call-7", undefined, undefined]);
    expect([all.running, all.finished]).toEqual([2, 3]);
    expect(all.tasks.map((t: any) => [t.id, t.kind, t.title, t.state, t.failed, t.canStop, t.session])).toEqual([
      ["s_child", "session", "Tests", "running", 1, true, "s_child"], ["cmd1", "command", "Dev server", "running", 0, true, undefined],
      ["cmd2", "command", "Build", "failed", 0, false, undefined], ["s_done", "session", "Docs", "done", 0, false, "s_done"], ["c1", "agent", "Explore", "done", 1, false, undefined],
    ]);
    expect(await s.call("session.taskSteps", { task: "s_child" })).toEqual({ steps: [{ id: "t1", title: "bun test", state: "failed", startedAt: 0, endedAt: 10 }, { id: "t2", title: "Edit a.ts", state: "running", startedAt: 20 }], more: 0 });
    expect((await s.call("session.taskSteps", { task: "s_child", limit: 1 })).more).toBe(1);
    expect((await s.call("session.taskSteps", { task: "c1" })).steps.map((x: any) => x.title)).toEqual(["Read a"]);
    expect((await s.call("session.taskSteps", { task: "s_other" })).steps).toEqual([]);
    await expect(s.call("session.stopTask", { task: "s_other" })).rejects.toThrow("can't be stopped on its own");
    expect(await s.call("session.stopTask")).toEqual({ stopped: 2 });
    expect([ended, s.h.stopped]).toEqual([["cmd1"], ["s_child"]]);
    await s.call("session.clearTasks");
    expect((await s.call("session.tasks")).tasks.map((t: any) => t.id)).toEqual(["s_child"]);
  });

  test("a connector's work goes on when the agent's process ends, and an older window reads it as an ordinary command", async () => {
    const s = service({ views: [view()] });
    s.h.tasks.started("s_code", "connector-1", { kind: "command", connector: true, title: "Video studio", startedAt: 5, note: () => "1 of 3", stop: () => {} });
    s.h.tasks.started("s_code", "cmd1", { kind: "command", title: "Build" });
    expect(s.h.tasks.gone("s_code")).toEqual(["connector-1"]);
    const all = await s.call("session.tasks");
    expect(all.tasks.map((t: any) => [t.id, t.state])).toEqual([["connector-1", "running"], ["cmd1", "done"]]);
    expect(all.tasks[0]).toEqual({ id: "connector-1", kind: "command", title: "Video studio", state: "running", startedAt: 5, failed: 0, canStop: true, connector: true, note: "1 of 3" });
    const older = SessionTask.omit({ connector: true, note: true });
    expect(older.parse(all.tasks[0])).toEqual({ id: "connector-1", kind: "command", title: "Video studio", state: "running", startedAt: 5, failed: 0, canStop: true });
  });

  test("what a command printed so far is read from its file, its end when it is long", async () => {
    const s = service();
    const file = join(temp("out"), "o.txt");
    writeFileSync(file, "hello\n");
    s.h.tasks.started("s_code", "cmd1", { kind: "command", title: "x" });
    expect(await s.call("session.taskOutput", { task: "cmd1" })).toEqual({ text: "", cut: false });
    s.h.tasks.outputAt("s_code", "cmd1", file);
    expect(await s.call("session.taskOutput", { task: "cmd1" })).toEqual({ text: "hello\n", cut: false });
    s.h.tasks.started("s_code", "cmd2", { kind: "command", title: "Wait", command: "sh wait.sh" });
    expect(await s.call("session.taskOutput", { task: "cmd2" })).toEqual({ text: "", cut: false, command: "sh wait.sh" });
    writeFileSync(file, `${"x".repeat(150_000)}\n${"y".repeat(150_000)}\nend\n`);
    const long = await s.call("session.taskOutput", { task: "cmd1" });
    expect([long.cut, long.text.endsWith("end\n"), long.text.includes("x"), long.text.length <= 200_000]).toEqual([true, true, false, true]);
    await expect(s.call("session.taskOutput", { task: "other" })).rejects.toThrow("isn't in the list");
  });

  test("a running command that said it serves a page tells its address and whose it is; stopped, it is gone", async () => {
    const s = service();
    const file = join(temp("out"), "o.txt");
    const server = async () => (await s.call("session.tasks")).tasks.find((t: any) => t.id === "dev")?.server;
    s.h.tasks.started("s_code", "dev", { kind: "command", title: "bun run dev", stop: () => s.h.tasks.ended("s_code", "dev") });
    s.h.tasks.outputAt("s_code", "dev", file);
    expect(await server()).toBeUndefined();
    writeFileSync(file, "$ vite\n");
    expect(await server()).toBeUndefined();
    writeFileSync(file, "$ vite\n  Local:   http://localhost:\u001b[1m5173\u001b[22m/\n");
    expect(await server()).toEqual({ url: "http://localhost:5173/", computer: "Studio" });
    writeFileSync(file, "GET http://localhost:9999/api\n");
    expect((await server()).url).toBe("http://localhost:5173/");
    await s.call("session.stopTask", { task: "dev" });
    const ended = (await s.call("session.tasks")).tasks.find((t: any) => t.id === "dev");
    expect([ended.state, ended.server]).toEqual(["done", undefined]);
  });

  test("a session's web servers: what its running commands said, then what listens in its folder, each port once; only a coding session has any", async () => {
    const dir = temp("servers"), asked: string[] = [];
    const s = service({ dir, more: { serversIn: async (folder) => { asked.push(folder); return [
      { port: 5173, pid: 7, program: "node", scheme: "http" }, { port: 8443, pid: 8, program: "caddy", scheme: "https" }]; } } });
    const file = join(temp("out"), "o.txt");
    writeFileSync(file, "  Local:   http://localhost:5173/app/\n");
    s.h.tasks.started("s_code", "dev", { kind: "command", title: "bun run dev\nmore" });
    s.h.tasks.outputAt("s_code", "dev", file);
    const boxed = join(temp("out"), "b.txt");
    writeFileSync(boxed, "http://localhost:80\n");
    s.h.tasks.started("s_code", "in", { kind: "command", title: "serve", inside: true });
    s.h.tasks.outputAt("s_code", "in", boxed);
    expect(await s.call("session.servers")).toEqual({ servers: [
      { url: "http://localhost:80/", computer: "Studio", title: "serve", inside: true },
      { url: "http://localhost:5173/app/", computer: "Studio", title: "bun run dev" },
      { url: "https://localhost:8443/", computer: "Studio", title: "caddy" },
    ] });
    expect(asked).toEqual([dir]);
    s.h.tasks.ended("s_code", "dev"); s.h.tasks.ended("s_code", "in");
    expect((await s.call("session.servers")).servers.map((x: any) => x.title)).toEqual(["node", "caddy"]);
    const bot = service({ dir, views: [view({ kind: "bot" } as never)], more: { serversIn: async () => { throw new Error("never asked"); } } });
    expect(await bot.call("session.servers")).toEqual({ servers: [] });
  });

  test("the address in what servers print: this computer's only, as localhost, without a sign-in token", () => {
    const said: [string, string | undefined][] = [
      ["  - Local:        http://localhost:3000", "http://localhost:3000/"],
      ["Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...", "http://localhost:8000/"],
      ["Serving HTTP on :: port 8000 (http://[::]:8000/) ...", "http://localhost:8000/"],
      ["Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)", "http://localhost:8000/"],
      ["https://localhost:8443/app/.", "https://localhost:8443/app/"],
      ["http://127.0.0.1:8888/lab?token=abc123", "http://localhost:8888/lab"],
      ["listening at localhost:4000", "http://localhost:4000/"],
      ["Server listening on port 3001", "http://localhost:3001/"],
      ["Network: http://192.168.1.4:5173/", undefined],
      ["https://example.com:8080/ and notlocalhost:3000", undefined],
      ["http://localhost:99999/", undefined],
      ["built in 300 ms", undefined],
    ];
    expect(said.map(([t]) => serverIn(t))).toEqual(said.map(([, u]) => u));
  });
});

// A copy of a session another computer keeps AND runs, which both computers therefore know. No coding session is one today
// (the engine's `agent_` ids aren't copied, sync/session-records.ts): the person's sessions on another computer are kept by
// the one that started them, and are proven with real managers and hosts in agents/tests/remote-work.test.ts.
describe("a copy of a session another computer keeps and runs", () => {
  /** Two computers with one link between them, as `mountSessionWork` and `askComputer` use it: Laptop looks, Studio runs it. */
  const TAB = { id: "tab_1", computer: "Studio", owner: { kind: "session" as const, session: "s_code" }, partition: "p", url: "", title: "", place: "headless" as const, viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false };
  function pair(dir: string, o: { level?: string; paired?: boolean; gh?: ReturnType<typeof ghStandIn>; more?: Partial<SessionWorkDeps> } = {}) {
    const doors = new Map<string, Map<string, (p: unknown, from: string) => unknown>>([["studio", new Map()], ["laptop", new Map()]]);
    const transport = (self: string, peer: string) => ({
      handle: (m: string, fn: (p: unknown, from: string) => unknown) => { doors.get(self)!.set(m, fn); return () => { doors.get(self)!.delete(m); }; },
      connect: async () => ({ request: async (m: string, p: unknown) => { const fn = doors.get(peer)!.get(m); if (fn === undefined) throw Object.assign(new Error(`${peer} serves no \`${m}\``), {}); return structuredClone(await fn(structuredClone(p), self)); } }),
      links: () => [{ peer, up: true }], watch: () => () => {},
    }) as never;
    const device = (id: string, computer: string) => ({ id, computer, runsCore: true, kind: "desktop", ...(o.paired === false ? { revokedAt: 1 } : {}) });
    const registry = { get: (id: string) => (id === "laptop" ? device("laptop", "Laptop") : device("studio", "Studio")), list: () => [device("studio", "Studio")] } as never;
    const studio = hostOf([view()]);
    const gh = o.gh ?? ghStandIn();
    const pulls = new PullRequests({ gh: gh.gh, changed: () => {} });
    const feed = new WorkFeed({ host: studio.host, pulls, folderOf: () => dir });
    const home = temp("home");
    const there = sessionWork({ home, view: studio.host.get, localFolder: () => ({ path: dir }), self: () => "Studio", host: studio.host, feed, pulls, gh: gh.gh, ...o.more });
    mountSessionWork({ transport: transport("studio", "laptop"), registry, self: () => "Studio", level: () => o.level ?? "ask-risky", view: studio.host.get, setWork: studio.host.setWork, watchViews: studio.host.watch, service: there, feed, gatherMs: 0 });
    const laptop = hostOf([view(), { ...view(), id: "s_here", computer: "Laptop" }]);
    const nothing = new WorkFeed({ host: laptop.host, pulls: new PullRequests({ gh: gh.gh, changed: () => {} }), folderOf: () => undefined });
    const mine = sessionWork({ view: laptop.host.get, localFolder: () => ({ reason: "not here" }), self: () => "Laptop", host: laptop.host, elsewhere: askComputer({ transport: transport("laptop", "studio"), registry, self: () => "Laptop" }) });
    mountSessionWork({ transport: transport("laptop", "studio"), registry, self: () => "Laptop", level: () => "ask", view: laptop.host.get, setWork: laptop.host.setWork, watchViews: laptop.host.watch, service: mine, feed: nothing, gatherMs: 0 });
    return { home, studio, laptop, feed, gh, doors, call: (m: SessionWorkCall, p: object = {}) => mine.handlers[m]!({ id: "s_code", ...p }, { caller: { kind: "user", client: "app" } } as never) as Promise<any> };
  }

  test("its changes, branches and tasks come from there, and a press is done there", async () => {
    const { dir } = clone();
    const p = pair(dir);
    expect((await p.call("session.changes")).label).toBe("fix");
    expect((await p.call("session.diff")).files.map((f: any) => f.path)).toEqual(["a.txt"]);
    expect((await p.call("session.diffLines", { path: "a.txt", from: 1, to: 1 })).lines).toEqual(["line 1"]);
    p.studio.tasks.started("s_code", "cmd1", { kind: "command", title: "Server", step: "call-1", command: "bun run dev", stop: () => p.studio.tasks.ended("s_code", "cmd1") });
    // The step that started it and what it runs come with it: its step's line here leads to its output there.
    const beside = await p.call("session.tasks");
    expect([beside.running, beside.tasks[0].step]).toEqual([1, "call-1"]);
    expect(await p.call("session.taskOutput", { task: "cmd1" })).toEqual({ text: "", cut: false, command: "bun run dev" });
    expect(await p.call("session.stopTask", { task: "cmd1" })).toEqual({ stopped: 1 });
    expect((await p.call("session.createPr")).pr.number).toBe(9);
    expect(await p.call("session.switchBranch", { branch: "main" })).toEqual({ branch: "main" });
    expect(git(dir, "branch", "--show-current")).toBe("main");
  });

  test("what a turn changed is read from the environment that keeps the session", async () => {
    const p = pair(clone().dir);
    keepEditLines(p.home, "s_code", "c1", 0, { path: "a.txt", patch: stretch("one\n", "ONE\n", undefined) }, 1);
    expect(await p.call("session.turnChanges", { calls: ["c1"] })).toEqual({ edits: [{ call: "c1", path: "a.txt", hunks: [{ header: "", lines: [{ kind: "del", text: "one" }, { kind: "add", text: "ONE" }] }] }], dropped: false });
  });

  test("its row says the same here, as it changes there", async () => {
    const { dir } = clone();
    const p = pair(dir);
    await p.feed.look("s_code");
    await until(() => p.laptop.work.get("s_code") !== undefined);
    expect(p.laptop.work.get("s_code")).toMatchObject({ branch: "fix", repository: "acme/app", added: 1, removed: 1 });
  });

  test("a row follows only the computer that runs its session: what another one says of it is left out", async () => {
    const { dir } = clone();
    const p = pair(dir);
    const heard = p.doors.get("laptop")!.get("link.session.workChanged")!;
    await heard({ computer: "Studio", sessions: [{ id: "s_here", work: { branch: "theirs" } }] }, "studio");
    expect(p.laptop.work.get("s_here")).toBeUndefined();
    expect(() => heard({ computer: "Laptop", sessions: [] }, "studio")).toThrow("names another environment");
  });

  test("an address the person opens in the session's browser goes to the environment that runs it, web pages only; one that is read only refuses", async () => {
    const { dir } = clone();
    const opened: unknown[] = [];
    const openPage = async (...a: unknown[]) => { opened.push(a); return { ...TAB, url: (a[1] as { url: string }).url }; };
    const p = pair(dir, { more: { openPage } });
    expect((await p.call("session.openPage", { url: "http://localhost:5173/" })).tab.url).toBe("http://localhost:5173/");
    expect((await p.call("session.openPage", { url: "https://example.test/", tab: "tab_1" })).tab.id).toBe("tab_1");
    expect(opened).toEqual([["s_code", { url: "http://localhost:5173/" }, "laptop"], ["s_code", { url: "https://example.test/", tab: "tab_1" }, "laptop"]]);
    for (const url of ["file:///etc/hosts", "about:blank", "chrome://version", "localhost:5173"]) await expect(p.call("session.openPage", { url })).rejects.toThrow("Only a web page opens here");
    await expect(pair(dir, { level: "read-only", more: { openPage } }).call("session.openPage", { url: "http://localhost:5173/" })).rejects.toThrow("Studio is set to read only");
    await expect(pair(dir).call("session.openPage", { url: "http://localhost:5173/" })).rejects.toThrow("Studio has no browser now.");
    expect(opened).toHaveLength(2);
  });

  test("an environment whose MOSS doesn't know a call yet says so in a sentence, not as a failure", async () => {
    const { dir } = clone();
    const p = pair(dir);
    p.doors.get("studio")!.set("link.session.work", () => { throw new ContractError("invalid", "not a call about a session's folder"); });
    expect(await p.call("session.servers")).toEqual({ servers: [], notice: "Studio's MOSS is older and can't show this here. Update MOSS there." });
    await expect(p.call("session.stopTask", { task: "x" })).rejects.toThrow("Studio's MOSS is older and can't do this from here. Update MOSS there.");
    await expect(p.call("session.openPage", { url: "http://localhost:5173/" })).rejects.toThrow("Studio's MOSS is older and can't do this from here. Update MOSS there.");
  });

  test("while it can't be reached the reads are empty, the changes panel says why, and a press is refused", async () => {
    const p = pair(clone().dir);
    p.doors.get("studio")!.clear();
    const offline = sessionWork({ view: p.laptop.host.get, localFolder: () => ({ reason: "" }), self: () => "Laptop" });
    const call = (m: SessionWorkCall, x: object = {}) => offline.handlers[m]!({ id: "s_code", ...x }, { caller: { kind: "user", client: "app" } } as never) as Promise<any>;
    expect((await call("session.diff")).notice).toBe("Studio can't be reached now, so its changes can't be shown.");
    expect(await call("session.turnChanges", { calls: ["c1"] })).toEqual({ edits: [], dropped: false, notice: "Studio can't be reached now, so its changes can't be shown." });
    expect([await call("session.changes"), await call("session.branches"), await call("session.tasks")]).toEqual([null, { branches: [] }, { tasks: [], running: 0, finished: 0 }]);
    expect(await call("session.servers")).toEqual({ servers: [], notice: "Studio can't be reached now, so its servers can't be looked for." });
    await expect(call("session.switchBranch", { branch: "main" })).rejects.toThrow("Studio can't be reached now. Nothing changed.");
  });

  test("read only there: nothing is switched or published from here; a computer that isn't paired, or names another, gets nothing", async () => {
    const { dir } = clone();
    const p = pair(dir, { level: "read-only" });
    for (const [m, x] of [["session.switchBranch", { branch: "main" }], ["session.createPr", {}]] as const) await expect(p.call(m, x)).rejects.toThrow("Studio is set to read only");
    expect((await p.call("session.changes")).label).toBe("fix");
    const door = p.doors.get("studio")!.get("link.session.work")!;
    await expect(door({ id: "s_code", computer: "Other", call: "session.changes", params: {} }, "laptop")).rejects.toThrow("names another environment");
    await expect(door({ id: "s_gone", computer: "Laptop", call: "session.changes", params: {} }, "laptop")).rejects.toThrow("no coding session");
    await expect(door({ id: "s_code", computer: "Laptop", call: "session.delete", params: {} }, "laptop")).rejects.toThrow("not a call");
    await expect(pair(dir, { paired: false }).call("session.changes")).rejects.toThrow("only a paired environment");
    expect(git(dir, "branch", "--show-current")).toBe("fix");
  });
});

describe("what a runtime tells of its background tasks", () => {
  test("where a sandboxed command's localhost is its session's own, what it serves is marked so; a command allowed outside isn't", async () => {
    const use = (id: string, input: object) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input }] } });
    const begun = (n: number) => ({ type: "system", subtype: "task_started", task_id: `t-${n}`, tool_use_id: `u${n}`, description: `Server ${n}`, task_type: "local_bash", is_backgrounded: true });
    for (const [own, want] of [[true, [true, undefined]], [false, [undefined, undefined]]] as const) {
      const heard: unknown[] = [];
      const q = { async *[Symbol.asyncIterator]() { yield use("u1", { command: "serve" }); yield begun(1); yield use("u2", { command: "serve", dangerouslyDisableSandbox: true }); yield begun(2); } };
      for await (const _ of reportingTasks(q as never, { started: (_id: string, info: any) => heard.push(info.inside), ended: () => {}, gone: () => {} } as never, undefined, own)) { /* read on */ }
      expect(heard).toEqual([...want]);
    }
  });

  test("a command's name, its end, how to stop it and the file it prints to; a foreground one isn't listed", async () => {
    const told: unknown[] = [];
    const stopped: string[] = [], steps: unknown[] = [];
    const frames = [
      { type: "system", subtype: "task_started", task_id: "t-1", tool_use_id: "u1", description: "Run the server", task_type: "local_bash", is_backgrounded: true },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u1", content: "background task t-1 started\noutput_file: /tmp/t-1.txt" }] } },
      { type: "system", subtype: "task_started", task_id: "t-2", tool_use_id: "u2", description: "Quick", is_backgrounded: false },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u2", content: "background task t-1 started\noutput_file: /elsewhere" }] } },
      { type: "system", subtype: "task_notification", task_id: "t-1", status: "failed" },
    ];
    const q = Object.assign((async function* () { yield* frames; })(), { stopTask: async (id: string) => { stopped.push(id); } });
    let stop: (() => unknown) | undefined;
    for await (const _ of reportingTasks(q as never, {
      started: (id, info) => { told.push(["started", id, info?.kind, info?.title]); steps.push([info?.step, info?.call]); stop = info?.stop; },
      ended: (id, failed) => told.push(["ended", id, failed]), output: (id, file) => told.push(["output", id, file]), gone: () => told.push(["gone"]),
    })) { /* read on */ }
    expect(told).toEqual([["started", "t-1", "command", "Run the server"], ["output", "t-1", "/tmp/t-1.txt"], ["ended", "t-1", true], ["gone"]]);
    await stop!();
    expect(stopped).toEqual(["t-1"]);
    // The step that started it, of a command alone: an agent's call names its own row.
    expect(steps).toEqual([["u1", undefined]]);
    const runs: unknown[] = [], use = (id: string, command: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
    const said = [use("u5", "sh wait.sh"), { type: "system", subtype: "task_started", task_id: "t-5", tool_use_id: "u5", description: "Wait", task_type: "local_bash", is_backgrounded: true }, { type: "system", subtype: "task_started", task_id: "t-6", tool_use_id: "u6", description: "Unknown", task_type: "local_bash", is_backgrounded: true }];
    for await (const _ of reportingTasks((async function* () { yield* said; })() as never, { started: (_id, info) => { runs.push(info?.command); }, ended: () => {}, gone: () => {} })) { /* read on */ }
    expect(runs).toEqual(["sh wait.sh", undefined]);
    const later = [
      { type: "system", subtype: "task_started", task_id: "t-3", tool_use_id: "u3", description: "Build", task_type: "local_bash", is_backgrounded: false },
      { type: "system", subtype: "task_updated", task_id: "t-3", patch: { is_backgrounded: true } },
      { type: "system", subtype: "task_started", task_id: "t-4", tool_use_id: "u4", description: "Look", task_type: "local_agent", subagent_type: "Explore", is_backgrounded: true },
    ];
    for await (const _ of reportingTasks((async function* () { yield* later; })() as never, { started: (_id, info) => { steps.push([info?.step, info?.call]); }, ended: () => {}, gone: () => {} })) { /* read on */ }
    expect(steps.slice(1)).toEqual([["u3", undefined], [undefined, "u4"]]);
    // The provider asked again for the session's own turn is told, a subagent's isn't; no answer at all has no status.
    const retry = (more: object) => ({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 800.4, error_status: null, error: "unknown", ...more });
    const again: unknown[] = [];
    const asked = Object.assign((async function* () { yield* [retry({}), retry({ parent_tool_use_id: "u9" }), retry({ attempt: 3, error_status: 529, error: "overloaded" })]; })(), {});
    for await (const _ of reportingTasks(asked as never, { started: () => {}, ended: () => {}, retrying: (r) => again.push(r), gone: () => {} })) { /* read on */ }
    expect(again).toEqual([{ attempt: 2, maxRetries: 10, retryDelayMs: 800, status: null, message: "unknown" }, { attempt: 3, maxRetries: 10, retryDelayMs: 800, status: 529, message: "overloaded" }]);
    expect(backgroundOutputOf({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "u", content: "text\nbackground task t-1 started\noutput_file: /x" }] } })).toBeUndefined();
  });

  test("an outside agent's call names the subagent it is a step of", () => {
    const quirk = { tools: ["Task"], toolNameAt: "claudeCode.toolName", name: ["description"] } as never;
    expect(metaParentCall(quirk, { _meta: { claudeCode: { toolName: "Read", parentToolUseId: "c1" } } })).toBe("c1");
    expect(metaParentCall(quirk, { _meta: { claudeCode: { toolName: "Read" } } })).toBeUndefined();
    expect(metaParentCall({ tools: ["Agent"], toolNameAt: "title", name: [] } as never, { _meta: {} })).toBeUndefined();
  });

  test("a turn's end closes its open steps, and a call MOSS closed is no failure", async () => {
    const records = [driver(0, { type: "tool_call", callId: "a", name: "Bash" }), driver(1, { type: "tool_result", callId: "a", isError: true, output: "" }), driver(2, { type: "tool_call", callId: "b", name: "Read" }), { type: "turn_ended", seq: 3, sessionId: "s_code", ts: 30, end: {} } as unknown as SessionRecord];
    const h = hostOf([view()], { s_code: records });
    const steps = new StepReader(h.host);
    expect(await steps.of("s_code")).toMatchObject({ failed: 1, count: 2, steps: [{ title: "Bash", state: "failed" }, { title: "Read", state: "done", endedAt: 30 }] });
    records.push(driver(4, { type: "tool_call", callId: "c", name: "Edit" }));
    expect((await steps.of("s_code")).count).toBe(3);
  });
});

// (A session's start asks it. The person's git and the engine's reads of a repository: test/platform/program-answer.test.ts, on every system.)
describe.skipIf(process.platform === "win32")("a program that has ended while something else holds its output", () => {
  const quickly = async <T>(ask: () => Promise<T>): Promise<T> => {
    const at = Date.now(), answer = await ask();
    expect(Date.now() - at).toBeLessThan(8_000);
    return answer;
  };
  const holding = (words: string): string => {
    const f = join(temp("holding"), "git");
    writeFileSync(f, `#!/bin/sh\nsleep 25 &\nprintf '${words}'\n`, { mode: 0o755 });
    return f;
  };

  test("whether a settings file belongs to the repository is answered all the same", async () => {
    const root = temp("shipped"), file = join(root, ".moss", "settings.local.json");
    mkdirSync(join(root, ".moss"));
    writeFileSync(file, "{}");
    expect(await quickly(() => localTierShippedByRepository(root, ".moss", holding("100644 abc 0\\t.moss/settings.local.json\\000")))).toBe(true);
    expect(await quickly(() => localTierShippedByRepository(root, ".moss", holding("")))).toBe(false);
  }, 60_000);
});
