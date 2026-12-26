// Plan mode (`SessionView.planning`): the session is at read-only and its agent in its own plan mode; the finished plan is put to the person, and
// starting it gives the session the level it had before, in the very turn that asked. Over the real manager and session host, with MOSS's own agent
// on the embedded runtime and the scripted agent (another program's).
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { PLAN_KEEP, PLAN_QUESTION, PLAN_START, SESSIONS_METHODS as M, type Caller, type MethodSpec } from "@waifucave/moss-protocol";
import type { z } from "zod";
import { botQuestions, type BotQuestions } from "../../bots/questions";
import { sessionsMethods } from "../../bots/rpc";
import { composerOffersMethods } from "../../sessions/composer-offers";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { testProviderNameFor } from "../../runtime-sdk/provider-selection";
import { DurableSessionHost } from "../../sessions/durable-host";
import { botChildFor } from "../bot-child";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined;
afterEach(async () => { await world?.close(); world = undefined; });

function make(o: WorldOptions = {}) {
  let questions: BotQuestions | undefined;
  const w = world = new World({ durableHost: true, namedHost: true, warmStart: false, level: "ask", plans: () => questions, ...o });
  const host = w.host as unknown as DurableSessionHost;
  questions = botQuestions({ host });
  const say = (id: string, text: string) => host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
  const idle = (id: string, n: number) => waitFor(() => (host.history(id).filter((r) => r.type === "turn_ended").length >= n && host.get(id)?.status === "idle") || undefined, `${n} turn(s) of ${id}`);
  const start = async (backend = "fake", more: object = {}) => {
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend, root: "home/Studio/project1", prompt: "Hello.", ...more });
    await idle(sessionId, 1);
    return sessionId;
  };
  const asked = (id: string) => waitFor(() => host.openQuestions(id)[0], "the plan's card");
  const answer = (id: string, callId: string, said: string) => questions!.answer(id, callId, { [PLAN_QUESTION]: said }, "user");
  return { w, host, questions, say, idle, start, asked, answer };
}

const MODES = ["default", "plan"];
const PLAN = "1. Make the file.\n2. Test it.";
const present = { tool: { kind: "switch_mode", title: "Ready to code?", rawInput: { plan: PLAN }, ask: true } } as const;
const edit = { tool: { kind: "edit", title: "Write new.txt", paths: ["new.txt"], ask: true } };

/** The session methods as a paired phone calls them. */
function phoneOf(t: ReturnType<typeof make>) {
  const phone: Caller = { kind: "user", client: "ios", device: "phone00000000000000" };
  const { manager, clock, mossHome } = t.w;
  const methods = {
    ...sessionsMethods({
      home: mossHome, computer: "Studio", bots: { botsRunHere: () => [], mainSession: () => "", awaitingConversation: () => false }, host: t.host, clock, localDevice: "d_user", questions: t.questions, phoneMay: () => true,
      setAgentLevel: (id: string, level: never, planning?: never) => manager.setLevel(id, level, planning), startAgentPlan: (id: string) => manager.startPlan(id),
    } as unknown as Parameters<typeof sessionsMethods>[0]),
    ...composerOffersMethods({
      view: (id: string) => t.host.get(id), heldHere: () => true, filesOpen: false, phoneMay: () => true, commands: () => [], botModel: () => undefined,
      models: async () => ({ models: [] }), levels: async (id: string) => { const { plans, levelNotes } = await manager.offers(id); return { plans, levelNotes }; },
    } as unknown as Parameters<typeof composerOffersMethods>[0]),
  };
  return async <S extends MethodSpec>(spec: S, params: unknown): Promise<z.output<S["result"]>> => spec.result.parse(await methods[spec.name]!(spec.params.parse(params), { caller: phone })) as z.output<S["result"]>;
}

