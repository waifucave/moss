// A link whose peer told this device it was revoked there (`peerRevoked`) is not wanted again by a connection already on its way in, a dial-now or a connect: "stops dialling" holds whatever order those arrive in.
// (The real-iroh row, sidecar.test.ts "a revoked device is told so at the sidecar's door", saw `wanted` true after the peer's answer on a loaded runner: the late inbound connection set it again.)
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { fsWriteIo } from "../../file-writes";
import { makeLinkCluster } from "../testing";

/** The transport's own link object, which `connect` hands back as the plain `Link` (these two members are the transport's, not the contract's). */
type Revocable = { peerRevoked(): void; wanted: boolean };

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; });

async function told() {
  const c = await makeLinkCluster(["a", "b"], { clock });
  stops.push(() => c.close());
  const a = c.devices.get("a")!;
  const b = c.devices.get("b")!;
  const link = (await b.transport.connect(a.id)) as unknown as Revocable;
  link.peerRevoked(); // a told b it was revoked
  expect(link.wanted).toBe(false);
  return { a, b, link };
}

describe("a pairing made again clears what the peer's revocation of the old one said", () => {
  test("revoked there, paired again here (a newer record of the peer): a connection from it makes the link wanted and b dials it again", async () => {
    const { a, b, link } = await told();
    // The old pairing: still marked, whatever the peer sends.
    await a.transport.connect(b.id).catch(() => undefined);
    await Bun.sleep(100);
    expect(link.wanted).toBe(false);
    // A new pairing: this device's record of the peer is a later one (the local registry's own add made it).
    const get = b.registry.get.bind(b.registry);
    b.registry.get = (id: string) => { const d = get(id); return d !== undefined && id === a.id ? { ...d, addedAt: d.addedAt + 1 } : d; };
    await a.transport.connect(b.id).catch(() => undefined);
    a.transport.networkChanged();
    for (let i = 0; i < 50 && !link.wanted; i++) await Bun.sleep(20);
    expect(link.wanted).toBe(true);
    // And b itself dials it again (the old mark made `connect` refuse; the new pairing does not).
    const again = await b.transport.connect(a.id);
    expect(again.peer).toBe(a.id);
    expect(link.wanted).toBe(true);
  });
});

describe("a device removed and paired again", () => {
  test("while its new pairing is being written down there, the door says not yet, never that it was removed; it dials on and gets its link once it is", async () => {
    let pairing = false;
    const c = await makeLinkCluster(["a", "b"], {
      clock, transport: { redialBackoffMs: [0, 20, 20, 20], failFastMs: 0 },
      perDevice: { a: { directory: { target: () => undefined }, pairing: (peer: string) => pairing && peer === b.id } },
    });
    stops.push(() => c.close());
    const a = c.devices.get("a")!, b = c.devices.get("b")!;
    const told: string[] = [];
    stops.push(b.transport.onRevokedByPeer((peer) => told.push(peer)));
    const record = a.registry.get(b.id)!;
    await a.registry.revoke(b.id);
    pairing = true;
    const { code, detail } = (await b.transport.connect(a.id, { signal: AbortSignal.timeout(300) }).catch((x: unknown) => x)) as { code: string; detail?: { revoked?: boolean } };
    expect([code === "refused" && detail?.revoked === true, told, b.transport.link(a.id).up, a.transport.link(b.id).up]).toEqual([false, [], false, false]);
    // Written down now, and the drive takes its time: as long as it does, the door says not yet, and nobody has a link the rest of the engine knows nothing of.
    const real = fsWriteIo.flush!, drive = Promise.withResolvers<void>();
    fsWriteIo.flush = async (path, kind) => { await drive.promise; return real(path, kind); };
    try {
      a.registry.clearRemoved(b.id);
      const { addedAt: _a, addedBy: _b, revokedAt: _r, ...device } = record;
      const added = a.registry.add(device, { via: "terminal" });
      await Bun.sleep(200);
      expect([told, a.transport.link(b.id).up, b.transport.link(a.id).up]).toEqual([[], false, false]);
      // The drive has it: its next dial, 20 ms on, gets the link, and it stays.
      drive.resolve();
      await added;
      for (let i = 0; i < 50 && !b.transport.link(a.id).up; i++) await Bun.sleep(10);
      await Bun.sleep(100);
      expect([told, a.transport.link(b.id).up, b.transport.link(a.id).up]).toEqual([[], true, true]);
    } finally {
      fsWriteIo.flush = real;
      drive.resolve();
    }
  });
});

