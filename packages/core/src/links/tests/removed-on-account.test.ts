// A removal the person made on one computer, as the others hear it from the account (devices/account-devices.ts): a computer that was off lets the removed
// device in no more from its start on, and a signed-in computer that was removed itself has a new key and is signed out, so it comes back only by the person.
// Between real engines' links on one in-memory network, with the account service's stand-in.
import { PAIRING_NEW_KEY, PAIRING_REMOVED_THERE } from "@waifucave/moss-protocol";
import { startSignInStub } from "@waifucave/moss-test-harness/signin-stub";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import { revokeDevice } from "../../devices/account-devices";
import { copiesOwed, newKeyDue, takeNewKey } from "../../devices/new-key";
import type { SecretStore as NamedSecretStore } from "../../auth/secret-store";
import { ContractError } from "../../contracts/common";
import type { NoticeInput } from "../../engine-notices/store";
import { type KeySync, notifyingSecretStore } from "../../sync/keys";
import { type SignInSync, startSignInSync } from "../../sync/refresher";
import { AccountClient } from "../../identity/account";
import { startFakeAccountService } from "../../identity/account-fake";
import { DeviceKey } from "../../identity/device-key";
import { pairKeyRef } from "../handshake";
import { MemoryNetwork } from "../memory-wire";
import { type DeviceLinks, startDeviceLinks, startKeySync } from "../node";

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

