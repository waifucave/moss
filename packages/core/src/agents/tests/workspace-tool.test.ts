// `Workspace`: what each word does, what it refuses, who is offered it, and the card before a worktree goes.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { Card, SessionPullRequest } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../approvals/broker";
import { botApprovalCheck } from "../../approvals/bot-check";
import { FakeClock } from "../../contracts/fakes/clock";
import type { DoneWorktree } from "../../sessions/work/worktrees";
import type { AgentSessionFacts } from "../bridge/tools";
import { WORKSPACE, workspaceCall, type WorkspaceHere } from "../bridge/workspace";
import { agentToolJudge } from "../plugin-reach";
import { World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const ROOT = process.platform === "win32" ? "C:\\work\\shop" : "/work/shop";
const URL = "https://github.com/acme/app/pull/7";
const PR: SessionPullRequest = { number: 7, repo: "acme/app", title: "Lamps", url: URL, state: "open", checks: "running", counts: { total: 9, done: 4, failed: 0 } };
const TREES: DoneWorktree[] = [{ path: "/t/one", branch: "moss/one", title: "One" }, { path: "/t/two", branch: "moss/two", keep: "a session works in it." }];

function here(o: { prs?: SessionPullRequest[]; stuck?: boolean } = {}) {
  const did: unknown[] = [];
  let watched: string[] = [];
  const all: WorkspaceHere = {
    awake: { hold: (id) => { did.push(["awake", id]); return true; }, letGo: (id) => { did.push(["sleep", id]); } },
    files: { programs: async () => [{ id: "vscode", name: "VS Code" }], show: async (p, itself) => { did.push(["show", p, itself]); }, openIn: async (p, f) => { did.push(["open", p, f]); return true; } },
    pulls: { of: async () => o.prs ?? [PR], watched: () => watched, watch: (_id, pr) => { watched = [pr.url]; }, unwatch: (_id, url) => { const had = watched.includes(url); watched = watched.filter((u) => u !== url); return had; } },
    worktrees: { list: async () => TREES, remove: async (p) => { did.push(["remove", p]); return o.stuck === true ? "git wouldn't remove it." : undefined; } },
  };
  return { all, did };
}
const call = (input: unknown, h: { all: WorkspaceHere }, o: { readOnly?: boolean; allowed?: boolean } = {}) => {
  const may = async () => (o.allowed === false ? { allowed: false as const, message: "Declined." } : { allowed: true as const });
  return workspaceCall(input, { self: "s_me", root: ROOT, readOnly: o.readOnly === true, here: h.all, mayRead: may, mayRemove: may });
};

test("awake while it works, and let go; a file shown where it lies, the folder itself opened, or in a program that is here", async () => {
  const h = here();
  for (const input of [{ do: "awake" }, { do: "let_sleep" }, { do: "open", path: "src/a.ts" }, { do: "open" }, { do: "open", program: "vs code" }]) expect((await call(input, h)).isError).toBe(false);
  expect(h.did).toEqual([["awake", "s_me"], ["sleep", "s_me"], ["show", join(ROOT, "src", "a.ts"), false], ["show", ROOT, true], ["open", "vscode", ROOT]]);
  const no = here();
  expect((await call({ do: "open", program: "Nothing" }, no)).text).toContain("Here are: VS Code.");
  expect((await call({ do: "open", program: "VS Code", path: "src" }, no)).isError).toBe(true);
  expect(await call({ do: "open", path: "../secret" }, no, { allowed: false })).toEqual({ isError: true, text: "Declined." });
  expect(no.did).toEqual([]);
  expect((await call({ do: "awake" }, { all: {} })).text).toContain("can't be done on this environment");
  expect((await call({ do: "raise" }, no)).isError).toBe(true);
});

test("pull requests: their checks, watched by address or as the only open one; one that isn't its own or is over is not", async () => {
  const h = here();
  expect((await call({ do: "pulls" }, h)).text).toBe(`- acme/app#7 · "Lamps" · open · checks still running (4 of 9 done, 0 failed) · ${URL}`);
  expect((await call({ do: "watch", url: "https://github.com/acme/app/pull/8" }, h)).isError).toBe(true);
  expect((await call({ do: "watch" }, h)).isError).toBe(false);
  expect((await call({ do: "pulls" }, h)).text).toContain("you watch it");
  expect((await call({ do: "unwatch", url: `${URL}/` }, h)).isError).toBe(false);
  expect((await call({ do: "unwatch" }, h)).text).toBe("You watch none.");
  expect((await call({ do: "watch", url: URL }, here({ prs: [{ ...PR, state: "merged" }] }))).text).toBe("It is merged already.");
  expect((await call({ do: "watch" }, here({ prs: [] }))).text).toContain("no open pull request yet");
});

test("worktrees: the done ones named go, after a yes; the others stay and say why; none at read only", async () => {
  const h = here();
  expect((await call({ do: "worktrees" }, h)).text).toBe('- /t/one · branch "moss/one" · session "One" · done\n- /t/two · branch "moss/two" · stays: a session works in it.');
  const r = await call({ do: "remove_worktrees", paths: ["/t/one", "/t/two", "/work/shop"] }, h);
  expect([r.isError, h.did.splice(0)]).toEqual([false, [["remove", "/t/one"]]]);
  for (const said of ["/t/one: removed", "/t/two: stays, a session works in it.", "/work/shop: stays, it isn't one"]) expect(r.text).toContain(said);
  for (const [paths, o] of [[["/t/one"], { readOnly: true }], [["/t/one"], { allowed: false }], [["/t/two"], {}], [[], {}]] as const) expect((await call({ do: "remove_worktrees", paths }, h, o)).isError).toBe(true);
  expect(h.did).toEqual([]);
  expect(await call({ do: "remove_worktrees", paths: ["/t/one"] }, here({ stuck: true }))).toEqual({ isError: true, text: "- /t/one: stays, git wouldn't remove it." });
});

test("removing goes by the level: fully automatic does it, read only refuses, ask is a card with the folders", async () => {
  const FACTS: AgentSessionFacts = { id: "code_x", kind: "coding", backend: "moss-code", computer: "Studio", root: "/work/shop" };
  for (const level of ["automatic", "read-only", "ask"] as const) {
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level });
    const cards: Card[] = [];
    broker.watch((e) => { if (e.type === "requested") { cards.push(e.card); broker.cancelSession(FACTS.id); } });
    const r = await agentToolJudge(botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true }))(FACTS, { computer: "Studio", origin: "user", session: FACTS },
      { served: "mcp__moss__Workspace", input: { remove: ["/t/one", "/t/two"] }, callId: "c1", removesWorktrees: ["/t/one", "/t/two"] });
    expect([level, r.allowed, cards.length]).toEqual([level, level === "automatic", level === "ask" ? 1 : 0]);
    if (level !== "ask") continue;
    expect(cards[0]!.say?.ask).toBe("This coding session wants to remove 2 worktrees");
    expect(cards[0]!.fields.detail).toMatchObject({ code: "/t/one\n/t/two" });
    expect(cards[0]!.options.some((x) => x.remember !== undefined)).toBe(false);
  }
});

test("a coding session of the person's has it, with its own id and folder; a bot's agent doesn't", async () => {
  const h = here();
  const w = world = new World({ workspace: () => h.all });
  const start = async (caller: object, prompt: string) => (await w.manager.start({ caller: caller as never, backend: "fake", prompt, root: "home/Studio/project1" })).sessionId;
  const mine = await start({ kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, "Hi.");
  const bots = await start({ kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, "Go.");
  const b = w.manager.bridgeHandlers();
  expect((await b.call(mine, { callId: "c1", tool: WORKSPACE.name, input: { do: "awake" } })).isError).toBe(false);
  expect(h.did).toEqual([["awake", mine]]);
  expect((await b.call(bots, { callId: "c1", tool: WORKSPACE.name, input: { do: "awake" } })).isError).toBe(true);
  expect((await b.tools(bots)).tools.map((t) => t.name)).not.toContain(WORKSPACE.name);
});
