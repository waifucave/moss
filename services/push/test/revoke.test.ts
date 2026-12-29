// A device the person removed, told by the account service itself (services/accounts PROTOCOL.md, "Revocation"): its targets go and it is refused at
// once, with the token it still holds too; the token that says so is good for that alone.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { b64u, sha256, utf8 } from "../../shared/encoding";
import type { PushDO } from "../src/push-do";
import push from "../src/index";
import { accountToken, apnsToken, call, device, ORIGIN, uniqueAccount } from "./helpers";

const PHONE = "p".repeat(32), OTHER = "q".repeat(32);
const revoking = (account: string, id: string) => accountToken({ account, device: "account-revoke", revoke: id });
const own = () => ({ kind: "apns", app: "moss", token: apnsToken(), env: "production" });
const targets = async (token: string) => ((await (await call(token, "GET", "/v1/targets")).json()) as { targets: { id: string }[] }).targets.map((t) => t.id).sort();

describe("a removed device", () => {
  it("is off at once: its target goes and the token it still holds is refused, and no other device is touched", async () => {
    const account = uniqueAccount();
    const phone = await device(account, PHONE), other = await device(account, OTHER);
    expect((await call(phone.token, "PUT", "/v1/targets/self", own())).status).toBe(204);
    expect((await call(other.token, "PUT", "/v1/targets/self", own())).status).toBe(204);
    expect((await call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    expect(await targets(other.token)).toEqual([OTHER]);
    expect((await call(phone.token, "PUT", "/v1/targets/self", own())).status).toBe(403);
    expect((await call(phone.token, "POST", "/v1/notify", { badge: 1 })).status).toBe(403);
    // Again: the same answer.
    expect((await call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
  });

  it("the account service's token does nothing else: not another device's removal, not another account's, no other call", async () => {
    const account = uniqueAccount();
    const phone = await device(account, PHONE), other = await device(account, OTHER);
    for (const d of [phone, other]) expect((await call(d.token, "PUT", "/v1/targets/self", own())).status).toBe(204);
    const token = await revoking(account, PHONE);
    expect((await call(token, "DELETE", `/v1/devices/${OTHER}`)).status).toBe(401);
    expect((await call(token, "DELETE", `/v1/targets/${OTHER}`)).status).toBe(401);
    expect((await call(token, "DELETE", "/v1/account")).status).toBe(401);
    expect((await call(token, "GET", "/v1/targets")).status).toBe(401);
    expect((await call(token, "PUT", "/v1/targets/self", own())).status).toBe(401);
    expect((await call(token, "POST", "/v1/notify", { badge: 1 })).status).toBe(401);
    expect((await call(await revoking(uniqueAccount(), PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    expect(await targets(other.token)).toEqual([PHONE, OTHER]);
  });

  it("while the account service's keys can't be had, its word is asked for again and nothing changes", async () => {
    const account = uniqueAccount(), phone = await device(account, PHONE);
    expect((await call(phone.token, "PUT", "/v1/targets/self", own())).status).toBe(204);
    const away = { ...env, ACCOUNT_JWKS: undefined, ACCOUNT_JWKS_URL: "https://accounts.test/away.json" } as unknown as typeof env;
    const r = await push.fetch(new Request(`${ORIGIN}/v1/devices/${PHONE}`, { method: "DELETE", headers: { authorization: `Bearer ${await revoking(account, PHONE)}` } }), away);
    expect([r.status, r.headers.get("retry-after")]).toEqual([503, "10"]);
    expect(await targets(phone.token)).toEqual([PHONE]);
  });

  it("the account service's own word is taken whatever a device has sent here before", async () => {
    const account = uniqueAccount();
    const phone = await device(account, PHONE), other = await device(account, OTHER);
    expect((await call(phone.token, "PUT", "/v1/targets/self", own())).status).toBe(204);
    await call(other.token, "DELETE", "/v1/devices/account-revoke");
    expect((await call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    expect(await targets(other.token)).toEqual([]);
    expect((await call(phone.token, "GET", "/v1/targets")).status).toBe(403);
  });

  it("on the account service's word, isn't taken back from an environment that hasn't heard of it yet", async () => {
    const account = uniqueAccount();
    const studio = await accountToken({ account, device: "studio", deviceKind: "desktop" });
    const keys = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    const token = apnsToken();
    const claim = async (phone: string) => {
      const at = Date.now();
      const said = ["moss/phone-push/1", account, "studio", phone, "moss", "sandbox", token, at].join("\n");
      return {
        token, app: "moss", env: "sandbox", at,
        publicKey: b64u(new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer)),
        signature: b64u(new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, utf8(said)))),
      };
    };
    const path = `/v1/targets/phone/${PHONE}`;
    expect((await call(studio, "PUT", path, await claim(PHONE))).status).toBe(204);
    expect((await call(await revoking(account, PHONE), "DELETE", `/v1/devices/${PHONE}`)).status).toBe(204);
    expect(await targets(studio)).toEqual([]);
    expect((await call(studio, "PUT", path, await claim(PHONE))).status).toBe(403);
    // Nor by one that comes back after weeks, when every token from before has long ended: the account service's word stays.
    const object = env.PUSH.getByName(b64u(await sha256(utf8(`push-account|${account}`))));
    await runInDurableObject(object, (_o: PushDO, state) => void state.storage.sql.exec("UPDATE revoked SET at = at - ?", 40 * 24 * 3600_000));
    expect((await call(studio, "DELETE", `/v1/devices/${"x".repeat(32)}`)).status).toBe(204);
    expect((await call(studio, "PUT", path, await claim(PHONE))).status).toBe(403);
    // The environment itself goes on.
    expect((await call(studio, "PUT", `/v1/targets/phone/${OTHER}`, await claim(OTHER))).status).toBe(204);
    expect(await targets(studio)).toEqual([`pair:studio:${OTHER}`]);
  });
});
