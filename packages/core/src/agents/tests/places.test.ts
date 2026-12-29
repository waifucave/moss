// Where a session starts (agents/places.ts, agent.start's worktree, session.putFile): folders, the person's repositories, a
// clone and a worktree, here and on another environment with a real manager and a real session host on each side.
// Temporary folders and repositories; a bare folder in GitHub's place, and a stand-in for the GitHub CLI.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { CloneState } from "@waifucave/moss-protocol";
import { personGit } from "../../sessions/work/git";
import type { GhRunner } from "../../sessions/work/github";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { AnyPlace, cloneRefusal, cloneStep, StartPlaces, worktreesBegun } from "../places";
import { agentMethods } from "../rpc";
import { ContractError } from "../../contracts/common";
import { sessionsMethods } from "../../bots/rpc";
import { repoOf } from "../../sessions/work/repo";
import { SentFiles } from "../sent-files";
import { MoveHalves } from "../move-halves";
import { hostOs } from "../../tree/names";
import { closePair, LAPTOP, make, STUDIO, type Pair } from "./pair";
import { waitFor, type World } from "./world";

setDefaultTimeout(60_000);
const temps: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) c(); await closePair(); });
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-place-"))); temps.push(d); return d; };

const env = (dir: string) => ({ PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" });
const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: env(dir) });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};
function repository(dir: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "src", "a.txt"), "one\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}
/** GitHub: `acme/app`, a bare folder. */
function github(): { bare: string; git: typeof personGit; gh: GhRunner; asked: string[][] } {
  const bare = join(temp(), "app.git");
  git(temps.at(-1)!, "clone", "-q", "--bare", repository(join(temps.at(-1)!, "made")), bare);
  const at = ["-c", `url.${bare}.insteadOf=https://github.com/acme/app.git`, "-c", "protocol.file.allow=always"];
  const asked: string[][] = [];
  return {
    bare, asked,
    git: (dir, args, ms, more) => personGit(dir, args[0] === "clone" ? [...at, ...args] : args, ms, more),
    gh: async (args, o) => {
      asked.push([...args]);
      if (args[0] === "auth") return { ok: true, out: "", err: "" };
      if (args[0] === "repo") return args[2] === "acme/app" ? personGit(tmpdir(), [...at, "clone", ...args.slice(5), `https://github.com/${args[2]}.git`, args[3]!], 60_000, o) : { ok: false, out: "", err: "GraphQL: Could not resolve to a Repository with the name" };
      return { ok: true, err: "", out: JSON.stringify({ data: { viewer: { repositories: { pageInfo: { hasNextPage: false }, nodes: [{ nameWithOwner: "acme/app", isPrivate: true, pushedAt: "2026-01-02T00:00:00Z" }, { nameWithOwner: "../x", isPrivate: false }] } } } }) };
    },
  };
}
function places(home: string, o: { gh?: GhRunner; git?: typeof personGit; now?: () => number } = {}) {
  return new StartPlaces({ self: () => "Studio", userHome: home, startRoot: async (root) => join(home, ...root.split("/").slice(2)), ...(o.gh ? { github: o.gh } : {}), ...(o.git ? { git: o.git } : {}), ...(o.now ? { now: o.now } : {}) });
}
const ended = async (p: StartPlaces, id: string): Promise<CloneState> => waitFor(() => { const s = p.cloneStatus(id); return s.state === "running" ? undefined : s; }, "the clone's end");

