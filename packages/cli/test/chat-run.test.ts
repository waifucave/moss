// The chat's calls to the engine (src/chat/run.ts) over a pretend connection: which bots in which order, what is followed, and
// that only the open conversation's events and cards come through.
import { expect, test } from "bun:test";
import { chatDoor, hasStyle } from "../src/chat/run";
import type { Event } from "../src/chat/model";

function engine() {
  const calls: string[] = [], hearing: ((e: Event) => void)[] = [];
  const answers: Record<string, unknown> = {
    "bot.records": { bots: [
      { id: "beta", name: { en: "Beta" }, mainSession: "s_beta", madeBy: { kind: "user" } },
      { id: "alpha", name: "Alpha", mainSession: "s_alpha", madeBy: { kind: "default" } },
      { id: "gamma", name: "Gamma", mainSession: "s_gamma", madeBy: { kind: "user" } },
    ] },
    "bot.order": { order: { pinned: ["gamma"], others: ["beta", "alpha"] } },
    "bot.conversation": { session: "s_alpha", hasMore: false, events: [{ seq: 6, type: "user_message", text: "Hello", sessionId: "s_alpha" }, { seq: 7, type: "assistant_message", text: "Hi.", sessionId: "s_alpha", threadId: "main" }, { seq: 2 ** 50 + 1, type: "assistant_message", text: "Still to be copied.", sessionId: "s_alpha", threadId: "main" }] },
    "session.get": { session: { id: "s_alpha", status: "prompting" } },
    "card.list": { cards: [{ id: "c1", session: "s_alpha", say: { title: "Run a command?", line: "Alpha wants to run a command." }, fields: {} }, { id: "c2", session: "s_beta", say: {}, fields: {} }] },
  };
  const conn = {
    request: async (method: string, params: unknown) => { calls.push(`${method} ${JSON.stringify(params)}`); return (answers[method] ?? {}) as never; },
    onEvent: (fn: (e: Event) => void) => { hearing.push(fn); }, close: () => {},
  };
  return { calls, conn: conn as never, tell: (e: Event) => { for (const fn of hearing) fn(e); } };
}

test("the default bot stands first, the others in the person's own order", async () => {
  const door = await chatDoor(engine().conn, () => {});
  expect(door.bots).toEqual([{ id: "alpha", name: "Alpha", session: "s_alpha" }, { id: "gamma", name: "Gamma", session: "s_gamma" }, { id: "beta", name: "Beta", session: "s_beta" }]);
});

test("a conversation opens with its earlier messages and is followed from the newest place in the log", async () => {
  const e = engine(), door = await chatDoor(e.conn, () => {}), heard: unknown[] = [];
  const c = await door.open(door.bots[0]!, (ev) => heard.push(ev.type));
  expect([c.lines.map((l) => l.text), c.running]).toEqual([["Hello", "Hi.", "Still to be copied."], true]);
  expect(e.calls).toContain('session.attach {"id":"s_alpha","since":7}');
  e.tell({ type: "turn_started", sessionId: "s_alpha", seq: 8 });
  e.tell({ type: "turn_started", sessionId: "s_beta", seq: 9 });
  expect(heard).toEqual(["turn_started"]);
});

test("the cards are those of the open conversation, read again when their number changes", async () => {
  const e = engine(), door = await chatDoor(e.conn, () => {});
  let changed = 0;
  door.onCards(() => { changed++; });
  await door.open(door.bots[0]!, () => {});
  expect((await door.cards(door.bots[0]!)).map((c) => c.id)).toEqual(["c1"]);
  const now = (id: string, cards: number) => e.tell({ type: "session_changed", session: { id, needsYou: { cards, questions: 0 } } });
  now("s_alpha", 1); now("s_alpha", 1); now("s_beta", 1); now("s_alpha", 0);
  expect(changed).toBe(2);
});

test("a message, an answer, a skipped question and a stop are the calls MOSS makes", async () => {
  const e = engine(), door = await chatDoor(e.conn, () => {}), alpha = door.bots[0]!;
  e.calls.length = 0;
  await door.send(alpha, "Hello");
  await door.answer(alpha, "q1", { "Which one?": "Red" });
  await door.answer(alpha, "q2", undefined);
  await door.stop(alpha);
  expect(e.calls[0]).toMatch(/^session\.send \{"id":"s_alpha","message":\{"text":"Hello","clientMessageId":"[0-9a-f-]{36}"\}\}$/);
  expect(e.calls.slice(1)).toEqual(['session.answer {"id":"s_alpha","callId":"q1","answers":{"Which one?":"Red"}}', 'session.answer {"id":"s_alpha","callId":"q2","answers":{},"skipped":true}', 'session.interrupt {"id":"s_alpha"}']);
});

test("no colour with NO_COLOR or in a terminal that has none", () => {
  expect([hasStyle({}), hasStyle({ NO_COLOR: "1" }), hasStyle({ NO_COLOR: "" }), hasStyle({ TERM: "dumb" })]).toEqual([true, false, true, false]);
});
