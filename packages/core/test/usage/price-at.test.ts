// Which moment a price is read at: a past record of another tool at its own time, one of MOSS's turns when it ended.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageDb } from "../../src/usage/db";
import type { UsagePricer } from "../../src/usage/pricing";
import { UsageService } from "../../src/usage/service";
import { priceRecord } from "../../src/usage/sources";

const asked: string[] = [];
const day = (d: Date | undefined): string => d?.toISOString().slice(0, 10) ?? "none";
const pricer = {
  price: (_p: unknown, _m: unknown, _u: unknown, at?: Date) => (asked.push(`price ${day(at)}`), undefined),
  savingsFor: (_p: unknown, _m: unknown, _c: unknown, at?: Date) => (asked.push(`savings ${day(at)}`), 0),
} as unknown as UsagePricer;
const record = { dedupe: "d", at: Date.parse("2026-03-01T12:00:00Z"), model: "m", input: 1, output: 1, cacheRead: 1, cacheWrite: 0 };

test("a past record is priced at its own time, with a price of its own or without", () => {
  asked.length = 0;
  priceRecord(pricer, "codex", record);
  priceRecord(pricer, "codex", { ...record, costUsd: 1 });
  expect(asked).toEqual(["price 2026-03-01", "savings 2026-03-01"]);
});

test("a turn is priced when it ended", () => {
  asked.length = 0;
  const dir = mkdtempSync(join(tmpdir(), "moss-price-at-"));
  const db = new UsageDb(join(dir, "usage.db"));
  try {
    const service = new UsageService({ db, pricer, tracking: () => ({}) as never, now: () => Date.parse("2026-05-02T08:00:00Z") });
    const turn = { model: "p/m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 0 };
    service.recordMossTurn("s1", "code", "a", [turn as never]);
    service.recordMossTurn("s1", "code", "b", [{ ...turn, costUsd: 1, costBasis: "list" } as never]);
    expect(asked).toEqual(["price 2026-05-02", "savings 2026-05-02"]);
  } finally {
    db.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
