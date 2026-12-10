// The link's round trip and throughput over real iroh, printed (lane LT1). Nothing here judges speed: a row passes when the
// bytes arrive whole (a SHA-256 on each transfer), and the numbers are a plain `LINK-SPEED …` line per path in the job's log.
//
// * DIRECT: two `moss-link` sidecars on the runner's loopback, relay off, dialled by their direct addresses. One runner
//   hosts both ends and the engine's JS work for both sit on one thread, so this is the link's own cost with no network
//   in it, a floor and not a measure of any real line.
// * RELAYED: two sidecars on n0's public relays (`relay: "default"`), each started with no IP transport at all
//   (`MOSS_LINK_TEST_NO_IP=1`, which native/link reads only to take the direct path away), and dialled by the peer's home
//   relay URL only. The only path such an endpoint can have is the relay, and the line prints the path and relay URL the
//   link reported before and after. It is short on purpose (n0's relays are shared). Without internet, or if a relay
//   refuses, the line says so and the row does not fail.
//
// Runs where the sidecar is built (`MOSS_LINK_BIN`), as sidecar.test.ts does; CI's link job sets MOSS_LINK_REQUIRE_BINARY=1.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Link, LinkPriority, LinkStream } from "../../contracts/link-transport";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { DeviceKey } from "../../identity/device-key";
import { FileDeviceRegistry } from "../../devices/registry";
import { PairingService } from "../pairing";
import { followRegistry, pipeWriter, type SidecarProcess, SidecarWire, sidecarEnv } from "../sidecar-wire";
import { MossLinkTransport } from "../transport";

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);
const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const MiB = 1024 * 1024;
const CHUNK = MiB;
const ms = (n: number) => n.toFixed(n < 10 ? 2 : 1);
const mbps = (bytes: number, seconds: number) => (bytes / 1e6 / seconds).toFixed(1);

async function waitFor(cond: () => boolean, limit = 10_000): Promise<void> {
  const end = Date.now() + limit;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

class Timeout extends Error {}
function within<T>(p: Promise<T>, limit: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Timeout(`${what}: no answer within ${limit / 1000} s`)), limit);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e: unknown) => { clearTimeout(t); reject(e); });
  });
}

/** `bytes` of data that doesn't compress, and the hash of every prefix a row sends. */
function payload(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  for (let at = 0; at < bytes; at += 65_536) crypto.getRandomValues(out.subarray(at, Math.min(bytes, at + 65_536)));
  return out;
}
const sha = (b: Uint8Array): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");

interface Dev { name: string; store: MemorySecretStore; key: DeviceKey; registry: FileDeviceRegistry }

async function newDevice(name: string): Promise<Dev> {
  const store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-linkspeed-")), key, clock, self: { name } });
  return { name, store, key, registry };
}

/** The sidecar with the test switch that takes the IP transports away: the spawn is `spawnSidecar` with that one
 *  variable added (the wire's own environment carries nothing else). */
function noIpSpawn(argv: readonly string[]): SidecarProcess {
  const p = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...sidecarEnv(), MOSS_LINK_TEST_NO_IP: "1" } });
  return { write: pipeWriter(p.stdin), stdout: p.stdout, kill: () => p.kill(), exited: p.exited, pid: p.pid };
}

