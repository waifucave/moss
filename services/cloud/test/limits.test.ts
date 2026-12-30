// The day's allowance, the ceilings for everybody, and answers that end early. The prices are the real ones: 100 tokens of new input are 10,000 billionths
// of a dollar, 100 of output 50,000.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import { b64u, sha256, utf8 } from "../../shared/encoding";
import { ERASED_KEEP_MS, type AccountUseDO } from "../src/account-do";
import type { AllUseDO } from "../src/all-do";
import { dayCeiling, dayOf, daysLeft, inputCostOf, monthOf, nextDay, nextMonth, outputCostOf, shareOf, type Prices } from "../src/money";
import cloud from "../src/index";
import { reckoned } from "../src/stream";
import { accountToken, counts, errorOf, forget, ORIGIN, plan, said, service, turn, uniqueAccount, upstream } from "./helpers";

beforeEach(forget);
const objectOf = async (account: string) => env.USE.getByName(b64u(await sha256(utf8(`cloud-account|${account}`))));
const spentBy = async (account: string): Promise<number> => runInDurableObject(await objectOf(account), (_i: AccountUseDO, s) => s.storage.sql.exec<{ n: number | null }>("SELECT SUM(spent) AS n FROM days").one().n ?? 0);
const heldBy = async (account: string): Promise<number> => runInDurableObject(await objectOf(account), (_i: AccountUseDO, s) => s.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM holds").one().n);
const DOLLAR = 1_000_000_000;
/** An answer that costs a hundredth of a dollar. */
const CENT = { input: 0, output: 20_000 };

describe("a person's day", () => {
  it("counts what the upstream says it used, input it had read already at its own price, over all the account's devices", async () => {
    const account = uniqueAccount(), s = service();
    await plan({ usage: { input: 200, write: 500, writeHour: 300, cached: 9_000, output: 100 } }, { usage: { input: 10_000, output: 100 } }, { usage: { input: 1_000, cached: 99_001, output: 100 } });
    const t = await accountToken({ account, device: "studio" });
    await s.ask(t);
    expect(await spentBy(account)).toBe(200 * 100 + 500 * 125 + 300 * 200 + 9_000 * 10 + 100 * 500);
    await s.ask(await accountToken({ account, device: "phone" }));
    expect(await spentBy(account)).toBe(282_500 + 10_000 * 100 + 100 * 500);
    const day = await s.allowance(await accountToken({ account }));
    expect(day).toEqual({ model: "claude-haiku-5-5", usedPercent: 0.9, resetsAt: nextDay(Date.now()), reduced: false });
    // Longer than 100,000 after all, what was read before counted in: five times as much, all of it.
    await s.ask(t);
    expect(await spentBy(account)).toBe(1_332_500 + 5 * (1_000 * 100 + 99_001 * 10 + 100 * 500));
  });

  it("ends when it is used up: a refusal the runtime doesn't repeat, with when it is new, and another person goes on", async () => {
    const account = uniqueAccount(), s = service({ DAY_PER_PERSON: "0.02" }), t = await accountToken({ account });
    await plan({ usage: CENT }, { usage: CENT });
    expect((await s.ask(t)).status).toBe(200);
    expect((await s.ask(t)).status).toBe(200);
    expect((await s.allowance(t)).usedPercent).toBe(100);
    const r = await s.ask(t);
    expect([r.status, errorOf(r).code]).toEqual([429, "usage_limit_reached"]);
    const until = (nextDay(Date.now()) - Date.now()) / 1000;
    expect(Math.abs(errorOf(r).resets_in_seconds! - until)).toBeLessThan(3);
    expect(errorOf(r).message).toBe("Your free use of MOSS Cloud is used up for today.");
    // No amount of money in anything a person's MOSS is told.
    expect(r.text).not.toMatch(/\$|dollar/i);
    expect((await upstream()).sent).toHaveLength(2);
    expect((await s.ask(await accountToken({ account: uniqueAccount() }))).status).toBe(200);
  });

  it("holds for requests at the same moment: of twelve with room for two more answers, never more than that room and the one that filled it", async () => {
    const account = uniqueAccount(), s = service({ DAY_PER_PERSON: "0.03", REQUESTS_AT_ONCE: "20" }), t = await accountToken({ account });
    await plan(...Array.from({ length: 13 }, () => ({ usage: CENT, pauseMs: 5 })));
    await s.ask(t);
    const all = await Promise.all(Array.from({ length: 12 }, () => s.ask(t)));
    const answered = all.filter((r) => r.status === 200).length;
    expect(answered).toBeGreaterThan(0);
    for (const r of all) if (r.status !== 200) expect(["rate_limited", "usage_limit_reached"]).toContain(errorOf(r).code);
    expect(await spentBy(account)).toBe((answered + 1) * CENT.output * 500);
    expect(await heldBy(account)).toBe(0);
    // Each sets 0.0082 dollars and more aside, so no more than three fit into the two hundredths that were left.
    expect(answered).toBeLessThanOrEqual(3);
  });

  it("takes only so many at once and a minute; the others are asked again in a moment", async () => {
    const s = service({ REQUESTS_AT_ONCE: "2" }), t = await accountToken({ account: uniqueAccount() });
    await plan(...Array.from({ length: 5 }, () => ({ pauseMs: 20 })));
    const at = await Promise.all(Array.from({ length: 5 }, () => s.ask(t)));
    const over = at.filter((r) => r.status === 429);
    expect(over.length).toBeGreaterThan(0);
    for (const r of over) { expect(errorOf(r).code).toBe("rate_limited"); expect(Number(r.headers.get("retry-after"))).toBeLessThanOrEqual(5); }
    const m = service({ REQUESTS_PER_MINUTE: "3" }), u = await accountToken({ account: uniqueAccount() });
    for (let i = 0; i < 3; i++) expect((await m.ask(u)).status).toBe(200);
    const r = await m.ask(u);
    expect([r.status, errorOf(r).code]).toEqual([429, "rate_limited"]);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(50);
  });

  it("lets a turn that is in the middle of its tools go a little further, and no further than that", async () => {
    const s = service({ DAY_PER_PERSON: "0.01", TURN_GRACE: "0.01" }), t = await accountToken({ account: uniqueAccount() });
    const middle = { messages: [{ role: "user", content: "go" }, { role: "assistant", content: [{ type: "tool_use", id: "c", name: "Read", input: {} }] }, { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "done" }] }] };
    await plan({ usage: CENT }, { usage: CENT });
    expect((await s.ask(t)).status).toBe(200);
    expect(errorOf(await s.ask(t)).code).toBe("usage_limit_reached");
    expect((await s.ask(t, middle)).status).toBe(200);
    expect(errorOf(await s.ask(t, middle)).code).toBe("usage_limit_reached");
  });
});

