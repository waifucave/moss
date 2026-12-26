// `bot.conversation`'s paging, as MOSS pages back through a long conversation (round 4 of lane MA): the cursor a client
// needs is there already. A page's events carry their `seq`; the next page is asked for `before` the first one's, and
// `hasMore` says whether anything is older. Walked to the start over thousands of events: each once, in order.
import { afterEach, describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const USER: Caller = { kind: "user", client: "app" };

describe("bot.conversation's pages", () => {
  test("before the first event's seq, page after page, reaches the start: every event once, in order, and then no more", { timeout: 30_000 }, async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), plugins: [], botSource: "records", modelOffer: () => "offered" });
    const all = b.side.methods({ localDevice: "studio0000000000000" });
    const call = (params: unknown) => all["bot.conversation"]!(params, { caller: USER } as never) as Promise<{ events: { seq: number; type: string; text?: string }[]; hasMore: boolean }>;
    await all["bot.create"]!({ name: "Chronicle" }, { caller: USER } as never);
    // 2,000 events, 20 pages (each record is written durably, about a millisecond apiece on a busy machine, so the
    // setup is kept small; the 20,000-event walk is the acceptance row's, MOSS_LONG_STEP).
    const n = 2_000;
    for (let i = 1; i <= n; i++) b.host.recordCore("b_chronicle", { type: "assistant_message", threadId: "b_chronicle", text: `m${i}` });
    await b.host.settled("b_chronicle");
    const seen: number[] = [];
    const texts: string[] = [];
    let before: number | undefined;
    let pages = 0;
    const t0 = performance.now();
    for (;;) {
      const page = await call({ id: "chronicle", limit: 100, ...(before === undefined ? {} : { before }) });
      pages++;
      expect(page.events.length).toBeGreaterThan(0);
      expect(page.events.length).toBeLessThanOrEqual(100);
      seen.unshift(...page.events.map((e) => e.seq));
      texts.unshift(...page.events.filter((e) => e.type === "assistant_message").map((e) => e.text!));
      if (!page.hasMore) break;
      before = page.events[0]!.seq;
    }
    const ms = performance.now() - t0;
    // Each event once, in order, with no gap: seq is the log's own index.
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen[seen.length - 1]! - seen[0]! + 1).toBe(seen.length);
    expect(texts.slice(-n)).toEqual(Array.from({ length: n }, (_, i) => `m${i + 1}`));
    expect(pages).toBeGreaterThanOrEqual(n / 100);
    // A page back costs about the same at the start as at the end (each reads its own records, not the whole log).
    expect(ms / pages).toBeLessThan(50);
    await b.shutdown();
  });

  test("a turn of 600 calls behind the last message: a phone's page holds the messages before them, everybody else's is the log as it is", { timeout: 60_000 }, async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), plugins: [], botSource: "records", modelOffer: () => "offered" });
    const all = b.side.methods({ localDevice: "studio0000000000000" });
    type Page = { events: { seq: number; type: string; text?: string }[]; hasMore: boolean };
    const call = (caller: Caller, params: unknown) => all["bot.conversation"]!(params, { caller } as never) as Promise<Page>;
    const words = (p: Page): (string | undefined)[] => p.events.filter((e) => e.type === "assistant_message").map((e) => e.text);
    await all["bot.create"]!({ name: "Chronicle" }, { caller: USER } as never);
    for (let i = 1; i <= 20; i++) b.host.recordCore("b_chronicle", { type: "assistant_message", threadId: "b_chronicle", text: `m${i}` });
    // (Each record is written durably, so it is the calls of one long turn here; 5,000 rows are read in sessions/tests/conversation-page.test.ts.)
    for (let i = 0; i < 600; i++) {
      b.host.recordCore("b_chronicle", { type: "tool_call", threadId: "b_chronicle", callId: `c${i}`, name: "computer", argsJson: "{}" });
      b.host.recordCore("b_chronicle", { type: "tool_result", threadId: "b_chronicle", callId: `c${i}`, output: "the screen as it is now ".repeat(80), isError: false });
    }
    await b.host.settled("b_chronicle");
    const phone: Caller = { kind: "user", client: "ios", device: "phone000000000000000" };
    const times: number[] = [];
    let page!: Page;
    for (let i = 0; i < 5; i++) { const t = performance.now(); page = await call(phone, { id: "chronicle", limit: 60 }); times.push(performance.now() - t); }
    console.log(`a phone's page past 1,200 rows of work: ${times.map((t) => t.toFixed(1)).join(", ")} ms, ${JSON.stringify(page).length} bytes`);
    expect(words(page)).toEqual(Array.from({ length: 12 }, (_, i) => `m${i + 9}`));
    expect(page.hasMore).toBe(true);
    expect(times.sort((x, y) => x - y)[2]!).toBeLessThan(500);
    // The rest, before the first message of that page, as an installed phone asks for it.
    expect(words(await call(phone, { id: "chronicle", limit: 60, before: page.events[0]!.seq }))).toEqual(Array.from({ length: 8 }, (_, i) => `m${i + 1}`));
    // The window, the terminal, a plugin's layer: the newest events, whatever they are.
    for (const caller of [USER, { kind: "user", client: "cli" }] as Caller[]) {
      const p = await call(caller, { id: "chronicle", limit: 60 });
      expect(p.events.map((e) => e.type)).toEqual(Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? "tool_call" : "tool_result")));
    }
    await b.shutdown();
  });
});
