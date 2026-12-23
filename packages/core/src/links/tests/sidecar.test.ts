// The link over real iroh: two `moss-link` sidecars on loopback (no relay, nothing leaves the machine), the
// transport on top, and pairing through the pair ALPN. Runs when the sidecar is built: `MOSS_LINK_BIN`, or
// native/link's release build (CI's link job builds it, and sets MOSS_LINK_REQUIRE_BINARY=1 so a missing one
// fails; locally `cargo build --release` in native/link). The restart's bookkeeping also runs against a fake sidecar
// process, which needs no build.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContractError } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { readJsonFile } from "../../devices/json-file";
import { FileDeviceRegistry } from "../../devices/registry";
import { knownAddressesFile } from "../known-addresses";
import { SystemClock } from "../../clock/system-clock";
import { fromBase64, fromUtf8, toHex, utf8 } from "../../identity/bytes";
import { DeviceKey } from "../../identity/device-key";
import { FrameReader, MAX_FRAME } from "../frames";
import { bundledLinkBinary } from "../sidecar-binary";
import { PairingService } from "../pairing";
import { followRegistry, pipeWriter, type SidecarProcess, SidecarWire, type SidecarWireOptions, spawnSidecar, INCOMING_STREAM_WINDOW, STREAM_WINDOW } from "../sidecar-wire";
import { type DeviceLinks, startDeviceLinks, startKeySync } from "../node";
import { notifyingSecretStore } from "../../sync/keys";
import { MossLinkTransport } from "../transport";
import { CLOSE_LOST, LIVE_STREAM_WINDOW, RESET_CONN_LOST, type WireConn, WireOffline, type WireStream } from "../wire";

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
// CI builds the sidecar before these run, and says so: there a missing binary fails the file instead of skipping it.
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);
const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function device(name: string, extra: Partial<SidecarWireOptions> = {}) {
  const store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-")), key, clock, self: { name } });
  const wire = await SidecarWire.start({ binary: BIN, key, relay: "disabled", n0Lookup: false, bind: "127.0.0.1:0", ...extra });
  stops.push(() => wire.close());
  const report = await wire.settledReport();
  return { name, store, key, registry, wire, direct: report.direct };
}
type Dev = Awaited<ReturnType<typeof device>>;

/** Each lets the other's link connections through, and has taken that in before anyone dials. `allow` is a message to
 *  the sidecar, and a dial that beats it there is closed at the door as unpaired: the dialer's first write then finds
 *  the connection lost (S6.2's flake on the arm runner). A request answered after it on the same ordered pipe says
 *  the sidecar has it. */
async function allowEach(a: Dev, b: Dev): Promise<void> {
  a.wire.allow([b.key.publicKey]);
  b.wire.allow([a.key.publicKey]);
  await Promise.all([a.wire.stats(), b.wire.stats()]);
}

function transport(d: Dev, peers: Map<string, Dev>) {
  const t = new MossLinkTransport({
    self: d.key.id, wire: d.wire, registry: d.registry, clock,
    directory: { target: (id) => { const p = peers.get(id); return p ? { key: p.key.publicKey, direct: p.direct } : undefined; } },
  });
  stops.push(() => t.close());
  return t;
}

