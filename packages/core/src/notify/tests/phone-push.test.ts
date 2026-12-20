import { expect, test } from "bun:test";
import { createDecipheriv } from "node:crypto";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import type { DeviceRecord } from "../../contracts/device-registry";
import { PhoneAlerts } from "../phone-push";

test("front suppresses replies, away resumes them, and unpair retires both key and target", async () => {
  const store = new MemorySecretStore();
  const id = "a".repeat(32);
  const phone: DeviceRecord = { id, kind: "phone", app: "moss", os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false };
  const registry = { get: (name: string) => name === id ? phone : undefined, list: () => [phone] };
  const requests: string[] = [];
  let body = "", desktop = false, now = 100;
  const alerts = new PhoneAlerts({
    store, registry: () => registry, device: () => "studio", front: () => desktop, now: () => now,
    account: () => ({ accountId: async () => "demo", tokens: { current: async () => ({ value: new Secret("test"), generation: 1 }), newer: async () => null } }),
    fetch: async req => {
      requests.push(req.method + " " + new URL(req.url).pathname);
      body = await req.text();
      return new Response(null, { status: 204 });
    },
  });
  const input = { v: 1, registration: { app: "moss", env: "sandbox", at: now, publicKey: "", token: "", signature: "" } } as const;
  expect((await alerts.state("unknown", input)).status).toBe("off");
  const pair = await alerts.state(id, input);
  expect(pair.status).toBe("registered");
  expect((await store.list())[0]?.synced).toBe(false);
  const send = () => alerts.notify({ kind: "message", bot: "alpha", session: "b_alpha" }, "private preview");
  desktop = true;
  await send();
  desktop = false;
  await alerts.state(id, { v: 1, front: true });
  await send();
  expect(requests).toHaveLength(1);
  await alerts.state(id, { v: 1, front: false });
  await send();
  expect(body).not.toContain("private preview");
  const open = (key: string) => {
    const blob = JSON.parse(body).sealed[id];
    const bytes = Buffer.from(blob.ciphertext, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), Buffer.from(blob.nonce, "base64url"));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString());
  };
  if (!("key" in pair) || !pair.key) throw new Error("no key");
  const old = pair.key;
  expect(open(old)).toMatchObject({ body: "private preview", bot: "alpha" });
  phone.revokedAt = now;
  await alerts.remove(id);
  await send();
  expect(requests).toEqual(["PUT /v1/targets/phone/" + id, "POST /v1/notify", "DELETE /v1/targets/phone/" + id]);
  expect(await store.list()).toHaveLength(0);
  delete phone.revokedAt;
  await alerts.state(id, input);
  await alerts.state(id, { v: 1, front: true });
  now += 21_000;
  await send();
  expect(() => open(old)).toThrow();
});