describe("from a phone", () => {
  test("it is offered, chosen, read and started; the level it goes on with is changed while the plan waits", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, { say: "Done." }]] });
    const id = await t.start(), call = phoneOf(t);
    expect((await call(M.sessionComposerOffers, { id })).plans).toBe(true);
    await call(M.sessionSetLevel, { id, level: "read-only", planning: {} });
    await t.say(id, "Make a file.");
    await t.asked(id);
    const [card] = (await call(M.sessionOpenQuestions, { id })).open;
    expect(card!.questions[0]).toMatchObject({ question: PLAN_QUESTION, plan: PLAN });
    await call(M.sessionSetLevel, { id, level: "read-only", planning: { then: "accept-edits" } });
    expect((await call(M.sessionOpenQuestions, { id })).open.map((q) => q.callId)).toEqual([card!.callId]);
    // Fully automatic after it asks as fully automatic now does.
    await expect(call(M.sessionSetLevel, { id, level: "read-only", planning: { then: "automatic" } })).rejects.toThrow("confirmation");
    await call(M.sessionAnswer, { id, callId: card!.callId, answers: { [PLAN_QUESTION]: PLAN_START } });
    await t.idle(id, 2);
    expect([t.host.get(id)?.level, t.host.get(id)?.planning]).toEqual(["accept-edits", undefined]);
  });

  test("the person's words keep it planning", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, { say: "I look again." }], [{ say: "Here." }]] });
    const id = await t.start(), call = phoneOf(t);
    await call(M.sessionSetLevel, { id, level: "read-only", planning: {} });
    await t.say(id, "Make a file.");
    await t.asked(id);
    const [card] = (await call(M.sessionOpenQuestions, { id })).open;
    await call(M.sessionAnswer, { id, callId: card!.callId, answers: { [PLAN_QUESTION]: "Test it first." } });
    await t.idle(id, 2);
    expect(t.host.get(id)).toMatchObject({ level: "read-only", planning: { then: "ask" } });
  });

  test("a chat isn't offered it", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }]] });
    t.host.open({ id: "c_chat", kind: "coding", computer: "Studio", root: "home/Studio/chat", backend: "fake", chat: {} } as Parameters<DurableSessionHost["open"]>[0], { send: async () => {}, interrupt: async () => {}, stop: async () => {} } as never);
    expect((await phoneOf(t)(M.sessionComposerOffers, { id: "c_chat" })).plans).toBeUndefined();
  });
});

describe("another program's agent", () => {
  test("it goes into its plan mode at read-only; Start gives back the level it had, in the same turn", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, edit, { say: "Done." }], [{ say: "Next." }]] });
    const id = await t.start();
    expect((await t.w.manager.offers(id)).plans).toBe(true);
    expect(await t.w.manager.setLevel(id, "read-only", {})).toBe("now");
    expect(t.host.get(id)).toMatchObject({ level: "read-only", planning: { then: "ask" } });
    await t.say(id, "Make a file.");
    const card = await t.asked(id);
    expect(card.questions).toEqual([expect.objectContaining({ question: PLAN_QUESTION, plan: PLAN })]);
    expect(t.host.get(id)?.needsYou?.questions).toBe(1);
    expect(t.answer(id, card.callId, PLAN_START)).toEqual({ ok: true });
    // The edit after it asks as the level has it, and isn't refused.
    const ask = await waitFor(() => t.w.approvals.cards()[0], "the edit's card");
    expect(ask.session).toBe(id);
    expect(t.host.get(id)).toMatchObject({ level: "ask" });
    expect(t.host.get(id)?.planning).toBeUndefined();
    const frame = t.w.approvals.frameChannel(ask.id)!;
    await t.w.approvals.answer(ask.id, { optionId: ask.options.find((o) => o.kind === "approve")!.id, hash: ask.hash, proof: { via: "sealed-frame", frame, input: "click", at: t.w.clock.now() } }, { role: "app" });
    await t.idle(id, 2);
    // This one stays in its plan mode after the yes: the next turn begins out of it.
    await t.say(id, "And now?");
    await t.idle(id, 3);
    expect(t.w.report("config").filter((r) => r["option"] === "mode").map((r) => r["value"])).toEqual(["plan", "default"]);
  });

  test("Keep planning leaves it planning, and the person's words reach it as their next message", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, { say: "Tell me more." }], [{ say: "Changed." }]] });
    const id = await t.start();
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, "Make a file.");
    t.answer(id, (await t.asked(id)).callId, "Two files, not one.");
    await t.idle(id, 3);
    expect(String(t.w.report("prompt").at(-1)!["text"])).toContain("Two files, not one.");
    expect(t.host.get(id)?.planning).toEqual({ then: "ask" });
  });

  test("the level it goes on with can be chosen, and a level chosen without a plan ends it", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }]] });
    const id = await t.start();
    await t.w.manager.setLevel(id, "read-only", {});
    await t.w.manager.setLevel(id, "read-only", { then: "accept-edits" });
    expect(t.host.get(id)?.planning).toEqual({ then: "accept-edits" });
    await t.w.manager.startPlan(id);
    expect(t.host.get(id)?.level).toBe("accept-edits");
    await t.w.manager.setLevel(id, "read-only", {});
    await t.w.manager.setLevel(id, "ask");
    expect([t.host.get(id)?.level, t.host.get(id)?.planning]).toEqual(["ask", undefined]);
  });

  test("a session that follows its environment follows it again, but not to a higher level than it had", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }]] });
    const id = await t.start();
    await t.w.manager.setLevel(id, null);
    await t.w.manager.setLevel(id, "read-only", {});
    expect(t.host.get(id)?.planning).toEqual({ then: "ask", follows: true });
    await t.w.manager.startPlan(id);
    expect(t.host.get(id)?.level).toBeUndefined();
    await t.w.manager.setLevel(id, "read-only", {});
    t.w.changeLevel("automatic");
    await t.w.manager.startPlan(id);
    expect(t.host.get(id)?.level).toBe("ask");
  });

  test("a plan it wrote with none asked for is the same card", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, { say: "Done." }]] });
    const id = await t.start();
    await t.say(id, "Make a file.");
    const card = await t.asked(id);
    expect([(card.questions[0] as { plan?: string }).plan, t.w.approvals.cards()]).toEqual([PLAN, []]);
    t.answer(id, card.callId, PLAN_START);
    await t.idle(id, 2);
    expect(t.host.get(id)?.level).toBe("ask");
  });

  test("one with no plan mode doesn't offer it", async () => {
    const t = make({ modes: ["default"], script: [[{ say: "Hello." }]] });
    const id = await t.start();
    expect((await t.w.manager.offers(id)).plans).toBeUndefined();
    await expect(t.w.manager.setLevel(id, "read-only", {})).rejects.toThrow("no plan mode");
  });

  test("a plan that waited as MOSS quit still stands after the start, and the session still plans", async () => {
    const t = make({ modes: MODES, script: [[{ say: "Hello." }], [present, { say: "Done." }]] });
    const id = await t.start();
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, "Make a file.");
    const { callId } = await t.asked(id);
    await t.host.endTurnsForStop();
    const again = new DurableSessionHost({ home: t.w.mossHome, clock: t.w.clock, computer: "Studio" });
    expect(again.openQuestions(id).map((q) => q.callId)).toEqual([callId]);
    expect(again.get(id)).toMatchObject({ level: "read-only", planning: { then: "ask" } });
    const after = botQuestions({ host: again });
    expect(after.isPlan(id, callId)).toBe(true);
    expect(after.settlePlan(id, callId, { answers: { [PLAN_QUESTION]: PLAN_KEEP }, notes: { [PLAN_QUESTION]: "Smaller." } })).toEqual({ start: false, words: "Smaller." });
    expect(again.openQuestions(id)).toEqual([]);
    await again.close();
  });
});

