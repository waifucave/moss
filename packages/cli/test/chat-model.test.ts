// What `moss` alone shows of a conversation (src/chat/model.ts): the engine's events as lines, an answer as it is written,
// questions and cards, and what Ctrl+C does.
import { describe, expect, test } from "bun:test";
import { AGAIN_MS, answerOf, cardShown, ctrlC, emptyChat, heard, lastRows, opened, plain, replyText, type Event, type Question } from "../src/chat/model";

const ev = (seq: number, type: string, more: Event = {}): Event => ({ seq, type, sessionId: "s_alpha", threadId: "main", ts: 1, ...more });
const said = (c: { lines: { kind: string; text: string }[] }) => c.lines.map((l) => `${l.kind}: ${l.text}`);

describe("a conversation", () => {
  test("opens with its earlier messages, without the steps between them", () => {
    const c = opened([ev(1, "user_message", { text: "Hello" }), ev(2, "tool_call", { callId: "c", name: "Bash", argsJson: "{}" }), ev(3, "assistant_message", { text: "Hi." }), ev(4, "turn_completed", { stopReason: "end_turn" })], false);
    expect(said(c)).toEqual(["you: Hello", "bot: Hi."]);
    expect([c.seq, c.running]).toEqual([4, false]);
  });

  test("the answer grows piece by piece and is one line once it is whole", () => {
    let c = heard(emptyChat(), ev(1, "turn_started"));
    c = heard(c, ev(1, "assistant_delta", { delta: "It takes " }));
    c = heard(c, ev(1, "assistant_delta", { delta: "ten minutes." }));
    expect([c.live, c.running, c.lines.length]).toEqual(["It takes ten minutes.", true, 0]);
    c = heard(c, ev(2, "assistant_message", { text: "It takes ten minutes." }));
    c = heard(c, ev(3, "turn_completed", { stopReason: "end_turn" }));
    expect([c.live, c.running, said(c)]).toEqual(["", false, ["bot: It takes ten minutes."]]);
  });

  test("a step is one short line, a helper's own steps are none, and an event read twice changes nothing", () => {
    const step = ev(1, "tool_call", { callId: "c", name: "Bash", argsJson: '{"command":"ls"}' });
    const c = heard(emptyChat(), step);
    expect(said(c)).toEqual(["step: Running commands"]);
    expect(heard(c, step)).toBe(c);
    expect(heard(c, ev(2, "tool_call", { callId: "d", name: "Read", argsJson: "{}", threadId: "helper" })).lines).toHaveLength(1);
  });

  test("a stopped turn and one that failed say so, and what was read of an answer stays", () => {
    const half = heard(heard(emptyChat(), ev(1, "turn_started")), ev(1, "assistant_delta", { delta: "It takes " }));
    const stopped = heard(half, ev(2, "turn_completed", { stopReason: "aborted" }));
    expect([said(stopped), stopped.live]).toEqual([["bot: It takes", "note: Stopped."], ""]);
    expect(said(heard(emptyChat(), ev(1, "turn_completed", { stopReason: "aborted" })))).toEqual(["note: Stopped."]);
    expect(said(heard(emptyChat(), ev(1, "turn_completed", { stopReason: "error" })))).toEqual(["note: The turn ended with an error."]);
  });

  test("what a bot draws in MOSS is named, and no text moves the terminal", () => {
    expect(replyText("Here:\n```openui-lang\nroot = Chart()\n```\nDone.")).toBe("Here:\n(Shown in MOSS.)\nDone.");
    expect(replyText("Here:\n```moss-bot\nroot = ")).toBe("Here:\n(Shown in MOSS.)");
    expect(plain("a\u001b[2Jb\u001b]0;title\u0007c\rd\u202e")).toBe("abc\nd");
  });
});

describe("a question", () => {
  const q: Question = { question: "Which one?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false };

  test("waits until it is answered, here or elsewhere", () => {
    let c = heard(emptyChat(), ev(1, "question_asked", { callId: "q1", questions: [{ question: "Which one?", options: [{ label: "Red", description: "warm" }, { label: "Blue" }] }] }));
    expect(c.questions).toEqual([{ callId: "q1", questions: [{ question: "Which one?", options: [{ label: "Red", description: "warm" }, { label: "Blue" }], multiSelect: false }] }]);
    c = heard(c, ev(2, "question_resolved", { callId: "q1", answers: {}, by: "user" }));
    expect(c.questions).toEqual([]);
  });

  test("a number is its choice, words are the person's own, and a number that isn't there is refused", () => {
    expect([answerOf(q, "2"), answerOf(q, " green "), answerOf(q, "3"), answerOf(q, " ")]).toEqual(["Blue", "green", undefined, undefined]);
    expect([answerOf({ ...q, multiSelect: true }, "1, 2"), answerOf({ ...q, multiSelect: true }, "1, green")]).toEqual(["Red, Blue", "Red, green"]);
    expect(answerOf({ question: "How many?", options: [], multiSelect: false }, "3")).toBe("3");
  });
});

test("a card is what is asked, by whom, and the command, a long one cut with its count", () => {
  const card = { id: "card_1", say: { title: "Run a command?", line: "Alpha wants to delete the old build folder.", acts: ["command"], ask: "x", labels: {}, said: [] }, fields: { command: { type: "code", code: "rm -rf build" } } };
  expect(cardShown(card)).toEqual({ id: "card_1", title: "Run a command?", line: "Alpha wants to delete the old build folder.", acts: ["rm -rf build"] });
  const long = cardShown({ ...card, fields: { command: { type: "code", code: Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n") } } })!;
  expect([long.acts.length, long.acts.at(-1)]).toEqual([9, "(4 more lines in MOSS)"]);
  expect(cardShown({ ...card, fields: { command: { type: "code", code: "x".repeat(5_000) } } })!.acts).toEqual([`${"x".repeat(400)} (the rest in MOSS)`]);
});

test("Ctrl+C stops what runs and leaves when pressed again soon", () => {
  expect([ctrlC(true, undefined, 0), ctrlC(false, undefined, 0), ctrlC(true, 0, AGAIN_MS), ctrlC(true, 0, AGAIN_MS + 1)]).toEqual(["stop", "warn", "leave", "stop"]);
});

test("an answer being written shows its last rows at 80 columns", () => {
  expect(lastRows("a".repeat(200), 80, 2)).toBe(`${"a".repeat(80)}\n${"a".repeat(40)}`);
  expect(lastRows("one\ntwo\nthree", 80, 2)).toBe("two\nthree");
});