describe("everybody together", () => {
  it("releases both reservations when a store loses its reply before the model is contacted", async () => {
    for (const failed of ["all", "account"]) {
      const account = uniqueAccount(), s = service(), all = s.all(), own = await objectOf(account);
      let first = true;
      if (failed === "all") {
        s.env.ALL = { getByName: () => {
          if (!first) return all;
          first = false;
          return { async take(...args: Parameters<AllUseDO["take"]>) {
            await all.take(...args);
            throw new Error("reply lost");
          } };
        } } as unknown as typeof env.ALL;
      } else {
        s.env.USE = { getByName: () => {
          if (!first) return own;
          first = false;
          return { async begin(...args: Parameters<AccountUseDO["begin"]>) {
            await own.begin(...args);
            throw new Error("reply lost");
          } };
        } } as unknown as typeof env.USE;
      }
      const r = await s.ask(await accountToken({ account }));
      expect(r.status).toBeGreaterThanOrEqual(500);
      expect((await upstream()).sent).toHaveLength(0);
      expect((await s.status()).running.heldDollars).toBe(0);
      expect(await heldBy(account)).toBe(0);
    }
  });

  it("never passes the month's ceiling, however many ask at the same moment, and says when it goes on", async () => {
    const s = service({ MONTH_FOR_ALL: "0.05", DAY_SPREAD: "40" });
    // Each writes nearly as much as it was allowed.
    await plan(...Array.from({ length: 20 }, () => ({ usage: { input: 0, output: 16_000 }, pauseMs: 5 })));
    const people = await Promise.all(Array.from({ length: 20 }, () => accountToken({ account: uniqueAccount() })));
    const all = await Promise.all(people.map((t) => s.ask(t)));
    expect(all.some((r) => r.status === 200)).toBe(true);
    // Those that had to wait ask again, one after the other, until the month is used up.
    let last = all[0]!;
    for (const t of people) last = await s.ask(t);
    const o = await s.status();
    expect(o.month.usedDollars).toBeLessThanOrEqual(0.05);
    expect(o.month.warning).toBe(true);
    expect([last.status, errorOf(last).code]).toEqual([429, "usage_limit_exceeded"]);
    expect(errorOf(last).message).toContain("used up for this month, by everybody together");
    expect(Math.abs(errorOf(last).resets_in_seconds! - (nextMonth(Date.now(), 1) - Date.now()) / 1000)).toBeLessThan(3);
  });

  it("has a day's ceiling that follows from what is left of the month, so one busy day doesn't eat it", async () => {
    expect(dayCeiling(180 * DOLLAR, 31, 1.5) / DOLLAR).toBeCloseTo(8.71, 3);
    // Every day used up: there is something for each, to the last.
    let left = 180 * DOLLAR;
    for (let days = 31; days >= 1; days--) {
      const today = dayCeiling(left, days, 1.5);
      expect(today).toBeGreaterThan(0.5 * DOLLAR);
      left -= today;
    }
    expect(left).toBe(0);
    const days = daysLeft(Date.now(), 1);
    if (days === 1) return; // On a month's last day the day's ceiling is the month's.
    const s = service({ MONTH_FOR_ALL: String(0.02 * days), DAY_SPREAD: "1", DAY_PER_PERSON: "0.05" });
    await plan({ usage: CENT });
    expect((await s.ask(await accountToken({ account: uniqueAccount() }))).status).toBe(200);
    await plan({ usage: CENT });
    let r = await s.ask(await accountToken({ account: uniqueAccount() }));
    if (r.status === 200) r = await s.ask(await accountToken({ account: uniqueAccount() }));
    expect(errorOf(r).code).toBe("usage_limit_exceeded");
    expect(errorOf(r).message).toContain("used up for today, by everybody together");
    expect(Math.abs(errorOf(r).resets_in_seconds! - (nextDay(Date.now()) - Date.now()) / 1000)).toBeLessThan(3);
  });

  it("gives each one less when many come, rather than all of it to the first ones, and says so", async () => {
    const of = (people: number) => shareOf({ ceiling: 8.71 * DOLLAR, people, spread: 2, most: 0.15 * DOLLAR, least: 0.03 * DOLLAR }) / DOLLAR;
    expect([1, 116, 200, 400, 1000].map((n) => Math.round(of(n) * 1000) / 1000)).toEqual([0.15, 0.15, 0.087, 0.044, 0.03]);
    // Yesterday's people are expected again: the first of a day has the smaller share already.
    const s = service(), t = await accountToken({ account: uniqueAccount() });
    await runInDurableObject(s.all(), (_i: AllUseDO, state) => void state.storage.sql.exec("INSERT INTO days (day, spent, people, requests) VALUES (?, 0, 100000, 100000)", dayOf(Date.now() - 86_400_000)));
    await plan({ usage: { input: 0, output: 60_000 } });
    expect((await s.ask(t)).status).toBe(200);
    expect(await s.allowance(t)).toMatchObject({ usedPercent: 100, reduced: true });
    expect(errorOf(await s.ask(t)).message).toBe("Your free use of MOSS Cloud is used up for today. It is smaller today because many people use it.");
  });
});