describe("folders", () => {
  test("the home's own, hidden ones and files left out; inside one, which are repositories, on which branch, and its own branches", async () => {
    const home = temp();
    repository(join(home, "code", "app"));
    mkdirSync(join(home, "code", "notes"));
    mkdirSync(join(home, ".hidden"));
    writeFileSync(join(home, "file.txt"), "x");
    symlinkSync("/", join(home, "link"));
    const p = places(home);
    expect(await p.folders(undefined, ["home/Studio/code/app", "home/Studio/gone", "home/Laptop/x"])).toEqual({
      root: "home/Studio", name: "", folders: [{ root: "home/Studio/code", name: "code" }], more: false, recent: [{ root: "home/Studio/code/app", name: "app", repository: true, branch: "main" }],
    });
    expect((await p.folders("home/Studio/code")).folders).toEqual([{ root: "home/Studio/code/app", name: "app", repository: true, branch: "main" }, { root: "home/Studio/code/notes", name: "notes" }]);
    git(join(home, "code", "app"), "branch", "fix");
    expect((await p.folders("home/Studio/code/app/src")).git).toEqual({ repository: "app", branch: "main", branches: expect.arrayContaining([{ name: "main" }, { name: "fix" }]) });
  });

  test("only this environment's home: a hidden folder, one above it, a link out of it and one that isn't there are refused", async () => {
    const home = temp();
    symlinkSync("/", join(home, "link"));
    const p = places(home);
    for (const root of ["home/Studio/.moss", "home/Studio/../x", "home/Laptop/x", "disk/Studio/etc"]) await expect(p.folders(root)).rejects.toMatchObject({ detail: { about: "folder" } });
    for (const root of ["home/Studio/link", "home/Studio/none"]) await expect(p.folders(root)).rejects.toThrow("isn't there any more");
  });
});

describe("a repository from GitHub", () => {
  test("the person's own, asked once in five minutes; nobody signed in, or no GitHub CLI, is an empty list", async () => {
    const g = github();
    let at = 1_000_000;
    const home = temp();
    const p = places(home, { gh: g.gh, git: g.git, now: () => at });
    const want = { signedIn: true, more: false, repositories: [{ repo: "acme/app", private: true, pushedAt: Date.parse("2026-01-02T00:00:00Z") }] };
    expect(await p.repositories()).toEqual(want);
    await p.repositories();
    await p.repositories(true);
    expect(g.asked.length).toBe(1);
    at += 5 * 60_000;
    await p.repositories();
    expect(g.asked.length).toBe(2);
    expect(await places(home).repositories()).toEqual({ signedIn: false, repositories: [], more: false });
    expect((await places(home, { gh: async () => ({ ok: false, out: "", err: "To get started with GitHub CLI, please run:  gh auth login" }) }).repositories()).signedIn).toBe(false);
  });

  test("is cloned into the MOSS folder with the person's sign-in, or by plain git without one; there already, it is its folder", async () => {
    for (const signedIn of [true, false]) {
      const g = github();
      const home = temp();
      const p = places(home, { git: g.git, ...(signedIn ? { gh: g.gh } : {}) });
      const { clone } = p.clone("acme/app");
      expect(p.clone("Acme/App").clone).toBe(clone);
      const folder = { root: "home/Studio/MOSS/app", name: "app", repository: true, branch: "main" };
      expect(await ended(p, clone)).toEqual({ state: "done", existed: false, folder });
      expect(git(join(home, "MOSS", "app"), "remote", "get-url", "origin")).toBe("https://github.com/acme/app.git");
      expect(await ended(p, p.clone("acme/app").clone)).toEqual({ state: "done", existed: true, folder });
      expect(readdirSync(join(home, "MOSS"))).toEqual(["app"]);
      if (signedIn) expect((await p.repositories()).repositories[0]!.root).toBe(folder.root);
    }
  });

  test("one that isn't there, another folder in its place, and one that was stopped leave nothing, and say why", async () => {
    const g = github();
    const home = temp();
    const p = places(home, { gh: g.gh, git: g.git });
    expect(await ended(p, p.clone("acme/none").clone)).toEqual({ state: "failed", why: "GitHub shows no acme/none to your sign-in there." });
    expect(readdirSync(join(home, "MOSS"))).toEqual([]);
    mkdirSync(join(home, "MOSS", "app"));
    writeFileSync(join(home, "MOSS", "app", "mine.txt"), "mine");
    expect(await ended(p, p.clone("acme/app").clone)).toMatchObject({ state: "failed", why: expect.stringContaining("There is another folder called app") });
    expect(readFileSync(join(home, "MOSS", "app", "mine.txt"), "utf8")).toBe("mine");
    const slow = places(home, { git: async (_d, args, _ms, more) => { mkdirSync(args.at(-1)!); more!.said!("Receiving objects:  42% (42/100)"); await new Promise<void>((r) => more!.signal!.addEventListener("abort", () => r())); return { ok: false, out: "", err: "" }; } });
    const { clone } = slow.clone("acme/slow");
    await waitFor(() => { const s = slow.cloneStatus(clone); return s.state === "running" && s.percent === 42; }, "its progress");
    slow.cloneStop(clone);
    expect(await ended(slow, clone)).toEqual({ state: "stopped" });
    expect(readdirSync(join(home, "MOSS"))).toEqual(["app"]);
  });

  test("git's own words, read", () => {
    expect(cloneStep("remote: Counting objects: 100% (3/3)\rReceiving objects:   7% (1/14)\rReceiving objects:  50% (7/14)")).toEqual({ step: "downloading", percent: 50 });
    expect(cloneStep("Receiving objects: 100% (14/14)\nResolving deltas:  20% (1/5)")).toEqual({ step: "unpacking", percent: 20 });
    expect(cloneStep("Cloning into 'x'...")).toBeUndefined();
    expect(cloneRefusal("fatal: could not read Username for 'https://github.com': terminal prompts disabled", "a/b", false)).toContain("gh auth login");
    expect(cloneRefusal("fatal: unable to access 'https://github.com/a/b/': Could not resolve host: github.com", "a/b", true)).toBe("GitHub couldn't be reached. Nothing was cloned.");
  });
});

