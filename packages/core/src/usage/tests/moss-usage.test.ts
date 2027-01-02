// Counting MOSS's own turns (../counter.ts, ../ledger.ts, ../rpc.ts): one row per model per turn, per bot and per
// session, side threads included, counted once even across a restart, and read back through `usage.rows` and
// `usage.summary`.
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERR, USAGE_METHODS, UsageRow } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { SessionRecord } from "../../contracts/session-host";
import { sessionLogPath } from "../../sessions/ids";
import { ALPHA_FOLDER, boot, botManifest, pluginFromFolder, removeTemps, tempDir, writePlugin } from "../../bots/tests/fixtures";
import { MethodError } from "../../bots/rpc";
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";
import { setAccountProvidersSource } from "../../runtime-sdk/account-use";
import { MossUsageCounter } from "../counter";
import { costsNothing } from "../free";
import { mossUsageDbPath, UsageLedger } from "../ledger";
import { usageMethods } from "../rpc";

afterEach(removeTemps);

const user = (text: string) => ({ text, device: "studio0000000000000", sentAt: 1, clientMessageId: `m-${text}` });

async function twoBots(home: string, clock: FakeClock) {
  const root = tempDir();
  const luna = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
  const plugins = [...(await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, ...(await pluginFromFolder(luna)).inputs];
  return boot({ home, clock, plugins });
}

function counterFor(b: Awaited<ReturnType<typeof twoBots>>, changes: number[] = []) {
  const ledger = new UsageLedger({ path: mossUsageDbPath(b.home), computer: "Studio" });
  const counter = new MossUsageCounter({
    ledger, host: b.host, onChange: (since) => changes.push(since),
    price: ({ model, inputTokens, outputTokens }) => (model.startsWith("anthropic/") ? (inputTokens * 3 + outputTokens * 15) / 1_000_000 : undefined),
  });
  counter.start();
  return { ledger, counter };
}

describe("MOSS's usage", () => {
  test("MOSS Cloud, a local server and MOSS's own model cost 0; another provider marked free, and one without a price, have no cost", async () => {
    const row = (id: string, pricingBasis: string, kind: string) => ({ id, pricingBasis, authKinds: [kind] });
    const catalog = { providers: [row("moss-cloud", "free", "custom"), row("ollama-local", "free", "local-none"), row("marked-free", "free", "api-key"), row("account-paid", "token", "custom")], models: [] } as unknown as WinterCatalog;
    setAccountProvidersSource(() => new Set(["moss-cloud", "account-paid"]));
    const b = await twoBots(tempDir(), new FakeClock());
    const ledger = new UsageLedger({ path: mossUsageDbPath(b.home), computer: "Studio" });
    const counter = new MossUsageCounter({ ledger, host: b.host, price: ({ provider }) => (costsNothing(catalog, provider) ? 0 : undefined) });
    try {
      counter.start();
      await b.host.sendUser("b_alpha", user("hello"));
      await flush();
      const alpha = b.drivers.for("b_alpha"), now = Date.now() + 1e12;
      const said = async (model: string, costUsd?: number) => {
        alpha.emit({ type: "turn_usage", model, inputTokens: 100, outputTokens: 10, ...(costUsd === undefined ? {} : { costUsd }) });
        await flush();
        return Object.fromEntries((["model", "source"] as const).flatMap((groupBy) => ledger.summary({ from: 0, to: now, groupBy }).map((g) => [g.key, g.costUsd])));
      };
      expect(await said("moss-cloud/claude-haiku-5-5")).toEqual({ "moss-cloud/claude-haiku-5-5": 0, moss: 0 });
      expect(await said("ollama-local/text")).toMatchObject({ "ollama-local/text": 0, moss: 0 });
      expect(await said("local/small")).toMatchObject({ "local/small": 0, moss: 0 });
      // Beside one nobody has a price for, the whole isn't free.
      expect(await said("marked-free/text")).toMatchObject({ "moss-cloud/claude-haiku-5-5": 0, "marked-free/text": undefined, moss: undefined });
      expect((await said("account-paid/text"))["account-paid/text"]).toBeUndefined();
      // Beside a priced one, the priced sum.
      expect((await said("openai/gpt-6.1-sol", 0.01)).moss).toBe(0.01);
    } finally { counter.stop(); ledger.close(); setAccountProvidersSource(undefined); }
  });

  test("what comes with a plan says so and is no missing price; beside paid use the paid sum stands, beside an unknown price it is not priced", async () => {
    const b = await twoBots(tempDir(), new FakeClock());
    const ledger = new UsageLedger({ path: mossUsageDbPath(b.home), computer: "Studio" });
    const counter = new MossUsageCounter({ ledger, host: b.host, inPlan: ({ provider }) => provider === "codex-oauth" });
    try {
      counter.start();
      await b.host.sendUser("b_alpha", user("hello"));
      await flush();
      const alpha = b.drivers.for("b_alpha"), now = Date.now() + 1e12;
      const said = async (model: string, costUsd?: number) => {
        alpha.emit({ type: "turn_usage", model, inputTokens: 100, outputTokens: 10, ...(costUsd === undefined ? {} : { costUsd }) });
        await flush();
        const [all] = ledger.summary({ from: 0, to: now, groupBy: "source" }), [day] = ledger.summary({ from: 0, to: now, groupBy: "day" });
        expect([day?.costUsd, day?.inPlan]).toEqual([all?.costUsd, all?.inPlan]);
        return [all?.costUsd, all?.inPlan];
      };
      expect(await said("codex-oauth/gpt")).toEqual([undefined, true]);
      // The provider's own word wins over the plan.
      expect(await said("codex-oauth/gpt", 0.25)).toEqual([0.25, undefined]);
      expect(ledger.rows({ since: 0 }).rows.map((r) => [r.costUsd, r.inPlan])).toEqual([[undefined, true], [0.25, undefined]]);
      expect(await said("studio/unknown")).toEqual([0.25, undefined]);
      expect(ledger.summary({ from: 0, to: now, groupBy: "model" }).map((g) => [g.key, g.inPlan])).toEqual([["codex-oauth/gpt", undefined], ["studio/unknown", undefined]]);
    } finally { counter.stop(); ledger.close(); }
  });

  test("what the provider reported of a cost is kept apart in every sum; a row from before says nothing of it", () => {
    const path = mossUsageDbPath(tempDir()), at = Date.UTC(2026, 11, 30, 9);
    const old = new UsageLedger({ path, computer: "Studio", timeZone: "UTC" });
    old.close();
    const file = new Database(path);
    file.exec("ALTER TABLE rows DROP COLUMN reported_usd");
    file.close();
    const ledger = new UsageLedger({ path, computer: "Studio", timeZone: "UTC" });
    try {
      const row = (dedupe: string, model: string, over: object) => ({ dedupe, source: "moss" as const, at, model, session: "b_alpha", inputTokens: 10, outputTokens: 1, ...over });
      ledger.add([row("a", "openrouter/x", { costUsd: 0.5, reportedUsd: 0.5 }), row("b", "openai/y", { costUsd: 0.25 })]);
      const sums = (groupBy: "model" | "day" | "session") => ledger.summary({ from: 0, to: at + 1, groupBy }).map((g) => [g.key, g.costUsd, g.reportedUsd]);
      expect(sums("model")).toEqual([["openai/y", 0.25, undefined], ["openrouter/x", 0.5, 0.5]]);
      expect(sums("day")).toEqual([["2026-12-30", 0.75, 0.5]]);
      expect(sums("session")).toEqual([["b_alpha", 0.75, 0.5]]);
      expect(ledger.rows({ since: 0 }).rows.map((r) => r.reportedUsd)).toEqual([0.5, undefined]);
      expect(() => ledger.add([row("c", "openai/y", { costUsd: 0.1, reportedUsd: 0.2 })])).toThrow();
    } finally { ledger.close(); }
  });

  test("each turn counts per model, per bot and per session, side threads under their bot", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const b = await twoBots(home, clock);
    const changes: number[] = [];
    const { ledger, counter } = counterFor(b, changes);

    // Alpha: a turn on two models, as the runtime reports it.
    await b.host.sendUser("b_alpha", user("plan the trip"));
    await flush();
    const alpha = b.drivers.for("b_alpha");
    alpha.emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: 1_000, outputTokens: 200, cacheReadTokens: 50_000 });
    alpha.emit({ type: "turn_usage", model: "openai/gpt-6.1-sol", provider: "openai", inputTokens: 300, outputTokens: 40, costUsd: 0.01 });
    alpha.end({ text: "Here's a plan.", usage: { inputTokens: 1_300, outputTokens: 240 } });
    await flush();
    // Luna: a turn with only the turn's own usage, under the session's model.
    clock.advance(60_000);
    await b.host.sendUser("b_luna", user("hi"));
    await flush();
    b.drivers.for("b_luna").end({ text: "hey", usage: { inputTokens: 80, outputTokens: 5 } });
    await flush();
    // A routine's side thread of Alpha's.
    const run = b.bots.runSideThread("alpha", { routine: "r_1", name: "Check", text: "Check things." });
    await flush();
    const side = b.drivers.made.at(-1)!;
    side.driver.emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: 500, outputTokens: 60 });
    side.driver.end({ text: "All fine." });
    await run;

    expect(ledger.totals({ bot: "alpha" })).toMatchObject({ rows: 3, inputTokens: 1_800, outputTokens: 300, cacheReadTokens: 50_000 });
    expect(ledger.totals({ session: "b_alpha" })).toMatchObject({ rows: 2, inputTokens: 1_300, outputTokens: 240 });
    expect(ledger.totals({ session: side.ctx.sessionId })).toMatchObject({ rows: 1, inputTokens: 500, outputTokens: 60 });
    expect(ledger.totals({ bot: "luna" })).toMatchObject({ rows: 1, inputTokens: 80, outputTokens: 5 });
    const rows = ledger.rows({ since: 0 }).rows;
    for (const r of rows) UsageRow.parse(r);
    const db = `Studio:${ledger.database}`;
    expect(rows.map((r) => [r.id, r.bot, r.session, r.model, r.provider])).toEqual([
      [`${db}:1`, "alpha", "b_alpha", "anthropic/claude-sonnet-5-5", "anthropic"],
      [`${db}:2`, "alpha", "b_alpha", "openai/gpt-6.1-sol", "openai"],
      [`${db}:3`, "luna", "b_luna", "fireworks/kimi-k3", "fireworks"],
      [`${db}:4`, "alpha", side.ctx.sessionId, "anthropic/claude-sonnet-5-5", "anthropic"],
    ]);
    // The runtime's own price stands; the rest are priced from the catalog where it can.
    expect(rows[0]!.costUsd).toBeCloseTo((1_000 * 3 + 200 * 15) / 1_000_000, 10);
    expect(rows[1]!.costUsd).toBe(0.01);
    expect(rows[2]!.costUsd).toBeUndefined();
    expect(changes.length).toBeGreaterThan(0);
    expect(ledger.summary({ from: 0, to: clock.now() + 1, groupBy: "bot" }).map((g) => [g.key, g.inputTokens])).toEqual([["alpha", 1_800], ["luna", 80]]);
    expect(ledger.summary({ from: 0, to: clock.now() + 1, groupBy: "session", bot: "alpha" }).map((g) => g.key).sort()).toEqual(["b_alpha", side.ctx.sessionId].sort());
    counter.stop();
    ledger.close();
    await b.shutdown();
  });

  test("a turn that ended while nothing was counting is counted on the next start, once", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const b = await twoBots(home, clock);
    const { ledger, counter } = counterFor(b);
    counter.stop();
    await b.host.sendUser("b_alpha", user("hi"));
    await flush();
    b.drivers.for("b_alpha").emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: 10, outputTokens: 2 });
    b.drivers.for("b_alpha").end({ usage: { inputTokens: 10, outputTokens: 2 } });
    await flush();
    expect(ledger.totals().rows).toBe(0);
    ledger.close();
    await b.shutdown();

    const again = await twoBots(home, clock);
    const second = counterFor(again);
    expect(second.ledger.totals()).toMatchObject({ rows: 1, inputTokens: 10, outputTokens: 2 });
    second.counter.stop();
    second.counter.start();
    expect(second.ledger.totals().rows).toBe(1);
    expect(second.ledger.cursor("b_alpha")?.seq).toBeGreaterThan(0);
    second.counter.stop();
    second.ledger.close();
    await again.shutdown();
  });

  test("a log cut back by a repair, then written again, is counted again from its start, without counting twice", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const b = await twoBots(home, clock);
    const { ledger, counter } = counterFor(b);
    for (const n of [10, 20]) {
      await b.host.sendUser("b_alpha", user(`turn ${n}`));
      await flush();
      b.drivers.for("b_alpha").emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: n, outputTokens: 1 });
      b.drivers.for("b_alpha").end();
      await flush();
    }
    expect(ledger.totals({ session: "b_alpha" })).toMatchObject({ rows: 2, inputTokens: 30 });
    counter.stop();
    ledger.close();
    await b.shutdown();
    // A repair cuts the log back after the first turn (a bad tail), and a turn runs before the counter starts again.
    const path = sessionLogPath(home, "alpha", "b_alpha");
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    const firstEnd = lines.findIndex((l) => (JSON.parse(l) as SessionRecord).type === "turn_ended");
    writeFileSync(path, `${lines.slice(0, firstEnd + 1).join("\n")}\nnot a record\n`);
    clock.advance(1_000);
    const again = await twoBots(home, clock);
    await again.host.sendUser("b_alpha", user("turn 30"));
    await flush();
    again.drivers.for("b_alpha").emit({ type: "turn_usage", model: "anthropic/claude-sonnet-5-5", inputTokens: 30, outputTokens: 1 });
    again.drivers.for("b_alpha").end();
    await flush();
    const second = counterFor(again);
    expect(second.ledger.totals({ session: "b_alpha" })).toMatchObject({ rows: 3, inputTokens: 60 });
    second.counter.stop();
    second.ledger.close();
    await again.shutdown();
  });

  test("usage.rows pages with a cursor and filters by bot and session; usage.summary groups", async () => {
    const home = tempDir();
    const ledger = new UsageLedger({ path: mossUsageDbPath(home), computer: "Studio", timeZone: "UTC" });
    ledger.add(Array.from({ length: 5 }, (_, i) => ({
      dedupe: `s:${i}`, source: "moss" as const, at: 1_781_270_000_000 + i * 86_400_000, bot: i % 2 === 0 ? "alpha" : "pack/luna",
      session: i % 2 === 0 ? "b_alpha" : "b_pack--luna", model: "anthropic/claude-sonnet-5-5", inputTokens: 10 * (i + 1), outputTokens: i,
    })));
    const methods = usageMethods({ ledger, computer: () => "Studio" });
    const ctx = { caller: { kind: "user", client: "app" } as const };
    const first = USAGE_METHODS.usageRows.result.parse(await methods["usage.rows"]!({ since: 0, limit: 2 }, ctx));
    const db = `Studio:${ledger.database}`;
    expect(first.rows.map((r) => r.id)).toEqual([`${db}:1`, `${db}:2`]);
    const second = USAGE_METHODS.usageRows.result.parse(await methods["usage.rows"]!({ since: 0, limit: 2, cursor: first.next }, ctx));
    expect(second.rows.map((r) => r.id)).toEqual([`${db}:3`, `${db}:4`]);
    const luna = USAGE_METHODS.usageRows.result.parse(await methods["usage.rows"]!({ since: 0, bot: "pack/luna" }, ctx));
    expect(luna.rows.map((r) => r.session)).toEqual(["b_pack--luna", "b_pack--luna"]);
    expect(luna.next).toBeUndefined();
    const days = USAGE_METHODS.usageSummary.result.parse(await methods["usage.summary"]!({ from: 0, to: 2_000_000_000_000, groupBy: "day" }, ctx));
    expect(days.groups.map((g) => g.key)).toEqual(["2026-06-12", "2026-06-13", "2026-06-14", "2026-06-15", "2026-06-16"]);
    const bySession = USAGE_METHODS.usageSummary.result.parse(await methods["usage.summary"]!({ from: 0, to: 2_000_000_000_000, groupBy: "session" }, ctx));
    expect(bySession.groups).toEqual([{ key: "b_alpha", inputTokens: 90, outputTokens: 6 }, { key: "b_pack--luna", inputTokens: 60, outputTokens: 4 }]);
    const bad = await methods["usage.rows"]!({ since: 0, cursor: "nope" }, ctx).catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(MethodError);
    expect((bad as MethodError).code).toBe(ERR.INVALID_PARAMS);
    // Another environment's is asked for there (links/one-door.ts): what comes here is this one's, or names none of the person's.
    expect(((await methods["usage.summary"]!({ from: 0, to: 2_000_000_000_000, groupBy: "day", computer: "studio" }, ctx)) as { groups: unknown[] }).groups.length).toBeGreaterThan(0);
    for (const [name, params] of [["usage.summary", { from: 0, to: 1, groupBy: "day" }], ["usage.rows", { since: 0 }]] as const) expect(((await methods[name]!({ ...params, computer: "Nowhere" }, ctx).catch((e: unknown) => e)) as Error).message).toBe("There's no environment called Nowhere among yours.");
    expect(((await methods["usage.summary"]!({ from: 0, to: 1, groupBy: "planet" }, ctx).catch((e: unknown) => e)) as MethodError).code).toBe(ERR.INVALID_PARAMS);
    ledger.close();
  });

  test("what was written to a model's cache counts as input in the totals, by day and by model; what was read again from it doesn't", () => {
    const ledger = new UsageLedger({ path: mossUsageDbPath(tempDir()), computer: "Studio", timeZone: "UTC" });
    const at = Date.UTC(2026, 11, 26, 12);
    ledger.add([
      { dedupe: "gpt", source: "moss", at, model: "openai/gpt-6.2-sol", inputTokens: 1_000, outputTokens: 10, cacheReadTokens: 4_000, cacheWriteTokens: 7_000 },
      { dedupe: "none", source: "moss", at, model: "xai/grok-4.7", inputTokens: 500, outputTokens: 5 },
    ]);
    const summary = (groupBy: "model" | "day") => ledger.summary({ from: 0, to: at + 1, groupBy }).map((g) => [g.key, g.inputTokens]);
    expect(summary("model")).toEqual([["openai/gpt-6.2-sol", 8_000], ["xai/grok-4.7", 500]]);
    expect(summary("day")).toEqual([["2026-12-26", 8_500]]);
    expect(ledger.rows({ since: 0 }).rows[0]).toMatchObject({ inputTokens: 1_000, cacheReadTokens: 4_000, cacheWriteTokens: 7_000 });
    ledger.close();
  });

  test("days are the user's own: the same rows fall on other dates in another time zone", () => {
    const path = mossUsageDbPath(tempDir());
    const utc = new UsageLedger({ path, computer: "Studio", timeZone: "UTC" });
    // 22:30 UTC on June 12, and 04:10 UTC on June 13.
    utc.add([
      { dedupe: "a", source: "moss", at: Date.UTC(2026, 5, 12, 22, 30), inputTokens: 1, outputTokens: 0 },
      { dedupe: "b", source: "moss", at: Date.UTC(2026, 5, 13, 4, 10), inputTokens: 2, outputTokens: 0 },
    ]);
    const day = (l: UsageLedger) => l.summary({ from: 0, to: Date.UTC(2027, 0, 1), groupBy: "day" }).map((g) => [g.key, g.inputTokens]);
    expect(day(utc)).toEqual([["2026-06-12", 1], ["2026-06-13", 2]]);
    const database = utc.database;
    utc.close();
    const kolkata = new UsageLedger({ path, computer: "Studio", timeZone: "Asia/Kolkata" });
    expect(day(kolkata)).toEqual([["2026-06-13", 3]]);
    const losAngeles = new UsageLedger({ path, computer: "Studio", timeZone: "America/Los_Angeles" });
    expect(day(losAngeles)).toEqual([["2026-06-12", 3]]);
    // The one who asks says whose days: another zone than the environment's own, and a name that is none is refused.
    const asked = (timeZone?: string) => losAngeles.summary({ from: 0, to: Date.UTC(2027, 0, 1), groupBy: "day", ...(timeZone === undefined ? {} : { timeZone }) }).map((g) => [g.key, g.inputTokens]);
    expect([asked("Asia/Kolkata"), asked()]).toEqual([[["2026-06-13", 3]], [["2026-06-12", 3]]]);
    expect(() => asked("Nowhere/Town")).toThrow("no time zone's name");
    // The file keeps its id; a new file gets another, so its row ids never repeat the old ones.
    expect(kolkata.database).toBe(database);
    const fresh = new UsageLedger({ path: mossUsageDbPath(tempDir()), computer: "Studio" });
    expect(fresh.database).not.toBe(database);
    for (const l of [kolkata, losAngeles, fresh]) l.close();
  });

  test("a day the clocks change on is one day, with its 23 or its 25 hours", () => {
    const ledger = new UsageLedger({ path: mossUsageDbPath(tempDir()), computer: "Studio", timeZone: "UTC" });
    const hours = (from: string, n: number) => Array.from({ length: n }, (_, i) => ({ dedupe: `${from}:${i}`, source: "moss" as const, at: Date.parse(from) + i * 3_600_000, inputTokens: 1, outputTokens: 0 }));
    ledger.add([...hours("2026-03-28T00:00:00+01:00", 71), ...hours("2026-10-24T00:00:00+02:00", 73)]);
    expect(ledger.summary({ from: 0, to: Date.UTC(2027, 0, 1), groupBy: "day", timeZone: "Europe/Berlin" }).map((g) => [g.key, g.inputTokens])).toEqual([
      ["2026-03-28", 24], ["2026-03-29", 23], ["2026-03-30", 24], ["2026-10-24", 24], ["2026-10-25", 25], ["2026-10-26", 24]]);
    ledger.close();
  });

  test("a row is never counted twice, and bad numbers are refused", () => {
    const ledger = new UsageLedger({ path: mossUsageDbPath(tempDir()), computer: "Studio" });
    const row = { dedupe: "s:1:5", source: "moss" as const, at: 5, inputTokens: 1, outputTokens: 1 };
    expect(ledger.add([row])).toHaveLength(1);
    expect(ledger.add([row])).toHaveLength(0);
    expect(() => ledger.add([{ ...row, dedupe: "s:2", inputTokens: -1 }])).toThrow();
    expect(() => ledger.add([{ ...row, dedupe: "s:3", costUsd: Number.NaN }])).toThrow();
    expect(ledger.totals().rows).toBe(1);
    ledger.close();
  });

  test("a turn is added without waiting for the drive, which gets it right after; one a power cut took is counted again from its log, once", async () => {
    const home = tempDir();
    const b = await twoBots(home, new FakeClock());
    const { ledger, counter } = counterFor(b);
    const say = async (text: string) => {
      await b.host.sendUser("b_alpha", user(text));
      await flush();
      b.drivers.for("b_alpha").end({ text: "ok", usage: { inputTokens: 100, outputTokens: 10 } });
      await flush();
    };
    const path = mossUsageDbPath(home);
    const keep = (to: string) => { for (const x of ["", "-wal"]) copyFileSync(`${path}${x}`, `${to}${x}`); return to; };
    await say("one");
    await b.host.settled("b_alpha");
    await ledger.flushed();
    const before = keep(join(tempDir(), "before.db"));
    await say("two");
    await b.host.settled("b_alpha");
    await ledger.flushed();
    const after = keep(join(tempDir(), "after.db"));
    const read = async (db: string) => {
      const l = new UsageLedger({ path: db, computer: "Studio" });
      const had = l.totals().rows, c = new MossUsageCounter({ ledger: l, host: b.host });
      await c.start();
      try { return [had, l.totals().rows, l.totals().inputTokens]; } finally { c.stop(); l.close(); }
    };
    expect([await read(after), await read(before)]).toEqual([[2, 2, 200], [1, 2, 200]]);
    counter.stop();
    ledger.close();
    await b.host.close();
  });
});

