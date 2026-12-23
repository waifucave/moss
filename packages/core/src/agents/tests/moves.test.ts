// Moving a coding session (agents/moves.ts, move-halves.ts, AgentManager.moveSession) between two environments, each with a real
// manager, a real session host and a home of its own, over an in-memory link: what arrives, what the agent is told, that a
// failure at any step leaves the session working where it was, and that nothing of it is left on the other side.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentPlaceCall, MoveState } from "@waifucave/moss-protocol";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { hostOs } from "../../tree/names";
import { MoveHalves } from "../move-halves";
import { SessionMoves } from "../moves";
import { AnyPlace, StartPlaces } from "../places";
import { markMoving, readAgentRecord } from "../records";
import { SentFiles } from "../sent-files";
import { closePair, LAPTOP, make, STUDIO, type Pair } from "./pair";
import { waitFor, type World } from "./world";

setDefaultTimeout(60_000);
const temps: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) c(); await closePair(); });
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const git = (dir: string, ...args: string[]): string => {
  const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString();
};
const put = (dir: string, files: Record<string, string>) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), t); } };

type Break = (call: AgentPlaceCall, computer: string, params: Record<string, unknown>) => void;

/** Studio keeps the session and runs it; Laptop is where it goes. */
function world(scripts: { a?: unknown[]; b?: unknown[] } = {}) {
  const p = make({ a: { durableHost: true, script: (scripts.a ?? [[{ say: "Done." }]]) as never }, b: { durableHost: true, script: (scripts.b ?? [[{ say: "All here." }]]) as never } });
  const root = p.a.project;
  git(root, "init", "-q", "-b", "main");
  put(root, { "a.txt": "one\n", ".gitignore": ".env\nnode_modules/\n" });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  put(root, { "a.txt": "changed\n", "new.txt": "new\n", ".env": "KEY=dummy", "node_modules/x.js": "x" });
  put(p.a.userHome, { "Downloads/chair.obj": "the chair", "Downloads/wood.png": "wood", "Downloads/other.txt": "other" });
  const box: { broken?: Break } = {};
  const memory = new Map<World, { projects: string; temp: string }>();
  const side = (w: World, self: string, peer: string) => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-moves-")));
    temps.push(base);
    const dirs = { projects: join(base, "projects"), temp: join(base, "temp") };
    memory.set(w, dirs);
    const device = { id: peer, computer: peer === LAPTOP ? "Laptop" : "Studio", runsCore: true, kind: "desktop" };
    const place = new AnyPlace({
      self: () => w.computer, files: new SentFiles({ mossHome: w.mossHome, userHome: w.userHome, self: () => w.computer }),
      moves: new MoveHalves({ self: () => w.computer, mossHome: w.mossHome, userHome: w.userHome, os: hostOs(), startRoot: (r) => w.manager.startRoot(r), reads: () => undefined, memory: async () => dirs }),
      here: new StartPlaces({ self: () => w.computer, userHome: w.userHome, startRoot: (r) => w.manager.startRoot(r) }),
      link: { transport: p.net.endpoint(self), registry: { get: (id: string) => (id === peer ? device : undefined), list: () => [device] } as never, level: () => w.level },
    });
    const off = place.mount();
    closers.push(() => { off(); place.close(); });
    return place;
  };
  const studio = side(p.a, STUDIO, LAPTOP);
  side(p.b, LAPTOP, STUDIO);
  const host = p.a.host as unknown as DurableSessionHost;
  const moves = new SessionMoves({
    host, switchTo: (id, to) => { box.broken?.("move.keep", "switch", {}); return p.a.manager.moveSession(id, to); }, packingMs: 10_000,
    ask: async (computer, call, params) => { box.broken?.(call, computer, params); return studio.ask(computer, call, params); },
    agent: (id) => { const m = p.a.manager.movable(id); return m && { movable: true, name: m.name, ...(m.agentSession === undefined ? {} : { agentSession: m.agentSession }) }; },
  });
  closers.push(() => moves.close());
  return { p, host, moves, root, memory, box };
}
type W = ReturnType<typeof world>;
const say = (w: W, id: string, text: string) => w.host.sendUser(id, { text, device: STUDIO, clientMessageId: crypto.randomUUID(), sentAt: w.p.a.clock.now() });
const idle = (w: W, id: string, turns: number) => waitFor(() => w.host.get(id)?.status === "idle" && w.host.history(id).filter((r) => r.type === "turn_ended").length >= turns, `${turns} turn(s) done`);
/** A session that said something, and its agent's memory where the runtime would keep it. */
async function session(w: W): Promise<string> {
  const { sessionId } = await w.p.a.manager.start({ caller: { kind: "user", device: STUDIO, clientMessageId: "c1" }, backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Go" });
  await idle(w, sessionId, 1);
  const sid = readAgentRecord(w.p.a.mossHome, sessionId)!.agentSessionId!;
  const m = w.memory.get(w.p.a)!;
  put(m.projects, { [`some-key/${sid}.jsonl`]: "{\"type\":\"user\"}\n", [`some-key/${sid}.provider-state.jsonl`]: "{}\n", [`some-key/${sid}/subagents/agent-1.jsonl`]: "{}\n", [`some-key/${sid}.lock`]: "1" });
  put(m.temp, { [`k/${sid}/scratchpad/plan.txt`]: "plan", [`k/${sid}/tasks/t.output`]: "out" });
  return sessionId;
}
const settled = (w: W, id: string, ...states: MoveState["state"][]) => waitFor(() => { const s = w.moves.status(id); return s !== null && states.includes(s.state) ? s : undefined; }, `the move ${states.join(" or ")}`, 40_000);
const everything = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).filter((f) => !f.includes(".git/")).sort() : []);

