// A device removed while it is being paired is out everywhere: on this computer, in the group's record here and at the
// service, and after a restart. Between real engines' links on one in-memory network; the requests that cross a removal
// are held and let go in the order a row names. Each row in both modes: the person's one group, and an older MOSS's rules.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAIRING_NEW_KEY } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { revokeDevice } from "../../devices/account-devices";
import { takeNewKey } from "../../devices/new-key";
import { JOIN_LASTS_MS } from "../../devices/registry";
import { brokerCardOpener } from "../../devices/rpc";
import { HandshakeClient } from "../handshake";
import { type FakeHandshake, startFakeHandshake } from "../handshake-fake";
import { MemoryNetwork } from "../memory-wire";
import { type DeviceLinks, startDeviceLinks } from "../node";
import { ALPN_LINK, WireOffline } from "../wire";

let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(cond: () => boolean, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

class LaterClock extends SystemClock {
  later = 0;
  override now(): number { return super.now() + this.later; }
}

class Daemon {
  readonly home = mkdtempSync(join(tmpdir(), "moss-removed-"));
  readonly store = new MemorySecretStore();
  readonly clock = new LaterClock();
  links!: DeviceLinks;
  broker!: FakeApprovalBroker;
  running = false;
  /** It was removed, and asks to be started again. */
  asksToRestart = false;
  /** What a request to the service waits for; one that throws never gets there. */
  before: (req: { method: string; path: string }) => Promise<void> | void = () => undefined;
  constructor(readonly net: MemoryNetwork, readonly hs: FakeHandshake, readonly name: string, readonly oneGroup: boolean) {}
  get id(): string { return this.links.key.id; }
  async on(): Promise<void> {
    await takeNewKey({ home: this.home, store: this.store });
    this.asksToRestart = false;
    this.broker = new FakeApprovalBroker({ clock: new FakeClock() });
    this.links = await startDeviceLinks({
      home: this.home, store: this.store, clock: this.clock, self: { name: this.name }, wire: (k) => this.net.endpoint(k.publicKey),
      handshake: new HandshakeClient({
        baseUrl: this.hs.url, clock: new SystemClock(),
        fetch: async (req) => { await this.before({ method: req.method, path: new URL(req.url).pathname }); return fetch(req); },
      }),
      onNewKeyDue: () => { this.asksToRestart = true; },
      openCard: brokerCardOpener(this.broker), mainComputer: false, driver: false, memory: false,
      transport: { redialBackoffMs: [50, 100, 200], fastRedialWindowMs: 0, failFastMs: 50 },
      ...(this.oneGroup ? {} : { oneGroup: false as const }),
    });
    this.running = true;
  }
  async off(): Promise<void> {
    if (this.running) await this.links.close();
    this.running = false;
  }
  has(d: Daemon): boolean { return this.links.registry.list().some((x) => x.id === d.id); }
  member(d: Daemon): string | undefined { return this.links.registry.group()?.members[d.id]?.key; }
  onDrive(id: string): boolean { return id in JSON.parse(readFileSync(join(this.home, "devices", "registry.json"), "utf8")).group.members; }
  open(id: string): boolean { return this.links.registry.pendingRevokes().some((r) => r.device === id && r.steps.includes("handshake-group")); }
}

/** A gate a request waits at, and the count of those that came to it. */
function gate(): { open(): void; wait(): Promise<void>; came: number } {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  const g = { came: 0, open, wait: () => { g.came++; return opened; } };
  return g;
}

const isJoin = (r: { method: string; path: string }) => r.method === "POST" && r.path.endsWith("/members");
const isGroupRead = (r: { method: string; path: string }) => r.method === "GET" && /\/groups\/[^/]+$/.test(r.path);

async function start(oneGroup: boolean, ...names: string[]): Promise<{ hs: FakeHandshake; ds: [Daemon, Daemon, Daemon, Daemon] }> {
  const hs = startFakeHandshake({ registrationsPerMinute: 1000, voteAfterMs: 0 });
  stops.push(() => hs.stop());
  const net = new MemoryNetwork();
  const ds = names.map((n) => new Daemon(net, hs, n, oneGroup));
  for (const d of ds) { await d.on(); stops.push(() => d.off()); }
  // A row takes as many as it named.
  return { hs, ds: ds as [Daemon, Daemon, Daemon, Daemon] };
}

/** The person pairs the two and says yes on both; `both` settles when both are through. */
async function pairing(a: Daemon, b: Daemon): Promise<{ both: Promise<unknown> }> {
  const view = await a.links.pairing.begin();
  const joined = await b.links.pairing.join(view.qr!);
  await waitFor(() => a.links.pairing.get(view.pairingId)?.status === "words", "the words");
  return { both: Promise.allSettled([a, b].map((x) => x.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true }))) };
}
async function pair(a: Daemon, b: Daemon): Promise<void> {
  await (await pairing(a, b)).both;
  await waitFor(() => a.has(b) && b.has(a) && a.member(b) !== undefined && b.member(a) !== undefined && b.links.pairing.list().every((p) => p.status !== "confirmed"), "the two to be paired");
}
const groupStep = (o: Awaited<ReturnType<typeof revokeDevice>>) => o.steps.find((s) => s.step === "handshake-group");
const refused = (from: Daemon, to: Daemon) => from.links.transport.connect(to.id).then(() => "let in", () => "refused");

