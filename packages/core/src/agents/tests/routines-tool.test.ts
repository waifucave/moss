// `CreateRoutine`, `EditRoutine`, `ListRoutines` and `DeleteRoutine` of a coding session's agent: the person's own coding routines, made and changed by the session's level, and never above it.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Card, CodeRoutineView, Level } from "@waifucave/moss-protocol";
import { botApprovalCheck, type MakesRoutine } from "../../approvals/bot-check";
import { MossApprovalBroker } from "../../approvals/broker";
import type { ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { ROUTINES, routinesCall, type RoutinesCall } from "../bridge/routines";
import { routineToolDefs } from "../../routines/tool";
import type { AgentSessionFacts } from "../bridge/tools";
import { agentToolJudge } from "../plugin-reach";
import { World } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

const R: CodeRoutineView = { id: "r_abcdef", computer: "Studio", name: "Morning tests", schedule: "0 8 * * 1-5", backend: "moss-code", root: "home/Studio/shop", state: "active", nextRunAt: 0 };
const BY = { session: "s_me", atMost: "ask-risky" } as const;
function setup(o: { yes?: boolean; readOnly?: boolean; routines?: CodeRoutineView[] } = {}) {
  const asked: [RoutinesCall, Record<string, unknown>][] = [], judged: [string, MakesRoutine][] = [];
  const call = (tool: string, input: unknown = {}) => routinesCall(tool, input, {
    readOnly: o.readOnly === true, backend: "moss-code", root: "home/Studio/shop", by: BY,
    may: async (told, routine) => { judged.push([told, routine]); return o.yes === false ? { allowed: false, message: "Declined." } : { allowed: true }; },
    ask: async (method, params) => {
      asked.push([method, params]);
      if (method === "coderoutines.list") return { routines: o.routines ?? [R], away: ["Laptop"] };
      if (method === "coderoutines.get") return { routine: (o.routines ?? [R])[0]!, instructions: "Run the tests.", runs: [{ routine: R.id, session: "s_1", startedAt: 0, outcome: "done", summary: "All green." }] };
      return { routine: { ...R, ...(params["patch"] as object | undefined) } };
    },
  });
  const wrote = () => asked.filter(([m]) => m === "coderoutines.create" || m === "coderoutines.edit" || m === "coderoutines.delete");
  return { call, judged, wrote };
}

test("listed and read with its last runs, at read only too", async () => {
  const w = setup({ readOnly: true });
  const list = (await w.call("ListRoutines")).text;
  for (const said of ['r_abcdef · "Morning tests" · on Studio · 0 8 * * 1-5', "Can't be reached now: Laptop."]) expect(list).toContain(said);
  const read = (await w.call("ListRoutines", { id: R.id })).text;
  for (const said of ["Run the tests.", "completed · session s_1", "All green."]) expect(read).toContain(said);
  for (const [tool, input] of [["CreateRoutine", { name: "x", schedule: "every 1h", instructions: "x" }], ["EditRoutine", { id: R.id, paused: true }], ["DeleteRoutine", { id: R.id }]] as const) expect((await w.call(tool, input)).isError).toBe(true);
  expect([w.wrote(), w.judged]).toEqual([[], []]);
});

test("made by the session's level, told when, where, with what and all it is told, and at that level at most; a no makes nothing", async () => {
  const make = { name: "Hourly\nlook", schedule: "every 1h", instructions: "Look at the shop.\nTell me when it is down.", model: "opus" };
  const no = setup({ yes: false });
  expect(await no.call("CreateRoutine", make)).toEqual({ isError: true, text: "Declined." });
  expect(no.wrote()).toEqual([]);
  const w = setup();
  expect((await w.call("CreateRoutine", make)).isError).toBe(false);
  expect(w.judged).toEqual([[make.instructions, { name: "Hourly look", schedule: "every 1h", folder: "home/Studio/shop", agent: "moss-code", model: "opus", level: "ask-risky" }]]);
  expect(w.wrote()).toEqual([["coderoutines.create", { computer: "Studio", name: "Hourly look", schedule: "every 1h", instructions: make.instructions, backend: "moss-code", root: "home/Studio/shop", model: "opus", by: BY }]]);
  for (const more of [{ name: "" }, { schedule: "" }, { instructions: "" }, { folder: "/work/shop" }, { instructions: "x".repeat(9_000) }]) expect((await w.call("CreateRoutine", { ...make, ...more })).isError).toBe(true);
  expect(w.judged).toHaveLength(1);
});

test("changed by the level too: what it does ties it to this session's, when it runs doesn't; paused with nobody asked, and started again by the level", async () => {
  const w = setup();
  expect((await w.call("EditRoutine", { id: R.id, schedule: "every 2h" })).isError).toBe(false);
  expect((await w.call("EditRoutine", { id: R.id, instructions: "Run them twice." })).isError).toBe(false);
  expect(w.judged).toEqual([
    ["Run the tests.", { name: "Morning tests", schedule: "every 2h", folder: "home/Studio/shop", agent: "moss-code", changes: true }],
    ["Run them twice.", { name: "Morning tests", schedule: "0 8 * * 1-5", folder: "home/Studio/shop", agent: "moss-code", changes: true, level: "ask-risky" }]]);
  expect((await w.call("EditRoutine", { id: R.id, paused: true })).isError).toBe(false);
  expect(w.wrote().map(([, p]) => p["patch"])).toEqual([{ schedule: "every 2h", by: BY }, { instructions: "Run them twice.", by: BY }, { paused: true }]);
  expect(w.judged).toHaveLength(2);
  const p = setup({ routines: [{ ...R, state: "paused", level: "ask" }] });
  await p.call("EditRoutine", { id: R.id, model: "opus", paused: false });
  expect([p.judged[0]![1].level, p.wrote()[0]![1]["patch"]]).toEqual(["ask", { model: "opus", paused: false, by: BY }]);
  for (const input of [{ id: R.id }, { id: "r_none00", name: "x" }, { name: "x" }]) expect((await w.call("EditRoutine", input)).isError).toBe(true);
  // Named by its environment, by the older field too, it is one.
  for (const where of [{ environment_id: "Laptop" }, { environment: "laptop" }]) expect((await setup({ routines: [R, { ...R, computer: "Laptop" }] }).call("EditRoutine", { id: R.id, paused: true, ...where })).isError).toBe(false);
  expect((await setup({ routines: [R, { ...R, computer: "Laptop" }] }).call("EditRoutine", { id: R.id, paused: true })).text).toBe("Two environments have a routine with that id: name environment_id too.");
});

test("deleted by the level too, told which and what it did; a no leaves it", async () => {
  const no = setup({ yes: false }), w = setup();
  expect([await no.call("DeleteRoutine", { id: R.id }), no.wrote()]).toEqual([{ isError: true, text: "Declined." }, []]);
  expect(await w.call("DeleteRoutine", { id: R.id })).toEqual({ isError: false, text: 'Deleted the routine r_abcdef ("Morning tests").' });
  expect([w.judged, w.wrote()]).toEqual([[["Run the tests.", { name: "Morning tests", schedule: "0 8 * * 1-5", folder: "home/Studio/shop", agent: "moss-code", removes: true }]], [["coderoutines.delete", { computer: "Studio", id: R.id }]]]);
});

test("the same four names as the bots' tools", () => {
  const bots = routineToolDefs({ routines: { triggersOffered: () => [], webhooksAvailable: () => false }, level: () => "ask" } as never, { bot: "alpha" });
  expect(ROUTINES.map((t) => t.name).sort()).toEqual(bots.map((t) => t.name).sort());
});

describe("a routine an agent makes, by its session's level", () => {
  const FACTS: AgentSessionFacts = { id: "code_x", kind: "coding", backend: "moss-code", computer: "Studio", root: "/work/shop" };
  const TOLD = "Look at the shop.\n".repeat(400).trim();
  const at = async (level: Level, verdict: "safe" | "risky" = "risky", served = "CreateRoutine", more: Partial<MakesRoutine> = {}) => {
    const reviewed: ApprovalRequest[] = [], cards: Card[] = [];
    const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, reviewer: async (r) => { reviewed.push(r); return verdict; } });
    broker.watch((e) => { if (e.type === "requested") { cards.push(e.card); broker.cancelSession(FACTS.id); } });
    const r = await agentToolJudge(botApprovalCheck(broker, { levelOf: () => level, commandsSandboxed: true }))(FACTS, { computer: "Studio", origin: "user", session: FACTS },
      { served: `mcp__moss__${served}`, input: { instructions: TOLD }, callId: "c1", makesRoutine: { name: "Hourly look", schedule: "every 1h", folder: "home/Studio/shop", agent: "moss-code", level: "ask-risky", ...more } });
    return { allowed: r.allowed, reviewed, cards };
  };

  test("fully automatic makes it and read only refuses it, with nobody asked; the reviewer judges it where it judges, and its no is a card", async () => {
    for (const [level, verdict, allowed, reviewed, cards] of [["automatic", "risky", true, 0, 0], ["read-only", "safe", false, 0, 0], ["ask-risky", "safe", true, 1, 0], ["accept-edits", "safe", true, 1, 0], ["ask-risky", "risky", false, 1, 1]] as const) {
      const r = await at(level, verdict);
      expect([level, r.allowed, r.reviewed.length, r.cards.length]).toEqual([level, allowed, reviewed, cards]);
    }
  });

  test("ask: a card each time with the whole routine, no answer kept", async () => {
    const { cards: [card], reviewed } = await at("ask");
    expect(reviewed).toEqual([]);
    expect(card!.say?.ask).toBe("This coding session wants to make a routine on Studio");
    expect(card!.fields).toMatchObject({ detail: { code: TOLD }, host: { code: "home/Studio/shop" }, source: { rows: [{ value: "Hourly look" }, { label: "When", value: "every 1h" }, { label: "Agent", value: "moss-code" }, { label: "Works at most at", value: "Ask for risky actions" }] } });
    expect(card!.options.some((x) => x.remember !== undefined)).toBe(false);
    const gone = (await at("ask", "risky", "DeleteRoutine", { removes: true })).cards[0]!;
    expect([gone.say?.ask, gone.fields["title"], gone.options.some((x) => x.remember !== undefined)]).toEqual(["This coding session wants to delete a routine on Studio", { type: "text", text: "Delete a routine" }, false]);
  });
});