describe("a worktree of its own", () => {
  test("a new branch beside the folder, from where it is or from another branch; what isn't committed stays in the folder", async () => {
    const home = temp();
    const dir = repository(join(home, "code", "app"));
    git(dir, "switch", "-q", "-c", "fix");
    writeFileSync(join(dir, "b.txt"), "b");
    git(dir, "add", "b.txt");
    git(dir, "commit", "-q", "-m", "b");
    writeFileSync(join(dir, "src", "a.txt"), "mine\n");
    const p = places(home);
    const w = await p.makeWorktree("home/Studio/code/app");
    expect([w.root, w.branch]).toEqual([expect.stringMatching(/^home\/Studio\/MOSS\/worktrees\/app\/[a-z]+-[a-z]+$/), `moss/${w.root.split("/").at(-1)}`]);
    const at = join(home, ...w.root.split("/").slice(2));
    expect([existsSync(join(at, "b.txt")), readFileSync(join(at, "src", "a.txt"), "utf8"), git(at, "branch", "--show-current"), git(dir, "branch", "--show-current"), readFileSync(join(dir, "src", "a.txt"), "utf8")]).toEqual([true, "one\n", w.branch, "fix", "mine\n"]);
    const inside = await p.makeWorktree("home/Studio/code/app/src", "main");
    expect(inside.root.endsWith("/src")).toBe(true);
    expect(existsSync(join(home, ...inside.root.split("/").slice(2), "..", "b.txt"))).toBe(false);
  });

  test("one start has one worktree: asked for again after the engine ended, the same; one that was only half made is made again under its name", async () => {
    const home = temp(), dir = repository(join(home, "app")), mossHome = join(home, ".moss"), trees = () => readdirSync(join(home, "MOSS", "worktrees", "app"));
    // (Each a new engine: what is known is what was kept.)
    const engine = (git?: typeof personGit) => new StartPlaces({ self: () => "Studio", userHome: home, startRoot: async (root) => join(home, ...root.split("/").slice(2)), begun: worktreesBegun(mossHome), ...(git ? { git } : {}) });
    const w = await engine().makeWorktree("home/Studio/app", undefined, "one");
    expect(await engine().makeWorktree("home/Studio/app", undefined, "one")).toEqual(w);
    // Ended before git began, and while git made it (it holds a worktree with `locked` until it is whole).
    const ends = async (halfway: boolean, start: string): Promise<void> => {
      await expect(engine(async (at, args, ms, more) => {
        if (args[0] !== "worktree") return personGit(at, args, ms, more);
        if (halfway) { await personGit(at, args, ms, more); const name = basename(args.at(-2)!); writeFileSync(join(dir, ".git", "worktrees", name, "locked"), "initializing"); rmSync(join(args.at(-2)!, "src", "a.txt")); }
        throw new Error("the engine ended");
      }).makeWorktree("home/Studio/app", undefined, start)).rejects.toThrow("the engine ended");
    };
    for (const [halfway, start] of [[false, "two"], [true, "three"]] as const) {
      await ends(halfway, start);
      const kept = (JSON.parse(readFileSync(join(mossHome, "devices", "worktrees-begun.json"), "utf8")) as Record<string, { name: string }>)[start]!.name;
      const again = await engine().makeWorktree("home/Studio/app", undefined, start), at = join(home, ...again.root.split("/").slice(2));
      expect([basename(at), again.branch, existsSync(join(at, "src", "a.txt")), existsSync(join(dir, ".git", "worktrees", kept, "locked"))]).toEqual([kept, `moss/${kept}`, true, false]);
    }
    expect(trees()).toHaveLength(3);
    // git goes on by itself when only the engine ended: it is waited for, and what it made is taken.
    const slow = Bun.spawn(["sleep", "1"]), name = trees()[0]!, begun = worktreesBegun(mossHome), locked = join(dir, ".git", "worktrees", name, "locked");
    begun.write({ four: { name, git: slow.pid } });
    writeFileSync(locked, "initializing");
    setTimeout(() => rmSync(locked), 400);
    expect((await engine().makeWorktree("home/Studio/app", undefined, "four")).root).toEndWith(`/${name}`);
    expect(trees()).toHaveLength(3);
  });

  test("a session's row says it works in one: the worktree and a folder in it, never the repository's own folder", async () => {
    const home = temp();
    const dir = repository(join(home, "app"));
    const w = await places(home).makeWorktree("home/Studio/app");
    const at = join(home, ...w.root.split("/").slice(2));
    const said = await Promise.all([at, join(at, "src"), dir, join(dir, "src")].map(async (d) => (await repoOf(d))?.worktree));
    expect(said).toEqual([true, true, undefined, undefined]);
  });

  test("a folder with no repository, one with no commits and a branch that isn't there are refused, and nothing is made", async () => {
    const home = temp();
    mkdirSync(join(home, "plain"));
    mkdirSync(join(home, "empty"));
    git(join(home, "empty"), "init", "-q");
    repository(join(home, "app"));
    const p = places(home);
    for (const [root, base, why] of [["plain", undefined, "isn't a git repository"], ["empty", undefined, "no commits yet"], ["app", "gone", "gone isn't there any more"]] as const) {
      await expect(p.makeWorktree(`home/Studio/${root}`, base)).rejects.toMatchObject({ message: expect.stringContaining(why), detail: { about: "worktree" } });
    }
    expect(existsSync(join(home, "MOSS"))).toBe(false);
  });

  test("a program the repository runs after a checkout fails: the worktree is there all the same", async () => {
    const home = temp(), dir = repository(join(home, "app"));
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(dir, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const w = await places(home).makeWorktree("home/Studio/app");
    expect(readFileSync(join(home, ...w.root.split("/").slice(2), "src", "a.txt"), "utf8")).toBe("one\n");
    expect(readdirSync(join(home, "MOSS", "worktrees", "app"))).toHaveLength(1);
  });

  test("in a repository with a branch called as new ones begin, the name has a dash; the start asked for again has the same", async () => {
    const home = temp(), dir = repository(join(home, "app"));
    git(dir, "branch", "moss");
    const p = new StartPlaces({ self: () => "Studio", userHome: home, startRoot: async (root) => join(home, ...root.split("/").slice(2)), begun: worktreesBegun(join(home, ".moss")) });
    const w = await p.makeWorktree("home/Studio/app", undefined, "one");
    expect(w.branch).toBe(`moss-${w.root.split("/").at(-1)}`);
    expect(await p.makeWorktree("home/Studio/app", undefined, "one")).toEqual(w);
    await p.dropWorktree(w);
    expect(git(dir, "branch", "--list", "moss-*")).toBe("");
  });

  test("one of a submodule is dropped as any other", async () => {
    const home = temp(), lib = repository(join(home, "lib")), dir = repository(join(home, "app"));
    git(dir, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "lib");
    const p = places(home), w = await p.makeWorktree("home/Studio/app/lib"), at = join(home, ...w.root.split("/").slice(2));
    expect(existsSync(join(at, "src", "a.txt"))).toBe(true);
    await p.dropWorktree(w);
    expect([existsSync(at), git(join(dir, "lib"), "branch", "--list", "moss/*")]).toEqual([false, ""]);
  });

  test("one whose files can't be written says why in a sentence, and leaves neither a folder nor a branch", async () => {
    const home = temp(), dir = repository(join(home, "app"));
    writeFileSync(join(dir, ".gitattributes"), "*.txt filter=away\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "filter");
    git(dir, "config", "filter.away.smudge", "false"); git(dir, "config", "filter.away.required", "true");
    await expect(places(home).makeWorktree("home/Studio/app")).rejects.toThrow("The worktree wasn't made: a program this repository's files go through, like Git LFS, isn't there or failed. Work in the folder itself.");
    expect([git(dir, "branch", "--list", "moss/*"), readdirSync(join(home, "MOSS", "worktrees", "app"))]).toEqual(["", []]);
  });

  test("dropped when its session didn't start; one with changes in it, and anything else, is kept", async () => {
    const home = temp();
    const dir = repository(join(home, "app"));
    const p = places(home);
    const at = (w: { root: string }) => join(home, ...w.root.split("/").slice(2));
    const w = await p.makeWorktree("home/Studio/app");
    await p.dropWorktree(w);
    expect([existsSync(at(w)), git(dir, "branch", "--list", "moss/*")]).toEqual([false, ""]);
    const used = await p.makeWorktree("home/Studio/app");
    writeFileSync(join(at(used), "new.txt"), "x");
    await p.dropWorktree(used);
    expect(existsSync(join(at(used), "new.txt"))).toBe(true);
    await expect(p.dropWorktree({ root: "home/Studio/app", branch: "moss/x" })).rejects.toThrow("isn't a worktree MOSS made");
  });
});

/** The methods as each environment serves them, over the pair's managers, hosts and link. */
function side(p: Pair, w: World, self: string, peer: string, g?: ReturnType<typeof github>) {
  const device = { id: peer, computer: peer === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" };
  const place = new AnyPlace({
    self: () => w.computer, moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (root) => w.manager.startRoot(root), reads: () => undefined, memory: async () => ({ projects: "", temp: "" }) }), files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
    here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (root) => w.manager.startRoot(root), ...(g ? { git: g.git, github: g.gh } : {}) }),
    link: { transport: p.net.endpoint(self), registry: { get: (id: string) => (id === peer ? device : undefined), list: () => [device] } as never, level: () => w.level },
  });
  const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: w.computer, localDevice: () => self, place: () => place, session: (id) => w.host.get(id) });
  const call = (m: string, params: unknown) => methods[m]!(params, { caller: { kind: "user", client: "app" } }) as Promise<any>;
  place.answersFor({ backends: () => call("agent.backends", {}), options: async (backend) => ({ backend, known: false, source: "unknown", models: [] }) });
  const off = place.mount();
  closers.push(() => { off(); place.close(); });
  return { place, call, off };
}
function two(o: { level?: "read-only" | "automatic"; script?: unknown[] } = {}) {
  const p = make({ a: { durableHost: true }, b: { durableHost: true, ...(o.level ? { level: o.level } : {}), script: (o.script ?? [[{ say: "Done." }]]) as never } });
  repository(p.b.project);
  const g = github();
  return { p, studio: side(p, p.a, STUDIO, LAPTOP), laptop: side(p, p.b, LAPTOP, STUDIO, g) };
}
const start = (more: object = {}) => ({ backend: "fake", computer: "Laptop", root: "home/Laptop/project1", ...more });