test("a ledger from before the bots' own work is counted on: its rows stay, new ones may say that a bot did it by itself", () => {
  const path = mossUsageDbPath(tempDir());
  const row = (n: number, kind?: "own") => ({ dedupe: `r${n}`, source: "moss" as const, at: n, bot: "nova", inputTokens: 10, outputTokens: 1, ...(kind === undefined ? {} : { kind }) });
  const before = new UsageLedger({ path, computer: "Studio" });
  before.add([row(1)]);
  before.close();
  const old = new Database(path);
  old.exec("ALTER TABLE rows DROP COLUMN kind");
  old.close();
  const now = new UsageLedger({ path, computer: "Studio" });
  now.add([row(2, "own")]);
  expect(now.rows({ since: 0 }).rows.map((r) => r.kind)).toEqual([undefined, "own"]);
  now.close();
});

test("a day with free use at one hour and use of a model nobody has a price for at another isn't told as free", () => {
  const ledger = new UsageLedger({ path: join(tempDir(), "moss.db"), computer: "Studio", timeZone: "UTC" });
  try {
    const at = (day: number, hour: number) => Date.UTC(2026, 10, day, hour);
    const row = (n: number, when: number, model: string, costUsd?: number) => ({ dedupe: `r${n}`, source: "moss" as const, at: when, model, inputTokens: 100, outputTokens: 10, ...(costUsd === undefined ? {} : { costUsd }) });
    ledger.add([row(1, at(4, 9), "local/small", 0), row(2, at(4, 15), "someone/text"), row(3, at(5, 9), "local/small", 0), row(4, at(5, 15), "local/small", 0), row(5, at(6, 9), "someone/text"), row(6, at(6, 15), "paid/text", 0.5)]);
    const days = ledger.summary({ from: 0, to: at(9, 0), groupBy: "day" });
    expect(days.map((d) => [d.key, d.inputTokens, d.costUsd])).toEqual([["2026-11-04", 200, undefined], ["2026-11-05", 200, 0], ["2026-11-06", 200, 0.5]]);
  } finally { ledger.close(); }
});

test("a day's sums across midnight and the clock's change are the person's own, and add up to the whole", () => {
  const ledger = new UsageLedger({ path: join(tempDir(), "moss.db"), computer: "Studio" });
  try {
    // Berlin's clocks go back at 03:00 on October 25: that day has 25 hours.
    const times = ["2026-10-24T23:59:59+02:00", "2026-10-25T00:00:00+02:00", "2026-10-25T02:30:00+02:00", "2026-10-25T02:30:00+01:00", "2026-10-25T23:59:59+01:00", "2026-10-26T00:00:00+01:00"].map((t) => Date.parse(t));
    ledger.add(times.map((at, n) => ({ dedupe: `r${n}`, source: "moss" as const, at, model: "a/b", inputTokens: 10 ** n, outputTokens: 0, cacheReadTokens: 5, cacheWriteTokens: 0, costUsd: 1 })));
    const days = ledger.summary({ from: 0, to: times.at(-1)! + 1, groupBy: "day", timeZone: "Europe/Berlin" });
    expect(days.map((d) => [d.key, d.inputTokens, d.costUsd])).toEqual([["2026-10-24", 1, 1], ["2026-10-25", 11_110, 4], ["2026-10-26", 100_000, 1]]);
  } finally { ledger.close(); }
});
