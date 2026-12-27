import { expect, test } from "bun:test";
import { createDecipheriv } from "node:crypto";
import { FakeLinkNetwork } from "../../contracts/fakes/link-transport";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import type { DeviceRecord } from "../../contracts/device-registry";
import { PhoneAlerts } from "../phone-push";

test("front suppresses replies, away resumes them, and unpair retires both key and target", async () => {
  const store = new MemorySecretStore();
  const id = "a".repeat(32);
  const phone: DeviceRecord = { id, kind: "phone", app: "moss", os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false };
  const registry = { get: (name: string) => name === id ? phone : undefined, list: () => [phone] };
  const prefs: Record<string, boolean> = {};
  const requests: string[] = [];
  let body = "", desktop = false, now = 100;
  const alerts = new PhoneAlerts({
    store, preferences: () => prefs, registry: () => registry, device: () => "studio", front: () => desktop, now: () => now,
    account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: now + 60_000 }) }),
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
  const standing = () => alerts.standing({ kind: "message", bot: "alpha", session: "b_alpha" });
  expect(standing()).toBe("ready");
  expect(alerts.standing({ kind: "message", session: "s_1", sessionKind: "coding" })).toBe("none");
  for (const key of ["enabled", "message", "bot.alpha", "session.b_alpha"]) {
    prefs[key] = false;
    expect(standing()).toBe("off");
    await send();
    delete prefs[key];
  }
  prefs.approvals = false;
  await alerts.notify({ kind: "card", bot: "alpha", session: "b_alpha" });
  delete prefs.approvals;
  desktop = true;
  expect(standing()).toBe("front");
  await send();
  desktop = false;
  await alerts.state(id, { v: 1, front: true });
  await send();
  expect(requests).toHaveLength(1);
  await alerts.state(id, { v: 1, front: false });
  now += 5_001;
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
  expect(open(old)).toMatchObject({ title: "MOSS", body: "private preview", bot: "alpha" });
  await alerts.notify({ kind: "message", bot: "alpha", session: "b_alpha" }, "its own words", "Agent · Panels");
  expect(open(old)).toMatchObject({ title: "Agent · Panels", body: "its own words" });
  phone.revokedAt = now;
  await alerts.remove(id);
  await send();
  expect(requests).toEqual(["PUT /v1/targets/phone/" + id, "POST /v1/notify", "POST /v1/notify", "DELETE /v1/targets/phone/" + id]);
  expect(await store.list()).toHaveLength(0);
  delete phone.revokedAt;
  await alerts.state(id, input);
  await alerts.state(id, { v: 1, front: true });
  now += 21_000;
  await send();
  expect(() => open(old)).toThrow();
});

test("live presence is per app, expires, and never bounces through another environment", async () => {
  const net = new FakeLinkNetwork();
  let time = 0;
  const a = net.endpoint("a"), b = net.endpoint("b");
  await a.connect("b");
  const registry = {
    get: (id: string): DeviceRecord => ({ id, kind: "desktop", runsCore: true, name: id, publicKey: "", addedAt: 1, addedBy: "code" }),
    list: () => [],
  };
  const make = (name: string) => new PhoneAlerts({
    store: new MemorySecretStore(), device: () => name, account: () => undefined, now: () => time,
    registry: () => registry, front: app => name === "b" && app === "moss",
  });
  const first = make("a"), second = make("b");
  const stop = first.share(a), end = second.share(b);
  try {
    await Bun.sleep(1);
    expect(first.inFront("moss")).toBe(true);
    expect(first.inFront("code")).toBe(false);
    time += 21_000;
    expect(first.inFront("moss")).toBe(false);
    second.presenceChanged();
    await Bun.sleep(1);
    expect(first.inFront("moss")).toBe(true);
    net.partition("a", "b");
    expect(first.inFront("moss")).toBe(false);
  } finally { stop(); end(); }
});

test("an Android pairing without an OS withdraws offline and retries without keeping the preview key", async () => {
  const store = new MemorySecretStore();
  const id = "b".repeat(32);
  const phone: DeviceRecord = { id, kind: "phone", app: "code", addedAt: 1, addedBy: "code", name: "Mobile", publicKey: "", runsCore: false };
  let online = true;
  const events: string[] = [];
  const alerts = new PhoneAlerts({
    store, registry: () => ({ get: () => phone, list: () => [phone] }), device: () => "studio", front: () => false,
    account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: Date.now() + 60_000 }) }),
    fetch: async request => {
      events.push(request.method);
      if (!online) throw new Error("offline");
      return new Response(null, { status: 204 });
    },
  });
  const result = await alerts.state(id, { v: 1, registration: { app: "code", env: "fcm", at: 1, publicKey: "", token: "", signature: "" } });
  expect(result.status).toBe("registered");
  online = false;
  await alerts.remove(id).catch(() => {});
  const receipt = (await store.list())[0]!;
  expect(JSON.parse((await store.get(receipt.ref))!.value.reveal())).toEqual({ account: "demo" });
  await alerts.notify({ kind: "question", sessionKind: "coding", session: "s_one" });
  online = true;
  await alerts.sweep();
  expect(events).toEqual(["PUT", "DELETE", "DELETE"]);
  expect(await store.list()).toHaveLength(0);
});

test("while the person is at another environment that tells them of their sessions, this one knows what it tells; away, or an older MOSS there, it knows of nothing", async () => {
  const net = new FakeLinkNetwork();
  let time = 0, tells: "all" | "needs" | undefined = "needs";
  const a = net.endpoint("a"), b = net.endpoint("b");
  await a.connect("b");
  const registry = { get: (id: string): DeviceRecord => ({ id, kind: "desktop", runsCore: true, name: id, publicKey: "", addedAt: 1, addedBy: "code" }), list: () => [] };
  const make = (name: string, desk?: () => Promise<"all" | "needs" | undefined>) => new PhoneAlerts({ store: new MemorySecretStore(), device: () => name, account: () => undefined, now: () => time, registry: () => registry, front: () => false, ...(desk === undefined ? {} : { desk }) });
  const first = make("a"), second = make("b", async () => tells), stop = first.share(a), end = second.share(b);
  // (A report has what was known when it went: the second one after a change says it.)
  const report = async () => { for (let i = 0; i < 2; i++) { second.presenceChanged(); await Bun.sleep(1); } };
  try {
    await report();
    expect([first.deskElsewhere(), second.deskElsewhere()]).toEqual(["needs", undefined]);
    tells = "all";
    await report();
    expect(first.deskElsewhere()).toBe("all");
    tells = undefined;
    await report();
    expect(first.deskElsewhere()).toBeUndefined();
    tells = "all";
    await report();
    time += 21_000;
    expect(first.deskElsewhere()).toBeUndefined();
  } finally { stop(); end(); }
});
