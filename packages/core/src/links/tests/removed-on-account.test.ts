// A removal the person made on one computer, as the others hear it from the account (devices/account-devices.ts): a computer that was off lets the removed
// device in no more from its start on, and a signed-in computer that was removed itself has a new key and is signed out, so it comes back only by the person.
// Between real engines' links on one in-memory network, with the account service's stand-in.
import { PAIRING_NEW_KEY } from "@waifucave/moss-protocol";
import { startSignInStub } from "@waifucave/moss-test-harness/signin-stub";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import { revokeDevice } from "../../devices/account-devices";
import { newKeyDue, takeNewKey } from "../../devices/new-key";
import { AccountClient } from "../../identity/account";
import { startFakeAccountService } from "../../identity/account-fake";
import { DeviceKey } from "../../identity/device-key";
import { pairKeyRef } from "../handshake";
import { MemoryNetwork } from "../memory-wire";
import { type DeviceLinks, startDeviceLinks } from "../node";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; !cond();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

function stack() {
  const auth = startSignInStub();
  stops.push(() => auth.stop());
  const service = startFakeAccountService({ authUrl: auth.url, anonKey: auth.anonKey });
  stops.push(() => service.stop());
  auth.addUser({ email: "someone@example.invalid", password: "correct horse" });
  return { auth, service, net: new MemoryNetwork() };
}

class Computer {
  readonly home = mkdtempSync(join(tmpdir(), "moss-removed-account-"));
  readonly store = new MemorySecretStore();
  readonly lines: string[] = [];
  links!: DeviceLinks;
  account!: AccountClient;
  running = false;
  asksToRestart = false;
  /** What a request to the account waits for. */
  before: () => Promise<void> | void = () => undefined;
  constructor(readonly s: ReturnType<typeof stack>, readonly name: string, readonly kind: "desktop" | "phone" = "desktop") {}
  get id(): string { return this.links.key.id; }
  async on(): Promise<void> {
    await takeNewKey({ home: this.home, store: this.store });
    this.asksToRestart = false;
    this.account = new AccountClient({
      config: { authUrl: this.s.auth.url, anonKey: this.s.auth.anonKey, serviceUrl: this.s.service.url }, store: this.store, device: await DeviceKey.loadOrCreate(this.store), clock,
      fetch: async (req) => { await this.before(); return fetch(req); },
    });
    this.links = await startDeviceLinks({
      home: this.home, store: this.store, clock, self: { name: this.name, kind: this.kind }, wire: (k) => this.s.net.endpoint(k.publicKey), account: this.account,
      onNewKeyDue: () => { this.asksToRestart = true; }, mainComputer: false, memory: false, driver: { republishMs: 3_600_000 }, log: (l) => this.lines.push(l),
      transport: { redialBackoffMs: [50, 100, 200], fastRedialWindowMs: 0, failFastMs: 50 }, ...(this.kind === "phone" ? { oneGroup: false as const } : {}),
    });
    this.running = true;
  }
  async off(): Promise<void> {
    if (this.running) { await this.links.close(); this.account.close(); }
    this.running = false;
  }
  async signIn(): Promise<void> {
    await this.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    await this.links.refresh();
  }
  has(id: string): boolean { return this.links.registry.list().some((d) => d.id === id); }
}
async function computer(s: ReturnType<typeof stack>, name: string, kind?: "phone"): Promise<Computer> {
  const c = new Computer(s, name, kind);
  await c.on();
  stops.push(() => c.off());
  return c;
}
async function pair(a: Computer, b: Computer): Promise<void> {
  const view = await a.links.pairing.begin(), joined = await b.links.pairing.join(view.qr!);
  await waitFor(() => a.links.pairing.get(view.pairingId)?.status === "words", "the words");
  await Promise.all([a, b].map((x) => x.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true })));
  await waitFor(() => a.has(b.id) && b.has(a.id), "both to have the other");
}
const remove = (at: Computer, id: string) => revokeDevice(at.links.revokeOptions(), id, "revoked by the user");

/** Studio and Laptop, signed in and paired, with a phone; the phone is removed on Studio while Laptop is off, and Studio goes off too. */
async function phoneRemovedWhileOff(): Promise<{ s: ReturnType<typeof stack>; a: Computer; b: Computer; phone: Computer }> {
  const s = stack();
  const a = await computer(s, "Studio"), b = await computer(s, "Laptop"), phone = await computer(s, "Phone", "phone");
  await pair(a, b);
  await pair(a, phone);
  await waitFor(() => b.has(phone.id), "Laptop to have the phone");
  for (const c of [a, b]) await c.signIn();
  await b.off();
  const account = await a.account.accountId();
  await remove(a, phone.id);
  await waitFor(() => account !== null && s.service.removed(account).includes(phone.id), "the account to know");
  await a.off();
  return { s, a, b, phone };
}

