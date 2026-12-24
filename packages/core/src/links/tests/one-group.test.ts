// The person's devices as ONE group (links/one-group.ts), between real engines' links on one in-memory network: a device
// paired with one member is on every member's list and linked with each, a member that was off learns it when it is back,
// two groups that pair are one, and a device that was removed or left is out everywhere.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { isContractError } from "../../contracts/common";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { mayAnswerCards, mayStartSessions } from "../../contracts/device-registry";
import { revokeDevice } from "../../devices/account-devices";
import { answerKeyStatement } from "../../devices/registry";
import { brokerCardOpener } from "../../devices/rpc";
import { generateEd25519, type Ed25519Key } from "../../identity/keys";
import { HandshakeClient } from "../handshake";
import { startFakeHandshake, type FakeHandshake } from "../handshake-fake";
import { MemoryNetwork } from "../memory-wire";
import { slowDrive } from "../testing";
import { type DeviceLinks, startDeviceLinks } from "../node";
import { ONE_GROUP_LINK } from "../one-group";
import { outOfDevices } from "../bot-relay";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(cond: () => boolean, what: string | (() => string) = "it", ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${typeof what === "string" ? what : what()}`);
    await Bun.sleep(20);
  }
}

interface Daemon {
  name: string;
  home: string;
  store: MemorySecretStore;
  links: DeviceLinks;
  broker: FakeApprovalBroker;
  kind: "desktop" | "phone";
  answer?: Ed25519Key;
  net: MemoryNetwork;
  hs?: FakeHandshake;
  old?: boolean;
  off(): Promise<void>;
  on(): Promise<void>;
}

async function daemon(net: MemoryNetwork, name: string, o: { hs?: FakeHandshake; kind?: "desktop" | "phone"; app?: "moss" | "code"; old?: boolean } = {}): Promise<Daemon> {
  const d = { name, home: mkdtempSync(join(tmpdir(), "moss-one-group-")), store: new MemorySecretStore(), net, kind: o.kind ?? "desktop", ...(o.hs ? { hs: o.hs } : {}), ...(o.old ? { old: true } : {}) } as Daemon;
  let running = false;
  d.on = async () => {
    d.broker = new FakeApprovalBroker({ clock: new FakeClock() });
    d.links = await startDeviceLinks({
      home: d.home, store: d.store, clock, self: { name, kind: d.kind, ...(o.app ? { app: o.app } : {}) }, wire: (k) => net.endpoint(k.publicKey),
      ...(d.hs ? { handshake: new HandshakeClient({ baseUrl: d.hs.url, clock }) } : {}),
      openCard: brokerCardOpener(d.broker), mainComputer: false, driver: false, memory: false,
      transport: { redialBackoffMs: [50, 100, 200], fastRedialWindowMs: 0, failFastMs: 50 },
      ...(d.old || d.kind === "phone" ? { oneGroup: false as const } : {}),
      ...(process.env.LANE_H_DEBUG ? { log: (l: string) => console.error(`${name} ${l}`) } : {}),
    });
    running = true;
  };
  d.off = async () => {
    if (running) await d.links.close();
    running = false;
  };
  await d.on();
  stops.push(() => d.off());
  if (d.kind === "phone") {
    // The phone's app holds a key of its own for cards, registered before it pairs.
    d.answer = generateEd25519();
    const pub = Buffer.from(d.answer.publicKey).toString("base64");
    await d.links.registry.setOwnAnswerKey(pub, "none", d.answer.sign(answerKeyStatement(d.links.key.id, pub, "none")));
  }
  return d;
}

const idOf = (d: Daemon): string => d.links.key.id;
const listOf = (d: Daemon): string[] => d.links.registry.list().filter((x) => x.id !== idOf(d)).map((x) => x.name).sort();
const linked = (a: Daemon, b: Daemon): boolean => a.links.transport.links().some((l) => l.peer === idOf(b) && l.up);

/** The person pairs the two: a code from `a`, the same words on both, one yes. */
async function pair(a: Daemon, b: Daemon): Promise<void> {
  const view = await a.links.pairing.begin();
  const joined = await b.links.pairing.join(view.qr!);
  await waitFor(() => a.links.pairing.get(view.pairingId)?.status === "words", "the words");
  await Promise.all([
    a.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true }),
    b.links.pairing.confirm(view.pairingId, joined.words!, { terminal: true }),
  ]);
  const has = (x: Daemon, y: Daemon) => x.links.registry.list().some((d) => d.id === idOf(y));
  await waitFor(() => has(a, b) && has(b, a), "both to have the other");
}
const remove = (at: Daemon, who: Daemon) => revokeDevice(at.links.revokeOptions(), idOf(who), "revoked by the user");
const allList = (ds: Daemon[], names: string[]) => waitFor(() => ds.every((d) => JSON.stringify(listOf(d)) === JSON.stringify(names.filter((n) => n !== d.name).sort())), `everyone to list ${names.join(", ")} (${ds.map((d) => `${d.name}: ${listOf(d).join(",")}`).join("; ")})`);

for (const service of [false, true]) {
  describe(service ? "with the handshake" : "without a handshake", () => {
    const start = async (...names: string[]): Promise<{ net: MemoryNetwork; ds: [Daemon, Daemon, Daemon, Daemon]; hs?: FakeHandshake }> => {
      const net = new MemoryNetwork();
      let hs: FakeHandshake | undefined;
      if (service) {
        const h = startFakeHandshake({ registrationsPerMinute: 1000 });
        hs = h;
        stops.push(() => h.stop());
      }
      const ds: Daemon[] = [];
      for (const n of names) ds.push(await daemon(net, n, hs ? { hs } : {}));
      // A row takes as many as it named.
      return { net, ds: ds as unknown as [Daemon, Daemon, Daemon, Daemon], ...(hs ? { hs } : {}) };
    };

    test("a computer and a phone paired with one member are on every member's list, linked, and no other member asks", async () => {
      const { net, ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(a, b);
      await pair(a, c);
      const p = await daemon(net, "Phone", { kind: "phone", app: "moss" });
      await pair(b, p);
      await allList([a, b, c], ["Studio", "Laptop", "Server", "Phone"]);
      await waitFor(() => linked(b, c) && linked(c, b), "Laptop and Server to link");
      expect([a, b, c].flatMap((d) => d.broker.cards())).toEqual([]);
      expect(c.links.registry.get(idOf(b))?.addedBy).toBe("group");
      // Each member checks the phone's own key itself, and the phone may do there what a paired phone may.
      const said = new TextEncoder().encode("yes to this card");
      for (const d of [a, b, c]) {
        const rec = d.links.registry.get(idOf(p))!;
        expect([mayAnswerCards(rec), mayStartSessions(rec), rec.app]).toEqual([true, true, "moss"]);
        expect(await d.links.registry.verifyAnswer(idOf(p), said, p.answer!.sign(said))).toBe(true);
        expect(await d.links.registry.verifyAnswer(idOf(p), said, generateEd25519().sign(said))).toBe(false);
      }
      // And it dials any of them.
      await p.links.registry.add({ id: idOf(c), name: "Server", kind: "desktop", runsCore: true, publicKey: c.links.key.publicKeyBase64 }, { via: "terminal" });
      await waitFor(() => linked(p, c), "the phone to link with Server");
    }, 40_000);

    test("a member that was off learns of a new device, and of a removal, when it is back", async () => {
      const { ds: [a, b, c, d] } = await start("Studio", "Laptop", "Server", "Office");
      await pair(a, b);
      await pair(a, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await c.off();
      await pair(b, d);
      await allList([a, b, d], ["Studio", "Laptop", "Server", "Office"]);
      await c.on();
      await allList([a, b, c, d], ["Studio", "Laptop", "Server", "Office"]);
      await c.off();
      await remove(a, d);
      await allList([a, b], ["Studio", "Laptop", "Server"]);
      await c.on();
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      expect(c.links.registry.get(idOf(d))?.revokedAt).toBeDefined();
      // The one that was removed is alone, and gets no link anywhere.
      await waitFor(() => listOf(d).length === 0, "Office to be alone");
      expect([a, b, c].some((x) => linked(x, d))).toBe(false);
    }, 40_000);

    test("two groups that pair are one, with no card for each hop", async () => {
      const { ds: [a, b, c, d], hs } = await start("Studio", "Laptop", "Server", "Office");
      await pair(a, b);
      await pair(c, d);
      await pair(b, c);
      await allList([a, b, c, d], ["Studio", "Laptop", "Server", "Office"]);
      expect([a, b, c, d].flatMap((x) => x.broker.cards())).toEqual([]);
      if (hs) await waitFor(() => new Set([a, b, c, d].map((x) => x.links.registry.group()?.id)).size === 1, () => `one record at the handshake: ${JSON.stringify([a, b, c, d].map((x) => [x.name, x.links.registry.group(), x.links.registry.groupsLeftFor()]))}`);
    }, 40_000);

    if (service) test("one whose join of a record never got through comes in with the others", async () => {
      const { ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(a, b);
      await pair(a, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      const ids = () => new Set([a, b, c].map((x) => x.links.registry.group()?.id));
      await waitFor(() => ids().size === 1 && !ids().has(undefined), "one record at the handshake");
      // Whoever let Server into another record had moved on before its join got there: it waits on a record nobody else is on.
      const own = c.links.registry.group()!;
      await c.links.groups!.leave();
      c.links.registry.setGroup({ id: "gone-record", joinedAt: own.joinedAt, ownKey: own.ownKey, members: {}, pendingJoin: { key: own.ownKey, t: clock.now(), sig: "x", by: "x", bysig: "x" } });
      await c.links.groups!.exchange(idOf(a)).catch(() => undefined);
      await b.links.groups!.exchange(idOf(c)).catch(() => undefined);
      await waitFor(() => ids().size === 1 && c.links.registry.group()?.pendingJoin === undefined, "Server back on the others' record");
    }, 40_000);

    test("a device nobody confirmed is refused", async () => {
      const { ds: [a, b, x] } = await start("Studio", "Laptop", "Stranger");
      await pair(a, b);
      await x.links.registry.add({ id: idOf(a), name: "Studio", kind: "desktop", runsCore: true, publicKey: a.links.key.publicKeyBase64 }, { via: "terminal" });
      const got = await x.links.transport.connect(idOf(a)).catch((e: unknown) => e);
      expect(isContractError(got)).toBe(true);
      expect(listOf(a)).toEqual(["Laptop"]);
      expect(listOf(b)).toEqual(["Studio"]);
    }, 20_000);

    test("a removed device that was off is told at the door, and what it brought in stays", async () => {
      const { ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(b, a);
      await pair(b, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await b.off();
      await remove(a, b);
      await allList([a, c], ["Studio", "Server"]);
      await b.on();
      await waitFor(() => listOf(b).length === 0, "Laptop to be alone");
      expect(listOf(a)).toEqual(["Server"]);
      expect(listOf(c)).toEqual(["Studio"]);
      await waitFor(() => linked(a, c), "the others still linked");
    }, 40_000);

    test("a device that leaves is alone at once, the others drop it, and a new pairing with any one brings it back to all", async () => {
      const { ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(a, b);
      await pair(a, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await b.links.oneGroup!.leave();
      expect(listOf(b)).toEqual([]);
      await allList([a, c], ["Studio", "Server"]);
      // By its name too, on both sides: nothing that was on its way waits for it any more.
      const out = (d: Daemon) => ["Studio", "Laptop", "Server", "Nobody"].filter((n) => outOfDevices(d.links.registry, n));
      expect([out(a), out(c), out(b)]).toEqual([["Laptop"], ["Laptop"], ["Studio", "Server"]]);
      await pair(c, b);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await waitFor(() => linked(a, b) && linked(b, c), "all linked again");
      expect([out(a), out(b), out(c)]).toEqual([[], [], []]);
    }, 40_000);

    test("a computer that was out and is paired again has the group's phones again, and one that was out before it", async () => {
      const { net, hs, ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      const phone = await daemon(net, "Phone", { kind: "phone", ...(hs ? { hs } : {}) });
      await pair(a, b);
      await pair(a, c);
      await pair(a, phone);
      await allList([a, b, c], ["Studio", "Laptop", "Server", "Phone"]);
      await remove(a, b);
      await waitFor(() => listOf(b).length === 0 && !listOf(c).includes("Laptop"), "Laptop out");
      await remove(a, c);
      await waitFor(() => listOf(c).length === 0, "Server out");
      await pair(a, b);
      await allList([a, b], ["Studio", "Laptop", "Phone"]);
      await pair(b, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server", "Phone"]);
      expect([a, b, c].map((d) => mayAnswerCards(d.links.registry.get(idOf(phone))!))).toEqual([true, true, true]);
    }, 40_000);

    test("with a slow drive, a computer paired again is linked as soon as both have it for good, and hears no word that it was removed", async () => {
      const { ds: [a, b] } = await start("Studio", "Laptop");
      await pair(a, b);
      await waitFor(() => linked(a, b) && linked(b, a), "the first link");
      const said: string[] = [], came: number[] = [];
      for (const d of [a, b]) stops.push(d.links.transport.onRevokedByPeer((peer) => said.push(peer)));
      await remove(a, b);
      await waitFor(() => listOf(b).length === 0 && said.length > 0, "Laptop out, and told so");
      expect(said.splice(0)).toEqual([idOf(a)]);
      stops.push(slowDrive(300));
      let up: number | undefined;
      for (const [x, y] of [[a, b], [b, a]] as const) {
        stops.push(x.links.registry.watch((c) => { if (c.type === "added" && c.device.id === idOf(y)) came.push(performance.now()); }));
        stops.push(x.links.transport.watch(() => { if (linked(a, b) && linked(b, a)) up ??= performance.now(); }));
      }
      await pair(a, b);
      await waitFor(() => up !== undefined, "the link");
      expect(came.length).toBe(2);
      expect(up! - Math.max(...came)).toBeLessThan(1_000);
      // It stays, through everything the pairing still writes.
      await waitFor(() => [a, b].every((d) => d.links.pairing.list().every((p) => p.status !== "confirmed")), "the pairing done");
      expect([said, linked(a, b), linked(b, a)]).toEqual([[], true, true]);
    }, 40_000);

    test("a computer that left before the last step of its pairing ran, and is paired again with another member, is linked with every one", async () => {
      const { ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(a, b);
      await pair(a, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await b.links.oneGroup!.leave();
      await waitFor(() => listOf(b).length === 0 && [a, c].every((d) => !listOf(d).includes("Laptop")), "Laptop out");
      // The pairing with Studio reaches its end only now (its writes took their time).
      await b.links.oneGroup!.paired(idOf(a));
      expect([a, c].map((d) => b.links.registry.toldAtDoor(idOf(d)))).toEqual([true, true]);
      const said: string[] = [];
      for (const d of [a, b, c]) stops.push(d.links.transport.onRevokedByPeer((peer) => said.push(`${d.name} by ${[a, b, c].find((x) => idOf(x) === peer)!.name}`)));
      await pair(c, b);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await waitFor(() => linked(a, b) && linked(b, a) && linked(b, c), "all linked again");
      expect(said).toEqual([]);
    }, 40_000);

    test("what a member says before this computer has signed for it is taken in once it has", async () => {
      const { net, hs, ds: [a, b] } = await start("Studio", "Laptop");
      const phone = await daemon(net, "Phone", { kind: "phone", ...(hs ? { hs } : {}) });
      await pair(a, b);
      await pair(b, phone);
      await allList([a, b], ["Studio", "Laptop", "Phone"]);
      // As in the moment of a pairing, before its own word about Laptop is written down.
      a.links.registry.setBelong({ ...a.links.registry.belong(), ins: [] });
      const { ins, outs } = b.links.registry.belong();
      await (await b.links.transport.connect(idOf(a))).request(ONE_GROUP_LINK.tell, { ins: ins.filter((i) => i.key !== a.links.key.publicKeyBase64), outs, where: {} });
      await a.links.oneGroup!.paired(idOf(b));
      expect(listOf(a)).toEqual(["Laptop", "Phone"]);
    }, 40_000);

    test("a device that leaves while no other is on is alone at once; the others list it until they reach it, or remove it by hand", async () => {
      const { ds: [a, b, c] } = await start("Studio", "Laptop", "Server");
      await pair(a, b);
      await pair(a, c);
      await allList([a, b, c], ["Studio", "Laptop", "Server"]);
      await a.off();
      await c.off();
      await b.links.oneGroup!.leave();
      expect(listOf(b)).toEqual([]);
      await a.on();
      await allList([a], ["Studio", "Server"]);
      await c.on();
      await allList([a, c], ["Studio", "Server"]);
      expect(listOf(b)).toEqual([]);
    }, 40_000);

    test("a computer on an older MOSS keeps the pairing it has, is told nothing of the group, and joins it once updated", async () => {
      const { net, ds: [a, b], hs } = await start("Studio", "Laptop");
      await pair(a, b);
      const o = await daemon(net, "Older", { old: true, ...(hs ? { hs } : {}) });
      await pair(a, o);
      await waitFor(() => linked(a, o), "the older one linked");
      await Bun.sleep(300);
      expect(listOf(o)).toEqual(["Studio"]);
      expect(listOf(b)).toEqual(["Studio"]);
      await o.off();
      o.old = false;
      await o.on();
      await allList([a, b, o], ["Studio", "Laptop", "Older"]);
    }, 40_000);

    test("a device removed on one computer alone, before there was a group, stays out there and is shown as such, until the person adds it back", async () => {
      const { net, hs } = await start();
      const older = (name: string) => daemon(net, name, { old: true, ...(hs ? { hs } : {}) });
      const [a, b, c] = [await older("Studio"), await older("Laptop"), await older("Server")];
      await pair(a, b);
      await pair(a, c);
      await pair(b, c);
      void revokeDevice(b.links.revokeOptions(), idOf(c));
      await waitFor(() => listOf(b).length === 1, "Laptop to have removed Server");
      for (const d of [a, b, c]) { await d.off(); d.old = false; await d.on(); }
      await waitFor(() => b.links.oneGroup!.removedHere().length === 1, "Laptop to know of Server");
      expect(b.links.oneGroup!.removedHere().map((x) => x.name)).toEqual(["Server"]);
      expect(listOf(b)).toEqual(["Studio"]);
      expect(listOf(a)).toEqual(["Laptop", "Server"]);
      b.links.oneGroup!.addBack(idOf(c));
      expect(listOf(b)).toEqual(["Server", "Studio"]);
      await waitFor(() => linked(b, c), "Laptop and Server to link");
      expect(b.links.oneGroup!.removedHere()).toEqual([]);
    }, 40_000);
  });
}
