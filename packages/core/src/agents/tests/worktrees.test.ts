// The worktrees MOSS made and which are done (`sessions/work/worktrees.ts`), in real repositories: only one that is merged or
// pushed, with nobody at work in it and nothing in it that would be lost, goes.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionPullRequest, SessionView } from "@waifucave/moss-protocol";
import { madeByMoss, SessionWorktrees } from "../../sessions/work/worktrees";
import { StartPlaces } from "../places";

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};
const put = (dir: string, files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), t); } };

async function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-trees-"))), app = join(home, "app");
  temps.push(home);
  mkdirSync(app);
  git(app, "init", "-q", "-b", "main");
  put(app, { "a.txt": "one\n", ".gitignore": ".env\nnode_modules/\ndist/\ndata/\nuploads/\n.local/\n", ".env": "KEY=dummy\n" });
  git(app, "add", ".gitignore", "a.txt");
  git(app, "commit", "-q", "-m", "first");
  const at = (root: string) => join(home, ...root.split("/").slice(2));
  const places = new StartPlaces({ self: () => "Studio", userHome: home, startRoot: async (root: string) => at(root), limits: () => ({}) } as never);
  const sessions: SessionView[] = [];
  /** What each session's pull request held when it was merged. */
  const heads = new Map<string, string>();
  const mergedHeads = (v: SessionView) => (v.prs ?? []).flatMap((p) => (p.state === "merged" && p.linked !== true ? [heads.get(v.id)!] : []));
  const trees = new SessionWorktrees({ list: () => sessions, self: () => "Studio", localFolder: (root) => ({ path: at(root) }), madeByMoss, mergedHeads, drop: (w) => places.dropWorktree(w) });
  const make = async (title: string, more: Partial<SessionView> = {}) => {
    const w = await places.makeWorktree("home/Studio/app");
    const pr = { number: 1, repo: "acme/app", title, url: `https://github.com/acme/app/pull/${sessions.length + 1}`, state: "merged" } as SessionPullRequest;
    sessions.push({ id: title, kind: "coding", computer: "Studio", status: "idle", root: w.root, title, prs: [pr], ...more } as SessionView);
    heads.set(title, git(at(w.root), "rev-parse", "HEAD"));
    return { ...w, path: at(w.root) };
  };
  const commit = (dir: string, file: string) => { put(dir, { [file]: `${file}\n` }); git(dir, "add", file); git(dir, "commit", "-q", "-m", file); return git(dir, "rev-parse", "HEAD"); };
  return { home, app, trees, sessions, heads, make, commit };
}

test("done: its pull request is merged and nothing in it is only there; it goes with its branch, what others work in stays", async () => {
  const w = await world();
  const one = await w.make("One"), two = await w.make("Two", { status: "prompting" });
  put(one.path, { ".env": "KEY=dummy\n", "node_modules/x/index.js": "x" });
  w.sessions.push({ id: "own", kind: "coding", computer: "Studio", status: "idle", root: "home/Studio/app", prs: [{ state: "merged" }] } as SessionView);
  expect((await w.trees.list()).sort((a, b) => a.title!.localeCompare(b.title!))).toEqual([
    { path: one.path, branch: one.branch, title: "One" }, { path: two.path, branch: two.branch, title: "Two", keep: "a session works in it." }]);
  expect(await w.trees.remove(one.path)).toBeUndefined();
  expect([existsSync(one.path), existsSync(two.path), git(w.app, "branch", "--list", one.branch)]).toEqual([false, true, ""]);
  expect(await w.trees.remove(two.path)).toBe("a session works in it.");
  expect(await w.trees.remove(w.app)).toBe("it isn't one of the worktrees MOSS made here.");
  expect([existsSync(two.path), existsSync(join(w.app, "a.txt"))]).toEqual([true, true]);
  expect((await w.trees.list()).map((x) => x.title)).toEqual(["Two"]);
});

test("it stays, and says why: commits that are neither merged nor pushed, changes, a file git leaves out that is only there", async () => {
  const w = await world();
  const none = await w.make("None", { prs: [] }), open = await w.make("Open"), changed = await w.make("Changed"), extra = await w.make("Extra"), linked = await w.make("Linked");
  Object.assign(w.sessions[1]!.prs![0]!, { state: "open" });
  Object.assign(w.sessions[4]!.prs![0]!, { linked: true });
  put(changed.path, { "new.txt": "x" });
  put(extra.path, { ".env": "KEY=other\n" });
  const why = new Map((await w.trees.list()).map((x) => [x.path, x.keep]));
  expect([none, open, changed, extra, linked].map((x) => why.get(x.path))).toEqual([
    "it has commits that are neither merged nor pushed.", "it has commits that are neither merged nor pushed.", "it holds changes that aren't committed.",
    "it holds what git leaves out and may be nowhere else: .env.", "it has commits that are neither merged nor pushed."]);
  for (const x of [none, open, changed, extra]) { expect(await w.trees.remove(x.path)).toBe(why.get(x.path)!); expect(existsSync(x.path)).toBe(true); }
});