const ANSWER = `Take along:\n- \`~/Downloads/chair.obj\`: the model\n\nCan stay:\nnone\n\nNote to myself:\nThe legs are done.`;

describe("a session moved", () => {
  test("its agent says what it needs, the person chooses, and it goes on there with its folder, its memory and those files", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: ANSWER }]] });
    const id = await session(w);
    const files = everything(w.root);
    w.moves.start(id, "Laptop", true);
    const ready = await settled(w, id, "ready", "failed");
    if (ready.state !== "ready") throw new Error(JSON.stringify(ready));
    const quiet = w.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "notice" ? [r.input.label] : []));
    expect(quiet).toEqual(["Getting ready to move to Laptop"]);
    expect([ready.agent, ready.note, ready.place, ready.worktree]).toEqual(["answered", "The legs are done.", "home/Laptop/MOSS/project1", false]);
    expect(ready.things.map((t) => [t.name, t.by, t.ticked, t.why, t.size])).toEqual([["chair.obj", "agent", true, "the model", 9], [".env", "ignored", false, undefined, 9]]);
    w.moves.go(id, ready.things.map((t) => t.id));
    const done = await settled(w, id, "done", "failed");
    expect(done).toEqual({ state: "done", computer: "Laptop", root: "home/Laptop/MOSS/project1" });
    const there = join(w.p.b.userHome, "MOSS", "project1");
    expect([git(there, "status", "--porcelain"), readFileSync(join(there, "a.txt"), "utf8"), readFileSync(join(there, ".env"), "utf8"), existsSync(join(there, "node_modules"))]).toEqual([" M a.txt\n?? new.txt\n", "changed\n", "KEY=dummy", false]);
    expect(readFileSync(join(w.p.b.userHome, "MOSS", "Moved files", "project1", "Downloads", "chair.obj"), "utf8")).toBe("the chair");
    const sid = readAgentRecord(w.p.a.mossHome, id)!.agentSessionId!;
    const m = w.memory.get(w.p.b)!;
    expect(everything(m.projects).map((f) => f.split("/").slice(1).join("/"))).toEqual([`${sid}.jsonl`, `${sid}.provider-state.jsonl`, `${sid}/subagents/agent-1.jsonl`].sort());
    expect(everything(m.temp).map((f) => f.split("/").slice(1).join("/"))).toEqual([`${sid}/scratchpad/plan.txt`, `${sid}/tasks/t.output`]);
    // The first thing it hears there: where things lie, and its own note. It answers there, on its saved session.
    const heard = String((await waitFor(() => w.p.b.report("prompt")[0], "its first turn there"))["text"]);
    for (const part of ["This session moved from Studio to Laptop", there, "Downloads/chair.obj -> ", "The legs are done."]) expect(heard).toContain(part);
    await idle(w, id, 3);
    expect([w.host.get(id)!.computer, w.host.get(id)!.root, w.p.b.report("session")[0]!["cwd"]]).toEqual(["Laptop", "home/Laptop/MOSS/project1", there]);
    expect(everything(w.root)).toEqual(files);
    for (const x of [w.p.a, w.p.b]) expect(readdirSync(join(x.mossHome, "run", "moves"))).toEqual([]);
    await say(w, id, "And now?");
    await idle(w, id, 4);
    expect(w.p.b.report("prompt").length).toBe(2);
    expect(w.p.a.report("prompt").length).toBe(2);
  });

  test("and back again, into a folder of its own; without asking, the record's list alone", async () => {
    const w = world({ b: [[{ say: "All here." }], [{ say: "Still." }]] });
    const id = await session(w);
    for (const [to, root] of [["Laptop", "home/Laptop/MOSS/project1"], ["Studio", "home/Studio/MOSS/project1"]] as const) {
      const turns = w.host.history(id).filter((r) => r.type === "turn_ended").length;
      w.moves.start(id, to, false);
      const ready = await settled(w, id, "ready", "failed");
      expect(ready).toMatchObject({ state: "ready", agent: "unasked" });
      w.moves.go(id, []);
      expect(await settled(w, id, "done", "failed")).toEqual({ state: "done", computer: to, root });
      await idle(w, id, turns + 1);
    }
    expect([w.host.get(id)!.computer, readFileSync(join(w.p.a.userHome, "MOSS", "project1", "new.txt"), "utf8")]).toEqual(["Studio", "new\n"]);
  });
});

