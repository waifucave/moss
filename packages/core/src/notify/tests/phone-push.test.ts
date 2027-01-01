import { expect, test } from "bun:test";
import { createDecipheriv } from "node:crypto";
import { FakeLinkNetwork } from "../../contracts/fakes/link-transport";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import type { DeviceRecord } from "../../contracts/device-registry";
import { PhoneAlerts } from "../phone-push";
import { LooseCards } from "../loose-cards";
import type { ApprovalEvent } from "../../contracts/approval-broker";
import type { Card } from "@waifucave/moss-protocol";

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
  await alerts.notify({ kind: "message", bot: "alpha", session: "b_alpha" }, "its own words", { title: "Agent · Panels" });
  expect(open(old)).toMatchObject({ title: "Agent · Panels", body: "its own words" });
  expect(open(old)).not.toHaveProperty("told");
  // Without words of its own: who, and what, as the desktop says it.
  const said = [];
  for (const n of [{ kind: "message" }, { kind: "message", failed: true }, { kind: "card" }, { kind: "question" }, { kind: "agent-finished" }, { kind: "agent-finished", failed: true }] as const) {
    await alerts.notify({ ...n, bot: "alpha", session: "b_alpha" }, "", { title: "Alpha" });
    said.push(open(old));
  }
  expect(said.map((s) => `${s.title}: ${s.body}`)).toEqual(["Alpha: Sent you a message", "Alpha: Couldn't answer", "Alpha: Needs your OK", "Alpha: Has a question for you", "Alpha: Is done", "Alpha: Failed"]);
  expect(said.map((s) => s.told)).toEqual(["message", "unanswered", "card", "question", "done", "failed"].map((k) => ({ key: `alert.${k}` })));
  phone.revokedAt = now;
  await alerts.remove(id);
  await send();
  expect(requests).toEqual(["PUT /v1/targets/phone/" + id, ...Array(8).fill("POST /v1/notify"), "DELETE /v1/targets/phone/" + id]);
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

test("a phone hears the true number of what waits; when something is over the number falls and it learns what still waits, with nothing shown", async () => {
  const store = new MemorySecretStore(), id = "c".repeat(32), other = "d".repeat(32);
  const phones: DeviceRecord[] = [id, other].map((x) => ({ id: x, kind: "phone", app: "moss", os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false }));
  const prefs: Record<string, boolean> = {};
  type Waits = Parameters<PhoneAlerts["notify"]>[0];
  const luna: Waits = { kind: "message", bot: "luna", session: "b_luna", sessionKind: "bot" }, alpha: Waits = { kind: "card", bot: "alpha", session: "b_alpha", sessionKind: "bot" };
  const code: Waits = { kind: "agent-finished", session: "s_1", sessionKind: "coding" };
  let waiting: Waits[] = [luna, alpha, alpha, code], desktop = false;
  const sent: { path: string; badge: number; sealed: Record<string, { nonce: string; ciphertext: string }> }[] = [];
  const alerts = new PhoneAlerts({
    store, preferences: () => prefs, registry: () => ({ get: (x) => phones.find((p) => p.id === x), list: () => phones }), device: () => "studio", front: () => desktop, now: () => 100,
    account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: 60_000 }) }), waiting: () => waiting, settleMs: 1,
    fetch: async (req) => { if (req.method === "POST") sent.push({ path: new URL(req.url).pathname, ...await req.json() as object } as never); return new Response(null, { status: 204 }); },
  });
  const keys = new Map<string, string>();
  for (const x of [id, other]) keys.set(x, ((await alerts.state(x, { v: 1, registration: { app: "moss", env: "sandbox", at: 1, publicKey: "", token: "", signature: "" } })) as { key: string }).key);
  const open = (x: string, blob: { nonce: string; ciphertext: string }) => {
    const bytes = Buffer.from(blob.ciphertext, "base64url"), d = createDecipheriv("aes-256-gcm", Buffer.from(keys.get(x)!, "base64url"), Buffer.from(blob.nonce, "base64url"));
    d.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([d.update(bytes.subarray(0, -16)), d.final()]).toString()) as object;
  };
  const settle = async () => { sent.length = 0; alerts.settle(); alerts.settle(); await Bun.sleep(15); };

  // Two cards at Alpha's and something to read at Luna's; the coding session is the other app's.
  await alerts.notify(alpha);
  expect([sent[0]!.path, sent[0]!.badge]).toEqual(["/v1/notify", 3]);
  // One card answered at the desktop: one quiet push to each phone, though the desktop is in front, with ids alone in it.
  desktop = true; waiting = [luna, alpha, code];
  await settle();
  expect(sent.map((s) => [s.path, s.badge, Object.keys(s.sealed).sort()])).toEqual([["/v1/quiet", 2, [id, other]]]);
  expect(open(id, sent[0]!.sealed[id]!)).toEqual({ waits: ["luna", "alpha"] });
  // Nothing changed: nothing is sent. The phone in front hears it in the answer to its presence instead, and only the other one is told.
  await settle();
  expect(sent).toEqual([]);
  waiting = [luna, code];
  expect(await alerts.state(id, { v: 1, front: true })).toMatchObject({ badge: 1, waits: ["luna"] });
  await settle();
  expect(sent.map((s) => [s.badge, Object.keys(s.sealed)])).toEqual([[1, [other]]]);
  // A bot whose notifications are off doesn't count; read everywhere, the number goes.
  prefs["bot.luna"] = false;
  expect(await alerts.state(id, { v: 1, front: true })).toMatchObject({ badge: 0, waits: [] });
  delete prefs["bot.luna"]; waiting = [];
  expect(await alerts.state(id, { v: 1, front: false })).toMatchObject({ badge: 0, waits: [] });
  // Withdrawn, a phone hears no more of it.
  expect(await alerts.state(id, { v: 1, front: false, off: true })).toEqual({ v: 1, status: "off" });
});

