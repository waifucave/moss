// A page of a bot's conversation for a phone (../conversation-page.ts, `reach`): a turn that has called hundreds of tools since the
// last message doesn't leave it without one, and the phones already installed page on from it with every message once.
import { describe, expect, test } from "bun:test";
import type { SessionRecord } from "../../contracts/session-host";
import { conversationPage, type ConversationPageHost } from "../conversation-page";
import { EARLIER_SHOWN_BASE } from "../earlier-shown";
import type { WireEvent } from "../wire";

const ID = "b_alpha";
type Ev = { type: string; [key: string]: unknown };

/** A log in memory: `say` is a message of the bot's, `ask` one of the person's, `work` a turn's calls (each with its result and a thought). */
function log() {
  const records: SessionRecord[] = [];
  const shown: SessionRecord[] = [];
  let read = 0;
  const add = (r: Record<string, unknown>, to = records): number => {
    const seq = to === records ? records.length : EARLIER_SHOWN_BASE + shown.length;
    to.push({ seq, sessionId: ID, ts: 1_000 + records.length + shown.length, ...r } as unknown as SessionRecord);
    return seq;
  };
  const driver = (event: Ev, to = records): number => add({ type: "driver", event }, to);
  return {
    records, driver,
    ask: (text: string): number => add({ type: "input", input: { from: "user", text, device: "studio0000000000000", sentAt: 1, clientMessageId: `c${records.length}` } }),
    say: (text: string): number => driver({ type: "assistant_message", text }),
    aside: (text: string): number => driver({ type: "assistant_message", text }, shown),
    work: (calls: number, output = "ok"): void => {
      for (let i = 0; i < calls; i++) {
        const callId = `call_${records.length}`;
        driver({ type: "thinking_block", blockId: callId, provider: "p", model: "m", kind: "summary", text: "Where is the button?" });
        driver({ type: "tool_call", callId, name: "computer", argsJson: "{}" });
        driver({ type: "tool_result", callId, output, isError: false });
      }
    },
    get read() { return read; },
    host: {
      history: (_id: string, o: { afterSeq?: number; limit?: number }) => {
        const from = (o.afterSeq ?? -1) + 1, got = records.slice(from, o.limit === undefined ? undefined : from + o.limit);
        read += got.length;
        return got;
      },
      length: () => records.length,
      shownEarlier: () => shown,
    } as ConversationPageHost,
  };
}
const page = (l: ReturnType<typeof log>, before?: number, limit = 60, reach = true) => conversationPage(l.host, ID, { ...(before === undefined ? {} : { before }), limit, reach }, { kind: "bot" }, 200);
const said = (events: readonly WireEvent[]): string[] => events.filter((e) => typeof e["text"] === "string" && (e.type === "user_message" || e.type === "assistant_message")).map((e) => String(e["text"]));

/** Pages back to the start as an installed phone does, `before` taken from each page by `cursor`. */
function walk(l: ReturnType<typeof log>, cursor: (events: readonly WireEvent[]) => number | undefined): { texts: string[]; pages: number } {
  const texts: string[] = [];
  let before: number | undefined, pages = 0;
  for (;;) {
    const p = page(l, before);
    pages++;
    texts.unshift(...said(p.events));
    if (!p.hasMore) return { texts, pages };
    const next = cursor(p.events);
    // (A page with nothing to go on from would be the dead end this is about.)
    expect(next).toBeDefined();
    if (before !== undefined) expect(next!).toBeLessThan(before);
    before = next;
  }
}
/** The iPhone goes on from the lowest place in the page, Android from its first message. */
const lowest = (events: readonly WireEvent[]): number | undefined => events.length === 0 ? undefined : Math.min(...events.map((e) => e.seq));
const firstMessage = (events: readonly WireEvent[]): number | undefined => events.find((e) => e.type === "user_message" || e.type === "assistant_message")?.seq;

