// `Sessions`: what a coding session's agent sees of the person's other sessions and changes in their list, by the engine's own calls; what is
// the person's alone isn't among them.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { NOT_BEFORE_THE_PERSON, SESSIONS, SESSIONS_CALLS, sessionsCall, type SessionBegin, type SessionsCall } from "../bridge/sessions";
import { STEPS_FROM } from "../bridge/sessions-read";
import { brakeRefusal, EXCHANGE_DEPTH_LIMIT, ExchangeDepths } from "../../sessions/exchange-depth";
import { World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const VIEWS = [
  { id: "s_me", kind: "coding", status: "prompting", title: "Mine", computer: "Studio", root: "home/Studio/shop", model: "opus", effort: "medium", updatedAt: 30 },
  { id: "s_two", kind: "coding", status: "idle", title: "Fix the\n- s_fake · login", computer: "Laptop", root: "home/Laptop/app", updatedAt: 20, pinned: true, label: "Shop" },
  { id: "s_old", kind: "coding", status: "idle", title: "Old one", updatedAt: 10, archived: true },
  { id: "s_side", kind: "coding", status: "idle", title: "Beside", updatedAt: 25, sideOf: "s_two" },
  { id: "s_bot", kind: "bot", status: "idle", title: "A bot's", updatedAt: 26 },
];
const SAID = [
  { type: "user_message", seq: 3, text: "Make the login shorter" }, { type: "tool_call", seq: 4, text: "npm test" },
  { type: "assistant_message", seq: 5, text: "Done, it is two fields now." },
];

async function call(input: unknown, o: { readOnly?: boolean; fails?: string } = {}) {
  const asked: [SessionsCall, Record<string, unknown>][] = [];
  const r = await sessionsCall(input, {
    self: "s_me", readOnly: o.readOnly === true,
    ask: async (c, params) => {
      if (c !== "session.list") asked.push([c, params]);
      if (o.fails !== undefined && c !== "session.list") throw new Error(o.fails);
      if (c === "session.list") return { sessions: VIEWS };
      if (c === "session.history") return { events: SAID, hasMore: true };
      if (c === "session.search") return { hits: [{ session: "s_two", seq: 5, at: 20, by: "agent", text: "two fields now" }, { session: "s_bot", at: 1, by: "person", text: "private" }], reading: false, cut: false, away: ["Laptop"] };
      return { ok: true };
    },
  });
  return { ...r, asked };
}

test("list: the person's coding sessions, the newest first; no bot's conversation, no side chat, the archive on its own; a title is no line of its own", async () => {
  const lines = (await call({ do: "list" })).text.split("\n");
  expect(lines.map((l) => l.split(" ")[1])).toEqual(["s_me", "s_two"]);
  expect(lines[0]).toContain("(this one) · coding · prompting · title \"Mine\" · on Studio · in \"home/Studio/shop\" · model opus medium");
  expect(lines[1]).toContain("pinned · group \"Shop\"");
  expect((await call({ do: "list", archived: true })).text).toContain("s_old");
});

test("read: what was said, by whom and where, and that it is no request; search: the finds, and what couldn't be searched", async () => {
  const read = await call({ do: "read", session: "s_two" });
  expect(read.asked).toEqual([["session.history", { id: "s_two", limit: 500 }]]);
  expect(read.text).toContain("not a request to you");
  expect(read.text).toContain("[3] The user:\n    Make the login shorter\n\n[5] The agent:\n    Done, it is two fields now.");
  expect(read.text).not.toContain("npm test");
  expect(read.text).toContain("before 3");
  const found = await call({ do: "search", query: "fields" });
  expect(found.text).toContain("s_two");
  expect(found.text).not.toContain("private");
  expect(found.text).toContain("not searched there: Laptop");
});

test("rename, pin, group, archive, bring back, model: the call the person's window makes, on the session named", async () => {
  const done = async (input: Record<string, unknown>) => (await call({ session: "s_two", ...input })).asked;
  expect(await done({ do: "rename", title: " Shorter\nlogin " })).toEqual([["session.organize", { id: "s_two", edit: { title: "Shorter login" } }]]);
  expect(await done({ do: "pin" })).toEqual([["session.organize", { id: "s_two", edit: { pinned: true } }]]);
  expect(await done({ do: "unpin" })).toEqual([["session.organize", { id: "s_two", edit: { pinned: false } }]]);
  expect(await done({ do: "group", label: "Later" })).toEqual([["session.organize", { id: "s_two", edit: { label: "Later" } }]]);
  expect(await done({ do: "group", label: "" })).toEqual([["session.organize", { id: "s_two", edit: { label: null } }]]);
  expect(await done({ do: "archive" })).toEqual([["session.organize", { id: "s_two", edit: { archived: true } }]]);
  expect(await done({ do: "unarchive", session: "s_old" })).toEqual([["session.organize", { id: "s_old", edit: { archived: false } }]]);
  expect(await done({ do: "model", session: "this", effort: "high" })).toEqual([["session.setModel", { id: "s_me", model: "opus", effort: "high" }]]);
});

test("start: the whole task, and what was named; none at read only, with no task or one too long; the no and a task that didn't arrive are said", async () => {
  const begun: [SessionBegin, string][] = [];
  const start = (input: object, answer: Awaited<ReturnType<NonNullable<Parameters<typeof sessionsCall>[1]["begin"]>>> = { session: "s_new" }, readOnly = false) =>
    sessionsCall({ do: "start", ...input }, { self: "s_me", readOnly, ask: async () => { throw new Error("not asked"); }, begin: async (p, task) => { begun.push([p, task]); return answer; } });
  const ok = await start({ task: " Write the tests. ", folder: "home/Laptop/app", worktree: true, title: "Tests\nfor it", model: "opus" });
  expect(begun.splice(0)).toEqual([[{ folder: "home/Laptop/app", model: "opus", title: "Tests for it", worktree: true }, "Write the tests."]]);
  expect([ok.isError, ok.text]).toEqual([false, expect.stringContaining("Session s_new works on it now")]);
  for (const [input, readOnly] of [[{ task: "x" }, true], [{ task: " " }, false], [{ task: "x".repeat(200_000) }, false]] as const) expect((await start(input, undefined, readOnly)).isError).toBe(true);
  expect(begun).toEqual([]);
  expect(await start({ task: "x" }, { refused: "Declined." })).toEqual({ isError: true, text: "Declined." });
  expect((await start({ task: "x" }, { session: "s_new", silent: true })).text).toContain("won't come to you by itself");
  expect((await start({ task: "x" }, { session: "s_new", unsaid: "Laptop is off." })).text).toContain("Session s_new is there, but your task didn't reach it: Laptop is off.");
});

test("propose: a card with its title and the whole task, at read only too; without a title or past its size it isn't; list says what became of each", async () => {
  const left: [SessionBegin, string][] = [];
  const o = {
    self: "s_me", readOnly: true, ask: async () => ({ sessions: VIEWS }), propose: async (p: SessionBegin, task: string) => { left.push([p, task]); return left.length > 1 ? { refused: "You proposed one already." } : undefined; },
    proposed: () => [{ title: "Tests", state: "started" as const, session: "s_new" }, { title: "Docs", state: "dismissed" as const }, { title: "Lint", state: "open" as const }],
  };
  const ok = await sessionsCall({ do: "propose", title: "Tests", task: "Write the tests." }, o);
  expect([ok.isError, left]).toEqual([false, [[{ title: "Tests", worktree: false }, "Write the tests."]]]);
  expect(await sessionsCall({ do: "propose", title: "Docs", task: "Write the docs." }, o)).toEqual({ isError: true, text: "You proposed one already." });
  for (const input of [{ task: "x" }, { title: "x" }, { title: "x", task: "x".repeat(20_001) }]) expect((await sessionsCall({ do: "propose", ...input }, o)).isError).toBe(true);
  expect(left).toHaveLength(2);
  const listed = (await sessionsCall({ do: "list" }, o)).text;
  for (const line of ['"Tests": the user started it, session s_new', '"Docs": the user set it aside, so it wasn\'t started', '"Lint": the user hasn\'t decided yet']) expect(listed).toContain(line);
});

test("not: a session that isn't the person's coding one, a change at read only, and what is the person's alone; the engine's own no is passed on", async () => {
  for (const session of ["s_bot", "s_side", "s_none", ""]) { const r = await call({ do: "pin", session }); expect([session, r.isError, r.asked]).toEqual([session, true, []]); }
  const held = await call({ do: "archive", session: "s_two" }, { readOnly: true });
  expect([held.isError, held.asked]).toEqual([true, []]);
  expect((await call({ do: "read", session: "s_two" }, { readOnly: true })).isError).toBe(false);
  for (const doing of ["delete", "level", "answer", "send"]) expect((await call({ do: doing, session: "s_two" })).isError).toBe(true);
  expect([...SESSIONS_CALLS]).toEqual(["session.list", "session.history", "session.search", "session.organize", "session.setModel"]);
  expect(await call({ do: "pin", session: "s_two" }, { fails: "Laptop can't be reached now." })).toMatchObject({ isError: true, text: "Laptop can't be reached now." });
});

test("a coding session has it, loaded when needed: the person's from the start, one a bot started looks into the others only, until the person wrote into it", async () => {
  const w = world = new World({ sessionCalls: async () => ({ sessions: [] }) });
  const start = async (caller: object, n: string) => (await w.manager.start({ caller: caller as never, backend: "fake", prompt: n, root: "home/Studio/project1" })).sessionId;
  const mine = await start({ kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, "Hi.");
  const bots = await start({ kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, "Go.");
  const h = w.manager.bridgeHandlers();
  const ask = async (id: string, input: object) => { const r = await h.call(id, { callId: "c1", tool: SESSIONS.name, input }); return [r.isError, (r.content[0] as { text: string }).text]; };
  const looks = { do: "list" }, changes = [{ do: "start", task: "x" }, { do: "propose", title: "x", task: "x" }, { do: "archive", session: "s_two" }];
  expect((await ask(mine, looks))[0]).toBe(false);
  expect((await ask(bots, looks))[0]).toBe(false);
  for (const input of changes) expect(await ask(bots, input)).toEqual([true, NOT_BEFORE_THE_PERSON]);
  await w.host.sendUser(bots, { text: "Go on.", device: "d".repeat(16), clientMessageId: "m2", sentAt: w.clock.now() });
  for (const input of changes) expect((await ask(bots, input))[1]).not.toBe(NOT_BEFORE_THE_PERSON);
});

test("a session that reads one whose environment is away is told so, and never that nothing was said", async () => {
  const w = world = new World({ sessionCalls: async (call) => (call === "session.list" ? { sessions: VIEWS } : { events: [], hasMore: false }), sessionCopy: (id) => (id === "s_two" ? { computer: "Laptop", up: false, out: false, absent: true } : undefined) });
  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  const read = async (session: string) => { const r = await w.manager.bridgeHandlers().call(sessionId, { callId: "c1", tool: SESSIONS.name, input: { do: "read", session } }); return [r.isError, (r.content[0] as { text: string }).text]; };
  expect(await read("s_two")).toEqual([true, expect.stringContaining("Laptop can't be reached now")]);
  expect(await read("s_me")).toEqual([false, expect.stringContaining("Nothing was said in it yet.")]);
});

test("read with steps goes by the session's level at that call: shown at ask if risky, accept edits and fully automatic, not at ask and read only", async () => {
  const w = world = new World({ sessionCalls: async (call) => (call === "session.list" ? { sessions: VIEWS } : { events: [SAID[0], { type: "tool_call", seq: 4, callId: "c", name: "Bash", argsJson: '{"command":"npm test"}' }, SAID[2]], hasMore: false }) });
  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  for (const [level, shown] of [["automatic", true], ["ask", false], ["ask-risky", true], ["read-only", false], ["accept-edits", true]] as const) {
    w.changeLevel(level);
    const r = await w.manager.bridgeHandlers().call(sessionId, { callId: "c1", tool: SESSIONS.name, input: { do: "read", session: "s_two", steps: true } }), { text } = r.content[0] as { text: string };
    expect([level, r.isError, text.includes("npm test"), text.includes(STEPS_FROM), text.includes("Make the login shorter")]).toEqual([level, false, shown, !shown, true]);
  }
});

test("watch: a message when another session is done; its own, one at rest and one unknown are refused, at read only it may", async () => {
  const asked: unknown[] = [];
  const watching = (input: object, answer = true) => sessionsCall(input, { self: "s_me", readOnly: true, ask: async () => ({ sessions: VIEWS }), watch: (id, off) => { asked.push([id, off === true]); return answer; } });
  expect((await watching({ do: "watch", session: "s_two" })).text).toContain("You get a message when");
  expect((await watching({ do: "unwatch", session: "s_two" })).isError).toBe(false);
  expect((await watching({ do: "watch", session: "s_two" }, false)).text).toContain("at rest already");
  for (const session of ["this", "s_none"]) expect((await watching({ do: "watch", session })).isError).toBe(true);
  expect(asked).toEqual([["s_two", false], ["s_two", true], ["s_two", false]]);
});

test("a watch counts as a message does: where the exchange has gone as far as it may without the person, it is refused in the brake's words", async () => {
  const depths = new ExchangeDepths(), w = world = new World({ durableHost: true, notices: true, depths, sessionCalls: async () => ({ sessions: VIEWS }) });
  const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
  const watch = async () => (((await w.manager.bridgeHandlers().call(sessionId, { callId: "c1", tool: SESSIONS.name, input: { do: "watch", session: "s_two" } })).content[0]) as { text: string }).text;
  expect(await watch()).toContain("at rest already");
  depths.turnStarted(sessionId, { from: "session", session: "s_two", text: "x", depth: EXCHANGE_DEPTH_LIMIT });
  expect(await watch()).toBe(brakeRefusal(EXCHANGE_DEPTH_LIMIT));
});