describe("a move that fails", () => {
  const steps: [string, Break, string][] = [
    ["the other side goes away while it is copied", (c, to) => { if (c === "move.write") throw gone(to); }, "Laptop can't be reached now."],
    ["it can't be put in place there", (c) => { if (c === "move.place") throw refused("There isn't room on Laptop for it."); }, "There isn't room on Laptop for it."],
    ["the switch itself fails", (_c, to) => { if (to === "switch") throw refused("It couldn't be opened on Laptop."); }, "It couldn't be opened on Laptop."],
  ];
  const { ContractError } = require("../../contracts/common") as typeof import("../../contracts/common");
  const gone = (to: string) => new ContractError("computer_offline", `${to} can't be reached now.`);
  const refused = (why: string) => new ContractError("refused", why);
  /** Still where it was, with its folder as it was, answering; nothing of it on the other side. */
  async function asBefore(w: W, id: string, files: string[], why: string) {
    expect(await settled(w, id, "failed", "done")).toEqual({ state: "failed", computer: "Laptop", why: `${why} The session wasn't moved; it goes on on Studio.` });
    expect([w.host.get(id)!.computer, w.host.get(id)!.root, readAgentRecord(w.p.a.mossHome, id)!.computer]).toEqual(["Studio", "home/Studio/project1", "Studio"]);
    expect(everything(w.root)).toEqual(files);
    await waitFor(() => everything(join(w.p.b.userHome, "MOSS")).length === 0 && everything(join(w.p.b.mossHome, "run", "moves")).length === 0, "nothing left there");
    const m = w.memory.get(w.p.b)!;
    expect([everything(m.projects), everything(m.temp)]).toEqual([[], []]);
    const turns = w.host.history(id).filter((r) => r.type === "turn_ended").length;
    await say(w, id, "Still there?");
    await idle(w, id, turns + 1);
    expect(w.p.b.report("prompt")).toEqual([]);
  }
  async function ready(w: W): Promise<string> {
    const id = await session(w);
    w.moves.start(id, "Laptop", false);
    expect((await settled(w, id, "ready", "failed")).state).toBe("ready");
    return id;
  }

  for (const [what, broken, why] of steps) test(`${what}: the session works on where it was`, async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    const files = everything(w.root);
    w.box.broken = broken;
    w.moves.go(id, []);
    await asBefore(w, id, files, why);
  });

  test("the folder changed, or the session worked, while it was copied: not moved, saying so", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    w.box.broken = (c) => { if (c === "move.place") put(w.root, { "late.txt": "late" }); };
    w.moves.go(id, []);
    await asBefore(w, id, [...everything(w.root), "late.txt"].sort(), "Files in its folder changed while they were copied.");
    w.box.broken = undefined;
    w.moves.start(id, "Laptop", false);
    await settled(w, id, "ready");
    w.box.broken = (c) => { if (c === "move.place") void say(w, id, "One more thing"); };
    w.moves.go(id, []);
    expect(await settled(w, id, "failed", "done")).toMatchObject({ state: "failed", why: expect.stringContaining("It went on working while it was copied.") });
  });

  test("the other side refuses to open it: it is opened where it was, and the copy goes", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    const files = everything(w.root);
    w.box.broken = (_c, to) => { if (to === "switch") w.p.b.manager.openForPeer = () => { throw refused("Its agent isn't on Laptop."); }; };
    w.moves.go(id, []);
    await asBefore(w, id, files, "Its agent isn't on Laptop.");
  });

  test("the engine stops between the two records of a switch: the session opens where its view says", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await session(w);
    const was = readAgentRecord(w.p.a.mossHome, id)!;
    await w.host.stop(id, "stopped");
    const after = { ...was, computer: "Laptop", root: "home/Laptop/MOSS/project1" };
    const { writeAgentRecord } = await import("../records");
    markMoving(w.p.a.mossHome, was, after);
    writeAgentRecord(w.p.a.mossHome, after);
    await say(w, id, "Still there?");
    await idle(w, id, 2);
    expect(readAgentRecord(w.p.a.mossHome, id)!.computer).toBe("Studio");
  });

  test("stopped by the person, nothing is left and it works on; a working session, one with a command running and another kind of agent aren't moved", async () => {
    const w = world({ a: [[{ say: "Done." }], [{ say: "Yes." }]] });
    const id = await ready(w);
    w.box.broken = (c) => { if (c === "move.write") w.moves.stop(id); };
    w.moves.go(id, []);
    expect(await settled(w, id, "stopped", "done")).toEqual({ state: "stopped", computer: "Laptop" });
    await waitFor(() => everything(join(w.p.b.userHome, "MOSS")).length === 0, "nothing left there");
    expect(() => w.moves.start(id, "Studio", false)).toThrow("This session is on Studio already.");
    w.host.taskStarted(id, "t1", { kind: "command", title: "Server" });
    expect(() => w.moves.start(id, "Laptop", false)).toThrow("Something still runs in this session.");
    const other = new SessionMoves({ host: w.host, ask: async () => { throw new Error("not asked"); }, switchTo: async () => {}, agent: () => ({ movable: false, name: "Codex" }) });
    expect(() => other.start(id, "Laptop", true)).toThrow("Only sessions of MOSS's own agent can be moved yet: Codex keeps its memory");
  });
});