for (const oneGroup of [true, false]) {
  describe(oneGroup ? "one group" : "an older MOSS's rules", () => {
    test("a device removed while its key in the group is looked up is out of the group's record, after a restart too", async () => {
      const { hs, ds: [a, d] } = await start(oneGroup, "Studio", "Mini");
      await pair(a, d);
      const g = a.links.registry.group()!.id, key = a.member(d)!, id = d.id;
      await waitFor(() => hs.groups.get(g)?.members.has(key) === true, "the Mini to be in the group");
      // The Mini says its key while this computer doesn't hold it, and the look-up of it is under way as the person removes the Mini.
      const { [id]: _, ...others } = a.links.registry.group()!.members;
      a.links.registry.setGroup({ ...a.links.registry.group()!, members: others });
      const read = gate(), cut = gate();
      a.before = (r) => (isGroupRead(r) ? read.wait() : r.method === "DELETE" ? cut.wait() : undefined);
      void d.links.groups!.exchange(a.id).catch(() => undefined);
      await waitFor(() => read.came > 0, "the look-up");
      const out = revokeDevice(a.links.revokeOptions(), id);
      expect(a.links.registry.get(id)?.revokedAt).toBeNumber();
      read.open();
      await Bun.sleep(300);
      cut.open();
      await out;
      a.before = () => undefined;
      expect(a.member(d)).toBeUndefined();
      await a.links.registry.kept();
      expect(a.onDrive(id)).toBe(false);
      await a.off();
      await a.on();
      expect([a.member(d), a.has(d)]).toEqual([undefined, false]);
      expect(await refused(d, a)).toBe("refused");
    }, 40_000);

    test("a device removed while it is being paired is out of the group at the service too, and only then is the removal done", async () => {
      const { hs, ds: [a, d] } = await start(oneGroup, "Studio", "Mini");
      const { join: held, key, g, id } = await removedBeforeItsJoin(a, d);
      expect([hs.groups.get(g)?.members.has(key), a.open(id)]).toEqual([false, true]);
      held.open();
      await waitFor(() => hs.groups.get(g)?.members.has(key) === true, "the join to get there");
      await waitFor(() => !a.open(id), "the last step", 25_000);
      expect([hs.groups.get(g)?.members.has(key), a.member(d), a.has(d)]).toEqual([false, undefined, false]);
      expect(await refused(d, a)).toBe("refused");
    }, 60_000);

    test("a computer that was off for the rest of a removal takes it up at its next start, however much later", async () => {
      const { hs, ds: [a, d] } = await start(oneGroup, "Studio", "Mini");
      const { join: held, key, g, id } = await removedBeforeItsJoin(a, d);
      await a.off();
      held.open();
      await waitFor(() => hs.groups.get(g)?.members.has(key) === true, "the join to get there");
      a.clock.later = 3 * 86_400_000;
      await a.on();
      expect(a.open(id)).toBe(true);
      await a.links.refresh();
      expect([hs.groups.get(g)?.members.has(key), a.open(id)]).toEqual([false, false]);
    }, 40_000);

    test("a removal whose device never came into the group at the service is done once it can't come any more", async () => {
      const { ds: [a, d] } = await start(oneGroup, "Studio", "Mini");
      const { id } = await removedBeforeItsJoin(a, d);
      await a.links.refresh();
      expect(a.open(id)).toBe(true);
      a.clock.later = JOIN_LASTS_MS;
      await a.links.refresh();
      expect(a.open(id)).toBe(false);
    }, 40_000);

    test("a device the person pairs again stays, also when its removal had a step left", async () => {
      const { hs, ds: [a, d] } = await start(oneGroup, "Studio", "Mini");
      const { join: held, g, id, done } = await removedBeforeItsJoin(a, d);
      expect(a.open(id)).toBe(true);
      d.before = (r) => (isJoin(r) ? held.wait() : undefined);
      held.open();
      await done;
      await d.links.pairing.settled();
      // With the key it had it is turned away. In one group the Mini hears that it is out, and starts again with a new one.
      if (!oneGroup) {
        await expect(pairing(a, d)).rejects.toThrow();
        return;
      }
      await waitFor(() => d.asksToRestart && !d.has(a) && d.links.registry.group() === undefined, "the Mini to have left");
      await expect(pairing(a, d)).rejects.toThrow(PAIRING_NEW_KEY);
      await d.off();
      await d.on();
      expect(d.id).not.toBe(id);
      await pair(a, d);
      await waitFor(() => a.member(d) === d.links.registry.group()?.ownKey, "both to hold the key it came with now");
      const own = d.links.registry.group()!;
      expect(own.id).toBe(g);
      await waitFor(() => hs.groups.get(g)?.members.has(own.ownKey) === true, "the Mini to be in the group again");
      for (const later of [0, JOIN_LASTS_MS, 2 * JOIN_LASTS_MS]) {
        a.clock.later = later;
        await a.links.refresh();
        expect([hs.groups.get(g)?.members.has(own.ownKey), a.member(d), a.has(d)]).toEqual([true, own.ownKey, true]);
      }
      expect(a.open(id)).toBe(false);
    }, 60_000);
  });
}

