// A device the person removed, told by the account service itself (services/accounts PROTOCOL.md, "Revocation"): the token it still holds is refused at
// once, and the token that says so is good for that alone.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";

import { b64u, sha256, utf8 } from "../../shared/encoding";
import { type AccountUseDO, ERASED_KEEP_MS } from "../src/account-do";
import { accountToken, errorOf, forget, service, uniqueAccount } from "./helpers";

beforeEach(forget);

const PHONE = "p".repeat(32), STUDIO = "s".repeat(32);
const revoking = (account: string, id: string) => accountToken({ account, device: "account-revoke", revoke: id });

describe("a removed device", () => {
  it("is off at once with the token it still holds, and the account's other devices go on, with the same day", async () => {
    const s = service(), account = uniqueAccount(), phone = await accountToken({ account, device: PHONE }), studio = await accountToken({ account, device: STUDIO });
    expect((await s.ask(phone)).status).toBe(200);
    const used = (await s.allowance(studio)).usedPercent;
    expect((await s.call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    const asked = await s.ask(phone);
    expect([asked.status, errorOf(asked).code]).toEqual([401, "unauthorized"]);
    expect((await s.call(phone, "GET", "/v1/allowance")).status).toBe(401);
    expect((await s.allowance(studio)).usedPercent).toBe(used);
    expect((await s.ask(studio)).status).toBe(200);
    // Again: the same answer.
    expect((await s.call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
  });

  it("nothing is set aside for what it asks", async () => {
    const s = service(), account = uniqueAccount(), phone = await accountToken({ account, device: PHONE });
    expect((await s.call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    for (let i = 0; i < 3; i++) expect((await s.ask(phone)).status).toBe(401);
    expect((await s.status()).day.usedDollars).toBe(0);
  });

  it("the account service's token does nothing else, and no device's token removes one", async () => {
    const s = service(), account = uniqueAccount(), studio = await accountToken({ account, device: STUDIO }), token = await revoking(account, PHONE);
    expect((await s.call(token, "DELETE", `/v1/devices/${STUDIO}`)).status).toBe(401);
    expect((await s.call(token, "DELETE", "/v1/account")).status).toBe(401);
    expect((await s.call(token, "GET", "/v1/allowance")).status).toBe(401);
    expect((await s.ask(token)).status).toBe(401);
    expect((await s.call(studio, "DELETE", `/v1/devices/${PHONE}`)).status).toBe(401);
    expect((await s.call(await accountToken({ account, device: "account-erase", erase: true }), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(401);
    expect((await s.call(await revoking(uniqueAccount(), STUDIO), "DELETE", `/v1/devices/${STUDIO}`)).status).toBe(204);
    expect((await s.ask(studio)).status).toBe(200);
  });

  it("while the account service's keys can't be had, its word is asked for again and nothing changes", async () => {
    const s = service({ ACCOUNT_JWKS: undefined, ACCOUNT_JWKS_URL: "https://accounts.test/away.json" } as never), account = uniqueAccount();
    const r = await s.call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`);
    expect([r.status, r.headers.get("retry-after")]).toEqual([503, "10"]);
    expect((await service().ask(await accountToken({ account, device: PHONE }))).status).toBe(200);
  });

  it("is remembered until its last token has ended, and then nothing of the account is left", async () => {
    const s = service(), account = uniqueAccount(), object = env.USE.getByName(b64u(await sha256(utf8(`cloud-account|${account}`))));
    await s.call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`);
    const kept = () => runInDurableObject(object, (_o: AccountUseDO, state) => state.storage.sql.exec("SELECT id FROM removed").toArray().length);
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await kept()).toBe(1);
    await runInDurableObject(object, (_o: AccountUseDO, state) => void state.storage.sql.exec("UPDATE removed SET at = at - ?", ERASED_KEEP_MS + 1));
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await kept()).toBe(0);
    expect(await runInDurableObject(object, (_o: AccountUseDO, state) => state.storage.getAlarm())).toBeNull();
  });
});
