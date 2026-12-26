// The work of a session whose agent runs on another environment (sessions/work/), with a real manager and a real session
// host on each side: Studio starts it and keeps it, Laptop runs its agent and holds its folder, and has no session of its
// own. Wired as the daemon wires it (`wireSessionWork`). Temporary repositories; the GitHub CLI is a stand-in.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionWorkCall } from "@waifucave/moss-protocol";
import type { DurableSessionHost } from "../../sessions/durable-host";
import type { GhRunner } from "../../sessions/work/github";
import { wireSessionWork } from "../../sessions/work/rpc";
import { closePair, LAPTOP, make, STUDIO, type Pair } from "./pair";
import { waitFor, type World } from "./world";

setDefaultTimeout(60_000);
const closers: (() => void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) c();
  there = true;
  made.length = 0;
  await closePair();
});

const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
};

/** The session's folder on Laptop: a repository on branch `fix`, pushed, one file changed since. */
function repository(w: World): string {
  const bare = join(w.root, "bare");
  Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", bare]);
  const dir = w.project;
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
  git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "first");
  git(dir, "push", "-q", "-u", "origin", "main");
  git(dir, "remote", "set-head", "origin", "main");
  git(dir, "switch", "-q", "-c", "fix");
  git(dir, "push", "-q", "-u", "origin", "fix");
  writeFileSync(join(dir, "a.txt"), "one\nTWO\n");
  return dir;
}

const PR = { number: 7, title: "Fix it", url: "https://github.com/acme/app/pull/7", state: "OPEN", isDraft: false, createdAt: "2026-01-02T00:00:00Z", closedAt: null, headRepositoryOwner: { login: "acme" }, repository: { nameWithOwner: "acme/app" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } };
/** GitHub knows the pull request once it is there: from the start, or after one is made. */
let there = true;
const made: string[][] = [];
const github: GhRunner = async (args, o) => {
  if (args[0] === "auth") return { ok: true, out: "", err: "" };
  if (args[0] === "pr") { made.push([...args]); there = true; return { ok: true, out: `${PR.url}\n`, err: "" }; }
  const asked = Object.keys((JSON.parse(o.input!) as { variables: object }).variables).filter((k) => k.startsWith("b"));
  return { ok: true, out: JSON.stringify({ data: { rateLimit: { remaining: 4_900, resetAt: "2026-01-02T01:00:00Z" }, ...Object.fromEntries(asked.map((k) => [`a${k.slice(1)}`, { pullRequests: { nodes: there ? [PR] : [] } }])) } }), err: "" };
};

function wired(p: Pair, w: World, self: string, peer: string, o: { old?: boolean } = {}) {
  const other = peer === LAPTOP ? { id: LAPTOP, computer: "Laptop" } : { id: STUDIO, computer: "Studio" };
  const device = { ...other, runsCore: true, kind: "desktop" };
  const parts = wireSessionWork({
    host: w.host as unknown as DurableSessionHost, self: () => w.computer, github,
    localFolder: (root) => { const at = w.tree.resolve(root); return at.computer === w.computer ? { path: at.path } : { reason: `on ${at.computer}` }; },
    link: {
      transport: p.net.endpoint(self), registry: { get: (id: string) => (id === peer ? device : undefined), list: () => [device] } as never,
      level: () => w.level, checkRoot: (root) => w.manager.checkPeerRoot(root), gatherMs: 0,
    },
    waits: { firstLookMs: 0, gapMs: 20, settleMs: 5 },
  });
  if (o.old !== true) parts.start();
  closers.push(() => parts.close());
  const call = (m: SessionWorkCall, id: string, more: object = {}) => parts.service.handlers[m]!({ id, ...more }, { caller: { kind: "user", client: "app" } } as never) as Promise<any>;
  return { parts, call };
}

/** A session the person starts on Studio, its agent on Laptop. */
async function away(o: { script?: unknown[]; old?: boolean; level?: "read-only" | "automatic" } = {}) {
  const p = make({ a: { durableHost: true }, b: { durableHost: true, ...(o.level ? { level: o.level } : {}), script: (o.script ?? [[{ say: "Done." }]]) as never } });
  const dir = repository(p.b);
  const studio = wired(p, p.a, STUDIO, LAPTOP);
  const laptop = wired(p, p.b, LAPTOP, STUDIO, { ...(o.old ? { old: true } : {}) });
  const { sessionId: id } = await p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "m0" }, backend: "fake", computer: "Laptop", root: "home/Laptop/project1", prompt: "", title: "Fix it" });
  const row = () => p.a.host.get(id)!;
  return { p, dir, id, studio, laptop, row, ask: (m: SessionWorkCall, more: object = {}) => studio.call(m, id, more) };
}