for (const third of [true, false]) {
  test(`another of the person's computers finishes the removal while the one it was made on is off${third ? "" : ", also when it is the only one left on"}`, async () => {
    const { hs, ds: [a, b, d, c] } = await start(true, "Studio", "Laptop", "Mini", ...(third ? ["Server"] : []));
    await pair(a, b);
    if (third) {
      await pair(a, c);
      await waitFor(() => b.member(c) !== undefined && c.member(b) !== undefined, "Laptop and Server to know each other's key");
    }
    const { join: held, key, g, id } = await removedBeforeItsJoin(a, d);
    await waitFor(() => b.open(id), "the Laptop to know of it");
    await a.off();
    held.open();
    await waitFor(() => hs.groups.get(g)?.members.has(key) === true, "the join to get there");
    b.clock.later = JOIN_LASTS_MS;
    await b.links.refresh();
    expect([b.open(id), b.has(d), await refused(d, b)]).toEqual([false, false, "refused"]);
    // Two of them agree, and the device leaves the record. One alone goes on in a new record, and the other follows it there.
    const now = b.links.registry.group()!;
    expect(now.id === g).toBe(third);
    expect([hs.groups.get(now.id)!.members.has(key), hs.groups.get(now.id)!.members.has(now.ownKey)]).toEqual([false, true]);
    await a.on();
    await a.links.refresh();
    await waitFor(() => a.links.registry.group()?.id === now.id && hs.groups.get(now.id)!.members.has(a.links.registry.group()!.ownKey), "the Studio to be in the same record");
    expect([hs.groups.get(now.id)!.members.has(key), a.has(d), await refused(d, a)]).toEqual([false, false, "refused"]);
  }, 60_000);
}