describe.skipIf(!built)("link sidecar (iroh on loopback)", () => {
  test("a device that isn't paired and one that was removed are turned away at the door, and the core is told that it happened and never who", async () => {
    const a = await device("Studio");
    const b = await device("Laptop");
    const told: { why: string; times: number }[] = [];
    a.wire.onRefused((r) => told.push(r));
    const knock = async () => (await (await b.wire.dial({ key: a.key.publicKey, direct: a.direct }, { alpn: "clover/link/1" })).closed).code;
    expect(await knock()).toBe(2);
    await waitFor(() => told.length === 1);
    a.wire.allow([], [b.key.publicKey]);
    await a.wire.stats();
    expect(await knock()).toBe(3);
    await waitFor(() => told.length === 2);
    expect(told).toEqual([{ why: "unpaired", times: 1 }, { why: "revoked", times: 1 }]);
    // Again and again within a few seconds: counted, not told each time.
    for (let i = 0; i < 5; i++) await knock();
    await a.wire.stats();
    expect(told.length).toBe(2);
  });

  test("the link says its relay as soon as one is chosen (n0's public relays; NOT MEASURED without one)", async () => {
    const key = await DeviceKey.loadOrCreate(new MemorySecretStore());
    const from = performance.now();
    const wire = await SidecarWire.start({ binary: BIN, key, relay: "default", n0Lookup: false, bind: "127.0.0.1:0" });
    stops.push(() => wire.close());
    let after: number | undefined;
    wire.onAddr((a) => { if (a.relay !== undefined) after ??= performance.now() - from; });
    const first = (await wire.settledReport()).relay;
    const end = Date.now() + 15_000;
    while (after === undefined && Date.now() < end) await Bun.sleep(25);
    console.log(`FIRST-LINK the link's relay: ${first === undefined ? "not in the start's report" : "in the start's report"}; ${after === undefined ? "NOT MEASURED (none within 15 s)" : `said after ${Math.round(after)} ms`}`);
  }, 30_000);

  test("starts under the device's key, pairs two devices over the pair ALPN, and links them", async () => {
    const a = await device("Studio");
    const b = await device("Laptop");
    // Each sidecar takes link connections only from its registry's devices; pairing has its own ALPN.
    stops.push(followRegistry(a.wire, a.registry), followRegistry(b.wire, b.registry));
    expect(Buffer.from(a.wire.publicKey).toString("hex")).toBe(Buffer.from(a.key.publicKey).toString("hex"));
    expect(a.direct.some((x) => x.startsWith("127.0.0.1:"))).toBe(true);

    const pa = new PairingService({ self: a.key, registry: a.registry, wire: a.wire, clock, store: a.store, selfTarget: () => ({ direct: a.direct }), account: () => null });
    const pb = new PairingService({ self: b.key, registry: b.registry, wire: b.wire, clock, store: b.store, selfTarget: () => ({ direct: b.direct }), account: () => null });
    stops.push(() => pa.close(), () => pb.close());
    const view = await pa.begin();
    const joined = await pb.join(view.qr!);
    await waitFor(() => pa.get(view.pairingId)?.status === "words");
    expect(pa.get(view.pairingId)!.view.words).toEqual(joined.words!);
    await Promise.all([pa.confirm(view.pairingId, joined.words!, { terminal: true }), pb.confirm(view.pairingId, joined.words!, { terminal: true })]);
    await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);

    const peers = new Map([[a.key.id, a], [b.key.id, b]]);
    const ta = transport(a, peers);
    const tb = transport(b, peers);
    tb.handle("echo", (p) => p);
    const received = new Promise<number>((resolve) => {
      tb.onStream("blob", (s) => {
        let n = 0;
        s.onData((c) => (n += c.byteLength));
        s.onEnd(() => resolve(n));
      });
    });
    const link = await ta.connect(b.key.id);
    expect(link.view()).toMatchObject({ up: true, path: "lan" });
    expect(await link.request<unknown>("echo", { n: 1, bytes: new Uint8Array([1, 2, 3]) })).toEqual({ n: 1, bytes: new Uint8Array([1, 2, 3]) });
    const big = new Uint8Array(3 * 1024 * 1024).fill(7);
    const s = link.openStream("blob", "files");
    for (let i = 0; i < big.byteLength; i += 256 * 1024) await s.write(big.subarray(i, i + 256 * 1024));
    s.end();
    expect(await received).toBe(big.byteLength);

    // Revoking cuts the link at once.
    await a.registry.revoke(b.key.id);
    expect(isContractError(await link.request("echo", 1).catch((e: unknown) => e), "refused")).toBe(true);
  }, 30_000);

  test("the daemon's links over two sidecars: pair, link, and a restart under the same key", async () => {
    const homes = [mkdtempSync(join(tmpdir(), "moss-h-sidecar-node-")), mkdtempSync(join(tmpdir(), "moss-h-sidecar-node-"))];
    const stores = [new MemorySecretStore(), new MemorySecretStore()];
    // No handshake here: each daemon finds the other at its loopback address. n0's lookup stays off, so nothing
    // leaves the machine.
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (i: number, name: string) => {
      const l = await startDeviceLinks({ home: homes[i]!, store: stores[i]!, clock, self: { name }, directory, sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false } });
      where.set(l.key.id, l);
      return l;
    };
    const a = await start(0, "Studio");
    let b = await start(1, "Laptop");
    stops.push(() => a.close(), () => b.close());
    expect(a.localAddresses().direct.some((x) => x.startsWith("127.0.0.1:"))).toBe(true);
    const view = await a.pairing.begin();
    const joined = await b.pairing.join(view.qr!);
    await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
    await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
    await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
    b.transport.handle("who", () => "laptop");
    expect(await (await a.transport.connect(b.key.id)).request<string>("who", null)).toBe("laptop");
    // The link process said where each peer was reached, and each engine kept it beside its registry (for a start with no directory).
    const keptFor = (i: number, device: string): string[] => readJsonFile<{ devices: Record<string, string[]> }>(knownAddressesFile(homes[i]!))?.devices[device] ?? [];
    const loopback = (l: DeviceLinks): string => l.localAddresses().direct.find((x) => x.startsWith("127.0.0.1:"))!;
    await waitFor(() => keptFor(0, b.key.id).length > 0 && keptFor(1, a.key.id).length > 0);
    expect(keptFor(0, b.key.id)[0]).toBe(loopback(b));
    expect(keptFor(1, a.key.id)[0]).toBe(loopback(a));

    // A restart: the same key and pairing, a new sidecar on a new port, and the link comes back.
    const id = b.key.id;
    const before = await a.transport.connect(id);
    await b.close();
    // The old connection has gone down here before the new one is waited for, so the request below never goes out on it.
    await waitFor(() => !before.view().up, 15_000);
    b = await start(1, "Laptop");
    expect(b.key.id).toBe(id);
    expect(b.registry.get(a.key.id)?.revokedAt).toBeUndefined();
    b.transport.handle("who", () => "laptop again");
    // The link comes back by itself. `connect` only once it has: a dial of a's that failed while b was away makes a `connect` just after it
    // fail at once (`failFastMs`), as it should.
    await waitFor(() => before.view().up, 15_000);
    const link = await a.transport.connect(id);
    expect(await link.request<string>("who", null)).toBe("laptop again");
    // The new sidecar's address is the newest one kept for it.
    await waitFor(() => keptFor(0, id)[0] === loopback(b));
  }, 40_000);

  test("a revoked device is told so at the sidecar's door, and stops dialling (S1 of H-M1's review)", async () => {
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (name: string) => {
      const l = await startDeviceLinks({
        home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-rev-")), store: new MemorySecretStore(), clock, self: { name }, directory,
        sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false }, transport: { redialBackoffMs: [0, 200, 200, 200] },
      });
      where.set(l.key.id, l);
      stops.push(() => l.close());
      return l;
    };
    const a = await start("Studio");
    const b = await start("Laptop");
    const view = await a.pairing.begin();
    const joined = await b.pairing.join(view.qr!);
    await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
    await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
    await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
    const link = await b.transport.connect(a.key.id);
    await waitFor(() => link.view().up, 10_000);
    await a.registry.revoke(b.key.id);
    await waitFor(() => !link.view().up, 10_000);
    const e = (await link.request("echo", 1).catch((x: unknown) => x)) as { code?: string; detail?: Record<string, unknown> };
    expect(e.code).toBe("refused");
    expect(e.detail?.revoked).toBe(true);
    // Told it was revoked, it stops wanting the link, so it doesn't keep dialling.
    expect((link as unknown as { wanted: boolean }).wanted).toBe(false);
    await Bun.sleep(800);
    expect(link.view().up).toBe(false);
    expect(isContractError(await link.request("echo", 1).catch((x: unknown) => x), "refused")).toBe(true);
  }, 40_000);

  test("a computer removed while it was off drops the copies when it comes back: its engine starts again, dials, and is told at the door", async () => {
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (name: string, home: string, store: MemorySecretStore) => {
      const l = await startDeviceLinks({
        home, store, clock, self: { name }, directory,
        sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false }, transport: { redialBackoffMs: [0, 200, 200, 200] },
      });
      where.set(l.key.id, l);
      return l;
    };
    const keysOn = async (l: DeviceLinks, home: string, contract: MemorySecretStore, items: Map<string, string>, notices: string[]) => {
      const named = notifyingSecretStore({
        get: async (n) => items.get(n) ?? null, set: async (n, v) => { items.set(n, v); }, delete: async (n) => items.delete(n),
      });
      // Every five minutes at most, as in the engine: what is told at the door is acted on at once.
      const k = await startKeySync(l, { home, contract, named, notices: { add: (n) => notices.push(n.kind) } });
      return { named, k };
    };
    const homes = { a: mkdtempSync(join(tmpdir(), "moss-h-off-a-")), b: mkdtempSync(join(tmpdir(), "moss-h-off-b-")) };
    const stores = { a: new MemorySecretStore(), b: new MemorySecretStore() };
    const a = await start("Studio", homes.a, stores.a);
    stops.push(() => a.close());
    const b = await start("Laptop", homes.b, stores.b);
    const view = await a.pairing.begin();
    const joined = await b.pairing.join(view.qr!);
    await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
    await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
    await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
    const aItems = new Map<string, string>(), bItems = new Map<string, string>(), bNotices: string[] = [];
    const ka = await keysOn(a, homes.a, stores.a, aItems, []);
    stops.push(() => ka.k.close());
    const kb = await keysOn(b, homes.b, stores.b, bItems, bNotices);
    await ka.named.set("exa-api-key", "sk-dummy-1");
    await waitFor(() => bItems.has("exa-api-key") && kb.k.stream.meta("named:exa-api-key") !== undefined, 15_000);
    // Off: its engine is gone when the person removes it.
    kb.k.close();
    await b.close();
    await a.registry.revoke(b.key.id);
    expect(bItems.has("exa-api-key")).toBe(true);
    // Days later it starts again.
    const again = await start("Laptop", homes.b, stores.b);
    stops.push(() => again.close());
    const kc = await keysOn(again, homes.b, stores.b, bItems, bNotices);
    stops.push(() => kc.k.close());
    await waitFor(() => !bItems.has("exa-api-key"), 15_000);
    await waitFor(() => bNotices.includes("keys-removed-revoked"));
    expect(aItems.get("exa-api-key")).toBe("sk-dummy-1");
  }, 60_000);

  test("a key the core didn't allow is closed at the sidecar's door", async () => {
    const a = await device("Studio");
    const b = await device("Stranger");
    // The allow list follows A's registry, which pairs no one.
    stops.push(followRegistry(a.wire, a.registry));
    a.wire.onIncoming("clover/link/1", () => {
      throw new Error("the sidecar let an unknown key through");
    });
    const conn = await b.wire.dial({ key: a.key.publicKey, direct: a.direct }, { alpn: "clover/link/1", timeoutMs: 5000 }).catch((e: unknown) => e);
    if (conn instanceof Error) return; // refused during the handshake
    const closed = await (conn as { closed: Promise<{ code: number }> }).closed;
    expect(closed.code).toBe(2);
  }, 20_000);

  test("a big transfer to a slow reader keeps what each side holds within the stream window, and the reader can answer after the writer's FIN (S6.2)", async () => {
    const a = await device("Studio");
    const b = await device("Laptop");
    await allowEach(a, b);
    const W = STREAM_WINDOW;
    const total = 48 * 1024 * 1024;
    const chunk = 256 * 1024;
    // The reader takes nothing until `go`, then takes its time: a pause after every 512 KiB.
    let go!: () => void;
    const started = new Promise<void>((r) => (go = r));
    let reading = false;
    let got = 0;
    let since = 0;
    const theirs = new Bun.CryptoHasher("sha256");
    const finished = new Promise<WireStream>((resolve) => {
      b.wire.onIncoming("clover/link/1", (conn) => conn.onStream((ws) => {
        ws.onData(async (c) => {
          if (!reading) await started;
          got += c.byteLength;
          theirs.update(c);
          since += c.byteLength;
          if (since >= 512 * 1024) {
            since = 0;
            await Bun.sleep(5);
          }
        });
        ws.onFin(() => resolve(ws));
      }));
    });
    const conn = await a.wire.dial({ key: b.key.publicKey, direct: b.direct }, { alpn: "clover/link/1", timeoutMs: 5000 });
    const s = conn.openStream(0);
    const ours = new Bun.CryptoHasher("sha256");
    const base = crypto.getRandomValues(new Uint8Array(chunk));
    let written = 0;
    const writing = (async () => {
      for (let i = 0; written < total; i++) {
        const c = base.slice();
        new DataView(c.buffer).setUint32(0, i);
        ours.update(c);
        await s.write(c);
        written += c.byteLength;
      }
      s.finish();
    })();
    // A failed write fails the test at the next sample, with its own error, not as an unhandled one between tests.
    let writeFailed: unknown;
    writing.catch((e: unknown) => (writeFailed = e ?? new Error("the write failed")));

    // Nothing is read: the writer is held back after QUIC's stream window and a window on each side of each pipe.
    // What is guaranteed is that bound, never how far the writer gets by a given moment (a loaded runner may be slow to
    // fill it): so every sample over a while stays within it, and the windows on both sides with it. No lower bound on
    // a sample.
    const ahead = 1_250_000 + 3 * W + chunk;
    const bound = async () => {
      if (writeFailed !== undefined) throw writeFailed;
      const [sa, sb] = await Promise.all([a.wire.stats(), b.wire.stats()]);
      expect(written - got).toBeLessThanOrEqual(ahead);
      expect(sa.core.queuedWrites).toBeLessThanOrEqual(chunk);
      expect(sa.core.unackedWrites).toBeLessThanOrEqual(W);
      expect(sa.sidecar.queuedWrites).toBeLessThanOrEqual(W);
      expect(sb.sidecar.unconsumed).toBeLessThanOrEqual(W);
      expect(sb.sidecar.outBytes).toBeLessThanOrEqual(W);
      expect(sb.core.unconsumed).toBeLessThanOrEqual(W);
      return { sa, sb };
    };
    const end = Date.now() + 1_500;
    while (Date.now() < end) {
      await bound();
      await Bun.sleep(50);
    }
    // Something did reach the reader, which waits on the core's side (waited for: when depends on the runner).
    for (const until = Date.now() + 15_000; ; await Bun.sleep(25)) {
      const { sb } = await bound();
      if (sb.sidecar.unconsumed + sb.core.unconsumed > 0) break;
      if (Date.now() > until) throw new Error("nothing reached the reader's side");
    }
    expect(got).toBe(0);
    expect(written).toBeLessThanOrEqual(ahead);

    // Then it reads, slowly, and the bounds hold all the way.
    reading = true;
    go();
    let sampling = true;
    const samples = (async () => {
      let n = 0;
      while (sampling) {
        await bound();
        n++;
        await Bun.sleep(40);
      }
      return n;
    })();
    // A sample that fails ends the wait for the FIN with its error.
    const ws = await Promise.race([finished, samples.then(() => finished)]);
    await writing;
    sampling = false;
    expect(await samples).toBeGreaterThan(0);
    expect(got).toBe(written);
    expect(theirs.digest("hex")).toBe(ours.digest("hex"));

    // The writer finished; the reader's own direction is still open, and its answer gets back.
    const answer = new Promise<number>((resolve) => {
      let n = 0;
      s.onData((c) => {
        n += c.byteLength;
      });
      s.onFin(() => resolve(n));
    });
    await ws.write(new Uint8Array(3 * W).fill(1));
    ws.finish();
    expect(await answer).toBe(3 * W);
  }, 90_000);

  test("a reset gets through while the writer waits on a reader that takes nothing", async () => {
    const a = await device("Studio");
    const b = await device("Laptop");
    await allowEach(a, b);
    const reset = new Promise<number>((resolve) => {
      b.wire.onIncoming("clover/link/1", (conn) => conn.onStream((ws) => {
        ws.onData(() => new Promise<void>(() => undefined));
        ws.onReset(resolve);
      }));
    });
    const conn = await a.wire.dial({ key: b.key.publicKey, direct: b.direct }, { alpn: "clover/link/1", timeoutMs: 5000 });
    const s = conn.openStream(0);
    const writes: Promise<unknown>[] = [];
    for (let i = 0; i < 32; i++) writes.push(s.write(new Uint8Array(256 * 1024)).then(() => "ok", (e: unknown) => e));
    await Bun.sleep(500);
    expect((await a.wire.stats()).sidecar.queuedWrites).toBeGreaterThan(0);
    s.reset(1);
    expect(await reset).toBe(1);
    const settled = await Promise.all(writes);
    expect(settled.some((r) => r instanceof WireOffline)).toBe(true);
    // The writer let its queue go with the stream.
    let left = -1;
    for (let i = 0; i < 100 && left !== 0; i++) {
      left = (await a.wire.stats()).sidecar.queuedWrites;
      if (left !== 0) await Bun.sleep(20);
    }
    expect(left).toBe(0);
  }, 20_000);

  test("a sidecar killed mid-link is started again under the same key, and the link comes back (S6.1)", async () => {
    const procs: SidecarProcess[] = [];
    const spawn = (argv: readonly string[]) => {
      const p = spawnSidecar(argv);
      procs.push(p);
      return p;
    };
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (name: string, own: boolean) => {
      const l = await startDeviceLinks({
        home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-restart-")), store: new MemorySecretStore(), clock, self: { name }, directory,
        sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false, ...(own ? { spawn } : {}) },
        transport: { redialBackoffMs: [0, 200, 500, 1000] },
      });
      where.set(l.key.id, l);
      stops.push(() => l.close());
      return l;
    };
    const a = await start("Studio", true);
    const b = await start("Laptop", false);
    await pairBoth(a, b);
    a.transport.handle("who", () => "studio");
    b.transport.handle("who", () => "laptop");
    const link = await a.transport.connect(b.key.id);
    expect(await link.request<string>("who", null)).toBe("laptop");

    const wire = a.wire as SidecarWire;
    let restarts = 0;
    wire.onRestart(() => restarts++);
    const before = a.localAddresses().direct.join();
    process.kill(procs[0]!.pid!, "SIGKILL");
    await at("S6.1 the link reads down after the kill", waitFor(() => !link.view().up, 5000));
    await at("S6.1 the wire restarts the sidecar", waitFor(() => restarts === 1, 10_000));
    expect(procs.length).toBe(2);
    expect(a.wire).toBe(wire);
    expect(toHex(wire.publicKey)).toBe(toHex(a.key.publicKey));
    // The link comes back by itself (the transport re-dials), to the same device under the same key.
    await at("S6.1 the link reads up again", waitFor(() => link.view().up, 15_000));
    expect(await at(() => `S6.1 the request after the link read up again (view ${JSON.stringify(link.view())})`, link.request<string>("who", null))).toBe("laptop");
    // The daemon read the net report again: the new sidecar is on another port.
    await at("S6.1 the net report names the new port", waitFor(() => a.localAddresses().direct.join() !== before, 5000));
    // And the other side links back to it.
    const back = await b.transport.connect(a.key.id);
    await at("S6.1 the other side's link reads up", waitFor(() => back.view().up, 10_000));
    expect(await at("S6.1 the other side's request", back.request<string>("who", null))).toBe("studio");
  }, 60_000);

  test("a request in flight when the sidecar dies is told it can't be reached, within 5 s (S6.6)", async () => {
    const r = await restartPair();
    let held = false;
    let release: () => void = () => undefined;
    stops.push(() => release());
    r.b.transport.handle("hold", () => new Promise<void>((resolve) => { held = true; release = resolve; }));
    const link = await r.a.transport.connect(r.b.key.id);
    expect(await link.request<string>("who", null)).toBe("laptop");
    const asked = link.request("hold", null).then(() => "answered" as unknown, (e: unknown) => e);
    await at("S6.6 the peer has the held request", waitFor(() => held, 5000));
    const t0 = performance.now();
    process.kill(r.procs[0]!.pid!, "SIGKILL");
    const outcome = await Promise.race([asked, Bun.sleep(10_000).then(() => "no answer in 10 s" as unknown)]);
    const ms = Math.round(performance.now() - t0);
    console.log(`S6.6: the request in flight when the sidecar was killed was told so after ${ms} ms: ${outcome instanceof Error ? outcome.message : String(outcome)}`);
    expect(isContractError(outcome, "offline")).toBe(true);
    expect(ms).toBeLessThan(5000);
  }, 60_000);

  test("the request still carries its own error when the caller resumes after the sidecar has exited", async () => {
    const r = await restartPair();
    let received = false;
    let release = () => {};
    stops.push(() => release());
    r.b.transport.handle("pending", () => new Promise<void>((resolve) => { received = true; release = resolve; }));
    const link = await r.a.transport.connect(r.b.key.id);
    const pending = link.request("pending", null);
    await waitFor(() => received, 5000);
    process.kill(r.procs[0]!.pid!, "SIGKILL");
    await waitFor(() => !link.view().up, 5000);
    // Let the close callbacks run before attaching the caller. An unhandled rejection fails this row.
    await Bun.sleep(20);
    const refused = await pending.catch((error: unknown) => error);
    expect(isContractError(refused, "offline")).toBe(true);
    expect(refused).toMatchObject({ detail: { peer: r.b.key.id, method: "pending" } });
  }, 60_000);

  test("a request asked after the kill and before the link is back is answered once it is back (S6.7)", async () => {
    const r = await restartPair();
    const link = await r.a.transport.connect(r.b.key.id);
    expect(await link.request<string>("who", null)).toBe("laptop");
    process.kill(r.procs[0]!.pid!, "SIGKILL");
    await at("S6.7 the link reads down after the kill", waitFor(() => !link.view().up, 5000));
    const t0 = performance.now();
    const outcome = await link.request<string>("who", null).then((v) => ({ v }), (e: unknown) => ({ e }));
    const ms = Math.round(performance.now() - t0);
    const said = "e" in outcome ? `refused: ${outcome.e instanceof Error ? outcome.e.message : String(outcome.e)}` : `answered ${outcome.v}`;
    console.log(`S6.7: a request asked while the link was down (${r.procs.length} link process(es) started so far) was ${said} after ${ms} ms`);
    expect(outcome).toEqual({ v: "laptop" });
    expect(ms).toBeLessThan(20_000);
  }, 60_000);

  test("the controller is BBR with its window sized to each path, and control messages get through during a bulk transfer (S6.5)", async () => {
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (name: string) => {
      const l = await startDeviceLinks({
        home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-cc-")), store: new MemorySecretStore(), clock, self: { name }, directory,
        // The sidecar's own lines (its exit and restart among them) go to the test log, as the daemon's wire does:
        // a sidecar that dies mid-transfer otherwise leaves only the transport's offline rejection to read (run
        // 50475905749: the endpoint closed under the bulk send and the pending echo was rejected offline, with the
        // sidecar's stderr discarded, so nothing in that log says why it closed).
        sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false, onLog: (line) => console.log(`sidecar ${name}: ${line}`) },
      });
      where.set(l.key.id, l);
      stops.push(() => l.close());
      return l;
    };
    const a = await start("Studio");
    const b = await start("Laptop");
    await pairBoth(a, b);
    b.transport.handle("echo", (p) => p);
    const received = new Promise<number>((resolve) => {
      b.transport.onStream("blob", (st) => {
        let n = 0;
        st.onData((c) => (n += c.byteLength));
        st.onEnd(() => resolve(n));
      });
    });
    const link = await a.transport.connect(b.key.id);
    expect(await link.request<number>("echo", 1)).toBe(1);

    const total = 96 * 1024 * 1024;
    const piece = new Uint8Array(256 * 1024).fill(9);
    let done = false;
    const s = link.openStream("blob", "files");
    const writing = (async () => {
      for (let n = 0; n < total; n += piece.byteLength) await s.write(piece);
      s.end();
    })();
    // Control requests all through the transfer.
    const took: number[] = [];
    const asking = (async () => {
      while (!done) {
        const t = performance.now();
        expect(await link.request<number>("echo", took.length)).toBe(took.length);
        took.push(performance.now() - t);
        await Bun.sleep(5);
      }
    })();
    // The window, sampled all through the transfer and after it: always BBR's, within its floor and ceiling, and
    // whenever it is in probeBw (which a sample may or may not catch: a fast loopback transfer can end before BBR
    // leaves startup), 1.25 times the path's bandwidth-delay product plus the ACK aggregation seen.
    const check = async (): Promise<void> => {
      const st = (await (a.wire as SidecarWire).stats()).sidecar;
      expect(st.congestion).toBe("bbr");
      expect(st.quic).toMatchObject({ windowGain: 1.25, windowFloor: 64 * 1024, windowCeiling: 16 * 1024 * 1024, streamWindow: 1_250_000 });
      const paths = st.conns.flatMap((c) => c.paths);
      const sel = paths.find((p) => p.selected === true);
      expect(sel).toBeDefined();
      const bbr = sel!.bbr as { mode: string; bandwidth: number; minRttNs: number; ackHeight: number; window: number; sized: number; recovery: boolean };
      expect(bbr).not.toBeNull();
      expect(bbr.window).toBeLessThanOrEqual(16 * 1024 * 1024);
      if (bbr.mode === "probeBw") {
        const bdp = (bbr.bandwidth * bbr.minRttNs) / 1e9;
        const want = Math.min(16 * 1024 * 1024, Math.max(64 * 1024, 1.25 * bdp + bbr.ackHeight));
        expect(Math.abs(bbr.sized - want)).toBeLessThanOrEqual(2);
        if (!bbr.recovery) expect(bbr.window).toBeLessThanOrEqual(bbr.sized);
      }
    };
    let samples = 0;
    const sampling = (async () => {
      while (!done) {
        await check();
        samples++;
        await Bun.sleep(25);
      }
    })();
    // Observe all three operations together. A lost echo is the request's failure even if the
    // stream is still writing. Stop both loops on every exit, including a failed bulk write.
    try {
      await Promise.all([writing.finally(() => { done = true; }), asking, sampling]);
    } finally {
      done = true;
    }
    expect(await received).toBe(total);
    await check();
    expect(samples).toBeGreaterThan(0);
    // Control messages get through while the bulk stream runs: each one within a generous bound (loopback, a loaded
    // runner), never waiting for the stream to drain.
    expect(took.length).toBeGreaterThan(0);
    expect(Math.max(...took)).toBeLessThan(2000);

    // `cubic` keeps noq's own controller.
    const c = await device("Cubic", { congestion: "cubic" });
    expect((await c.wire.stats()).sidecar.congestion).toBe("cubic");
  }, 90_000);
});

