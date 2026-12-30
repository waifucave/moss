// How fast the bots' models answer (../answer-speed.ts, ../ledger.ts): a stream with known times gives its speed and its wait; what lies between
// two requests never counts; and the medians stand beside the model in `usage.summary`.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_METHODS } from "@waifucave/moss-protocol";
import { AnswerMeter, median, sessionMeter, unseenThinking, type AnswerSpeed } from "../answer-speed";
import { reportingContext } from "../../agents/moss-code/backend";
import { mossUsageDbPath, SPEED_ANSWERS, UsageLedger } from "../ledger";

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const DAY = 86_400_000;
const START = { type: "message_start" }, STOP = { type: "message_stop" };
const text = { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "word " } };
const call = { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{}" } };
const ended = (output?: number) => ({ type: "message_delta", delta: { stop_reason: "end_turn" }, ...(output === undefined ? {} : { usage: { output_tokens: output } }) });
const thinks = { type: "system", subtype: "reasoning_progress", phase: "start", parent_tool_use_id: null };

/** A meter over a clock of its own. */
function timed(model: () => string | undefined = () => "anthropic/claude-sonnet-5-5", unseen?: (model: string) => boolean) {
  let now = 0;
  const turns: AnswerSpeed[][] = [];
  const meter = new AnswerMeter({ model, now: () => now, done: (a) => turns.push(a), ...(unseen === undefined ? {} : { unseenThinking: unseen }) });
  const event = (at: number, e: object, over: object = {}) => { now = at; meter.frame({ type: "stream_event", event: e, parent_tool_use_id: null, ...over }); };
  return {
    turns, event,
    frame: (at: number, m: object) => { now = at; meter.frame(m); },
    result: (at: number, thinking = 0) => { now = at; meter.frame({ type: "result", usage: { output_tokens: 1, output_tokens_details: { thinking_tokens: thinking } } }); },
  };
}

test("a stream with known times gives the speed from its first token to its last, and the wait for its first word", () => {
  const m = timed();
  m.event(1_200, START, { ttft_ms: 1_200 });
  m.event(1_400, text);
  m.event(2_400, text);
  m.event(3_400, text);
  m.event(3_900, ended(124));
  m.event(3_900, STOP);
  expect(m.turns).toEqual([]);
  m.result(3_901);
  expect(m.turns).toEqual([[{ model: "anthropic/claude-sonnet-5-5", tokensPerSecond: 62, firstWordMs: 1_400 }]]);
});

test("a tool and a card between two requests don't count: each request is timed alone", () => {
  const m = timed();
  m.event(500, START, { ttft_ms: 500 });
  m.event(1_000, text);
  m.event(3_000, call);
  m.event(3_000, ended(200));
  // A minute of a tool and its card.
  m.event(63_800, START, { ttft_ms: 800 });
  m.event(64_000, text);
  m.event(66_000, text);
  m.event(66_000, ended(100));
  m.result(66_001);
  expect(m.turns).toEqual([[
    { model: "anthropic/claude-sonnet-5-5", tokensPerSecond: 100, firstWordMs: 1_000 },
    { model: "anthropic/claude-sonnet-5-5", tokensPerSecond: 50, firstWordMs: 1_000 },
  ]]);
});

test("after a failed try the wait runs from the next one", () => {
  const m = timed();
  m.frame(5_000, { type: "system", subtype: "api_retry", attempt: 1, retry_delay_ms: 2_000 });
  m.event(8_000, START, { ttft_ms: 8_000 });
  m.event(8_500, text);
  m.event(9_500, text);
  m.event(9_500, ended(60));
  m.result(9_501);
  expect(m.turns[0]).toEqual([{ model: "anthropic/claude-sonnet-5-5", tokensPerSecond: 60, firstWordMs: 1_500 }]);
});

test("thinking is among the tokens, so its time is too; the first word comes after it", () => {
  const m = timed();
  m.event(1_000, START, { ttft_ms: 1_000 });
  m.frame(1_000, thinks);
  m.event(5_000, text);
  m.event(6_000, text);
  m.event(6_000, ended(500));
  m.result(6_001, 400);
  expect(m.turns[0]).toEqual([{ model: "anthropic/claude-sonnet-5-5", tokensPerSecond: 100, firstWordMs: 5_000 }]);
});

/** An answer that begins after nine seconds without a sign, 900 tokens in all. */
const late = (m: ReturnType<typeof timed>, thinking: number) => {
  m.event(9_000, START, { ttft_ms: 9_000 });
  m.event(9_000, text);
  m.event(10_000, text);
  m.event(10_000, ended(900));
  m.result(10_001, thinking);
  return m.turns[0];
};

test("thinking that is counted apart and never shown is taken off: the answer's own tokens over the answer's own time", () => {
  expect(late(timed(() => "openrouter/some"), 800)).toEqual([{ model: "openrouter/some", firstWordMs: 9_000, tokensPerSecond: 100 }]);
  // The count is the turn's, so its requests give one speed together: 200 + 40 - 90 tokens in two and a half seconds.
  const m = timed(() => "openrouter/some");
  m.event(1_000, START, { ttft_ms: 1_000 });
  m.event(1_000, text);
  m.event(3_000, call);
  m.event(3_000, ended(200));
  m.event(9_000, START, { ttft_ms: 500 });
  m.event(9_000, text);
  m.event(9_500, text);
  m.event(9_500, ended(40));
  m.result(9_501, 90);
  expect(m.turns).toEqual([[{ model: "openrouter/some", firstWordMs: 1_000, tokensPerSecond: 60 }]]);
});

test("where thinking can't be told from the answer there is no speed, only the wait", () => {
  // Too little is left, a call came in one piece, or an answer was cut off: nobody knows whose the thinking was.
  expect(late(timed(() => "openrouter/some"), 860)).toEqual([{ model: "openrouter/some", firstWordMs: 9_000 }]);
  for (const cut of [false, true]) {
    const m = timed(() => "openrouter/some");
    m.event(1_000, START, { ttft_ms: 1_000 });
    m.event(1_000, text);
    m.event(3_000, text);
    m.event(3_000, ended(200));
    m.event(9_000, START, { ttft_ms: 500 });
    m.event(9_000, call);
    if (!cut) m.event(9_001, ended(40));
    m.result(9_501, 90);
    expect(m.turns).toEqual([[{ model: "openrouter/some", firstWordMs: 1_000 }]]);
  }
  const catalog = { providers: [{ id: "google", protocols: ["google-generate-content"] }, { id: "openai", protocols: ["openai-responses"] }] } as never;
  const unseen = (model: string) => unseenThinking(catalog, model);
  expect(late(timed(() => "google/some", unseen), 0)).toEqual([{ model: "google/some", firstWordMs: 9_000 }]);
  expect(late(timed(() => "openai/some", unseen), 0)).toEqual([{ model: "openai/some", firstWordMs: 9_000, tokensPerSecond: 900 }]);
  // With the count of its thoughts handed on, Google's own answer has a speed as any other's.
  expect(late(timed(() => "google/some", unseen), 800)).toEqual([{ model: "google/some", firstWordMs: 9_000, tokensPerSecond: 100 }]);
});

test("Google's shown thoughts are timed with their tokens", () => {
  const m = timed(() => "google/some", () => true);
  m.event(1_000, START, { ttft_ms: 1_000 });
  m.frame(1_000, thinks);
  m.event(5_000, text);
  m.event(6_000, text);
  m.event(6_000, ended(500));
  m.result(6_001);
  expect(m.turns[0]).toEqual([{ model: "google/some", tokensPerSecond: 100, firstWordMs: 5_000 }]);
});

test("no token count means no speed, never 0", () => {
  for (const output of [undefined, 0]) {
    const m = timed();
    m.event(700, START, { ttft_ms: 700 });
    m.event(800, text);
    m.event(4_000, text);
    m.event(4_000, ended(output));
    m.result(4_001);
    expect(m.turns).toEqual([[{ model: "anthropic/claude-sonnet-5-5", firstWordMs: 800 }]]);
  }
});

test("a very short answer is left out, one that came all at once has no speed, and one cut off is no answer", () => {
  const short = timed();
  short.event(700, START, { ttft_ms: 700 });
  short.event(800, text);
  short.event(2_000, text);
  short.event(2_000, ended(49));
  short.result(2_001);
  expect(short.turns).toEqual([]);
  const once = timed();
  once.event(700, START, { ttft_ms: 700 });
  once.event(700, call);
  once.event(701, ended(300));
  once.result(702);
  expect(once.turns).toEqual([[{ model: "anthropic/claude-sonnet-5-5", firstWordMs: 700 }]]);
  const cut = timed();
  cut.event(700, START, { ttft_ms: 700 });
  cut.event(800, text);
  cut.event(4_000, text);
  cut.result(4_001);
  expect(cut.turns).toEqual([]);
});

test("the model is the one the request was sent to; another the runtime went on with, and an agent's own stream, aren't counted", () => {
  let model = "openai/first";
  const m = timed(() => model);
  const answer = (at: number, over: object = {}) => {
    m.event(at, START, { ttft_ms: 100, ...over });
    m.event(at, text, over);
    model = "openai/second";
    m.event(at + 1_000, text, over);
    m.event(at + 1_000, ended(80), over);
  };
  answer(1_000);
  answer(3_000, { parent_tool_use_id: "toolu_1" });
  m.frame(5_000, { type: "system", subtype: "model_refusal_fallback", original_model: "a", fallback_model: "b" });
  answer(6_000);
  m.result(8_000);
  answer(9_000);
  m.result(11_000);
  expect(m.turns).toEqual([[{ model: "openai/first", tokensPerSecond: 80, firstWordMs: 100 }], [{ model: "openai/second", tokensPerSecond: 80, firstWordMs: 100 }]]);
});

test("a private chat's answers are kept here and never reported, its agents' neither; a session that is gone, or no bot's, leaves nothing", () => {
  const kept: AnswerSpeed[] = [], reported: string[] = [];
  const views: Record<string, { private?: boolean; bot?: string; parent?: string }> = {
    private: { bot: "alpha", private: true }, itsAgent: { bot: "alpha", parent: "private" }, ordinary: { bot: "alpha" }, agent: { bot: "alpha", parent: "ordinary" }, coding: {},
  };
  const make = sessionMeter({ view: (id) => views[id], ledger: () => ({ answered: (a) => kept.push(...a) }), report: (a) => reported.push(a.model) });
  for (const id of [...Object.keys(views), "gone"]) {
    const meter = make(id, () => `openai/${id}`);
    for (const event of [START, text, ended()]) meter.frame({ type: "stream_event", event, ttft_ms: 5 });
    meter.frame({ type: "result" });
  }
  expect(kept.map((a) => a.model)).toEqual(["openai/private", "openai/itsAgent", "openai/ordinary", "openai/agent"]);
  expect(reported).toEqual(["openai/ordinary", "openai/agent"]);
});

test("an agent's frames are timed where its coding session reads them, and go on unchanged", async () => {
  const turns: AnswerSpeed[][] = [];
  const meter = new AnswerMeter({ model: () => "openai/gpt-6.1-sol", done: (a) => turns.push(a) });
  const frames = [...[START, text, ended()].map((event) => ({ type: "stream_event", event, ttft_ms: 5, parent_tool_use_id: null })), { type: "result" }];
  async function* stream() { yield* frames; }
  const seen: unknown[] = [];
  for await (const m of reportingContext(stream() as never, () => {}, undefined, undefined, undefined, meter) as AsyncIterable<unknown>) seen.push(m);
  expect(seen).toEqual(frames);
  expect(turns.map((t) => t.map((a) => a.model))).toEqual([["openai/gpt-6.1-sol"]]);
});

test("the usual speed is the middle one: a slow turn doesn't spoil it", () => {
  expect(median([])).toBeUndefined();
  expect(median([60, 1, 64])).toBe(60);
  expect(median([60, 1, 64, 62])).toBe(61);
});

test("the summary by model carries the medians, of the last weeks only, and what is kept is a day, a model and two numbers", async () => {
  const home = mkdtempSync(join(tmpdir(), "answer-speed-"));
  temps.push(home);
  const path = mossUsageDbPath(home);
  let now = Date.UTC(2026, 11, 1, 15);
  const open = () => new UsageLedger({ path, computer: "Studio", now: () => now });
  let ledger = open();
  const model = "openai/gpt-6.1-sol";
  ledger.add([{ dedupe: "a", source: "moss", at: now, model, provider: "openai", bot: "alpha", inputTokens: 5, outputTokens: 5 }, { dedupe: "b", source: "moss", at: now, model: "openai/quiet", inputTokens: 1, outputTokens: 1 }]);
  ledger.answered([{ model, tokensPerSecond: 500, firstWordMs: 9_000 }]);
  await ledger.flushed();
  now += 28 * DAY;
  ledger.answered([{ model, tokensPerSecond: 62.04, firstWordMs: 1_430 }, { model, tokensPerSecond: 2, firstWordMs: 30_000 }, { model, tokensPerSecond: 64, firstWordMs: 1_200 }, { model, firstWordMs: 1_300 }]);
  const all = { from: 0, to: now + 1 };
  const speed = { tokensPerSecond: 62, firstWordMs: 1_365, answers: 3 };
  expect(ledger.summary({ ...all, groupBy: "model" })).toEqual([{ key: model, inputTokens: 5, outputTokens: 5, speed }, { key: "openai/quiet", inputTokens: 1, outputTokens: 1 }]);
  expect(USAGE_METHODS.usageSummary.result.parse({ groups: ledger.summary({ ...all, groupBy: "model" }) }).groups[0]!.speed).toEqual(speed);
  // Of one bot, or by anything else, there is none: it is told of all of them.
  expect(ledger.summary({ ...all, groupBy: "model", bot: "alpha" })[0]).not.toHaveProperty("speed");
  expect(ledger.summary({ ...all, groupBy: "source" })[0]).not.toHaveProperty("speed");
  ledger.close();
  const db = new Database(path, { readonly: true });
  expect((db.query("PRAGMA table_info(answers)").all() as { name: string }[]).map((c) => c.name)).toEqual(["n", "day", "model", "speed", "wait"]);
  expect(db.query("SELECT COUNT(*) AS n FROM answers").get()).toEqual({ n: 4 });
  db.close();
  // A model nobody used since: its answers go at the next start.
  now += 28 * DAY;
  ledger = open();
  expect(ledger.speeds().size).toBe(0);
  ledger.answered(Array.from({ length: SPEED_ANSWERS + 20 }, (_, i) => ({ model, tokensPerSecond: i < 20 ? 1 : 50 })));
  expect(ledger.speeds().get(model)).toEqual({ tokensPerSecond: 50, answers: SPEED_ANSWERS });
  ledger.close();
});