test("pushed is done too, its pull request open or none made; a commit since then isn't", async () => {
  const w = await world();
  git(w.home, "init", "-q", "--bare", "hub.git");
  git(w.app, "remote", "add", "origin", join(w.home, "hub.git"));
  git(w.app, "push", "-q", "origin", "main");
  const [open, none, since] = [await w.make("Open"), await w.make("None", { prs: [] }), await w.make("Since", { prs: [] })];
  Object.assign(w.sessions[0]!.prs![0]!, { state: "open" });
  for (const x of [open, none, since]) { put(x.path, { "b.txt": x.branch }); git(x.path, "add", "b.txt"); git(x.path, "commit", "-q", "-m", "second"); git(x.path, "push", "-q", "origin", x.branch); }
  put(since.path, { "c.txt": "x" }); git(since.path, "add", "c.txt"); git(since.path, "commit", "-q", "-m", "third");
  for (const [x, why] of [[open, undefined], [none, undefined], [since, "it has commits that are neither merged nor pushed."]] as const) expect([await w.trees.remove(x.path), existsSync(x.path)]).toEqual([why, why !== undefined]);
});

test("a folder git leaves out: one an install or a build makes again goes along, any other is a reason to stay, by its name", async () => {
  const w = await world();
  const made = await w.make("Made"), own = await w.make("Own"), bare = await w.make("Bare");
  for (const x of [made, own]) { w.heads.set(x === made ? "Made" : "Own", w.commit(x.path, "packages/a/package.json")); put(x.path, { "node_modules/x/index.js": "x", "packages/a/node_modules/y/index.js": "y", "packages/a/dist/a.js": "a" }); }
  put(own.path, { "data/app.db": "rows", "uploads/one.png": "x", "packages/a/.local/key": "dummy" });
  // (The same name with no build beside it.)
  put(bare.path, { "dist/letter.txt": "x" });
  const says = (what: string) => `it holds what git leaves out and may be nowhere else: ${what}.`;
  expect(await w.trees.remove(made.path)).toBeUndefined();
  expect((await w.trees.remove(own.path))!.replace(/: (.*)\.$/, (_m, l: string) => `: ${l.split(", ").sort().join(", ")}.`)).toBe(says("data/, packages/a/.local/, uploads/"));
  expect(await w.trees.remove(bare.path)).toBe(says("dist/"));
  expect([made.path, join(own.path, "data/app.db"), join(bare.path, "dist/letter.txt")].map((p) => existsSync(p))).toEqual([false, true, true]);
});

test("merged as one commit, its branch gone from the remote: what the pull request held is done; a commit made since stays, and so does what this folder can't tell", async () => {
  const w = await world();
  git(w.home, "init", "-q", "--bare", "hub.git");
  git(w.app, "remote", "add", "origin", join(w.home, "hub.git"));
  git(w.app, "push", "-q", "origin", "main");
  const [done, since, elsewhere] = [await w.make("Done"), await w.make("Since"), await w.make("Elsewhere")];
  for (const [x, title] of [[done, "Done"], [since, "Since"], [elsewhere, "Elsewhere"]] as const) {
    w.commit(x.path, `${title}-1.txt`);
    w.heads.set(title, w.commit(x.path, `${title}-2.txt`));
    git(x.path, "push", "-q", "origin", x.branch);
    git(w.app, "merge", "-q", "--squash", x.branch);
    git(w.app, "commit", "-q", "-m", title);
    git(w.app, "push", "-q", "origin", "main", `:${x.branch}`);
  }
  git(w.app, "fetch", "-q", "--prune");
  w.commit(since.path, "later.txt");
  // GitHub put a commit of its own on top before the merge: this folder doesn't have it.
  w.heads.set("Elsewhere", "1234567890".repeat(4));
  const stays = "it has commits that aren't pushed, and that this folder doesn't know to be in its merged pull request.";
  expect(new Map((await w.trees.list()).map((x) => [x.title, x.keep]))).toEqual(new Map([["Done", undefined], ["Since", stays], ["Elsewhere", stays]]));
  for (const [x, why] of [[done, undefined], [since, stays], [elsewhere, stays]] as const) expect([await w.trees.remove(x.path), existsSync(x.path)]).toEqual([why, why !== undefined]);
  // Pushed since, it is kept elsewhere again.
  git(since.path, "push", "-q", "origin", since.branch);
  expect(await w.trees.remove(since.path)).toBeUndefined();
});

test("which folders are MOSS's own worktrees", () => {
  expect(["home/Studio/MOSS/worktrees/app/calm-lake", "home/Studio/MOSS/worktrees/app/calm-lake/packages/a", "home/Studio/MOSS/worktrees/app", "home/Studio/app", "home/Studio/MOSS/worktrees/app/../x"].map(madeByMoss))
    .toEqual(["home/Studio/MOSS/worktrees/app/calm-lake", "home/Studio/MOSS/worktrees/app/calm-lake", undefined, undefined, undefined]);
});