test("a coding session of the person's has it, with its folder, its agent and its level; a bot's agent doesn't", async () => {
  const asked: [string, Record<string, unknown>][] = [];
  const w = world = new World({ sessionCalls: async (call, params) => { asked.push([call, params]); return { routines: [], routine: R }; }, pluginTools: { watch: () => () => {}, tools: async () => [], call: async () => ({ content: [], isError: true }), judge: async () => ({ allowed: true as const }) } as never });
  const start = async (caller: object) => (await w.manager.start({ caller: caller as never, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" })).sessionId;
  const mine = await start({ kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }), bots = await start({ kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" });
  const b = w.manager.bridgeHandlers();
  expect((await b.call(mine, { callId: "c1", tool: "CreateRoutine", input: { name: "x", schedule: "every 1h", instructions: "x" } })).isError).toBe(false);
  expect(asked).toEqual([["coderoutines.create", { computer: "Studio", name: "x", schedule: "every 1h", instructions: "x", backend: "fake", root: "home/Studio/project1", by: { session: mine, atMost: "automatic" } }]]);
  expect((await b.call(bots, { callId: "c1", tool: "ListRoutines", input: {} })).isError).toBe(true);
  for (const t of ROUTINES) expect((await b.tools(bots)).tools.map((x) => x.name)).not.toContain(t.name);
});