/** Two devices paired through the pair ALPN over loopback (the way sidecar.test.ts pairs them); their loopback wires stay open. */
async function pairedOnLoopback() {
  const a = await newDevice("Studio");
  const b = await newDevice("Laptop");
  const wire = async (d: Dev) => {
    const w = await SidecarWire.start({ binary: BIN, key: d.key, relay: "disabled", n0Lookup: false, bind: "127.0.0.1:0" });
    stops.push(() => w.close());
    return { w, direct: (await w.settledReport()).direct };
  };
  const wa = await wire(a);
  const wb = await wire(b);
  stops.push(followRegistry(wa.w, a.registry), followRegistry(wb.w, b.registry));
  const pa = new PairingService({ self: a.key, registry: a.registry, wire: wa.w, clock, store: a.store, selfTarget: () => ({ direct: wa.direct }), account: () => null });
  const pb = new PairingService({ self: b.key, registry: b.registry, wire: wb.w, clock, store: b.store, selfTarget: () => ({ direct: wb.direct }), account: () => null });
  stops.push(() => pa.close(), () => pb.close());
  const view = await pa.begin();
  const joined = await pb.join(view.qr!);
  await waitFor(() => pa.get(view.pairingId)?.status === "words");
  await Promise.all([pa.confirm(view.pairingId, joined.words!, { terminal: true }), pb.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => a.registry.get(b.key.id) !== undefined && b.registry.get(a.key.id) !== undefined);
  return { a, b, wa, wb };
}

interface Served { tb: MossLinkTransport }

/** What the second device serves: an echo, a stream it reads and hashes (`speed.push`), and a stream it fills (`speed.pull`). */
function serve(tb: MossLinkTransport, data: Uint8Array, pushes: Map<number, (r: { hash: string; bytes: number; at: number }) => void>): Served {
  tb.handle("echo", (p) => p);
  tb.onStream("speed.push", (s: LinkStream, meta: unknown) => {
    const id = (meta as { id: number }).id;
    const h = new Bun.CryptoHasher("sha256");
    let n = 0;
    s.onData((c) => { h.update(c); n += c.byteLength; });
    s.onEnd(() => pushes.get(id)?.({ hash: h.digest("hex"), bytes: n, at: performance.now() }));
  });
  tb.onStream("speed.pull", (s: LinkStream, meta: unknown) => {
    const bytes = (meta as { bytes: number }).bytes;
    void (async () => {
      for (let at = 0; at < bytes; at += CHUNK) await s.write(data.subarray(at, Math.min(bytes, at + CHUNK)));
      s.end();
    })().catch(() => s.abort("pull failed"));
  });
  return { tb };
}

function summary(samples: number[]): string {
  const s = [...samples].sort((x, y) => x - y);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  return `min ${ms(s[0]!)} med ${ms(at(0.5))} p95 ${ms(at(0.95))} max ${ms(s[s.length - 1]!)} ms`;
}

async function roundTrips(link: Link, n: number, priority: LinkPriority, limit: number): Promise<number[]> {
  const out: number[] = [];
  const run = async () => {
    for (let i = 0; i < 5; i++) await link.request("echo", { n: i }, { priority });
    for (let i = 0; i < n; i++) {
      const t = performance.now();
      await link.request("echo", { n: i, text: "ping" }, { priority });
      out.push(performance.now() - t);
    }
  };
  await within(run(), limit, `${n} round trips on ${priority}`);
  return out;
}

let nextId = 1;
/** A sends `bytes` to B on one `files` stream in 1 MiB frames; B hashes what arrives. Seconds from the open to B's end. */
async function push(link: Link, data: Uint8Array, bytes: number, pushes: Map<number, (r: { hash: string; bytes: number; at: number }) => void>, limit: number): Promise<number> {
  const id = nextId++;
  const done = new Promise<{ hash: string; bytes: number; at: number }>((resolve) => pushes.set(id, resolve));
  const t0 = performance.now();
  const s = link.openStream("speed.push", "files", { id });
  const send = (async () => {
    for (let at = 0; at < bytes; at += CHUNK) await s.write(data.subarray(at, Math.min(bytes, at + CHUNK)));
    s.end();
  })();
  const [r] = await within(Promise.all([done, send]), limit, `push of ${bytes / MiB} MiB`);
  pushes.delete(id);
  expect(r.bytes).toBe(bytes);
  expect(r.hash).toBe(sha(data.subarray(0, bytes)));
  return (r.at - t0) / 1000;
}

/** A asks B for `bytes` on one `files` stream (as the live folder asks for a file); B fills it in 1 MiB frames and A hashes. */
async function pull(link: Link, data: Uint8Array, bytes: number, limit: number): Promise<number> {
  const t0 = performance.now();
  const s = link.openStream("speed.pull", "files", { bytes });
  const h = new Bun.CryptoHasher("sha256");
  let n = 0;
  const done = new Promise<number>((resolve, reject) => {
    s.onData((c) => { h.update(c); n += c.byteLength; });
    s.onEnd((e) => (e ? reject(e) : resolve(performance.now())));
  });
  const at = await within(done, limit, `pull of ${bytes / MiB} MiB`);
  expect(n).toBe(bytes);
  expect(h.digest("hex")).toBe(sha(data.subarray(0, bytes)));
  return (at - t0) / 1000;
}

async function pullMany(link: Link, data: Uint8Array, each: number, count: number, limit: number): Promise<number> {
  const t0 = performance.now();
  await Promise.all(Array.from({ length: count }, () => pull(link, data, each, limit)));
  return (performance.now() - t0) / 1000;
}

async function pushMany(link: Link, data: Uint8Array, each: number, count: number, pushes: Map<number, (r: { hash: string; bytes: number; at: number }) => void>, limit: number): Promise<number> {
  const t0 = performance.now();
  await Promise.all(Array.from({ length: count }, () => push(link, data, each, pushes, limit)));
  return (performance.now() - t0) / 1000;
}

const pathText = (v: { path?: string; relay?: string; rttMs?: number }) => `${v.path ?? "none"}${v.relay ? ` relay ${v.relay}` : ""}${v.rttMs === undefined ? "" : ` quic-rtt ${ms(v.rttMs)} ms`}`;

describe.skipIf(!built)("link speed (printed, never judged)", () => {
  test("direct: round trips and bulk throughput over iroh on loopback, relay off", async () => {
    const { a, b, wa, wb } = await pairedOnLoopback();
    const peers = new Map([[a.key.id, { key: a.key.publicKey, direct: wa.direct }], [b.key.id, { key: b.key.publicKey, direct: wb.direct }]]);
    const mk = (d: Dev, w: SidecarWire) => {
      const t = new MossLinkTransport({ self: d.key.id, wire: w, registry: d.registry, clock, directory: { target: (id) => peers.get(id) } });
      stops.push(() => t.close());
      return t;
    };
    const ta = mk(a, wa.w);
    const tb = mk(b, wb.w);
    const data = payload(32 * MiB);
    const pushes = new Map<number, (r: { hash: string; bytes: number; at: number }) => void>();
    serve(tb, data, pushes);
    const link = await ta.connect(b.key.id);
    const before = link.view();
    const control = await roundTrips(link, 200, "control", 30_000);
    const files = await roundTrips(link, 200, "files", 30_000);
    const pushS = await push(link, data, 32 * MiB, pushes, 60_000);
    const pullS = await pull(link, data, 32 * MiB, 60_000);
    const pull4 = await pullMany(link, data, 8 * MiB, 4, 60_000);
    const push4 = await pushMany(link, data, 8 * MiB, 4, pushes, 60_000);
    const after = link.view();
    console.log(
      `LINK-SPEED direct (loopback, relay off, dialled by its direct addresses; ${process.platform}-${process.arch}): ` +
      `round trip, 200 small requests, control lane: ${summary(control)}; files lane: ${summary(files)}; ` +
      `bulk on the files lane in 1 MiB frames: A to B 32 MiB ${mbps(32 * MiB, pushS)} MB/s, B to A 32 MiB ${mbps(32 * MiB, pullS)} MB/s; ` +
      `4 in flight (4 x 8 MiB): B to A ${mbps(32 * MiB, pull4)} MB/s, A to B ${mbps(32 * MiB, push4)} MB/s; ` +
      `sha256 of every transfer matched; path before: ${pathText(before)}; after: ${pathText(after)}`,
    );
    expect(control.length).toBe(200);
  }, 150_000);

  test("relayed: round trips and bulk throughput through n0's public relays, the relay the only path it can have", async () => {
    const say = (s: string) => console.log(`LINK-SPEED relayed (through n0's default relays; ${process.platform}-${process.arch}): ${s}`);
    const { a, b, wa, wb } = await pairedOnLoopback();
    // The loopback wires only paired them. Same keys and registries, new endpoints with no IP transport on the relays.
    await wa.w.close();
    await wb.w.close();
    let link: Link;
    const data = payload(8 * MiB);
    const pushes = new Map<number, (r: { hash: string; bytes: number; at: number }) => void>();
    let startedAt = 0;
    try {
      const wire = async (d: Dev) => {
        const w = await SidecarWire.start({ binary: BIN, key: d.key, relay: "default", n0Lookup: false, spawn: noIpSpawn });
        stops.push(() => w.close());
        stops.push(followRegistry(w, d.registry));
        // Its home relay, once it is connected to one.
        let report = await w.netReport();
        const end = Date.now() + 20_000;
        while (report.relay === undefined && Date.now() < end) {
          await Bun.sleep(250);
          report = await w.netReport();
        }
        return { w, relay: report.relay, ips: report.direct.length };
      };
      const ra = await wire(a);
      const rb = await wire(b);
      if (ra.relay === undefined || rb.relay === undefined) {
        say("NOT MEASURED: an endpoint had no home relay within 20 s (no internet from this runner, or the relay refused)");
        return;
      }
      const peers = new Map([[a.key.id, { key: a.key.publicKey, relay: ra.relay }], [b.key.id, { key: b.key.publicKey, relay: rb.relay }]]);
      const mk = (d: Dev, w: SidecarWire) => {
        const t = new MossLinkTransport({ self: d.key.id, wire: w, registry: d.registry, clock, dialTimeoutMs: 20_000, directory: { target: (id) => peers.get(id) } });
        stops.push(() => t.close());
        return t;
      };
      const ta = mk(a, ra.w);
      const tb = mk(b, rb.w);
      serve(tb, data, pushes);
      startedAt = Date.now();
      link = await within(ta.connect(b.key.id), 40_000, "the relayed link");
      say(`link up, ip addresses of the endpoints ${ra.ips}/${rb.ips}, home relays ${ra.relay} and ${rb.relay}`);
    } catch (e) {
      say(`NOT MEASURED: the relayed link could not be had (${e instanceof Error ? e.message : String(e)})`);
      return;
    }
    const before = link.view();
    let control: number[] = [];
    let pushS = Number.NaN;
    let pullS = Number.NaN;
    let pull4 = Number.NaN;
    let unfinished: string | undefined;
    try {
      control = await roundTrips(link, 50, "control", 30_000);
      pushS = await push(link, data, 8 * MiB, pushes, 60_000);
      pullS = await pull(link, data, 8 * MiB, 60_000);
      pull4 = await pullMany(link, data, 2 * MiB, 4, 60_000);
    } catch (e) {
      if (!(e instanceof Timeout)) throw e;
      unfinished = e.message;
    }
    const after = link.view();
    const stillRelay = before.path === "relay" && after.path === "relay";
    const note = stillRelay ? "path was the relay before and after" : `NOT RELAYED THROUGHOUT (before ${before.path}, after ${after.path}): this sample is not called relayed`;
    say(
      `${note}; round trip, ${control.length} small requests, control lane: ${control.length > 0 ? summary(control) : "none finished"}; ` +
      `bulk on the files lane in 1 MiB frames: A to B 8 MiB ${Number.isNaN(pushS) ? "unfinished" : `${mbps(8 * MiB, pushS)} MB/s`}, ` +
      `B to A 8 MiB ${Number.isNaN(pullS) ? "unfinished" : `${mbps(8 * MiB, pullS)} MB/s`}; ` +
      `4 in flight (4 x 2 MiB): B to A ${Number.isNaN(pull4) ? "unfinished" : `${mbps(8 * MiB, pull4)} MB/s`}; ` +
      `sha256 of every finished transfer matched${unfinished ? `; stopped early: ${unfinished}` : ""}; ` +
      `path before: ${pathText(before)}; after: ${pathText(after)}; ${((Date.now() - startedAt) / 1000).toFixed(1)} s from the dial to the end`,
    );
  }, 240_000);
});
