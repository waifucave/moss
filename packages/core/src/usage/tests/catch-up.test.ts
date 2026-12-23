// The usage counter's catch-up at start (../counter.ts) over a long history: few transactions, the loop running between its
// pieces, and every turn counted once whatever ends while it runs.
import { afterEach, expect, test } from "bun:test";
import type { SessionRecord } from "../../contracts/session-host";
import { removeTemps, tempDir } from "../../bots/tests/fixtures";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { CATCH_UP_PIECE, MossUsageCounter } from "../counter";
import { mossUsageDbPath, UsageLedger, type LedgerRowInput } from "../ledger";

afterEach(removeTemps);

/** Sessions' logs in memory, as the counter sees its host. */
function logs(sessions: Record<string, number>, status = "idle") {
  const all = new Map<string, SessionRecord[]>();
  const taps = new Set<(e: { record: SessionRecord; view: unknown }) => void>();
  const view = (id: string) => ({ id, bot: "alpha", model: "anthropic/claude-sonnet-5-5", status });
  const record = (id: string, body: object): SessionRecord => {
    const log = all.get(id)!;
    const r = { ...body, seq: log.length, sessionId: id, ts: 1_000 + log.length } as unknown as SessionRecord;
    log.push(r);
    return r;
  };
  const turn = (id: string, inputTokens = 10): SessionRecord[] => [
    record(id, { type: "turn_started" }),
    record(id, { type: "driver", event: { type: "agent_text", text: "hello" } }),
    record(id, { type: "turn_ended", end: { reason: "completed", usage: { inputTokens, outputTokens: 1 } } }),
  ];
  for (const [id, turns] of Object.entries(sessions)) { all.set(id, []); for (let i = 0; i < turns; i++) turn(id); }
  const host = {
    list: () => [...all.keys()].map(view),
    length: (id: string) => all.get(id)!.length,
    history: (id: string, o: { afterSeq?: number; limit?: number } = {}) => { const from = (o.afterSeq ?? -1) + 1; return all.get(id)!.slice(from, o.limit === undefined ? undefined : from + o.limit); },
    tap: (fn: (e: { record: SessionRecord; view: unknown }) => void) => { taps.add(fn); return () => { taps.delete(fn); }; },
  } as unknown as DurableSessionHost;
  return { host, turn, live: (id: string, inputTokens?: number) => { for (const r of turn(id, inputTokens)) for (const fn of taps) fn({ record: r, view: view(id) }); } };
}

/** A ledger that counts its transactions. */
class Counted extends UsageLedger {
  writes = 0;
  override add(rows: readonly LedgerRowInput[], ...cursors: Parameters<UsageLedger["add"]> extends [unknown, ...infer C] ? C : never) {
    this.writes++;
    return super.add(rows, ...cursors);
  }
}
const ledgerAt = (home: string) => new Counted({ path: mossUsageDbPath(home), computer: "Studio" });

test("5,000 turns of many sessions are caught up in a few transactions, with the loop running in between", async () => {
  const { host } = logs({ long: 3_000, ...Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`s${i}`, 2])) });
  const ledger = ledgerAt(tempDir());
  const counter = new MossUsageCounter({ ledger, host });
  let ran = 0;
  let over = false;
  const tick = () => { ran++; if (!over) setImmediate(tick); };
  setImmediate(tick);
  await counter.start();
  over = true;
  expect(ledger.totals()).toMatchObject({ rows: 5_000, inputTokens: 50_000, outputTokens: 5_000 });
  // Fifteen thousand records: at least this many pieces, and far fewer writes than turns whatever the computer's speed.
  expect(ledger.writes).toBeGreaterThanOrEqual(15_000 / (CATCH_UP_PIECE + 200));
  expect(ledger.writes).toBeLessThan(500);
  expect(ran).toBeGreaterThanOrEqual(ledger.writes - 1);
  // Nothing is left for the next start.
  counter.stop();
  ledger.writes = 0;
  await counter.start();
  expect(ledger.writes).toBe(0);
  ledger.close();
});

test("a turn that ends while its session is still being caught up is counted once, and one of a session already caught up at once", async () => {
  const { host, live } = logs({ first: 1, long: 4_000 });
  const ledger = ledgerAt(tempDir());
  const counter = new MossUsageCounter({ ledger, host });
  const caughtUp = counter.start();
  live("first", 500);
  expect(ledger.totals({ session: "first" })).toMatchObject({ rows: 2, inputTokens: 510 });
  live("long", 700);
  await caughtUp;
  expect(ledger.totals({ session: "long" })).toMatchObject({ rows: 4_001, inputTokens: 40_700 });
  live("long", 900);
  expect(ledger.totals({ session: "long" })).toMatchObject({ rows: 4_002, inputTokens: 41_600 });
  counter.stop();
  ledger.close();
});

test("an ended session that takes a turn while the catch-up runs has it counted", async () => {
  const home = tempDir();
  const l = logs({ long: 4_000, ended: 1 }, "stopped");
  const ledger = ledgerAt(home);
  // `ended` was counted to its end before; `long` never was, and comes first.
  ledger.add([], { session: "ended", seq: 2, ts: 1_002 });
  const counter = new MossUsageCounter({ ledger, host: l.host });
  const caughtUp = counter.start();
  l.live("ended", 33);
  await caughtUp;
  expect(ledger.totals({ session: "ended" })).toMatchObject({ rows: 1, inputTokens: 33 });
  ledger.close();
});

test("a stop in the middle ends the catch-up; the next start counts the rest, once", async () => {
  const { host } = logs({ long: 4_000 });
  const ledger = ledgerAt(tempDir());
  const counter = new MossUsageCounter({ ledger, host });
  const first = counter.start();
  counter.stop();
  await first;
  const part = ledger.totals().rows;
  expect(part).toBeGreaterThan(0);
  expect(part).toBeLessThan(4_000);
  await counter.start();
  expect(ledger.totals().rows).toBe(4_000);
  counter.stop();
  ledger.close();
});

test("a record the ledger refuses costs only itself", async () => {
  const { host } = logs({ a: 3 });
  const warned: string[] = [];
  let n = 0;
  const ledger = ledgerAt(tempDir());
  const counter = new MossUsageCounter({ ledger, host, price: () => (n++ === 1 ? Number.NaN : 0.5), warn: (m) => warned.push(m) });
  await counter.start();
  expect(ledger.totals()).toMatchObject({ rows: 2, costUsd: 1 });
  expect(warned).toEqual([expect.stringContaining("(record 5) wasn't counted")]);
  counter.stop();
  ledger.close();
});
