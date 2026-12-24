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
  put(app, { "a.txt": "one\n", ".gitignore": ".env\nnode_modules/\n", ".env": "KEY=dummy\n" });
  git(app, "add", ".gitignore", "a.txt");
  git(app, "commit", "-q", "-m", "first");
  const at = (root: string) => join(home, ...root.split("/").slice(2));
  const places = new StartPlaces({ self: () => "Studio", userHome: home, startRoot: async (root: string) => at(root), limits: () => ({}) } as never);
  const sessions: SessionView[] = [];
  const trees = new SessionWorktrees({ list: () => sessions, self: () => "Studio", localFolder: (root) => ({ path: at(root) }), madeByMoss, drop: (w) => places.dropWorktree(w) });
  const make = async (title: string, more: Partial<SessionView> = {}) => {
    const w = await places.makeWorktree("home/Studio/app");
    const pr = { number: 1, repo: "acme/app", title, url: `https://github.com/acme/app/pull/${sessions.length + 1}`, state: "merged" } as SessionPullRequest;
    sessions.push({ id: title, kind: "coding", computer: "Studio", status: "idle", root: w.root, title, prs: [pr], ...more } as SessionView);
    return { ...w, path: at(w.root) };
  };
  return { home, app, trees, sessions, make };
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
    "it holds files git leaves out that the repository's own folder doesn't have: .env.", "it has commits that are neither merged nor pushed."]);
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

test("commits that are nowhere else stay in the branch", async () => {
  const w = await world();
  const one = await w.make("One");
  put(one.path, { "b.txt": "two\n" });
  git(one.path, "add", "b.txt");
  git(one.path, "commit", "-q", "-m", "second");
  expect(await w.trees.remove(one.path)).toBeUndefined();
  expect([existsSync(one.path), git(w.app, "show", `${one.branch}:b.txt`)]).toEqual([false, "two"]);
});

test("which folders are MOSS's own worktrees", () => {
  expect(["home/Studio/MOSS/worktrees/app/calm-lake", "home/Studio/MOSS/worktrees/app/calm-lake/packages/a", "home/Studio/MOSS/worktrees/app", "home/Studio/app", "home/Studio/MOSS/worktrees/app/../x"].map(madeByMoss))
    .toEqual(["home/Studio/MOSS/worktrees/app/calm-lake", "home/Studio/MOSS/worktrees/app/calm-lake", undefined, undefined, undefined]);
});
