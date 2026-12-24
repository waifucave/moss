// What a person asks and is answered is written down nowhere: not in a log, not in an error, not beside the amounts. And the status, for whoever runs the
// service, which has amounts alone.
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { b64u, sha256, utf8 } from "../../shared/encoding";
import { nextMonth } from "../src/money";
import { accountToken, chat, errorOf, forget, plan, service, uniqueAccount } from "./helpers";

beforeEach(forget);
afterEach(() => { vi.restoreAllMocks(); });

/** Every row of an object's storage. */
const rows = (stub: unknown): Promise<string> => runInDurableObject(stub as DurableObjectStub<undefined>, (_i, s) => JSON.stringify(
  s.storage.sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray().map(({ name }) => [name, s.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()]),
));

it("no word of a request or an answer is in a log, in an error or in what is kept, nor the account's id or the key", async () => {
  const lines: string[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
  const account = uniqueAccount(), s = service(), t = await accountToken({ account });
  const asked = "SENTINEL-asked", answered = "SENTINEL-answered", refused = "SENTINEL-refused";
  await plan({ text: [answered] }, { text: [answered], usage: null }, { text: [answered], breaks: "cut" }, { text: [answered], breaks: "error-frame", body: refused }, { status: 400, body: refused }, { status: 500, body: refused }, { status: 401, body: refused });
  const errors: string[] = [];
  for (let i = 0; i < 7; i++) {
    const r = await s.ask(t, chat(asked), { "x-moss-session": "SENTINEL-session" });
    if (r.status !== 200) errors.push(r.text);
  }
  errors.push((await s.ask(t, { ...chat(asked), model: "SENTINEL-model" })).text, (await s.call(t, "POST", "/v1/chat/completions", `{"broken ${asked}`)).text);
  await service({ UPSTREAM_KEY: "" }).ask(t, chat(asked));
  await service({ USE: { getByName: () => { throw new Error(asked); } } as never }).ask(t, chat(asked));
  expect(errors).toHaveLength(5);
  expect(errors.join()).not.toContain("SENTINEL");
  expect(lines).toEqual(["cloud: UPSTREAM_KEY isn't set, or makes no sense", "cloud: unhandled Error"]);
  const kept = (await rows(env.USE.getByName(b64u(await sha256(utf8(`cloud-account|${account}`)))))) + (await rows(s.all()));
  expect(kept).toContain("spent");
  expect(kept).not.toMatch(/SENTINEL|made-up/);
  expect(kept).not.toContain(account);
  expect(JSON.stringify(await s.status())).not.toMatch(/SENTINEL|made-up/);
});

it("the status is for the status key alone, and shows how much of the month is used and how much of the input was cached", async () => {
  const s = service({ ACCESS: "list", ALLOWED_ACCOUNTS: "a, b", OWNER_ACCOUNTS: "a", MONTH_FOR_ALL: "1" });
  const t = await accountToken({ account: "a" });
  await plan({ usage: { prompt: 10_000, completion: 100, cached: 0 } }, { usage: { prompt: 10_000, completion: 100, cached: 9_000 } }, { usage: { prompt: 500, completion: 10 } }, { usage: null });
  for (let i = 0; i < 4; i++) await s.ask(t);
  for (const key of [null, "wrong", t]) expect((await s.call(key, "GET", "/v1/status")).status).toBe(401);
  expect((await service({ STATUS_KEY: "" }).call("", "GET", "/v1/status")).status).toBe(401);
  const o = await s.status();
  expect(o).toMatchObject({ access: "list", accounts: 2, ready: true, model: "muse-ember-1.1", month: { ceilingDollars: 1, warning: false, newAt: new Date(nextMonth(Date.now())).toISOString() }, day: { people: 1, requests: 4 }, person: { reduced: false } });
  expect(o.month.usedDollars).toBeGreaterThan(0);
  expect(o.lastRequests).toMatchObject({ count: 4, inputCachedPercent: 45, withoutUsage: 1, withoutCachedFigure: 1 });
  expect(o.lastRequests.each.map((r: any) => r.cachedTokens)).toEqual([null, null, 9_000, 0]);
  // Not a name in it.
  expect(JSON.stringify(o)).not.toContain('"a"');
});

it("whoever runs the service sees everybody's month beside their own day; nobody else does", async () => {
  const mine = uniqueAccount(), s = service({ OWNER_ACCOUNTS: mine, MONTH_FOR_ALL: "0.1", DAY_SPREAD: "40" });
  await plan({ usage: { prompt: 0, completion: 228_600 } });
  await s.ask(await accountToken({ account: uniqueAccount() }));
  expect((await s.allowance(await accountToken({ account: mine }))).everyone).toEqual({ usedPercent: 80, resetsAt: nextMonth(Date.now()) });
  expect((await s.allowance(await accountToken({ account: uniqueAccount() }))).everyone).toBeUndefined();
  expect((await s.status()).month).toMatchObject({ usedPercent: 80, warning: true });
});

it("a path that isn't there says so in the service's own shape", async () => {
  const r = await service().call(null, "GET", "/v1/none");
  expect([r.status, errorOf(r).code]).toEqual([404, "not_found"]);
});