describe("a session whose agent runs on another environment", () => {
  test("is kept by the environment that started it alone, and its row there says its folder's branch, changes and pull request", async () => {
    const s = await away();
    expect([s.row().computer, s.p.b.host.get(s.id)]).toEqual(["Laptop", undefined]);
    await waitFor(() => s.row().prs !== undefined, "the pull request on the row");
    expect(s.row()).toMatchObject({ branch: "fix", repository: "acme/app", changes: 1, added: 1, removed: 1, prs: [{ number: 7, state: "open", checks: "passed" }] });
  });

  test("its changes, their lines, its branches and a switch are answered from its folder there", async () => {
    const s = await away();
    expect(await s.ask("session.changes")).toMatchObject({ label: "fix", base: "main", repository: "acme/app", added: 1, removed: 1, files: 1, uncommitted: 1 });
    const diff = await s.ask("session.diff");
    expect(diff.files.map((f: { path: string }) => f.path)).toEqual(["a.txt"]);
    expect((await s.ask("session.diffLines", { path: "a.txt", from: 1, to: 2 })).lines).toEqual(["one", "TWO"]);
    expect((await s.ask("session.branches")).current).toBe("fix");
    expect(await s.ask("session.switchBranch", { branch: "try", create: true })).toEqual({ branch: "try" });
    expect(git(s.dir, "branch", "--show-current")).toBe("try");
    await waitFor(() => s.row().branch === "try", "the new branch on the row");
  });

  test("its row follows a turn's work and a switch made in a terminal there", async () => {
    const s = await away();
    await waitFor(() => s.row().branch === "fix", "the row");
    writeFileSync(join(s.dir, "b.txt"), "1\n2\n");
    await s.p.a.host.sendUser(s.id, { text: "Go.", device: STUDIO, clientMessageId: "m1", sentAt: s.p.a.clock.now() });
    await waitFor(() => s.row().changes === 2, "the turn's new file on the row");
    await waitFor(() => (s.p.a.host as unknown as DurableSessionHost).workBranches(s.id)[0] === "fix", "the branch its turn ended on, kept here");
    git(s.dir, "switch", "-q", "-c", "other");
    await waitFor(() => s.row().branch === "other", "the switch on the row");
  });

  test("a pull request is made there, from its folder, and shows on the row here", async () => {
    there = false;
    const s = await away();
    git(s.dir, "commit", "-q", "-am", "Say two");
    expect((await s.ask("session.changes")).canCreatePr).toBe(true);
    expect((await s.ask("session.createPr")).pr).toMatchObject({ number: 7, state: "open" });
    expect([made.length, git(s.dir, "rev-parse", "origin/fix") === git(s.dir, "rev-parse", "fix")]).toEqual([1, true]);
    await waitFor(() => s.row().prs?.[0]?.number === 7, "the pull request on the row");
  });

  test("what changed there while the two were apart is on the row once they are back together", async () => {
    const s = await away();
    await waitFor(() => s.row().branch === "fix", "the row");
    s.p.net.partition(STUDIO, LAPTOP);
    git(s.dir, "switch", "-q", "-c", "offline");
    await Bun.sleep(100);
    expect(s.row().branch).toBe("fix");
    s.p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => s.row().branch === "offline", "the row after the link is back");
  });

  test("a command that runs there is listed here with its output, stopped from here, and cleared", async () => {
    const s = await away();
    const there = s.p.b.host as unknown as DurableSessionHost;
    let stopped = 0;
    there.taskStarted(s.id, "bash_1", { title: "bun dev", kind: "command", step: "call-1", command: "bun run dev", stop: () => { stopped++; there.taskEnded(s.id, "bash_1"); }, read: () => "ready\n" });
    expect(await s.ask("session.tasks")).toMatchObject({ running: 1, finished: 0, tasks: [{ id: "bash_1", title: "bun dev", state: "running", canStop: true, step: "call-1" }] });
    expect(await s.ask("session.taskOutput", { task: "bash_1" })).toEqual({ text: "ready\n", cut: false, command: "bun run dev" });
    expect(await s.ask("session.stopTask", { task: "bash_1" })).toEqual({ stopped: 1 });
    expect([stopped, (await s.ask("session.tasks")).finished]).toEqual([1, 1]);
    await s.ask("session.clearTasks");
    expect(await s.ask("session.tasks")).toEqual({ tasks: [], running: 0, finished: 0 });
  });

  test("while it can't be reached, or its MOSS is older, the reads are empty and a press says why", async () => {
    const s = await away();
    s.p.net.partition(STUDIO, LAPTOP);
    expect(await s.ask("session.changes")).toBeNull();
    expect((await s.ask("session.diff")).notice).toContain("Laptop can't be reached now");
    await expect(s.ask("session.switchBranch", { branch: "main" })).rejects.toThrow("Laptop can't be reached now. Nothing changed.");
    s.p.net.heal(STUDIO, LAPTOP);
    s.laptop.parts.close();
    expect(await s.ask("session.changes")).toBeNull();
    await expect(s.ask("session.switchBranch", { branch: "main" })).rejects.toThrow("Laptop's MOSS is older");
    expect(git(s.dir, "branch", "--show-current")).toBe("fix");
  });

  test("a folder no agent may work in there, and a switch while that environment is read only, are refused", async () => {
    const s = await away({ level: "read-only" });
    await expect(s.ask("session.switchBranch", { branch: "main" })).rejects.toThrow("Laptop is set to read only");
    const link = await s.p.net.endpoint(STUDIO).connect(LAPTOP);
    const ask = (root: string) => link.request("link.session.work", { id: "agent_other1", computer: "Studio", call: "session.changes", params: {}, kept: { kind: "coding", root, running: false, startedAt: 1, branches: [] } });
    await expect(ask("home/Laptop/.moss")).rejects.toThrow();
    await expect(ask("home/Studio/project1")).rejects.toThrow();
    await expect(ask("home/Laptop/nothing")).rejects.toThrow("isn't there");
  });
});