describe("the month", () => {
  it("begins on the day that is set, the upstream's own, and the days before it belong to the one before", async () => {
    const at = (iso: string) => Date.parse(iso);
    expect([monthOf(at("2026-12-24T12:00:00Z"), 14), monthOf(at("2026-12-13T23:59:59Z"), 14), monthOf(at("2027-01-01T00:00:00Z"), 14), monthOf(at("2026-12-24T12:00:00Z"), 1)]).toEqual(["2026-12-14", "2026-11-14", "2026-12-14", "2026-12-01"]);
    expect([nextMonth(at("2026-12-24T12:00:00Z"), 14), nextMonth(at("2026-12-13T12:00:00Z"), 14)].map((t) => new Date(t).toISOString())).toEqual(["2027-01-14T00:00:00.000Z", "2026-12-14T00:00:00.000Z"]);
    expect([daysLeft(at("2026-12-14T00:00:00Z"), 14), daysLeft(at("2027-01-13T23:00:00Z"), 14)]).toEqual([31, 1]);
    // What was used the day before it began doesn't count; the day itself does.
    const from = Math.min(28, new Date().getUTCDate()), first = Date.parse(`${monthOf(Date.now(), from)}T00:00:00Z`);
    const s = service({ MONTH_STARTS_ON: String(from) });
    await runInDurableObject(s.all(), (_i: AllUseDO, state) => { for (const [d, n] of [[first - 86_400_000, 5], [first, 3]] as const) state.storage.sql.exec("INSERT INTO days (day, spent, people, requests) VALUES (?, ?, 1, 1)", dayOf(d), n * DOLLAR); });
    expect((await s.status()).month).toMatchObject({ usedDollars: 3, ceilingDollars: 180, newAt: new Date(nextMonth(Date.now(), from)).toISOString() });
  });
});

