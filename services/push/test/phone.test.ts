import { env } from "cloudflare:workers";
import { sendFcm } from "../src/fcm";
import { expect, test } from "vitest";
import { b64u, utf8 } from "../../shared/encoding";
import { accountToken, apnsToken, call, fakeLog, uniqueAccount } from "./helpers";

test("paired targets require the phone's signature for each account and deliver only the sender's sealed alert", async () => {
  const account = uniqueAccount(), other = uniqueAccount(), device = "studio", phone = "a".repeat(32);
  const a = await accountToken({ account, device, deviceKind: "desktop" });
  const b = await accountToken({ account: other, device, deviceKind: "desktop" });
  const remote = await accountToken({ account, device, deviceKind: "phone" });
  const path = "/v1/targets/phone/" + phone;
  const token = apnsToken();
  const keys = async () => await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as CryptoKeyPair;
  const pair = await keys();
  async function claim(owner: string, signer = pair, at = Date.now()) {
    const input = ["moss/phone-push/1", owner, device, phone, "moss", "sandbox", token, at].join("\n");
    const publicKey = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", signer.publicKey) as ArrayBuffer));
    const signature = b64u(new Uint8Array(await crypto.subtle.sign("Ed25519", signer.privateKey, utf8(input))));
    return { token, app: "moss", env: "sandbox", at, publicKey, signature };
  }
  expect((await call(remote, "PUT", path, await claim(account))).status).toBe(403);
  expect((await call(a, "PUT", path, await claim(account, pair, Date.now() - 600_000))).status).toBe(403);
  expect((await call(a, "PUT", path, await claim(account))).status).toBe(204);
  expect((await call(b, "PUT", path, await claim(account))).status).toBe(403);
  expect((await call(b, "PUT", path, await claim(other, await keys()))).status).toBe(403);
  expect((await call(b, "PUT", "/v1/targets/self", { kind: "apns", token, env: "sandbox", app: "moss" })).status).toBe(403);
  const blob = { kid: "a".repeat(22), nonce: "b".repeat(16), ciphertext: "c".repeat(3000) };
  const alert = { badge: 1, sealed: { [phone]: blob } };
  const send = async (jwt: string) => (await call(jwt, "POST", "/v1/notify", alert)).json();
  expect(await send(b)).toMatchObject({ sent: 0 });
  expect(await send(a)).toMatchObject({ sent: 1 });
  const delivered = (await fakeLog()).filter(e => e.token === token);
  expect(delivered).toHaveLength(1);
  // It hides no other: a card that waits stays when another bot writes.
  expect(delivered[0]?.collapseId).toBeUndefined();
  expect(delivered[0]?.payload).toMatchObject({ aps: { alert: { title: "MOSS", body: "1 update" }, "mutable-content": 1 }, sealed: blob });
  expect(utf8(JSON.stringify(delivered[0]?.payload)).length).toBeLessThan(4096);
  // Something is over: the same phone hears the new number and what is sealed, and nothing is shown.
  const quiet = async (jwt: string, body: object) => call(jwt, "POST", "/v1/quiet", body);
  expect(await (await quiet(a, { badge: 2, sealed: { [phone]: blob } })).json()).toMatchObject({ sent: 1 });
  const silent = (await fakeLog()).filter(e => e.token === token).at(-1);
  expect(silent).toMatchObject({ priority: "5", collapseId: "moss-quiet" });
  expect(silent?.payload).toEqual({ aps: { badge: 2, "content-available": 1 }, sealed: blob });
  expect([(await quiet(a, { badge: 2 })).status, (await quiet(a, { badge: -1, sealed: { [phone]: blob } })).status, (await quiet(remote, { badge: 0, sealed: { [phone]: blob } })).status]).toEqual([400, 400, 403]);
  expect((await call(b, "PUT", path, await claim(other))).status).toBe(204);
  expect((await call(a, "DELETE", path)).status).toBe(204);
  expect(await send(a)).toMatchObject({ sent: 0 });
  expect(await send(b)).toMatchObject({ sent: 1 });
  await call(b, "DELETE", "/v1/devices/" + device);
  expect((await call(b, "PUT", path, await claim(other))).status).toBe(403);
});

test("the FCM gateway gets high-priority data only", async () => {
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const der = await crypto.subtle.exportKey("pkcs8", keys.privateKey) as ArrayBuffer;
  const account = { project_id: "demo-app", client_email: "test@example.invalid", private_key: btoa(String.fromCharCode(...new Uint8Array(der))) };
  const blob = { kid: "d".repeat(22), nonce: "e".repeat(16), ciphertext: "f".repeat(128) };
  const result = await sendFcm({ ...env, FCM_SERVICE_ACCOUNT: JSON.stringify(account) }, { app: "code", token: "g".repeat(150) }, blob, Date.now());
  expect(result.ok).toBe(true);
  expect((await fakeLog()).filter(e => e.service === "fcm").at(-1)?.payload).toEqual({ android: { priority: "HIGH", ttl: "86400s" }, data: blob });
  expect((await sendFcm({ ...env, FCM_SERVICE_ACCOUNT: JSON.stringify(account) }, { app: "code", token: "g".repeat(150) }, blob, Date.now(), true)).ok).toBe(true);
  expect((await fakeLog()).filter(e => e.service === "fcm").at(-1)?.payload).toEqual({ android: { priority: "NORMAL", ttl: "86400s", collapse_key: "quiet" }, data: { ...blob, quiet: "1" } });
});