/** Two paired computers whose first one runs its own sidecar process (`procs`, the first of which a row may kill), each
 *  answering "who". The link is not made yet. */
async function restartPair() {
  const procs: SidecarProcess[] = [];
  const spawn = (argv: readonly string[]) => {
    const p = spawnSidecar(argv);
    procs.push(p);
    return p;
  };
  const where = new Map<string, DeviceLinks>();
  const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
  const start = async (name: string, own: boolean) => {
    const l = await startDeviceLinks({
      home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-restart-")), store: new MemorySecretStore(), clock, self: { name }, directory,
      sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false, ...(own ? { spawn } : {}) },
      transport: { redialBackoffMs: [0, 200, 500, 1000] },
    });
    where.set(l.key.id, l);
    stops.push(() => l.close());
    return l;
  };
  const a = await start("Studio", true);
  const b = await start("Laptop", false);
  await pairBoth(a, b);
  a.transport.handle("who", () => "studio");
  b.transport.handle("who", () => "laptop");
  return { a, b, procs };
}

/** Says which step a rejection or a timeout belongs to (the row's own words in front of the cause). */
async function at<T>(step: string | (() => string), p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw new Error(`${typeof step === "function" ? step() : step}: ${e instanceof Error ? e.message : String(e)}${isContractError(e) ? ` (${JSON.stringify(e.detail ?? {})})` : ""}`);
  }
}