describe("on another environment", () => {
  test("its agents, its folders and a clone there; the session then starts in it", async () => {
    const { p, studio } = two();
    expect((await studio.call("agent.backends", { computer: "Laptop" })).backends[0].computers[0].computer).toBe("Laptop");
    expect((await studio.call("agent.folders", { computer: "Laptop" })).folders).toEqual([{ root: "home/Laptop/project1", name: "project1" }]);
    expect((await studio.call("agent.folders", { computer: "Laptop", root: "home/Laptop/project1" })).git.branch).toBe("main");
    const { clone } = await studio.call("agent.clone", { computer: "Laptop", repo: "acme/app" });
    const done = await waitFor(async () => { const s = await studio.call("agent.cloneStatus", { computer: "Laptop", clone }); return s.state === "running" ? undefined : s; }, "the clone there");
    expect([done.state, existsSync(join(p.b.userHome, "MOSS", "app", ".git")), existsSync(join(p.a.userHome, "MOSS"))]).toEqual(["done", true, false]);
    const { session } = await studio.call("agent.start", start({ root: done.folder.root, prompt: "Go" }));
    await waitFor(() => p.b.report("session")[0], "the agent there");
    expect([p.a.host.get(session)!.root, p.b.report("session")[0]!["cwd"]]).toEqual(["home/Laptop/MOSS/app", join(p.b.userHome, "MOSS", "app")]);
  });

  test("a worktree is made there, before the session; a start that is refused takes it away again", async () => {
    const { p, studio } = two();
    const { session } = await studio.call("agent.start", start({ worktree: {}, prompt: "Go" }));
    const root = p.a.host.get(session)!.root!;
    expect(root).toMatch(/^home\/Laptop\/MOSS\/worktrees\/project1\/[a-z]+-[a-z]+$/);
    await waitFor(() => p.b.report("session")[0], "the agent there");
    expect(p.b.report("session")[0]!["cwd"]).toBe(join(p.b.userHome, ...root.split("/").slice(2)));
    await expect(studio.call("agent.start", start({ worktree: {}, backend: "nope" }))).rejects.toMatchObject({ detail: { about: "agent" } });
    expect(readdirSync(join(p.b.userHome, "MOSS", "worktrees", "project1"))).toEqual([root.split("/").at(-1)!]);
    expect(git(p.b.project, "branch", "--list", "moss/*").split("\n").length).toBe(1);
  });

  test("a file of the first message is put there, beside MOSS's home, and its agent is told where it is", async () => {
    const { p, studio } = two();
    const { session } = await studio.call("agent.start", start());
    const first = await studio.call("session.putFile", { id: session, name: "log.txt", dataBase64: Buffer.from("one ").toString("base64"), last: false });
    const { path } = await studio.call("session.putFile", { id: session, upload: first.upload, dataBase64: Buffer.from("two").toString("base64"), last: true });
    expect(path).toMatch(new RegExp(`^home/Laptop/\\.moss-received/${session}/sent-[0-9a-f]{24}/log\\.txt$`));
    const real = join(p.b.userHome, ...path.split("/").slice(2));
    expect([readFileSync(real, "utf8"), statSync(real).mode & 0o111]).toEqual(["one two", 0]);
    await (p.a.host as unknown as DurableSessionHost).sendUser(session, { text: "See [File #1]", files: [{ n: 1, path }], device: STUDIO, clientMessageId: "m1", sentAt: p.a.clock.now() });
    const prompt = await waitFor(() => p.b.report("prompt")[0], "the prompt there");
    expect(JSON.stringify(prompt)).toContain(`[File #1: ${real}]`);
    await expect(studio.call("session.putFile", { id: session, name: "x.sh", dataBase64: Buffer.from("\x7fELF0000").toString("base64"), last: true })).rejects.toMatchObject({ detail: { about: "message" } });
  });

  test("the person's message with a picture and a file, sent as the app sends it, reaches the agent, here and there", async () => {
    const { p, studio } = two();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const bots = { awaitConversation: async () => {}, botsRunHere: () => [], mainSession: () => undefined };
    const sessions = sessionsMethods({ home: p.a.mossHome, computer: "Studio", bots: bots as never, host: p.a.host as never, clock: p.a.clock as never, localDevice: STUDIO });
    const send = (m: string, params: unknown) => sessions[m]!(params, { caller: { kind: "user", client: "app" } } as never) as Promise<any>;
    for (const [where, w] of [["Studio", p.a], ["Laptop", p.b]] as const) {
      const { session } = await studio.call("agent.start", start({ computer: where, root: `home/${where}/project1` }));
      const image = await send("session.stageImage", { id: session, mediaType: "image/png", dataBase64: png });
      const file = await studio.call("session.putFile", { id: session, name: "log.txt", dataBase64: Buffer.from("one").toString("base64"), last: true });
      await send("session.send", { id: session, message: { text: "See [Image #1] [File #1]", clientMessageId: `m-${where}`, images: [{ n: 1, path: image.path }], files: [{ n: 1, path: file.path }] } });
      const said = JSON.stringify(await waitFor(() => w.report("prompt")[0], `the prompt on ${where}`));
      expect([where, said.includes(`[File #1: ${join(w.userHome, ...file.path.split("/").slice(2))}]`), said.includes(png)]).toEqual([where, true, true]);
    }
  });

  test("an environment that is still starting is asked again until its sessions are up: one start, one worktree, its words once", async () => {
    const { p, studio, laptop } = two();
    laptop.off();
    let asked = 0;
    const early = p.net.endpoint(LAPTOP).handle("link.agent.place", () => { asked++; throw new ContractError("busy", "Laptop is still starting; try again in a moment", { reason: "starting" }); });
    const going = studio.call("agent.start", start({ worktree: {}, prompt: "Go" }));
    await waitFor(() => asked >= 2, "asked again while it starts");
    // What is told of the sessions here is of this moment: it isn't held back and told late.
    for (const call of ["session.offer", "session.told", "session.cards", "list.changed"] as const) await expect(studio.place.ask("Laptop", call, {})).rejects.toMatchObject({ code: "busy" });
    early();
    laptop.place.mount();
    const { session } = await going;
    await waitFor(() => p.b.report("prompt")[0], "the prompt there");
    expect([p.a.host.get(session)?.computer, p.b.report("prompt").length, readdirSync(join(p.b.userHome, "MOSS", "worktrees", "project1")).length]).toEqual(["Laptop", 1, 1]);
  });

  test("off, older or read only, it says so, and nothing is made there", async () => {
    const { p, studio, laptop } = two({ level: "read-only" });
    expect((await studio.call("agent.folders", { computer: "Laptop" })).folders.length).toBe(1);
    await expect(studio.call("agent.start", start({ worktree: {} }))).rejects.toMatchObject({ message: "Laptop is set to read only, so nothing is made there from another environment.", detail: { about: "environment" } });
    await expect(studio.call("agent.clone", { computer: "Laptop", repo: "acme/app" })).rejects.toThrow("read only");
    p.net.partition(STUDIO, LAPTOP);
    await expect(studio.call("agent.folders", { computer: "Laptop" })).rejects.toMatchObject({ message: "Laptop can't be reached now.", detail: { about: "environment" } });
    p.net.heal(STUDIO, LAPTOP);
    laptop.off();
    await expect(studio.call("agent.folders", { computer: "Laptop" })).rejects.toThrow("Laptop's MOSS is older");
    await expect(studio.call("agent.folders", { computer: "Attic" })).rejects.toThrow("Attic isn't one of your environments now.");
    expect(existsSync(join(p.b.userHome, "MOSS"))).toBe(false);
  });

  test("only the person sets a session up: not a session's call, an unpaired phone's or an unpaired computer's", async () => {
    const { p, studio } = two();
    void studio;
    const methods = agentMethods({ manager: p.a.manager, backends: () => [p.a.backend], computer: "Studio", localDevice: () => STUDIO, place: () => studio.place });
    for (const caller of [{ kind: "session", sessionId: "s", sessionKind: "coding" }, { kind: "user", client: "ios", device: "d" }]) {
      for (const [m, x] of [["agent.folders", {}], ["agent.clone", { repo: "acme/app" }]] as const) await expect(methods[m]!({ computer: "Studio", ...x }, { caller: caller as never })).rejects.toThrow(caller.kind === "session" ? "only the person" : "this phone isn't paired");
    }
    const link = await p.net.endpoint("dev-stranger").connect(LAPTOP);
    await expect(link.request("link.agent.place", { computer: "Studio", call: "agent.folders", params: {} })).rejects.toThrow();
  });
});
