// What the person might write next (`sessions/next-messages.ts`): once an answer, only for one that stands there last, by the light model.
import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-protocol";
import type { SessionRecord, SessionRecordBody } from "../../contracts/session-host";
import { ANSWER_CHARS, ASKED_CHARS, FRESH_MS, messagesOf, NEXT_MESSAGES_INSTRUCTION, NextMessages, WRITTEN_CHARS } from "../next-messages";

const NOW = 10_000_000;
const user = (text: string): SessionRecordBody => ({ type: "input", input: { from: "user", text, device: "d", sentAt: 1, clientMessageId: text } as never, disposition: "started" as never });
const said = (text: string): SessionRecordBody => ({ type: "driver", event: { type: "agent_text", text } });
const ended = (reason = "end_turn"): SessionRecordBody => ({ type: "turn_ended", end: { reason: reason as never } });
const TURN = [user("Fix the cart"), said("Fixed. Shall I add a test, or push it?"), ended()];

function world(bodies: SessionRecordBody[], o: { view?: Partial<SessionView>; light?: boolean; age?: number; fails?: boolean } = {}) {
  const records = bodies.map((b, seq) => ({ ...b, seq, sessionId: "s", ts: NOW - (o.age ?? 1_000) })) as SessionRecord[];
  const asked: { model: string | undefined; instructions: string; content: string; max: number }[] = [];
  const view = { id: "s", kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, model: "anthropic/claude-opus-5-5", ...o.view } as SessionView;
  const next = new NextMessages({
    view: () => view, length: () => records.length, history: (_id, { afterSeq, limit }) => records.slice(afterSeq + 1, afterSeq + 1 + limit), now: () => NOW,
    modelOf: (v) => v.model,
    light: (model) => (o.light === false ? undefined : { write: async (instructions, content, max) => { asked.push({ model, instructions, content, max }); if (o.fails) throw new Error("no"); return "- Add a test\n2. Push it\nadd a test\n"; } }),
  });
  return { next, asked, view, push: (b: SessionRecordBody) => records.push({ ...b, seq: records.length, sessionId: "s", ts: NOW } as SessionRecord) };
}

describe("the messages suggested after an answer", () => {
  test("made once an answer, from the person's last message and the answer; another answer makes others", async () => {
    const w = world(TURN);
    expect(await w.next.of("s")).toEqual(["Add a test", "Push it"]);
    expect(await w.next.of("s")).toEqual(["Add a test", "Push it"]);
    expect(w.asked).toEqual([{ model: "anthropic/claude-opus-5-5", instructions: NEXT_MESSAGES_INSTRUCTION, content: "MESSAGE:\nFix the cart\n\nANSWER:\nFixed. Shall I add a test, or push it?", max: WRITTEN_CHARS }]);
    for (const b of [user("Push it"), said("Pushed."), ended()]) w.push(b);
    await w.next.of("s");
    expect(w.asked).toHaveLength(2);
    expect(w.asked[1]!.content).toContain("Pushed.");
  });

  test("a long message and a long answer cost no more than a short part of each: the answer's end", async () => {
    const w = world([user("m".repeat(5_000)), said(`start ${"a".repeat(9_000)} end`), ended()]);
    await w.next.of("s");
    expect(w.asked[0]!.content.length).toBeLessThanOrEqual(ASKED_CHARS + ANSWER_CHARS + 30);
    expect(w.asked[0]!.content).toContain(" end");
    expect(w.asked[0]!.content).not.toContain("start");
  });

  test("nothing is asked of a model while the agent works or waits, after a stop, for an old answer, without words, for a bot, in a side chat, or with a message after it", async () => {
    const cases: ReturnType<typeof world>[] = [
      world(TURN, { view: { status: "prompting" } }), world(TURN, { view: { needsYou: { cards: 1, questions: 0 } } }), world(TURN, { view: { kind: "bot" } }), world(TURN, { view: { sideOf: "s_main" } }), world(TURN, { view: { archived: true } }),
      world(TURN, { age: FRESH_MS + 1 }), world([user("Fix"), said("Half"), ended("interrupted")]), world([user("Fix"), ended()]), world([...TURN, user("Wait")]), world([]),
    ];
    for (const w of cases) expect([await w.next.of("s"), w.asked]).toEqual([[], []]);
  });

  test("without a light model there are none; a failed try is not made again for the same answer", async () => {
    expect(await world(TURN, { light: false }).next.of("s")).toEqual([]);
    const w = world(TURN, { fails: true });
    expect([await w.next.of("s"), await w.next.of("s"), w.asked.length]).toEqual([[], [], 1]);
  });

  test("what was made is not shown once something came after the answer meanwhile", async () => {
    const w = world(TURN);
    const asked = w.next.of("s");
    w.push(user("Something else"));
    expect(await asked).toEqual([]);
  });
});

test("a model's lines as messages: list marks, quotes and doubles gone, three at most, a sentence too long left out", () => {
  expect(messagesOf('1. "Run the tests"\n\n* Run the tests\n• Zeig mir die Änderungen\n- Undo it\n- One more')).toEqual(["Run the tests", "Zeig mir die Änderungen", "Undo it"]);
  expect(messagesOf(`${"word ".repeat(30)}\n<b>\u202eok</b>`)).toEqual(["b ok /b"]);
  expect(messagesOf("")).toEqual([]);
});