async function pairBoth(a: DeviceLinks, b: DeviceLinks): Promise<void> {
  const view = await a.pairing.begin();
  const joined = await b.pairing.join(view.qr!);
  await waitFor(() => a.pairing.get(view.pairingId)?.status === "words");
  await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
}

// A silent path (timings.ts): the other sidecar is STOPPED (SIGSTOP on the process this test spawned, by its pid), so it
// answers nothing and closes nothing, as a dropped forward or a sleeping computer would. QUIC alone must notice in
// about the transport's idle timeout, not iroh's own 15 s path idle, and a short stall must not cost the link.
// POSIX only: Windows has no SIGSTOP; the engine-level test (link-liveness.test.ts) covers the transport there.
describe.skipIf(!built || process.platform === "win32")("a silent sidecar (the transport's keepalive and idle timeout)", () => {
  async function twoLinks(transportOpts: Record<string, unknown>) {
    const procs = new Map<string, SidecarProcess>();
    const where = new Map<string, DeviceLinks>();
    const directory = { target: (id: string) => { const p = where.get(id); return p ? { key: p.key.publicKey, direct: p.localAddresses().direct } : undefined; } };
    const start = async (name: string) => {
      const l = await startDeviceLinks({
        home: mkdtempSync(join(tmpdir(), "moss-h-sidecar-silent-")), store: new MemorySecretStore(), clock, self: { name }, directory,
        sidecar: { binary: BIN, relay: "disabled", bind: "127.0.0.1:0", n0Lookup: false, spawn: (argv) => { const p = spawnSidecar(argv); procs.set(name, p); return p; } },
        transport: { redialBackoffMs: [0, 200, 500, 1000], ...transportOpts },
      });
      where.set(l.key.id, l);
      stops.push(() => l.close());
      return l;
    };
    const a = await start("Studio");
    const b = await start("Laptop");
    await pairBoth(a, b);
    b.transport.handle("who", () => "laptop");
    const link = await a.transport.connect(b.key.id);
    expect(await link.request<string>("who", null)).toBe("laptop");
    const pidB = procs.get("Laptop")!.pid!;
    // Whatever happens, the stopped process must run again before the run's cleanup closes it.
    stops.push(() => { try { process.kill(pidB, "SIGCONT"); } catch { /* gone */ } });
    return { link, stop: () => process.kill(pidB, "SIGSTOP"), cont: () => process.kill(pidB, "SIGCONT") };
  }

  test("a silent path reads as offline in about the idle timeout, not iroh's 15 s", async () => {
    const { link, stop } = await twoLinks({});
    stop();
    const t0 = Date.now();
    await waitFor(() => !link.view().up, 20_000);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThan(6_000);
    expect(took).toBeLessThan(15_000); // 10 s, plus the check's half interval... plus a loaded runner
  }, 40_000);

  test("a peer stalled for 3 s keeps its link, and answers after", async () => {
    const { link, stop, cont } = await twoLinks({});
    stop();
    await new Promise((r) => setTimeout(r, 3_000));
    cont();
    await new Promise((r) => setTimeout(r, 2_000));
    expect(link.view().up).toBe(true);
    expect(await link.request<string>("who", null)).toBe("laptop");
  }, 40_000);

  test("the link comes back by itself once the peer runs again after a real drop", async () => {
    const { link, stop, cont } = await twoLinks({});
    stop();
    await waitFor(() => !link.view().up, 20_000);
    const t0 = Date.now();
    cont();
    await waitFor(() => link.view().up, 25_000);
    const took = Date.now() - t0;
    // The number is the point (timings.ts quotes it); the bound is generous so a loaded runner does not flake.
    console.log(`link liveness: back up ${took} ms after the peer ran again`);
    expect(took).toBeLessThan(25_000);
    expect(await link.request<string>("who", null)).toBe("laptop");
  }, 60_000);
});