describe("a link the peer revoked stays not wanted", () => {
  test("a connection from the peer that was already on its way in does not make it wanted again", async () => {
    const { a, b, link } = await told();
    // a's own dial to b: b takes it as an inbound connection (the order the real row loses to on a loaded runner).
    await a.transport.connect(b.id).catch(() => undefined);
    a.transport.networkChanged(); // a dials again: a new connection reaches b beside the old one
    await Bun.sleep(200);
    expect(link.wanted).toBe(false);
  });

  test("a dial now does not make it wanted again", async () => {
    const { a, b, link } = await told();
    b.transport.dialNow(a.id);
    expect(link.wanted).toBe(false);
  });

  test("a connect does not make it wanted again, and answers that the peer revoked this device", async () => {
    const { a, b, link } = await told();
    const e = (await b.transport.connect(a.id).catch((x: unknown) => x)) as { code?: string; detail?: { revoked?: boolean } };
    expect(e.code).toBe("refused");
    expect(e.detail?.revoked).toBe(true);
    expect(link.wanted).toBe(false);
  });
});

describe("a removed device hears of it from the computer that removed it", () => {
  test("removed while its link was down: told at the door when it dials back, once, and it dials no more", async () => {
    const c = await makeLinkCluster(["a", "b"], { clock, transport: { redialBackoffMs: [0, 20, 20, 20], failFastMs: 0 } });
    stops.push(() => c.close());
    const a = c.devices.get("a")!, b = c.devices.get("b")!;
    const told: string[] = [];
    stops.push(b.transport.onRevokedByPeer((peer) => told.push(peer)));
    const link = await b.transport.connect(a.id);
    c.net.partition(a.key.publicKey, b.key.publicKey);
    for (let i = 0; i < 100 && link.view().up; i++) await Bun.sleep(10);
    await a.registry.revoke(b.id);
    await Bun.sleep(100);
    expect(told).toEqual([]);
    c.net.heal(a.key.publicKey, b.key.publicKey);
    for (let i = 0; i < 200 && told.length === 0; i++) await Bun.sleep(10);
    expect(told).toEqual([a.id]);
    let knocks = 0;
    stops.push(a.endpoint.onIncoming("clover/link/1", () => { knocks++; }));
    await Bun.sleep(300);
    expect(knocks).toBe(0);
    expect(told).toEqual([a.id]);
  });

  test("a wanted link that ends in the moment its dial succeeds is dialled again", async () => {
    // Only b dials (a knows no address), so nothing but b's own redial brings the link back.
    const c = await makeLinkCluster(["a", "b"], { clock, transport: { redialBackoffMs: [0, 20, 50, 50] }, perDevice: { a: { directory: { target: () => undefined } } } });
    stops.push(() => c.close());
    const a = c.devices.get("a")!, b = c.devices.get("b")!;
    let ups = 0;
    stops.push(b.transport.watch((v) => {
      if (!v.up || ++ups > 1) return;
      c.net.partition(a.key.publicKey, b.key.publicKey);
      setTimeout(() => c.net.heal(a.key.publicKey, b.key.publicKey), 50);
    }));
    await b.transport.connect(a.id).catch(() => undefined);
    for (let i = 0; i < 300 && ups < 2; i++) await Bun.sleep(10);
    expect(ups).toBe(2);
    expect(b.transport.link(a.id).up).toBe(true);
  });
});