const MODEL = "winter-test/calls";
describeWithEmbeddedRuntime("MOSS's own agent", (spawn) => {
  const own = () => {
    let home = "";
    const t = make({ extraBackends: (wire, self) => [new MossCodeBackend({
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true }, baseOptions: (x) => baseOptions(home, spawn, x),
    })] });
    home = t.w.mossHome;
    return { ...t, file: join(t.w.project, "new.txt") };
  };
  const call = (name: string, input: unknown) => `CALL ${name} ${JSON.stringify(input)}`;

  test("while it plans nothing is written; its plan is the card, and once started it writes at the level it had", async () => {
    const t = own();
    const id = await t.start(MOSS_CODE_ID, { model: MODEL });
    expect((await t.w.manager.offers(id)).plans).toBe(true);
    await t.w.manager.setLevel(id, "accept-edits");
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, call("Write", { file_path: t.file, content: "x" }));
    await t.idle(id, 2);
    expect(existsSync(t.file)).toBe(false);
    await t.say(id, `${call("ExitPlanMode", { plan: PLAN })}\n${call("Write", { file_path: t.file, content: "x" })}`);
    const card = await t.asked(id);
    expect(card.questions).toEqual([expect.objectContaining({ plan: PLAN })]);
    expect(existsSync(t.file)).toBe(false);
    t.answer(id, card.callId, PLAN_START);
    await t.idle(id, 3);
    expect(t.host.get(id)?.level).toBe("accept-edits");
    expect(existsSync(t.file)).toBe(true);
  });

  test("one that worked with no sandbox plans the same way, and works again at its own level once the plan is started", async () => {
    for (const level of ["accept-edits", "automatic"] as const) {
      const t = own();
      const id = await t.start(MOSS_CODE_ID, { model: MODEL });
      await t.w.manager.setLevel(id, level);
      await t.say(id, "At work.");
      await t.idle(id, 2);
      await t.w.manager.setLevel(id, "read-only", {});
      // An agent it sends off is in the plan mode too: the runtime that was begun anew for the level is in it.
      const sent = call("Agent", { description: "Look", prompt: call("ExitPlanMode", { plan: PLAN }), subagent_type: "general-purpose", run_in_background: false });
      await t.say(id, `${sent}\n${call("Write", { file_path: t.file, content: "x" })}\n${call("ExitPlanMode", { plan: PLAN })}`);
      const card = await t.asked(id);
      expect([level, JSON.stringify(t.host.history(id)).includes("it goes to the agent that sent you")]).toEqual([level, true]);
      expect([level, card.questions, existsSync(t.file)]).toEqual([level, [expect.objectContaining({ plan: PLAN })], false]);
      t.answer(id, card.callId, PLAN_START);
      await t.idle(id, 3);
      await t.say(id, call("Write", { file_path: t.file, content: "x" }));
      await t.idle(id, 4);
      expect([t.host.get(id)?.level, existsSync(t.file)]).toEqual([level, true]);
    }
  });

  test("words in place of Start come back to it as the answer to its plan, in the same turn", async () => {
    const t = own();
    const id = await t.start(MOSS_CODE_ID, { model: MODEL });
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, call("ExitPlanMode", { plan: PLAN }));
    t.answer(id, (await t.asked(id)).callId, "Two files, not one.");
    await t.idle(id, 2);
    expect(JSON.stringify(t.host.history(id))).toContain("Two files, not one.");
    expect(t.host.get(id)?.planning).toEqual({ then: "ask" });
  });

  test("a session held to some tools puts its plan to the person all the same, and once started has the tools of its list and no more", async () => {
    const t = own();
    const id = await t.start(MOSS_CODE_ID, { model: MODEL, definition: { pluginId: "acme", id: "reader" }, held: { only: ["Read"] } });
    await t.w.manager.setLevel(id, "accept-edits");
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, `${call("ExitPlanMode", { plan: PLAN })}\n${call("Write", { file_path: t.file, content: "x" })}`);
    const card = await t.asked(id);
    expect(card.questions).toEqual([expect.objectContaining({ plan: PLAN })]);
    t.answer(id, card.callId, PLAN_START);
    await t.idle(id, 2);
    expect([t.host.get(id)?.level, t.host.get(id)?.planning, existsSync(t.file)]).toEqual(["accept-edits", undefined, false]);
  });

  test("a plan it began by itself is the same card, and no card to allow a tool; where it only reads nobody is asked", async () => {
    const t = own();
    const id = await t.start(MOSS_CODE_ID, { model: MODEL });
    await t.say(id, `${call("EnterPlanMode", {})}\n${call("ExitPlanMode", { plan: PLAN })}`);
    const card = await t.asked(id);
    expect([(card.questions[0] as { plan?: string }).plan, t.w.approvals.cards()]).toEqual([PLAN, []]);
    t.answer(id, card.callId, PLAN_START);
    await t.idle(id, 2);
    expect([t.host.get(id)?.level, t.host.get(id)?.planning]).toEqual(["ask", undefined]);
    await t.w.manager.setLevel(id, "read-only");
    await t.say(id, `${call("EnterPlanMode", {})}\n${call("ExitPlanMode", { plan: PLAN })}`);
    await t.idle(id, 3);
    expect([t.host.openQuestions(id), t.w.approvals.cards()]).toEqual([[], []]);
    expect(JSON.stringify(t.host.history(id))).toContain("there is nothing to start");
  });

  test("a bot's agent isn't asked about its plan; one that only reads doesn't get out of that with one, and an agent sent off gives its plan back", async () => {
    const t = own();
    const file = JSON.stringify(t.file);
    const write = `CALL Write {"file_path":${file},"content":"x"}`, plan = `${call("EnterPlanMode", {})}\n${call("ExitPlanMode", { plan: PLAN })}`;
    const bot = async (prompt: string) => {
      const { sessionId } = await t.w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt });
      await waitFor(() => t.host.history(sessionId).some((r) => r.type === "turn_ended") || undefined, "its turn's end");
      return JSON.stringify(t.host.history(sessionId));
    };
    t.w.changeLevel("read-only");
    expect(await bot(`${plan}\n${write}`)).toContain("there is nothing to start");
    expect(existsSync(t.file)).toBe(false);
    t.w.changeLevel("accept-edits");
    await bot(`${plan}\n${write}`);
    expect([existsSync(t.file), t.w.approvals.cards()]).toEqual([true, []]);
    // An agent of a session that plans is in the same mode.
    const id = await t.start(MOSS_CODE_ID, { model: MODEL });
    await t.w.manager.setLevel(id, "read-only", {});
    await t.say(id, call("Agent", { description: "Look", prompt: call("ExitPlanMode", { plan: PLAN }), subagent_type: "general-purpose", run_in_background: false }));
    await t.idle(id, 2);
    expect([t.host.openQuestions(id), t.w.approvals.cards()]).toEqual([[], []]);
    expect(JSON.stringify(t.host.history(id))).toContain("it goes to the agent that sent you");
  });
});

function baseOptions(home: string, spawn: SpawnClaudeCodeProcess, o: { model: string; cwd: string }): Options {
  const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: join(home, "sdk") };
  mkdirSync(join(home, "sdk"), { recursive: true });
  const provider = testProviderNameFor(o.model);
  if (provider !== undefined) env["WINTER_TEST_PROVIDER"] = provider;
  return { brand: buildCoreBrand(undefined, home), model: o.model, cwd: o.cwd, env, spawnClaudeCodeProcess: spawn, settingSources: [] };
}