/** A sidecar process in memory: it answers `init` with `ready` (or an error) and records the core's control messages. */
class FakeSidecar implements SidecarProcess {
  readonly ops: Record<string, unknown>[] = [];
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
  readonly #reader = new FrameReader(MAX_FRAME + 16);
  #ctl!: ReadableStreamDefaultController<Uint8Array>;
  #exit!: (n: number) => void;
  #dead = false;

  constructor(readonly publicKey: string, readonly fail = false, readonly ready: Record<string, unknown> = {}) {
    this.stdout = new ReadableStream<Uint8Array>({ start: (c) => void (this.#ctl = c) });
    this.exited = new Promise((r) => (this.#exit = r));
  }

  write(bytes: Uint8Array): void {
    if (this.#dead) return;
    for (const f of this.#reader.push(bytes)) {
      if (f[0] !== 0) continue;
      const m = JSON.parse(fromUtf8(f.subarray(1))) as Record<string, unknown>;
      this.ops.push(m);
      if (m.op === "init") {
        if (this.fail) {
          this.emit({ ev: "error", message: "bind failed", fatal: true });
          this.kill();
        } else this.emit({ ev: "ready", publicKey: this.publicKey, relay: null, ...this.ready });
      } else if (m.op === "shutdown") this.kill();
    }
  }

  emit(m: Record<string, unknown>): void {
    if (this.#dead) return;
    const body = utf8(JSON.stringify(m));
    const f = new Uint8Array(5 + body.byteLength);
    new DataView(f.buffer).setUint32(0, 1 + body.byteLength);
    f.set(body, 5);
    this.#ctl.enqueue(f);
  }

  kill(): void {
    if (this.#dead) return;
    this.#dead = true;
    this.#ctl.close();
    this.#exit(0);
  }
}

describe("the link sidecar's binary", () => {
  test("without a binary, the wire starts the one shipped beside the daemon, never one from the PATH", async () => {
    const key = await DeviceKey.loadOrCreate(new MemorySecretStore());
    const argv: string[][] = [];
    const wire = await SidecarWire.start({
      key, relay: "disabled", n0Lookup: false,
      spawn: (a) => {
        argv.push([...a]);
        return new FakeSidecar(toHex(key.publicKey), false);
      },
    });
    stops.push(() => wire.close());
    expect(argv).toEqual([[bundledLinkBinary()]]);
  });
});

describe("per-stream windows need a sidecar that has them (#288 N1)", () => {
  for (const has of [true, false]) {
    test(has ? "a sidecar that says it has them gets the open's window and the window op" : "an older sidecar (its ready says nothing) gets neither: every stream keeps the wire's window", async () => {
      const key = await DeviceKey.loadOrCreate(new MemorySecretStore());
      let proc!: FakeSidecar;
      const wire = await SidecarWire.start({
        binary: "moss-link", key, relay: "disabled", n0Lookup: false,
        spawn: () => (proc = new FakeSidecar(toHex(key.publicKey), false, has ? { streamWindows: true } : {})),
      });
      stops.push(() => wire.close());
      expect(wire.streamWindows).toBe(has);
      const conns: WireConn[] = [];
      wire.onIncoming("clover/link/1", (c) => conns.push(c));
      proc.emit({ ev: "incoming", conn: 1, peerKey: toHex(new Uint8Array(32).fill(7)), alpn: "clover/link/1", path: { kind: "lan" } });
      await waitFor(() => conns.length === 1);
      // An incoming stream starts small where the sidecar has windows; its header read, it's widened (as a lane is).
      const streams: WireStream[] = [];
      conns[0]!.onStream((st) => streams.push(st));
      proc.emit({ ev: "stream", conn: 1, stream: 1 });
      await waitFor(() => streams.length === 1);
      expect((streams[0] as unknown as { window: number }).window).toBe(has ? INCOMING_STREAM_WINDOW : STREAM_WINDOW);
      streams[0]!.setWindow?.(STREAM_WINDOW);
      // A stream opened with a live window.
      const opened = conns[0]!.openStream(1, { window: LIVE_STREAM_WINDOW });
      await Bun.sleep(20);
      const window = proc.ops.filter((o) => o.op === "window");
      const open = proc.ops.find((o) => o.op === "open");
      if (has) {
        expect(window).toEqual([expect.objectContaining({ stream: 1, window: STREAM_WINDOW })]);
        expect(open).toMatchObject({ window: LIVE_STREAM_WINDOW });
        expect((opened as unknown as { window: number }).window).toBe(LIVE_STREAM_WINDOW);
      } else {
        expect(window).toEqual([]);
        expect(open && "window" in open).toBe(false);
        expect((opened as unknown as { window: number }).window).toBe(STREAM_WINDOW);
        expect((streams[0] as unknown as { window: number }).window).toBe(STREAM_WINDOW);
      }
    });
  }
});

describe("the sidecar's stdin", () => {
  test("a write to a process that just died never throws, nor leaves a rejection behind (EPIPE, as Windows answers it later)", async () => {
    let unhandled = 0;
    const count = () => void unhandled++;
    process.on("unhandledRejection", count);
    try {
      const epipe = () => Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" });
      const later = pipeWriter({ write: () => Promise.reject(epipe()), flush: () => Promise.reject(epipe()) });
      const now = pipeWriter({ write: () => { throw epipe(); }, flush: () => 0 });
      later(new Uint8Array(4));
      now(new Uint8Array(4));
      await Bun.sleep(20);
      expect(unhandled).toBe(0);
    } finally {
      process.off("unhandledRejection", count);
    }
  });
});

describe("the link sidecar's restart (S6.1), against a fake process", () => {
  test("restarts with backoff under the same seed, allow list and lookup, ends the connections and streams it carried offline, and holds dials until it is back, the one under way when it went among them", async () => {
    const store = new MemorySecretStore();
    const key = await DeviceKey.loadOrCreate(store);
    const seedHex = toHex(fromBase64(key.seed().reveal())!);
    const procs: FakeSidecar[] = [];
    const logs: string[] = [];
    let failNext = false;
    const wire = await SidecarWire.start({
      binary: "moss-link", key, relay: "disabled", n0Lookup: false, restartBackoffMs: [30, 150, 400],
      onLog: (l) => logs.push(l),
      spawn: () => {
        const p = new FakeSidecar(toHex(key.publicKey), failNext);
        failNext = false;
        procs.push(p);
        return p;
      },
    });
    stops.push(() => wire.close());
    const peer = new Uint8Array(32).fill(7);
    wire.allow([peer]);
    wire.setN0Lookup(true);
    expect(procs[0]!.ops.map((o) => o.op)).toEqual(["init", "allow", "n0Lookup"]);
    expect(procs[0]!.ops[0]).toMatchObject({ seed: seedHex, n0Lookup: false, window: STREAM_WINDOW, allow: [], revoked: [] });
    expect(procs[0]!.ops[2]).toMatchObject({ on: true });

    // A connection with a stream, and a dial in flight, when the process dies.
    const conns: WireConn[] = [];
    wire.onIncoming("clover/link/1", (c) => conns.push(c));
    procs[0]!.emit({ ev: "incoming", conn: 1, peerKey: toHex(peer), alpn: "clover/link/1", path: { kind: "lan" } });
    await waitFor(() => conns.length === 1);
    const streams: WireStream[] = [];
    conns[0]!.onStream((st) => streams.push(st));
    procs[0]!.emit({ ev: "stream", conn: 1, stream: 1 });
    await waitFor(() => streams.length === 1);
    const resets: number[] = [];
    streams[0]!.onReset((c) => resets.push(c));
    const inFlight = wire.dial({ key: peer, direct: ["127.0.0.1:9"] }, { alpn: "clover/link/1", timeoutMs: 5000 });
    await waitFor(() => procs[0]!.ops.some((o) => o.op === "dial"));
    let restarts = 0;
    wire.onRestart(() => restarts++);

    const t0 = Date.now();
    procs[0]!.kill();
    expect(await conns[0]!.closed).toMatchObject({ code: CLOSE_LOST, local: false });
    expect(resets).toEqual([RESET_CONN_LOST]);
    expect(await streams[0]!.write(new Uint8Array(1)).catch((e: unknown) => e)).toBeInstanceOf(WireOffline);
    // A dial made while it restarts waits for the new process.
    const waiting = wire.dial({ key: peer, direct: ["127.0.0.1:9"] }, { alpn: "clover/link/1", timeoutMs: 5000 });
    await waitFor(() => restarts === 1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);
    expect(procs.length).toBe(2);
    // The same seed, over stdin again, with the last allow list and the lookup as it is now.
    expect(procs[1]!.ops[0]).toMatchObject({ op: "init", seed: seedHex, allow: [toHex(peer)], revoked: [], n0Lookup: true });
    // Both dials are asked of it: the one made while it restarted, and the one the dead process took with it (the peer never answered that one).
    const dials = () => procs[1]!.ops.filter((o) => o.op === "dial");
    await waitFor(() => dials().length === 2);
    dials().forEach((d, i) => procs[1]!.emit({ ev: "dialed", id: d.id, conn: i + 1, path: { kind: "lan" } }));
    const [again, first] = await Promise.all([waiting, inFlight]);
    expect(new Set([again.id, first.id, conns[0]!.id]).size).toBe(3);
    // What belonged to the dead process stays dead: no stream of the old connection reaches the new one.
    const late = conns[0]!.openStream(3);
    expect(await late.write(new Uint8Array(1)).catch((e: unknown) => e)).toBeInstanceOf(WireOffline);
    expect(procs[1]!.ops.some((o) => o.op === "open")).toBe(false);

    // Dying again at once backs off further, and a start that fails backs off once more.
    failNext = true;
    const t1 = Date.now();
    procs[1]!.kill();
    await waitFor(() => procs.length === 3);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(140);
    await waitFor(() => restarts === 2, 3000);
    expect(procs.length).toBe(4);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(140 + 390);
    expect(logs.some((l) => l.includes("starting it again"))).toBe(true);
    // The seed went only over stdin: never into a log line.
    expect(logs.some((l) => l.includes(seedHex))).toBe(false);

    // Closing ends it for good.
    await wire.close();
    expect(procs[3]!.ops.at(-1)?.op).toBe("shutdown");
    await Bun.sleep(500);
    expect(procs.length).toBe(4);
    expect(await wire.dial({ key: peer }, { alpn: "clover/link/1" }).catch((e: unknown) => e)).toBeInstanceOf(WireOffline);
  }, 20_000);
});

async function waitFor(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

describe("the relay choice (§8.3, the setup guide's relay page), against a fake process", () => {
  test("the sidecar starts on the relay the wire was given; setRelay ends it and the restart asks for the new one, keeping the seed and the lists", async () => {
    const store = new MemorySecretStore();
    const key = await DeviceKey.loadOrCreate(store);
    const procs: FakeSidecar[] = [];
    const wire = await SidecarWire.start({
      binary: "moss-link", key, relay: "default", n0Lookup: false, restartBackoffMs: [20, 100],
      spawn: () => { const p = new FakeSidecar(toHex(key.publicKey)); procs.push(p); return p; },
    });
    stops.push(() => wire.close());
    const peer = new Uint8Array(32).fill(9);
    wire.allow([peer]);
    expect(procs[0]!.ops[0]).toMatchObject({ op: "init", relay: "default" });
    // The same choice again does nothing.
    wire.setRelay("default");
    await Bun.sleep(60);
    expect(procs.length).toBe(1);
    // A relay of the person's own: the running sidecar ends, and the next one is told the address.
    wire.setRelay("https://relay.example.test/");
    expect(wire.relayChoice).toBe("https://relay.example.test/");
    await waitFor(() => procs.length === 2);
    expect(procs[1]!.ops[0]).toMatchObject({ op: "init", relay: "https://relay.example.test/", allow: [toHex(peer)] });
    // And off.
    wire.setRelay("disabled");
    await waitFor(() => procs.length === 3);
    expect(procs[2]!.ops[0]).toMatchObject({ op: "init", relay: "disabled" });
  });
});