test("a card that belongs to no chat is pushed once, to MOSS or where there is none to MOSS Code, and its notification goes when it is over", async () => {
  for (const apps of [["moss", "code"], ["code"]] as const) {
    const store = new MemorySecretStore(), idOf = (app: string) => (app === "moss" ? "c" : "d").repeat(32);
    const phones: DeviceRecord[] = apps.map((app) => ({ id: idOf(app), kind: "phone", app, os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false }));
    const pending: Card[] = [], sent: { path: string; badge: number; sealed: Record<string, { nonce: string; ciphertext: string }> }[] = [];
    let hear: (e: ApprovalEvent) => void = () => {}, front: string | undefined, hidden: string | undefined;
    let loose: LooseCards | undefined;
    const alerts = new PhoneAlerts({
      store, registry: () => ({ get: (x) => phones.find((p) => p.id === x), list: () => phones }), device: () => "studio", front: (app) => app === front, now: () => 100, settleMs: 1,
      account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: 60_000 }) }), waiting: () => loose?.waiting() ?? [], mayTell: (card, phone) => loose!.tells(card, phone),
      fetch: async (req) => { if (req.method === "POST") sent.push({ path: new URL(req.url).pathname, ...await req.json() as object } as never); return new Response(null, { status: 204 }); },
    });
    const keys = new Map<string, string>();
    for (const app of apps) keys.set(idOf(app), ((await alerts.state(idOf(app), { v: 1, registration: { app, env: "sandbox", at: 1, publicKey: "", token: "", signature: "" } })) as { key: string }).key);
    const open = (x: string, blob: { nonce: string; ciphertext: string }) => {
      const bytes = Buffer.from(blob.ciphertext, "base64url"), d = createDecipheriv("aes-256-gcm", Buffer.from(keys.get(x)!, "base64url"), Buffer.from(blob.nonce, "base64url"));
      d.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([d.update(bytes.subarray(0, -16)), d.final()]).toString()) as object;
    };
    loose = new LooseCards({ cards: () => pending, watch: (fn) => { hear = fn; return () => {}; }, answerableBy: (_card, device) => device !== hidden }, { phone: (u, how) => void alerts.notify(u, "", how), over: () => alerts.settle() });
    const card = (id: string, more: Partial<Card> = {}) => ({ id, fields: { title: { type: "text", text: "Allow Harbour?" } }, options: [], ...more }) as unknown as Card;
    const asks = async (c: Card) => { hear({ type: "requested", card: c }); await Bun.sleep(15); };
    const to = idOf(apps[0]);

    await asks(card("card_1"));
    expect(sent.map((s) => [s.path, s.badge, Object.keys(s.sealed)])).toEqual([["/v1/notify", 1, [to]]]);
    expect(open(to, sent[0]!.sealed[to]!)).toEqual({ title: "Allow Harbour?", body: "Needs your OK", card: "card_1", told: expect.anything() });
    // The same card again, and a chat's own: nothing of it from here.
    await asks(card("card_1"));
    await asks(card("card_2", { bot: "luna", session: "b_luna" }));
    expect(sent).toHaveLength(1);
    // Answered: the number falls and the phone hears that it doesn't wait any more.
    sent.length = 0;
    hear({ type: "resolved", cardId: "card_1", outcome: "approved" } as ApprovalEvent);
    await Bun.sleep(15);
    expect(sent.filter((s) => s.sealed[to] !== undefined).map((s) => [s.path, s.badge, open(to, s.sealed[to]!)])).toEqual([["/v1/quiet", 0, { waits: [] }]]);
    // With either app in front it shows itself there; and a phone that may not answer it isn't told of it.
    sent.length = 0;
    front = "code";
    await asks(card("card_3"));
    front = undefined; hidden = to;
    await asks(card("card_4"));
    expect(sent.filter((s) => s.path === "/v1/notify")).toEqual([]);
  }
});