describe("how many people came", () => {
  it("counts a person with their first answer of the day: a request that was refused before it doesn't, two at the same moment count once", async () => {
    const s = service(), t = await accountToken({ account: uniqueAccount() }), u = await accountToken({ account: uniqueAccount() });
    await plan({ status: 500 });
    expect((await s.ask(t)).status).toBe(502);
    expect((await s.status()).day).toMatchObject({ people: 0, requests: 0 });
    await s.ask(t);
    expect((await s.status()).day).toMatchObject({ people: 1, requests: 1 });
    await s.ask(t);
    await plan({ pauseMs: 5 }, { pauseMs: 5 });
    await Promise.all([s.ask(u), s.ask(u)]);
    expect((await s.status()).day).toMatchObject({ people: 2, requests: 4 });
  });
});

describe("an answer that ends early", () => {
  it("that hasn't begun when it is given up counts what it was asked, as reckoned; an upstream that isn't reached counts nothing", async () => {
    const account = uniqueAccount(), s = service({ MAX_SECONDS: "1" }), t = await accountToken({ account });
    await plan({ waitMs: 3_000 });
    const r = await s.ask(t, turn("x".repeat(3_000)));
    expect([r.status, errorOf(r).message]).toEqual([502, "The model took too long to answer."]);
    expect(await spentBy(account)).toBeGreaterThanOrEqual(1_000 * 125);
    expect((await s.status()).lastRequests).toMatchObject({ count: 1, withoutUsage: 1 });
    const other = uniqueAccount(), away = service({ UPSTREAM_URL: "https://nobody.invalid" });
    expect((await away.ask(await accountToken({ account: other }))).status).toBeGreaterThanOrEqual(500);
    expect(await spentBy(other)).toBe(0);
    expect(await heldBy(account) + await heldBy(other)).toBe(0);
  });

  it("is counted by what went through, never nothing: cut, failed on the way, or without a word on its use", async () => {
    for (const broken of [{ text: ["one two three", " four"], breaks: "cut" as const }, { text: ["one two three", " four"], breaks: "error-frame" as const, body: "what the person wrote" }, { text: ["one two three", " four"], usage: null }]) {
      const account = uniqueAccount(), s = service();
      await plan(broken);
      const r = await s.ask(await accountToken({ account }));
      expect(said(r)).toBe("one two three four");
      expect(r.text).not.toContain("what the person wrote");
      if ("breaks" in broken) expect(r.text).toContain('"type":"api_error"');
      expect(await spentBy(account)).toBeGreaterThan(6 * 500);
      expect(await heldBy(account)).toBe(0);
      const { lastRequests } = await s.status();
      expect(lastRequests).toMatchObject({ count: 1, withoutUsage: 1 });
      expect(lastRequests.each[0]).toMatchObject({ counted: "reckoned here", whole: !("breaks" in broken) });
    }
  });

  it("that the person stopped is ended at the upstream too, and counted at what this account's input usually costs", async () => {
    const account = uniqueAccount(), s = service(), t = await accountToken({ account });
    // An answer before it, nearly all of whose input was read already.
    await plan({ usage: { input: 0, cached: 10_000, output: 0 } }, { usage: null, text: Array.from({ length: 200 }, () => "word "), pauseMs: 10 });
    await s.ask(t);
    const before = await spentBy(account);
    const waits: Promise<unknown>[] = [];
    const res = await cloud.fetch(new Request(`${ORIGIN}/v1/messages`, { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify(turn("x".repeat(30_000))) }), s.env, { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext);
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await Promise.all(waits);
    const cost = (await spentBy(account)) - before;
    // About 10,000 tokens at the cached price, not at 125 each, and what it wrote in that moment.
    expect(cost).toBeGreaterThan(10_000 * 10);
    expect(cost).toBeLessThan(10_000 * 60);
    expect(await heldBy(account)).toBe(0);
  });

  it("of a long conversation, without a word on its use, counts its input as the upstream counted it before, not at the price of one too long to be let through", async () => {
    const s = service(), account = uniqueAccount(), t = await accountToken({ account });
    // 400,000 bytes: near the most a request may be, so the upstream counts it first, and says 90,000 tokens.
    await counts(90_000);
    await plan({ usage: null });
    expect((await s.ask(t, { messages: [{ role: "user", content: [{ type: "text", text: "word ".repeat(80_000) }] }] })).status).toBe(200);
    // Set aside for it at the worst: 97,000 tokens kept (0.0121 dollars) and 16,384 written (0.0082).
    expect((await s.status()).day.usedDollars).toBeLessThan(0.021);
    expect((await s.allowance(t)).usedPercent).toBeLessThan(15);
  });

  it("whose Worker ended with it counts as what was set aside, once it can't be running any more", async () => {
    const account = uniqueAccount(), object = await objectOf(account), now = Date.now();
    const l = { share: DOLLAR, grace: 0, perMinute: 30, atOnce: 1, lostMs: 60_000 };
    expect(await object.begin("lost", 5_000, false, l, now)).toMatchObject({ ok: true });
    expect(await object.begin("next", 1, false, l, now + 1_000)).toMatchObject({ ok: false, why: "busy" });
    expect(await object.begin("next", 1, false, l, now + 61_000)).toMatchObject({ ok: true });
    expect(await spentBy(account)).toBe(5_000);
    // Told late after all: nothing is counted twice.
    await object.settle("lost", { measured: true, inputTokens: 1, inputCost: 1, outputCost: 1 });
    expect(await spentBy(account)).toBe(5_000);
  });
});

describe("what is kept", () => {
  it("goes after 60 days, and an account that has nothing left is forgotten whole", async () => {
    const account = uniqueAccount(), s = service();
    await s.ask(await accountToken({ account }));
    const object = await objectOf(account);
    const days = (o: DurableObjectStub<AccountUseDO>) => runInDurableObject(o, (_i: AccountUseDO, st) => st.storage.sql.exec<{ day: string }>("SELECT day FROM days ORDER BY day").toArray().map((r) => r.day));
    const ago = (n: number) => dayOf(Date.now() - n * 86_400_000);
    await runInDurableObject(object, (_i: AccountUseDO, st) => { for (const n of [59, 60, 61]) st.storage.sql.exec("INSERT INTO days (day, spent, requests) VALUES (?, 1, 1)", ago(n)); });
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await days(object)).toEqual([ago(59), ago(0)]);
    await runInDurableObject(object, (_i: AccountUseDO, st) => { st.storage.sql.exec("DELETE FROM days"); st.storage.sql.exec("INSERT INTO days (day, spent, requests) VALUES (?, 1, 1)", ago(90)); });
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await runInDurableObject(object, (_i: AccountUseDO, st) => [st.storage.sql.exec("SELECT k FROM meta").toArray().length, st.storage.sql.exec("SELECT 1 FROM days").toArray().length])).toEqual([1, 0]);
  });

  it("of everybody's month stays while the month lasts, however few days are kept: the ceiling holds", async () => {
    const all = env.ALL.getByName(`all-keep-${Date.now().toString(36)}`) as DurableObjectStub<AllUseDO>, now = Date.now(), DAY = 86_400_000;
    const tenAgo = now - 10 * DAY;
    const l = { month: 180 * DOLLAR, monthStartsOn: Math.min(28, new Date(tenAgo).getUTCDate()), daySpread: 1.5, shareSpread: 2, most: 150_000_000, least: 30_000_000, lostMs: 660_000 };
    expect(await all.take("first", 1_000, l, now)).toMatchObject({ ok: true });
    await all.release("first");
    // The whole month was used ten days ago.
    await runInDurableObject(all, (_i: AllUseDO, st) => void st.storage.sql.exec("INSERT INTO days (day, spent, people, requests) VALUES (?, ?, 1, 1)", dayOf(tenAgo), 180 * DOLLAR));
    expect(await all.take("before", 1_000, l, now)).toMatchObject({ ok: false, why: "month" });
    await runInDurableObject(all, (i: AllUseDO) => { (i as unknown as { env: Record<string, unknown> }).env = { ...(i as unknown as { env: Record<string, unknown> }).env, KEEP_DAYS: "7" }; });
    await runDurableObjectAlarm(all);
    expect(await all.take("after", 1_000, l, now)).toMatchObject({ ok: false, why: "month" });
  });

  it("goes with the account: the erase token alone wipes it, the account's last tokens are refused, and an answer still on its way writes nothing", async () => {
    const account = uniqueAccount(), s = service(), t = await accountToken({ account });
    await s.ask(t);
    expect((await s.call(t, "DELETE", "/v1/account")).status).toBe(401);
    expect(await spentBy(account)).toBeGreaterThan(0);
    const object = await objectOf(account);
    await object.begin("running", 5, false, { share: DOLLAR, grace: 0, perMinute: 30, atOnce: 6, lostMs: 60_000 }, Date.now());
    const erase = await accountToken({ account, device: "account-erase", erase: true });
    expect((await s.ask(erase)).status).toBe(401);
    expect((await s.call(erase, "DELETE", "/v1/account")).status).toBe(204);
    expect((await s.call(erase, "DELETE", "/v1/account")).status).toBe(204);
    await object.settle("running", { measured: true, inputTokens: 1, inputCost: 1, outputCost: 1 });
    expect(await spentBy(account)).toBe(0);
    const r = await s.ask(t);
    expect([r.status, errorOf(r).code]).toEqual([410, "account_deleted"]);
    expect((await s.call(t, "GET", "/v1/allowance")).status).toBe(410);
    // Nothing of the refused request stays set aside for everybody.
    expect((await s.status()).running.heldDollars).toBe(0);
    await runInDurableObject(object, (_i: AccountUseDO, st) => void st.storage.sql.exec("UPDATE meta SET v = ? WHERE k = 'erased'", String(Date.now() - ERASED_KEEP_MS - 1)));
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await runInDurableObject(object, (_i: AccountUseDO, st) => st.storage.sql.exec<{ k: string }>("SELECT k FROM meta").toArray().map((m) => m.k))).toEqual(["schema"]);
  });
});

it("an answer that breaks off counts at least as much as so fast a model writes in that time: most of its thinking is never sent", () => {
  expect([reckoned(3_000, 0), reckoned(3, 10_000)]).toEqual([1_000, 2_000]);
});

it("the amounts are whole billionths of a dollar", () => {
  const prices: Prices = { input: 100, write: 125, writeHour: 200, cached: 10, output: 500, long: { from: 100_000, times: 5 } };
  const none = { input: 0, write: 0, writeHour: 0, cached: 0, output: 0 };
  expect(inputCostOf({ ...none, input: 100_000 }, prices)).toBe(0.01 * DOLLAR);
  expect(outputCostOf({ ...none, input: 100_001, output: 1_000 }, prices)).toBe(0.0025 * DOLLAR);
});
