// A streamed reply's cost per word at a long transcript (45 turns, 135 rows): the projection, the timeline and the
// draw of the view for one more word, in the test DOM. Was 33 ms a word (every row drawn again, every message's day read
// with a new formatter); the bound leaves several times the room it needs now, and catches a return to drawing every row.
import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { project, type CoreEvent } from "../client/project";
import type { ConversationItem } from "../client/types";
import { at, bot, BOT, DEVICE, FORMAT, NOW, user, SEALED_CARDS, tool } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";
afterEach(cleanup);
test("one more streamed word costs a few milliseconds at 135 rows, not every row's draw", () => {
  const history: ConversationItem[] = [];
  for (let i = 0; i < 45; i++) {
    history.push(user(at(0, 1, i * 3), `question ${i} `.repeat(5)));
    history.push(tool(at(0, 1, i * 3 + 1), { name: "Read", argsJson: JSON.stringify({ file_path: "/x/y.txt" }), status: "ok", output: "x".repeat(500) } as never) as ConversationItem);
    history.push(bot(at(0, 1, i * 3 + 2), `answer ${i} with **bold** and a list:\n\n- one\n- two\n\nMore text here. `.repeat(3)));
  }
  const runtime = mockRuntime({ cards: SEALED_CARDS });
  const view = (items: ConversationItem[]) => (<TestLayer runtime={runtime}><ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={items} onCopy={() => undefined} /></TestLayer>);
  let text = "";
  const r = render(view([...history]));
  const N = 60;
  const each: number[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    text += `word${i} `;
    if (i % 20 === 19) text += "\n\n";
    const items = [...history.map((h) => structuredClone(h)), { ...bot(at(0, 2, 0), text), id: "streaming", streaming: true } as ConversationItem];
    r.rerender(view(items));
    each.push(performance.now() - t0);
  }
  // The MEDIAN word: a loaded runner stalls a few words (one run took 1141 ms a word on average against 12), but a return to drawing
  // every row makes every word slow, which the median still catches.
  const perWord = [...each].sort((a, b) => a - b)[N >> 1]!;
  expect(perWord).toBeLessThan(12);
});

/** The middle cost of a word more, in ms, over a session of `turns` turns: the events projected, the timeline built and the view drawn, as the part does for each. */
function wordOver(turns: number): number {
  const events: CoreEvent[] = [];
  for (let t = 0; t < turns; t++) {
    const own = (type: string, more: Record<string, unknown>) => events.push({ type, seq: events.length, ts: 1_000 + t, ...more } as unknown as CoreEvent);
    own("user_message", { text: `question ${t} `.repeat(5) });
    own("tool_call", { callId: `c${t}`, name: "Read", input: { file_path: "/x/y.txt" } });
    own("tool_result", { callId: `c${t}`, output: "x".repeat(500) });
    own("assistant_message", { text: `answer ${t} with **bold** and a list:\n\n- one\n- two\n\nMore text here. `.repeat(3) });
  }
  const runtime = mockRuntime({ cards: SEALED_CARDS });
  const view = (more: CoreEvent[]) => <TestLayer runtime={runtime}><ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={project([...events, ...more]).items} onCopy={() => undefined} /></TestLayer>;
  const r = render(view([]));
  const said: CoreEvent[] = [], each: number[] = [];
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    said.push({ type: "assistant_delta", text: `word${i} `, ts: 9_000 } as unknown as CoreEvent);
    r.rerender(view([...said]));
    each.push(performance.now() - t0);
  }
  r.unmount();
  return each.sort((a, b) => a - b)[7]!;
}

// A reader can read a session back to its first message, so all of it can be loaded. The measure is the iPhone's (LongConversationUITests): 1,000 messages against 60, in
// rounds, red only when 1,000 cost more than a frame (17 ms) over 60 in every one of them, so a slow moment of the machine isn't taken for a cost of the length.
test("a word more costs the same over 1,000 messages as over 60", () => {
  const more: number[] = [];
  do more.push(wordOver(500) - wordOver(30)); while (more.at(-1)! > 17 && more.length < 6);
  expect(more.at(-1)!).toBeLessThanOrEqual(17);
}, 60_000);