test("an engine's start: a phone hears once what still waits, never before the sessions are known", async () => {
  const id = "c".repeat(32), store = new MemorySecretStore(), sent: { path: string; badge: number }[] = [];
  const phone: DeviceRecord = { id, kind: "phone", app: "moss", os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false };
  let waiting: { kind: "card"; bot: string; session: string }[] | undefined;
  const engine = () => new PhoneAlerts({
    store, registry: () => ({ get: () => phone, list: () => [phone] }), device: () => "studio", front: () => false, now: () => 100, waiting: () => waiting, settleMs: 1,
    account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: 60_000 }) }),
    fetch: async (req) => { const path = new URL(req.url).pathname; if (req.method === "POST") sent.push({ path, badge: ((await req.json()) as { badge: number }).badge }); return new Response(null, { status: 204 }); },
  });
  await engine().state(id, { v: 1, registration: { app: "moss", env: "sandbox", at: 100, publicKey: "", token: "", signature: "" } });
  const next = engine();
  await next.sweep();
  await Bun.sleep(20);
  expect([sent, await next.state(id, { v: 1, front: false })]).toEqual([[], expect.not.objectContaining({ badge: expect.anything() })]);
  waiting = [];
  next.settle();
  await Bun.sleep(20);
  next.settle();
  await Bun.sleep(20);
  expect(sent).toEqual([{ path: "/v1/quiet", badge: 0 }]);
});

test("what another environment ran is pushed by that one: here only to a phone it doesn't reach, and to every one while it is away", async () => {
  const net = new FakeLinkNetwork(), ids = ["c".repeat(32), "d".repeat(32)] as const;
  const a = net.endpoint("a"), b = net.endpoint("b");
  await a.connect("b");
  const phones: DeviceRecord[] = ids.map((id) => ({ id, kind: "phone", app: "moss", os: "ios", addedAt: 1, addedBy: "code", name: "Phone", publicKey: "", runsCore: false }));
  const registry = { get: (id: string): DeviceRecord => phones.find((p) => p.id === id) ?? { id, kind: "desktop", runsCore: true, name: id, publicKey: "", addedAt: 1, addedBy: "code" }, list: () => phones };
  let time = 100, bots = true;
  const sent: string[][] = [];
  const make = (name: string, more: object = {}) => new PhoneAlerts({
    store: new MemorySecretStore(), device: () => name, now: () => time, registry: () => registry, front: () => false, ...more,
    account: () => ({ accountId: async () => "demo", mint: async () => ({ value: new Secret("test"), expiresAt: 60_000 }) }),
    fetch: async (req) => { if (req.method === "POST") sent.push(Object.keys((await req.json() as { sealed: object }).sealed)); return new Response(null, { status: 204 }); },
  });
  const here = make("a"), runs = make("b", { bots: async () => bots }), stop = here.share(a), end = runs.share(b);
  try {
    const join = (at: PhoneAlerts, id: string) => at.state(id, { v: 1, registration: { app: "moss", env: "sandbox", at: 1, publicKey: "", token: "", signature: "" } });
    for (const id of ids) await join(here, id);
    await join(runs, ids[0]);
    const report = async () => { for (let i = 0; i < 2; i++) { runs.presenceChanged(); await Bun.sleep(1); } };
    await report();
    const update = { kind: "message", bot: "alpha", session: "b_alpha", sessionKind: "bot" } as const;
    await here.notify(update, "hello", { copied: true });
    await here.notify(update, "hello");
    expect(sent).toEqual([[ids[1]], [...ids]]);
    // It says too that it tells the person of their bots while they are at it.
    expect([here.botsElsewhere(), runs.botsElsewhere()]).toEqual([true, false]);
    bots = false;
    await report();
    expect(here.botsElsewhere()).toBe(false);
    time += 21_000;
    await here.notify(update, "hello", { copied: true });
    expect(sent.at(-1)).toEqual([...ids]);
  } finally { stop(); end(); }
});
