// The sign-in of a removed device ends here with it: the service notes which session registered which device, and refuses the ones of a removed one from then on.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";

import type { AccountDO } from "../src/account-do";
import { LIMITS } from "../src/wire";
import { call, mintFor, newDevice, register, signIn, type Session } from "./helpers";

const said = async (r: Response) => [r.status, r.status === 204 ? undefined : (await r.json())] as const;
const count = (s: Session, table: "sessions" | "ended_sessions") => runInDurableObject(env.ACCOUNTS.getByName(s.account), (_o: AccountDO, state) =>
  state.storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n);

describe("the session of a removed device", () => {
  test("is refused in every call, naming the device, and over its refreshes; the other sessions of the account go on", async () => {
    const studio = await signIn(), id = crypto.randomUUID();
    const laptop = await signIn(studio.account, { session: id });
    const [a, b] = [await newDevice(), await newDevice()];
    await register(studio, a, { shared: true });
    await register(laptop, b, { shared: true });
    expect((await call("DELETE", `/v1/devices/${b.id}`, { session: studio })).status).toBe(204);
    const ended = [403, { error: "session_ended", device: b.id }];
    const refreshed = await signIn(studio.account, { session: id });
    for (const session of [laptop, refreshed]) {
      expect(await said(await call("GET", "/v1/devices", { session }))).toEqual(ended);
      expect(await said(await register(session, await newDevice(), { shared: true }))).toEqual(ended);
      expect(await said(await mintFor(session, a, { shared: true }))).toEqual(ended);
      expect(await said(await call("DELETE", `/v1/devices/${a.id}`, { session }))).toEqual(ended);
    }
    const list = (await (await call("GET", "/v1/devices", { session: studio })).json()) as { devices: { id: string; revokedAt?: number }[] };
    expect(list.devices.map((d) => [d.id, d.revokedAt !== undefined])).toEqual(expect.arrayContaining([[a.id, false], [b.id, true]]));
    // The person signs in there again: another session, and with its new key another device.
    const again = await signIn(studio.account);
    expect((await register(again, await newDevice(), { shared: true })).status).toBe(201);
  });

  test("from before sessions were noted ends when its device next registers", async () => {
    const studio = await signIn(), laptop = await signIn(studio.account), b = await newDevice();
    await register(laptop, b, { shared: true });
    await runInDurableObject(env.ACCOUNTS.getByName(studio.account), (_o: AccountDO, state) => void state.storage.sql.exec("DELETE FROM sessions"));
    await call("DELETE", `/v1/devices/${b.id}`, { session: studio });
    expect((await call("GET", "/v1/devices", { session: laptop })).status).toBe(200);
    expect(await said(await register(laptop, b, { shared: true }))).toEqual([403, { error: "revoked" }]);
    expect(await said(await call("GET", "/v1/devices", { session: laptop }))).toEqual([403, { error: "session_ended", device: b.id }]);
  });

  test("that also registered another device ends with either of the two", async () => {
    const studio = await signIn(), shared = await signIn(studio.account), [b, c] = [await newDevice(), await newDevice()];
    await register(shared, b, { shared: true });
    await register(shared, c, { shared: true });
    await call("DELETE", `/v1/devices/${c.id}`, { session: studio });
    expect(await said(await call("GET", "/v1/devices", { session: shared }))).toEqual([403, { error: "session_ended", device: c.id }]);
  });

  test("noted ones are bounded, the longest noted forgotten first and noted again as its device registers; all of them go with the account", async () => {
    const studio = await signIn(), a = await newDevice();
    await register(studio, a, { shared: true });
    await runInDurableObject(env.ACCOUNTS.getByName(studio.account), (_o: AccountDO, state) => {
      for (let i = 0; i < LIMITS.maxSessions; i++) state.storage.sql.exec("INSERT INTO sessions (session, device, at) VALUES (?, ?, ?)", `s${i}`, `device${i}`, Date.now() + 1 + i);
    });
    const b = await newDevice();
    await register(await signIn(studio.account), b, { shared: true });
    expect(await count(studio, "sessions")).toBe(LIMITS.maxSessions);
    await register(studio, a, { t: Date.now() + 5, shared: true });
    expect(await count(studio, "sessions")).toBe(LIMITS.maxSessions);
    await call("DELETE", `/v1/devices/${a.id}`, { session: await signIn(studio.account) });
    expect((await call("GET", "/v1/devices", { session: studio })).status).toBe(403);
    expect(await count(studio, "ended_sessions")).toBe(1);
  });
});
