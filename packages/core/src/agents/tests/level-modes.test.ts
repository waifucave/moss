// The session's level is the one the person sees and sets: MOSS puts an outside agent into its own mode that fits (level-modes.ts), and
// answers what it asks by the level, whatever mode it is in. A question of its own is no permission: it goes to the person where they are
// there, and is answered at once where nobody is. Every agent here is the scripted stand-in.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEVELS } from "@waifucave/moss-protocol";
import type { AgentQuirks } from "../../contracts/agent-backend";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { cardQuestions, formContent, questionInAsk, readForm } from "../agent-questions";
import { levelNotesOf, levelStartKey, modeAbove, type LevelModes } from "../level-modes";
import { BOT_TOLD_AFTER_MS } from "../manager";
import { readQuirksFile } from "../plugin-backends";
import { World, waitFor, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
/** An agent whose own default asks nothing, as a person may have set it for that program. */
const MODES = ["free", "asks", "edits", "reviews", "looks"];
const TABLE: LevelModes = { modes: { "read-only": ["looks"], ask: ["asks"], "ask-risky": ["reviews", "asks"], "accept-edits": ["edits"], automatic: ["free"] } };
const make = (o: WorldOptions) => (world = new World({ quirks, modes: MODES, levelModes: TABLE, ...o }));
const notes = (w: World) => w.parentInputs("task-notification").map((r) => r.input as { text: string; stopReason?: string });
const modesSet = (w: World) => w.report("config").filter((r) => r["option"] === "mode").map((r) => r["value"]);
const answers = (w: World) => w.report("answer").map((r) => r["kind"]);
const ended = (w: World, n = 1) => waitFor(() => notes(w)[n - 1], `the end of turn ${n}`);
const say = async (w: World, card: { id: string; hash: string }, optionId: "approve" | "deny") => {
  const frame = w.approvals.frameChannel(card.id)!;
  expect(await w.approvals.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
};
const calls = (w: World, method: string) => w.report("client-call").filter((r) => r["method"] === method);
const form = (properties: Record<string, unknown>, required: string[], message = "") => ({ clientCall: { method: "elicitation/create", params: { mode: "form", message, requestedSchema: { type: "object", properties, required } } } });

describe("the agent's own mode follows the session's level", () => {
  for (const [level, mode] of [["read-only", "looks"], ["ask", "asks"], ["ask-risky", "reviews"], ["accept-edits", "edits"]] as const) {
    test(`at ${level} it starts in its ${mode} mode, whatever its own default is`, async () => {
      const w = make({ level, script: [[{ say: "done" }]] });
      await w.delegate();
      await ended(w);
      expect(modesSet(w)).toEqual([mode]);
    });
  }

  test("at fully automatic its own default already asks nothing: nothing is set", async () => {
    const w = make({ level: "automatic", script: [[{ say: "done" }]] });
    await w.delegate();
    await ended(w);
    expect(modesSet(w)).toEqual([]);
  });

  // (`held`: between levels that keep their sandbox. From one with none to one with it, or back, its program is opened again: `bot-agent-start.test.ts`.)
  test("the level changes: it changes with it, before its next turn", async () => {
    const w = make({ level: "ask", held: true, script: [[{ say: "one" }], [{ say: "two" }], [{ say: "three" }]] });
    const r = await w.delegate();
    await ended(w);
    w.changeLevel("ask-risky");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    w.changeLevel("accept-edits");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Three." });
    await ended(w, 3);
    expect(modesSet(w)).toEqual(["asks", "reviews", "edits"]);
  });

  test("the level goes up to one with no sandbox: its program is opened again, in the mode of that level", async () => {
    const w = make({ level: "ask", script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await ended(w);
    w.changeLevel("ask-risky");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    expect([modesSet(w)[0], modesSet(w).at(-1)]).toEqual(["asks", "reviews"]);
  });

  test("the level goes down while it works: its mode goes down under the running turn", async () => {
    const w = make({ level: "accept-edits", held: true, script: [[{ wait: true }]] });
    await w.delegate();
    await waitFor(() => w.report("prompt")[0], "the turn");
    w.changeLevel("ask");
    await waitFor(() => modesSet(w)[1], "the mode");
    expect(modesSet(w)).toEqual(["edits", "asks"]);
  });

  test("an agent that lists other modes keeps its default, and the level's menu says that MOSS answers", async () => {
    const w = make({ level: "ask", modes: ["build", "plan"], script: [[{ tool: { kind: "edit", title: "Edit a", paths: [] } }, { say: "done" }]] });
    const r = await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    await say(w, card, "approve");
    await ended(w);
    expect(modesSet(w)).toEqual([]);
    expect((await w.manager.offers(r.sessionId)).levelNotes?.ask).toBe("fake has no mode for this: MOSS answers what it asks.");
  });

  test("by session modes (`session/set_mode`) as by the option; one that doesn't say it left a higher mode is ended", async () => {
    const w = make({ level: "ask", modes: undefined as never, acpModes: ["asks", "free"], modeConfirmMs: 300, script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await ended(w);
    w.changeLevel("automatic");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    expect(w.report("set-mode").map((m) => m["mode"])).toEqual(["free"]);
  });

  test.skipIf(process.platform === "win32")("an agent whose modes its sandbox's writer limits still gets its mode that asks nothing at fully automatic", async () => {
    const w = make({ level: "automatic", modes: ["asks", "free"], modeFloor: () => ({ refused: ["free"], fallback: "asks" }), script: [[{ say: "one" }]] });
    await w.delegate();
    expect((await ended(w)).stopReason).toBe("end_turn");
    expect(modesSet(w)).toEqual(["free"]);
  });

  const START: LevelModes = { start: { automatic: { env: { FAKE_ASKS_NOTHING: "1" } } } };
  const startedFree = (w: World) => w.report("started").map((s) => (s["env"] as string[]).includes("FAKE_ASKS_NOTHING"));
  test("a level only its start can say: a drop ends the running turn and the next one opens it again on its own session", async () => {
    const w = make({ level: "automatic", modes: undefined as never, levelModes: START, readOnlyMode: { option: "mode", values: ["looks"] }, script: [[{ say: "one" }, { exec: { seconds: 2 } }, { say: "done" }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("prompt")[0], "the turn");
    w.changeLevel("ask");
    expect((await ended(w)).stopReason).toBe("cancelled");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    expect(startedFree(w)).toEqual([true, false]);
    expect(w.report("session").map((s) => s["how"])).toEqual(["new", expect.stringMatching(/load|resume/)]);
  });

  test("a level only its start can say: a raise leaves the running turn alone, and holds from the next", async () => {
    const w = make({ level: "ask", modes: undefined as never, levelModes: START, script: [[{ say: "one" }, { tool: { kind: "edit", title: "Edit a", paths: [] } }, { say: "done" }]] });
    const r = await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    w.changeLevel("automatic");
    await say(w, card, "approve");
    expect((await ended(w)).stopReason).toBe("end_turn");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    expect(startedFree(w)).toEqual([false, true]);
  });
});

describe("what it asks is answered by the level, whatever its mode", () => {
  test("fully automatic: yes to all it asks in its mode that asks nothing, at once and without a card", async () => {
    const w = make({ level: "automatic", script: [[]] });
    const creds = join(w.userHome, ".aws", "credentials");
    mkdirSync(join(w.userHome, ".aws"), { recursive: true });
    writeFileSync(creds, "x");
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: unknown[][] };
    script.script[0] = [
      { tool: { kind: "execute", title: "make", paths: [] } }, { tool: { kind: "read", title: "Read keys", paths: [creds] } },
      { tool: { kind: "edit", title: "Edit settings", paths: [join(w.mossHome, "settings", "a.json")] } }, { tool: { kind: "edit", title: "Edit hooks", paths: [join(w.project, ".git", "hooks", "pre-commit")] } },
      { tool: { kind: "something-new", title: "New", paths: [] } }, { flood: 20 }, { say: "done" },
    ];
    writeFileSync(w.agent.config, JSON.stringify(script));
    await w.delegate();
    expect((await ended(w)).stopReason).toBe("end_turn");
    expect(new Set(answers(w))).toEqual(new Set(["allow_once"]));
    expect(answers(w)).toHaveLength(25);
    expect(w.approvals.cards()).toEqual([]);
  });

  test("ask: a key place is a card, no silent no; it offers no always", async () => {
    const w = make({ level: "ask", script: [[]] });
    const creds = join(w.userHome, ".aws", "credentials");
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: unknown[][] };
    script.script[0] = [{ tool: { kind: "read", title: "Read keys", paths: [creds] } }, { say: "done" }];
    writeFileSync(w.agent.config, JSON.stringify(script));
    await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    expect(card.options.map((o) => o.kind)).toEqual(["approve", "deny"]);
    await say(w, card, "deny");
    await ended(w);
    expect(answers(w)).toEqual(["reject_once"]);
  });

  test("a refusal says why: into the running turn where it takes a message there, else with its next message", async () => {
    for (const steering of [true, false]) {
      const w = make({ level: "read-only", ...(steering ? { says: { steering: true as const } } : {}), script: [[{ tool: { kind: "edit", title: "Edit a", paths: [] } }, { exec: { seconds: 1 } }, { say: "done" }], [{ say: "two" }]] });
      const r = await w.delegate();
      await ended(w);
      await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
      await ended(w, 2);
      const said = steering ? w.report("steer").map((s) => s["text"]) : [w.report("prompt")[1]!["text"]];
      expect(said.join("\n")).toContain('[MOSS refused "Edit a": this session only reads.]');
      await w.close();
      world = undefined;
    }
  });

  test("nobody answers: the card stays, and its bot is told once that its agent waits", async () => {
    const w = make({ level: "ask", script: [[{ tool: { kind: "edit", title: "Edit a", paths: [] } }, { say: "done" }]] });
    await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    const told = () => w.parentInputs("notice").map((r) => (r.input as { text: string }).text).filter((t) => t.includes("waits for the person's answer"));
    w.clock.advance(BOT_TOLD_AFTER_MS + 1);
    await waitFor(() => told()[0], "the notice");
    w.clock.advance(60 * 60_000);
    expect(w.approvals.cards().map((c) => c.id)).toEqual([card.id]);
    expect(told()).toHaveLength(1);
    await say(w, card, "approve");
    await ended(w);
    expect(answers(w)).toEqual(["allow_once"]);
  });

  test("a request MOSS doesn't know is answered as not supported, and named in the log once", async () => {
    const log: string[] = [];
    const w = make({ level: "ask", log: (l) => log.push(l), script: [[{ clientCall: { method: "window/shake" } }, { clientCall: { method: "window/shake" } }, { say: "done" }]] });
    await w.delegate();
    expect((await ended(w)).stopReason).toBe("end_turn");
    expect(calls(w, "window/shake").map((c) => c["error"])).toEqual([-32601, -32601]);
    expect(log.filter((l) => l.includes("window/shake"))).toHaveLength(1);
  });
});

describe("a question of the agent's", () => {
  const CHOICE = { which: { type: "string", title: "Name", oneOf: [{ const: "tidy", title: "moss tidy" }, { const: "clean", title: "moss clean" }] } };
  /** The person's question card, as the daemon's bridge answers it. */
  const person = (reply: (q: { question: string }[]) => Record<string, string>, notes?: Record<string, string>) => {
    const asked: { question: string; options: { label: string }[] }[][] = [];
    const plans = () => ({
      askPlan: async () => undefined, endPlans: () => {},
      canUseTool: () => async (_tool: string, input: Record<string, unknown>) => { asked.push(input["questions"] as never); return { behavior: "allow" as const, updatedInput: { ...input, answers: reply(input["questions"] as never),
        ...(notes === undefined ? {} : { annotations: Object.fromEntries(Object.entries(notes).map(([q, text]) => [q, { notes: text }])) }) } }; },
    }) as never;
    return { asked, plans };
  };

  test("in a session a bot started: answered at once with what its instructions say, where the form takes words; the person sees no card", async () => {
    const p = person(() => ({}));
    const w = make({ level: "automatic", plans: p.plans, script: [[form({ note: { type: "string", title: "What now?" } }, ["note"]), form(CHOICE, ["which"], "Which of the two?"), { say: "done" }], [{ say: "two" }]] });
    const r = await w.delegate();
    expect((await ended(w)).stopReason).toBe("end_turn");
    const [words, choice] = calls(w, "elicitation/create").map((c) => c["result"] as { action: string; content?: Record<string, string> });
    expect(words).toMatchObject({ action: "accept", content: { note: expect.stringContaining("Ask no questions") } });
    expect(choice).toEqual({ action: "decline" });
    expect(p.asked).toEqual([]);
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await ended(w, 2);
    // (Into the running turn where that was still going, else with its next message.)
    expect([...w.report("steer"), ...w.report("prompt")].map((s) => s["text"]).join("\n")).toContain("[MOSS, on your question: You work on your own here");
  });

  test("once the person has written there: it is told so once, and its question is their card", async () => {
    const p = person((q) => ({ [q[0]!.question]: "moss clean" }), { "Which of the two?": "Keep the folder 予定." });
    const w = make({ level: "automatic", plans: p.plans, script: [[{ say: "one" }], [form(CHOICE, ["which"], "Which of the two?"), { say: "two" }], [{ say: "three" }]] });
    const r = await w.delegate();
    await ended(w);
    (w.host as unknown as { personWrote(id: string): boolean }).personWrote = (id) => id === r.sessionId;
    for (const [i, text] of ["Two.", "Three."].entries()) {
      await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text });
      await ended(w, i + 2);
    }
    expect(w.report("prompt").map((x) => String(x["text"]).includes("The person has written in this session themselves"))).toEqual([false, true, false]);
    expect(p.asked[0]![0]).toMatchObject({ question: "Which of the two?", options: [{ label: "moss tidy" }, { label: "moss clean" }] });
    expect(calls(w, "elicitation/create")[0]!["result"]).toEqual({ action: "accept", content: { which: "clean" } });
    const heard = [...w.report("steer"), ...w.report("prompt")].map((r) => String(r["text"])).join("\n");
    expect(heard.split("Keep the folder 予定.")).toHaveLength(2);
  });

  // Kimi and Qwen send a question as a permission request where they can't show a form: one "allow" for each answer.
  const asked = (toolCall: Record<string, unknown>, options: { optionId: string; name: string; kind: string }[]) => ({ clientCall: { method: "session/request_permission", params: { toolCall: { toolCallId: "q1", ...toolCall }, options } } });
  const KIMI = asked({ title: "AskUserQuestion", content: [{ type: "content", content: { type: "text", text: "Which of the two?" } }] }, [{ optionId: "q0_opt_0", name: "moss tidy", kind: "allow_once" }, { optionId: "q0_opt_1", name: "moss clean", kind: "allow_once" }, { optionId: "q0_skip", name: "Skip", kind: "reject_once" }]);
  const QWEN = asked({ title: "Ask", _meta: { qwenInteractionKind: "user_question" }, content: [{ type: "content", content: { type: "text", text: "Which of the two?" } }] }, [{ optionId: "question:0", name: "moss tidy", kind: "allow_once" }, { optionId: "question:1", name: "moss clean", kind: "allow_once" }, { optionId: "cancel", name: "Cancel (reply in chat)", kind: "reject_once" }]);
  for (const [name, step] of [["kimi", KIMI], ["qwen", QWEN]] as const) {
    const mark = readQuirksFile(join(PLUGINS(), `agent-${name}`), "quirks.json").quirks.permissions.questions!;
    const q: AgentQuirks = { ...quirks, permissions: { ...quirks.permissions, questions: mark } };
    test(`${name}'s question in a permission request: fully automatic never picks its first answer`, async () => {
      const w = make({ quirks: q, level: "automatic", script: [[step, { say: "done" }]] });
      await w.delegate();
      await ended(w);
      expect((calls(w, "session/request_permission")[0]!["result"] as { outcome: { optionId: string } }).outcome.optionId).toMatch(/skip|cancel/);
    });
    test(`${name}'s question in a permission request: the person's answer is the one that goes back`, async () => {
      const p = person((x) => ({ [x[0]!.question]: "moss clean" }));
      const w = make({ quirks: q, level: "automatic", plans: p.plans, script: [[step, { say: "done" }]] });
      (w.host as unknown as { personWrote(id: string): boolean }).personWrote = () => true;
      await w.delegate();
      await ended(w);
      expect((calls(w, "session/request_permission")[0]!["result"] as { outcome: { optionId: string } }).outcome.optionId).toMatch(/_1$|:1$/);
    });
  }

  test("a permission request with two ways to allow is none (Qwen's offer to change its mode)", () => {
    const ask = { toolCallId: "t", toolKind: "execute", title: "make", paths: [], options: [{ optionId: "proceed_once", name: "Allow", kind: "allow_once" as const }, { optionId: "proceed_once_and_switch", name: "Switch and allow once", kind: "allow_once" as const }, { optionId: "cancel", name: "Reject", kind: "reject_once" as const }] };
    expect(questionInAsk({ meta: "qwenInteractionKind", value: "user_question", optionIds: "^question:" }, ask, {})).toBeUndefined();
  });

  test("a form becomes questions, and the answers its content: choices, an own answer beside them, yes or no, a number, several", () => {
    const f = readForm({ message: "", requestedSchema: { required: ["a", "b", "c"], properties: {
      a: { type: "string", title: "Name", oneOf: [{ const: "x", title: "The X" }, { const: "y", title: "The Y" }] }, a_custom: { type: "string", title: "Other" },
      b: { type: "boolean", title: "Really?" }, c: { type: "integer", title: "How many?" }, d: { type: "array", title: "Which?", items: { anyOf: [{ const: "p", title: "P" }, { const: "q", title: "Q" }] } },
    } } })!;
    expect(f.fields.map((x) => [x.key, x.type, x.own])).toEqual([["a", "choice", "a_custom"], ["b", "yes-no", undefined], ["c", "number", undefined], ["d", "choices", undefined]]);
    expect(cardQuestions(f)[0]!.map((q) => q.options.length)).toEqual([2, 2, 0, 2]);
    expect(formContent(f, { Name: "The Y", "Really?": "Yes", "How many?": "3", "Which?": "P, Q" })).toEqual({ answer: { action: "accept", content: { a: "y", b: true, c: 3, d: ["p", "q"] } }, unsaid: [] });
    expect(formContent(f, { Name: "Neither", "Really?": "No", "How many?": "3" }).answer).toEqual({ action: "accept", content: { a_custom: "Neither", b: false, c: 3 } });
    expect(formContent(f, { Name: "The X", "Really?": "Yes", "How many?": "a few" })).toEqual({ answer: { action: "decline" }, unsaid: ["How many?: a few"] });
  });
});

function PLUGINS(): string { return join(import.meta.dir, "../../../../../plugins/moss/plugins"); }

describe("the bundled agents' tables", () => {
  const files = readdirSync(PLUGINS()).filter((d) => d.startsWith("agent-")).map((d) => ({ id: d.slice("agent-".length), file: readQuirksFile(join(PLUGINS(), d), "quirks.json") }));
  test("every bundled agent has one, or says in the menu what the levels mean", () => {
    for (const { id, file } of files) expect([id, file.levelModes !== undefined]).toEqual([id, true]);
  });

  test("no agent starts at Ask in a mode of a level above it", () => {
    for (const { file } of files) for (const [i, level] of LEVELS.entries()) for (const mode of file.levelModes?.modes?.[level] ?? []) if (i < LEVELS.length - 1) expect(modeAbove(file.levelModes!, mode, level)).toBe(false);
  });

  test("OpenCode's own two agents are in the settings of its one process, and are what its table names", () => {
    const { file } = files.find((f) => f.id === "opencode")!;
    const own = JSON.parse(file.quirks.launch.envSet["OPENCODE_CONFIG_CONTENT"]!) as { agents: Record<string, { mode?: string }> };
    const named = new Set(Object.values(file.levelModes!.modes!).map((m) => m![0]!));
    expect([...named].sort()).toEqual(Object.entries(own.agents).filter(([, a]) => a.mode === "primary").map(([id]) => id).sort());
  });

  test("the menu's lines, and the start's key", () => {
    expect(levelNotesOf({ modes: { ask: ["a"], automatic: ["b"] }, notes: { ask: "Its own line." } }, "X", ["b"])).toEqual({ ask: "Its own line." });
    expect(levelNotesOf(undefined, "X", [])).toBeUndefined();
    const grok = files.find((f) => f.id === "grok")!.file.levelModes;
    expect(levelStartKey(grok, "ask")).toBe(levelStartKey(grok, "read-only"));
    expect(levelStartKey(grok, "automatic")).not.toBe(levelStartKey(grok, "ask"));
  });
});