describe("a bot's page while a turn works long", () => {
  test("300 calls after the last message: the page holds the messages before them, in order, and the newest events as before", () => {
    const l = log();
    for (let i = 1; i <= 40; i++) i % 2 === 1 ? l.ask(`m${i}`) : l.say(`m${i}`);
    l.work(300);
    const p = page(l);
    expect(said(p.events)).toEqual(Array.from({ length: 12 }, (_, i) => `m${i + 29}`));
    // The newest 60 events of the log are there whole: a phone follows on from the last of them.
    expect(p.events.slice(-60).map((e) => e.seq)).toEqual(l.records.slice(-60).map((r) => r.seq));
    expect(p.events).toHaveLength(72);
    expect(p.hasMore).toBe(true);
    // Nothing of the work in between, and the log's order.
    expect(p.events.slice(0, 12).every((e) => e.type === "user_message" || e.type === "assistant_message")).toBe(true);
    expect(p.events.map((e) => e.seq)).toEqual(p.events.map((e) => e.seq).sort((a, b) => a - b));
    // Everybody else reads the log as it is.
    expect(said(page(l, undefined, 60, false).events)).toEqual([]);
    expect(page(l, undefined, 60, false).events).toHaveLength(60);
  });

  test("an installed phone pages back to the start with every message once, in order, whichever way it goes on", () => {
    const l = log();
    const all: string[] = [];
    // Long turns, short ones, runs of messages without any work, and a turn that began the log.
    l.work(5);
    for (const [turn, calls] of [3, 0, 120, 0, 0, 1, 300, 20, 0, 70, 45, 2, 300].entries()) {
      for (let i = 0; i < (turn % 4 === 1 ? 90 : 2); i++) {
        const text = `t${turn}.${i}`;
        all.push(text);
        i % 2 === 0 ? l.ask(text) : l.say(text);
      }
      l.work(calls);
    }
    for (const cursor of [lowest, firstMessage]) {
      const w = walk(l, cursor);
      expect(w.texts).toEqual(all);
    }
  });

  test("a page with messages enough is the page it always was", () => {
    const l = log();
    for (let i = 0; i < 100; i++) l.say(`m${i}`);
    expect(page(l)).toEqual(page(l, undefined, 60, false));
    expect(page(l, 30)).toEqual(page(l, 30, 60, false));
  });

  test("the start: a conversation that has only a few messages before a long turn gives them all and says there is no more", () => {
    const l = log();
    l.ask("Only this");
    l.work(300);
    const p = page(l);
    expect(said(p.events)).toEqual(["Only this"]);
    expect(p.hasMore).toBe(false);
    // And where nothing was ever said, the page says so instead of a button that brings nothing.
    const empty = log();
    empty.work(300);
    expect(page(empty)).toMatchObject({ hasMore: false });
    expect(said(page(empty).events)).toEqual([]);
  });

  test("the messages it reaches back to are as they stand now: a corrected one has its new words, one taken back is gone", () => {
    const l = log();
    for (let i = 0; i < 10; i++) l.say(`m${i}`);
    l.work(300);
    const p = conversationPage(l.host, ID, { limit: 60, reach: true }, { kind: "bot", stands: (m) => m.text === "m4" ? { ...m, text: "m4, corrected", edited: 5 } : m.text === "m6" ? { ...m, takenBack: true } : m }, 200);
    expect(said(p.events)).toEqual(["m0", "m1", "m2", "m3", "m4, corrected", "m5", "m7", "m8", "m9"]);
    expect(p.events.filter((e) => e.type === "message_gone")).toHaveLength(1);
  });

  test("what was set aside and shown after the log is not passed over", () => {
    const l = log();
    for (let i = 0; i < 20; i++) l.say(`m${i}`);
    for (let i = 0; i < 70; i++) l.aside(`a${i}`);
    expect(walk(l, lowest).texts).toEqual([...Array.from({ length: 20 }, (_, i) => `m${i}`), ...Array.from({ length: 70 }, (_, i) => `a${i}`)]);
  });

  test("thousands of rows behind the last message: they are read past, not made into events", () => {
    const l = log();
    for (let i = 0; i < 20; i++) l.say(`m${i}`);
    l.work(1_667, "x".repeat(8_000));
    const t = performance.now();
    const p = page(l);
    const ms = performance.now() - t;
    console.log(`a page past ${l.records.length - 20} rows of work: ${ms.toFixed(1)} ms, ${JSON.stringify(p.events).length} bytes; without reaching back ${JSON.stringify(page(l, undefined, 60, false).events).length} bytes`);
    expect(said(p.events)).toHaveLength(12);
    expect(ms).toBeLessThan(500);
    // A few hundred bytes a message beside the page as it was.
    expect(JSON.stringify(p.events).length).toBeLessThan(JSON.stringify(page(l, undefined, 60, false).events).length + 12 * 1_000);
  });
});

describe("a page of large events", () => {
  const MB = 1024 * 1024, bytes = (l: ReturnType<typeof log>, reach: boolean) => Buffer.byteLength(JSON.stringify(page(l, undefined, 60, reach)));

  test("holds the newest that a link takes in one answer, and the pages before it hold the rest, each once", () => {
    const l = log();
    for (let i = 0; i < 30; i++) l.say(`m${i} ${"x".repeat(MB)}`);
    expect(bytes(l, false)).toBeLessThan(14 * MB);
    for (const reach of [false, true]) {
      const texts: string[] = [];
      for (let before: number | undefined, more = true; more;) {
        const p = page(l, before, 60, reach);
        texts.unshift(...said(p.events).map((t) => t.split(" ")[0]!));
        before = lowest(p.events);
        more = p.hasMore;
      }
      expect(texts).toEqual(Array.from({ length: 30 }, (_, i) => `m${i}`));
    }
  });

  test("of a bot's work: it is left out where it doesn't fit, and the message before it is there", () => {
    const l = log();
    l.ask("look at it");
    l.work(15, "x".repeat(MB));
    expect(said(page(l).events)).toEqual(["look at it"]);
    expect(bytes(l, true)).toBeLessThan(14 * MB);
    expect(walk(l, firstMessage).texts).toEqual(["look at it"]);
  });
});