test("the Mini learns it was removed even when its first link comes after the removal", async () => {
  const { ds: [a, d] } = await start(true, "Studio", "Mini");
  // The pairing has its own connection. Only the Mini can dial an ordinary link, after Studio removed it.
  const links = gate();
  for (const x of [a, d]) {
    const endpoint = x.net.endpoint(x.links.key.publicKey);
    const dial = endpoint.dial.bind(endpoint);
    endpoint.dial = async (target, opts) => {
      if (opts.alpn === ALPN_LINK) {
        if (x === a) throw new WireOffline("the Mini is offline");
        await links.wait();
      }
      return dial(target, opts);
    };
  }
  const { join: held, done } = await removedBeforeItsJoin(a, d);
  d.before = () => undefined;
  held.open();
  await done;
  await d.links.pairing.settled();
  expect(d.has(a)).toBe(true);
  expect(d.links.registry.belong().aware).not.toContain(a.id);
  expect(a.links.registry.toldAtDoor(d.id)).toBe(true);
  links.open();
  await waitFor(() => !d.has(a) && d.links.registry.group() === undefined, "the Mini to have left after its first dial");
  expect(await refused(d, a)).toBe("refused");
}, 40_000);

test("an older MOSS's rules: the other computer is asked once for a removal's last step, also when it is looked at twice", async () => {
  const { hs, ds: [a, b, d] } = await start(false, "Studio", "Laptop", "Mini");
  await pair(a, b);
  const { join: held, key, g, id } = await removedBeforeItsJoin(a, d);
  held.open();
  await waitFor(() => hs.groups.get(g)?.members.has(key) === true, "the join to get there");
  await waitFor(() => b.broker.cards().length > 0, "the Laptop's card", 25_000);
  const looks = [a.links.refresh(), a.links.refresh()];
  await Bun.sleep(500);
  const cards = b.broker.cards();
  expect(cards.map((c) => c.change)).toEqual(["device-revoke"]);
  await b.broker.answer(cards[0]!.id, {
    optionId: "approve", hash: cards[0]!.hash, proof: { via: "sealed-frame", frame: b.broker.frameChannel(cards[0]!.id)!, input: "click", at: Date.now() },
  }, { role: "app" });
  await Promise.all(looks);
  expect([hs.groups.get(g)?.members.has(key), a.open(id), a.has(d)]).toEqual([false, false, false]);
}, 60_000);

/** The person pairs `d` with `a` and removes it there while its join is still on its way; `d` reaches the service with nothing else. */
async function removedBeforeItsJoin(a: Daemon, d: Daemon): Promise<{ join: ReturnType<typeof gate>; key: string; g: string; id: string; done: Promise<unknown> }> {
  const held = gate();
  d.before = (r) => { if (isJoin(r)) return held.wait(); if (r.method === "DELETE") throw new Error("no network"); };
  const { both } = await pairing(a, d);
  await waitFor(() => held.came > 0 && a.member(d) !== undefined, "the join to be on its way");
  const [key, g, id] = [a.member(d)!, a.links.registry.group()!.id, d.id];
  expect(groupStep(await revokeDevice(a.links.revokeOptions(), id))).toMatchObject({ ok: false });
  expect([a.has(d), a.member(d)]).toEqual([false, undefined]);
  return { join: held, key, g, id, done: both };
}