/** The person's keys as the engine's named store keeps them; `locked` as a store nobody opened yet. */
class KeyStore implements NamedSecretStore {
  readonly items = new Map<string, string>();
  locked = false;
  #open(): void { if (this.locked) throw new ContractError("locked", "the store is locked"); }
  async get(name: string): Promise<string | null> { this.#open(); return this.items.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.#open(); this.items.set(name, value); }
  async delete(name: string): Promise<boolean> { this.#open(); return this.items.delete(name); }
}
const OPENAI = "openai:default", ANTHROPIC = "anthropic:default", CODEX = "codex-oauth:default", XAI = "xai-oauth:default";
const apiKey = (n: number) => JSON.stringify({ kind: "api-key", key: `sk-dummy-${n}` });
const signInOf = (n: number) => JSON.stringify({ kind: "oauth", accessToken: `at-dummy-${n}`, refreshToken: `rt-dummy-${n}`, expiresAt: Date.now() + 3_600_000 });

class Computer {
  readonly home = mkdtempSync(join(tmpdir(), "moss-removed-account-"));
  readonly store = new MemorySecretStore();
  readonly lines: string[] = [];
  links!: DeviceLinks;
  account!: AccountClient;
  running = false;
  asksToRestart = false;
  /** The stores of its keys and sign-ins, over its restarts, and the two lists that keep them alike on the person's computers (as the daemon starts them). */
  readonly secrets = new KeyStore();
  readonly named = notifyingSecretStore(this.secrets);
  readonly notices: NoticeInput[] = [];
  lists: { keys: KeySync; signIns: SignInSync } | undefined;
  /** What a request to the account waits for. */
  before: (req: Request) => Promise<void> | void = () => undefined;
  constructor(readonly s: ReturnType<typeof stack>, readonly name: string, readonly kind: "desktop" | "phone" = "desktop") {}
  get id(): string { return this.links.key.id; }
  async on(): Promise<void> {
    await takeNewKey({ home: this.home, store: this.store });
    this.asksToRestart = false;
    this.account = new AccountClient({
      config: { authUrl: this.s.auth.url, anonKey: this.s.auth.anonKey, serviceUrl: this.s.service.url }, store: this.store, device: await DeviceKey.loadOrCreate(this.store), clock,
      fetch: async (req) => { await this.before(req); return fetch(req); },
    });
    this.links = await startDeviceLinks({
      home: this.home, store: this.store, clock, self: { name: this.name, kind: this.kind }, wire: (k) => this.s.net.endpoint(k.publicKey), account: this.account,
      onNewKeyDue: () => { this.asksToRestart = true; }, mainComputer: false, memory: false, driver: { republishMs: 3_600_000 }, log: (l) => this.lines.push(l),
      transport: { redialBackoffMs: [50, 100, 200], fastRedialWindowMs: 0, failFastMs: 50 }, ...(this.kind === "phone" ? { oneGroup: false as const } : {}),
    });
    this.running = true;
  }
  async startLists(): Promise<void> {
    const l = this.links, common = { home: this.home, scanEveryMs: 0 };
    const signIns = await startSignInSync({
      ...common, self: l.key.id, key: l.key, transport: l.transport, registry: l.registry, now: () => l.clock.now(), stores: { named: this.named, contract: this.store }, holdsLease: () => false,
    });
    const keys = await startKeySync(l, {
      ...common, contract: this.store, named: this.named, notices: { add: (n) => this.notices.push(n) }, leftRetryMs: 50, signIns: signIns.stream,
      signInsRevoked: (peer) => signIns.revokedBy(peer), signInsLeft: signIns.left,
    });
    this.lists = { keys, signIns };
  }
  holds(name: string): boolean { return this.secrets.items.has(name); }
  async off(): Promise<void> {
    this.lists?.keys.close();
    this.lists?.signIns.close();
    this.lists = undefined;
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

describe("what the account says was removed, for all of the person's devices", () => {
  test("a phone is let in by none of them again through one that still had it, which hears it from there; also after a restart with no internet", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop"), mini = await computer(s, "Mini"), phone = await computer(s, "Phone", "phone");
    await pair(mini, phone);
    await a.signIn();
    await a.account.revokeDevice(phone.id);
    await b.signIn();
    // Laptop never had the phone, and knows it as removed across a start without the account.
    await b.off();
    b.before = () => { throw new Error("no internet"); };
    await b.on();
    await pair(b, mini);
    await waitFor(() => !mini.has(phone.id), "Mini to have put the phone out");
    expect([b.links.registry.get(phone.id), b.links.oneGroup!.isOut(phone.id), b.links.oneGroup!.removedHere()]).toEqual([undefined, true, []]);
    const code = await mini.links.pairing.begin();
    await expect(phone.links.pairing.join(code.qr!)).rejects.toThrow();
  }, 40_000);

  test("a computer that isn't signed in hears over its links of one that was removed on the account by another, and nobody offers to add it back", async () => {
    const s = stack();
    const [studio, laptop, tower, mini] = [await computer(s, "Studio"), await computer(s, "Laptop"), await computer(s, "Tower"), await computer(s, "Mini")];
    for (const c of [studio, laptop, tower, studio, laptop]) await c.signIn();
    await waitFor(() => studio.has(tower.id) && laptop.has(tower.id) && tower.has(studio.id), "the three to have each other by the account");
    // Mini is paired with the one, then with the other, by a code each: neither of them brings the other to it.
    for (const c of [laptop, tower]) await c.off();
    await pair(studio, mini);
    await studio.off();
    await tower.on();
    await pair(tower, mini);
    await tower.off();
    expect([mini.has(tower.id), mini.has(studio.id)]).toEqual([true, true]);
    await laptop.on();
    await remove(laptop, tower.id);
    // Laptop is no computer Mini knows by its own word: Studio hears it from the account, and tells Mini.
    await studio.on();
    await waitFor(() => !mini.has(tower.id), "Mini to have heard");
    expect([studio, laptop, mini].map((c) => [c.has(tower.id), c.links.oneGroup!.removedHere().map((d) => d.name)])).toEqual([[false, []], [false, []], [false, []]]);
    await tower.on();
    expect(await tower.links.transport.connect(mini.id).then(() => "let in", () => "refused")).toBe("refused");
  }, 40_000);

  test("a computer that belongs to somebody else and once removed this one changes nothing here: signed in, with its devices, its key and its keys", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop"), other = await computer(s, "Elsewhere");
    for (const c of [a, b, a]) await c.signIn();
    await waitFor(() => a.has(b.id) && b.has(a.id), "the two to have each other by the account");
    await other.links.registry.add({ id: b.id, name: "Laptop", kind: "desktop", runsCore: true, publicKey: b.links.key.publicKeyBase64 }, { via: "terminal" });
    await other.links.registry.revoke(b.id);
    const code = await other.links.pairing.begin();
    await expect(b.links.pairing.join(code.qr!)).rejects.toThrow(PAIRING_REMOVED_THERE);
    expect([b.has(a.id), (await b.account.status()).signedIn, newKeyDue(b.home), copiesOwed(b.home, "keys"), b.asksToRestart]).toEqual([true, true, undefined, undefined, false]);
    // Signed in with no other device it is the same.
    await a.account.signOut();
    await b.links.refresh();
    await waitFor(() => !b.has(a.id), "Laptop to be the only one");
    await expect(b.links.pairing.join(code.qr!)).rejects.toThrow(PAIRING_REMOVED_THERE);
    expect((await b.account.status()).signedIn).toBe(true);
    // Signed out, with nobody: it gets a new key for that pairing, and keeps the keys it has.
    await b.account.signOut();
    await expect(b.links.pairing.join(code.qr!)).rejects.toThrow(PAIRING_NEW_KEY);
    expect([newKeyDue(b.home), copiesOwed(b.home, "keys"), b.asksToRestart]).toEqual([b.id, undefined, true]);
  }, 40_000);

  test("a removal that a service of before removals by id couldn't take is sent again until one has", async () => {
    const s = stack();
    const a = await computer(s, "Studio"), phone = await computer(s, "Phone", "phone");
    await pair(a, phone);
    await a.signIn();
    s.service.older = true;
    await remove(a, phone.id);
    const owed = () => a.links.registry.pendingRevokes().filter((r) => r.device === phone.id).flatMap((r) => r.steps);
    expect(owed()).toContain("account");
    await a.links.refresh();
    expect(owed()).toContain("account");
    s.service.older = false;
    await a.links.refresh();
    expect(owed()).not.toContain("account");
    expect(s.service.removed((await a.account.accountId())!)).toEqual([phone.id]);
  }, 40_000);
});

describe("the keys and sign-ins a removed computer had of the others", () => {
  /** Studio and Laptop with each other's: Studio's OpenAI key and Codex sign-in, Laptop's Anthropic key and xAI sign-in, on both. */
  async function alike(o: { signedIn: boolean; paired: boolean }): Promise<{ s: ReturnType<typeof stack>; a: Computer; b: Computer }> {
    const s = stack();
    const a = await computer(s, "Studio"), b = await computer(s, "Laptop");
    if (o.paired) await pair(a, b);
    if (o.signedIn) {
      for (const c of [a, b, a]) await c.signIn();
      await waitFor(() => a.has(b.id) && b.has(a.id), "the two to have each other");
    }
    for (const c of [a, b]) await c.startLists();
    await a.named.set(OPENAI, apiKey(1));
    await a.named.set(CODEX, signInOf(2));
    await b.named.set(ANTHROPIC, apiKey(3));
    await b.named.set(XAI, signInOf(4));
    await a.links.transport.connect(b.id);
    await waitFor(() => [a, b].every((c) => [OPENAI, CODEX, ANTHROPIC, XAI].every((k) => c.holds(k))), "both to have the four");
    return { s, a, b };
  }
  const left = (c: Computer) => [...c.secrets.items.keys()].sort();
  const OWN = [ANTHROPIC, XAI];
  /** It starts again for its new key; what it has then, and after it was paired with Studio once more. */
  async function again(b: Computer): Promise<void> {
    await waitFor(() => b.asksToRestart, "Laptop to have heard");
    await b.off();
    await b.on();
    await b.startLists();
    await waitFor(() => b.lists?.keys.owes === false, "nothing to be owed");
    expect([left(b), copiesOwed(b.home, "keys"), copiesOwed(b.home, "signIns")]).toEqual([OWN, undefined, undefined]);
  }

  test("go when it hears of its removal from the account alone, with no code ever used and the others off; its own stay", async () => {
    const { a, b } = await alike({ signedIn: true, paired: false });
    await b.off();
    await remove(a, b.id);
    await a.off();
    await b.on();
    await b.startLists();
    await waitFor(() => left(b).length === 2, "the copies to be gone");
    expect(left(b)).toEqual(OWN);
    await again(b);
    expect(b.notices.map((n) => n.kind)).toEqual(["keys-removed-revoked"]);
    // The person's other computer has all of them as before.
    expect(left(a)).toEqual([ANTHROPIC, CODEX, OPENAI, XAI].sort());
  }, 40_000);

  test("a computer starts offline after the first list and pairs again", async () => {
    const { a, b } = await alike({ signedIn: true, paired: false });
    const old = b.id;
    await b.off();
    await remove(a, old);
    await a.off();
    let listed = false;
    b.before = (req) => {
      if (listed || req.method !== "GET" || new URL(req.url).pathname !== "/v1/devices") throw new Error("offline");
      listed = true;
    };
    await b.on();
    await b.startLists();
    await waitFor(() => b.asksToRestart && left(b).length === 2, "Laptop to be ready");
    expect([listed, (await b.account.status()).signedIn, left(b)]).toEqual([true, false, OWN]);
    await again(b);
    expect(b.id).not.toBe(old);
    b.before = () => undefined;
    await a.on();
    await a.account.signOut();
    await pair(a, b);
    expect(a.has(old)).toBe(false);
    await a.links.transport.connect(b.id);
  }, 40_000);

  test("go when it hears of it over its link alone", async () => {
    const { a, b } = await alike({ signedIn: false, paired: true });
    await remove(a, b.id);
    await waitFor(() => left(b).length === 2, "the copies to be gone");
    expect(left(b)).toEqual(OWN);
    await again(b);
  }, 40_000);

  test("go when it hears of it both ways", async () => {
    const { a, b } = await alike({ signedIn: true, paired: true });
    await remove(a, b.id);
    await b.links.refresh();
    await waitFor(() => left(b).length === 2, "the copies to be gone");
    expect(left(b)).toEqual(OWN);
    await again(b);
  }, 40_000);

  test("go when the account answered before the two lists were started", async () => {
    const { a, b } = await alike({ signedIn: true, paired: true });
    await b.off();
    await remove(a, b.id);
    await a.off();
    await b.on();
    await waitFor(() => b.asksToRestart, "Laptop to have heard");
    await b.startLists();
    await waitFor(() => left(b).length === 2, "the copies to be gone");
    expect(left(b)).toEqual(OWN);
    await again(b);
  }, 40_000);

  test("go at its next start when MOSS was stopped before they were, and are offered to nobody there", async () => {
    const { a, b } = await alike({ signedIn: true, paired: false });
    await b.off();
    await remove(a, b.id);
    await a.off();
    await b.on();
    await waitFor(() => b.asksToRestart, "Laptop to have heard");
    expect([left(b).length, copiesOwed(b.home, "keys"), copiesOwed(b.home, "signIns")]).toEqual([4, {}, {}]);
    await b.off();
    // Under its new key, with a store that isn't open yet: they are written down, and go once it is.
    b.secrets.locked = true;
    await b.on();
    await b.startLists();
    expect(left(b).length).toBe(4);
    const ids = (c: { ids(): string[]; meta(id: string): { deleted: boolean } | undefined }) => c.ids().filter((id) => c.meta(id)?.deleted === false);
    expect([ids(b.lists!.keys.stream), ids(b.lists!.signIns.stream)]).toEqual([[`named:${ANTHROPIC}`], [`named:${XAI}`]]);
    b.secrets.locked = false;
    await waitFor(() => b.lists?.keys.owes === false, "nothing to be owed");
    expect(left(b)).toEqual(OWN);
    // Its own sign-in is renewed by it under its new id.
    expect(b.lists!.signIns.source.refresherOf(`named:${XAI}`)).toBe(b.id);
  }, 40_000);
});
