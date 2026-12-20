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
  expect(delivered[0]?.payload).toMatchObject({ aps: { alert: { title: "MOSS", body: "1 update" }, "mutable-content": 1 }, sealed: blob });
  expect(utf8(JSON.stringify(delivered[0]?.payload)).length).toBeLessThan(4096);
  expect((await call(b, "PUT", path, await claim(other))).status).toBe(204);
  expect((await call(a, "DELETE", path)).status).toBe(204);
  expect(await send(a)).toMatchObject({ sent: 0 });
  expect(await send(b)).toMatchObject({ sent: 1 });
  await call(b, "DELETE", "/v1/devices/" + device);
  expect((await call(b, "PUT", path, await claim(other))).status).toBe(403);
});