describe("a phone removed while a computer was off", () => {
  test("is refused there from the start on, before any other computer is reached", async () => {
    const { b, phone } = await phoneRemovedWhileOff();
    await b.on();
    // As its links come up: nobody is let in before the account was asked.
    expect(b.has(phone.id)).toBe(false);
    expect(b.links.registry.get(phone.id)?.revokedAt).toBeDefined();
    expect(b.lines.some((l) => l.includes("1 device(s) removed on the account are out here"))).toBe(true);
    await phone.links.registry.add({ id: b.id, name: "Laptop", kind: "desktop", runsCore: true, publicKey: b.links.key.publicKeyBase64 }, { via: "terminal" });
    expect(await phone.links.transport.connect(b.id).then(() => "let in", () => "refused")).toBe("refused");
    // With its old key it isn't paired either.
    const code = await b.links.pairing.begin();
    await expect(phone.links.pairing.join(code.qr!)).rejects.toThrow();
    expect(b.links.pairing.get(code.pairingId)?.status).toBe("waiting");
  }, 40_000);

  test("that was paired with it there: what their pairing kept goes too, at the start as at a sync", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop"), phone = await computer(s, "Phone", "phone");
    await pair(a, b);
    await pair(b, phone);
    await waitFor(() => a.has(phone.id), "Studio to have the phone");
    for (const c of [a, b]) await c.signIn();
    const kept = pairKeyRef(b.links.registry.pairs().find((p) => p.peer === phone.id)!.pairId);
    expect(await b.store.get(kept)).toBeDefined();
    const account = await a.account.accountId();
    await b.off();
    await remove(a, phone.id);
    await waitFor(() => account !== null && s.service.removed(account).includes(phone.id), "the account to know");
    await a.off();
    await b.on();
    expect(b.has(phone.id)).toBe(false);
    for (const end = Date.now() + 10_000; (await b.store.get(kept)) != null && Date.now() < end;) await Bun.sleep(20);
    expect((await b.store.get(kept)) ?? null).toBeNull();
  }, 40_000);

  test("with an account that is slow to answer the links start all the same, and its word counts when it comes", async () => {
    const { b, phone } = await phoneRemovedWhileOff();
    let answer!: () => void;
    const held = new Promise<void>((r) => { answer = r; });
    b.before = () => held;
    const from = performance.now();
    await b.on();
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(b.has(phone.id)).toBe(true);
    answer();
    await waitFor(() => !b.has(phone.id), "the phone to be out");
  }, 40_000);

  test("with no answer from the account the links start as they are", async () => {
    const { b, phone } = await phoneRemovedWhileOff();
    b.before = () => { throw new Error("no internet"); };
    await b.on();
    expect(b.has(phone.id)).toBe(true);
    expect(b.lines.some((l) => l.includes("the account didn't answer"))).toBe(true);
    // Once there is internet again, its next sync hears it.
    b.before = () => undefined;
    await b.links.refresh();
    await waitFor(() => !b.has(phone.id), "the phone to be out");
  }, 40_000);

  test("one it never had is known there as removed too: its key is refused at pairing", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop"), phone = await computer(s, "Phone", "phone");
    await pair(a, phone);
    for (const c of [a, b]) await c.signIn();
    await remove(a, phone.id);
    await b.links.refresh();
    expect(b.links.registry.get(phone.id)).toBeUndefined();
    const code = await b.links.pairing.begin();
    await expect(phone.links.pairing.join(code.qr!)).rejects.toThrow();
    expect(b.links.pairing.get(code.pairingId)?.status).toBe("waiting");
  }, 40_000);
});

describe("a signed-in computer that was removed", () => {
  test("has a new key and is signed out: no other computer has it again until the person signs in there", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop");
    for (const c of [a, b, a]) await c.signIn();
    await waitFor(() => a.has(b.id) && b.has(a.id), "the two to have each other by the account");
    const old = b.id;
    await b.off();
    await remove(a, old);
    await b.on();
    await waitFor(() => b.asksToRestart, "Laptop to have heard");
    expect([b.has(a.id), (await b.account.status()).signedIn, newKeyDue(b.home)]).toEqual([false, false, old]);
    await expect(b.links.pairing.begin()).rejects.toThrow(PAIRING_NEW_KEY);
    await b.off();
    await b.on();
    expect(b.id).not.toBe(old);
    await b.links.refresh();
    await a.links.refresh();
    expect([a.has(b.id), a.has(old), b.has(a.id)]).toEqual([false, false, false]);
    // Signing in there is what brings it back, as a new device; its old id stays out.
    await b.signIn();
    await a.links.refresh();
    await waitFor(() => a.has(b.id) && b.has(a.id), "the two to have each other again");
    expect(a.has(old)).toBe(false);
  }, 40_000);
});
