// The link's round trip and throughput over real iroh, printed (lane LT1). Nothing here judges speed: a row passes when the
// bytes arrive whole (a SHA-256 on every message), and the numbers are a plain `LINK-SPEED …` line per path in the job's log.
//
// The bulk rows do what the live folder does: a read is `link.request("tree.read", …, { priority: "files" })` answered with a
// base64 TreeData, a write is a `tree.write` request carrying one, and at most four run at once per computer
// (`BULK_PER_DEVICE`). Each row sends 1 MiB of file data per message (base64 on the wire, as there), one at a time and four in
// flight, and checks the hash of every message. The file copy's way (`tree.send`, a raw stream on the files lane) is one extra figure.
//
// * DIRECT: two `moss-link` sidecars on the runner's loopback, relay off, dialled by their direct addresses. One runner
//   hosts both ends and both engines' JS work sits on one thread, so this is the link's own cost with no network in it:
//   a floor, and not a measure of any real line.
// * RELAYED: two sidecars on n0's public relays (`relay: "default"`), each started with no IP transport at all
//   (`MOSS_LINK_TEST_NO_IP=1`, which native/link reads only to take the direct path away), and dialled by the peer's home
//   relay URL only. The line prints the path and relay URL the link reported before and after, every path the link reported
//   in between, and the paths the sidecars themselves list. It is short on purpose (n0's relays are shared). Without
//   internet, or if a relay refuses or cuts the link, the line says so and the row does not fail; only a message that
//   arrives with the wrong hash fails it.
//
// Runs where the sidecar is built (`MOSS_LINK_BIN`), as sidecar.test.ts does; CI's link job sets MOSS_LINK_REQUIRE_BINARY=1.
import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LinkView } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream } from "../../contracts/link-transport";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { DeviceKey } from "../../identity/device-key";
import { FileDeviceRegistry } from "../../devices/registry";
import { PairingService } from "../pairing";
import { followRegistry, pipeWriter, type SidecarProcess, SidecarWire, sidecarEnv } from "../sidecar-wire";
import { MossLinkTransport } from "../transport";
import { startComputerNode } from "../../computers/node";
import { phasesSeen } from "../../tree/transfer";
import { hostOs } from "../../tree/names";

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
const mbps = (bytes: number, seconds: number) => {
  const perSecond = bytes / seconds;
  return perSecond < 1e6 ? `${(perSecond / 1e3).toFixed(1)} KB/s` : `${(perSecond / 1e6).toFixed(1)} MB/s`;
};
const rate = (bytes: number, seconds: number | undefined) => (seconds === undefined ? "unfinished" : mbps(bytes, seconds));

async function waitFor(cond: () => boolean, limit = 10_000): Promise<void> {
  const end = Date.now() + limit;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

/** The bytes that arrived were not the bytes sent: the one thing that fails a row. */
class Mismatch extends Error {}
/** Nothing answered in time. */
class Timeout extends Error {}
function within<T>(p: Promise<T>, limit: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Timeout(`${what}: no answer within ${limit / 1000} s`)), limit);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e: unknown) => { clearTimeout(t); reject(e); });
  });
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

const sha = (b: Uint8Array): string => new Bun.CryptoHasher("sha256").update(b).digest("hex");

/** File data that doesn't compress, in 1 MiB messages: the raw bytes, each message's base64 (what a read answers with) and hash. */
interface Data { raw: Uint8Array; b64: string[]; hashes: string[]; chunks: number }
function makeData(chunks: number): Data {
  const raw = new Uint8Array(chunks * CHUNK);
  for (let at = 0; at < raw.byteLength; at += 65_536) crypto.getRandomValues(raw.subarray(at, at + 65_536));
  const b64: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < chunks; i++) {
    const part = raw.subarray(i * CHUNK, (i + 1) * CHUNK);
    b64.push(Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString("base64"));
    hashes.push(sha(part));
  }
  return { raw, b64, hashes, chunks };
}

interface Dev { name: string; store: MemorySecretStore; key: DeviceKey; registry: FileDeviceRegistry }

async function newDevice(name: string): Promise<Dev> {
  const store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-linkspeed-")), key, clock, self: { name } });
  return { name, store, key, registry };
}

/** `spawnSidecar` with the one test switch that takes the IP transports away (the wire's own environment carries nothing
 *  else), and the sidecar's last diagnostics kept in `logs` for a line that says why a relay wasn't had. */
function noIpSpawn(logs: string[]): (argv: readonly string[]) => SidecarProcess {
  return (argv) => {
    const p = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...sidecarEnv(), MOSS_LINK_TEST_NO_IP: "1" } });
    void (async () => {
      let rest = "";
      const decoder = new TextDecoder();
      try {
        for await (const chunk of p.stderr as ReadableStream<Uint8Array>) {
          rest += decoder.decode(chunk, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          for (const l of lines) if (l.trim()) logs.push(l.trim().slice(0, 300));
          if (logs.length > 12) logs.splice(0, logs.length - 12);
        }
      } catch {
        // closed
      }
    })();
    return { write: pipeWriter(p.stdin), stdout: p.stdout, kill: () => p.kill(), exited: p.exited, pid: p.pid };
  };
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

type Pushed = { hash: string; bytes: number; at: number };
type Pushes = Map<number, (r: Pushed) => void>;

/** What the second device serves: an echo; `speed.read` and `speed.write`, the live folder's two calls (`tree.read` answers a
 *  base64 TreeData, `tree.write` takes one); and the file copy's two streams (`speed.push` it reads and hashes, `speed.pull` it fills). */
function serve(tb: MossLinkTransport, data: Data, pushes: Pushes): void {
  tb.handle("echo", (p) => p);
  tb.handle("speed.read", (p) => ({ encoding: "base64", data: data.b64[(p as { i: number }).i % data.chunks]! }));
  tb.handle("speed.blob", (p) => {
    const bytes = (p as { bytes: number }).bytes;
    return { encoding: "base64", data: Buffer.from(data.raw.buffer, data.raw.byteOffset, bytes).toString("base64") };
  });
  tb.handle("speed.write", (p) => {
    const { i, data: d } = p as { i: number; data: { encoding: string; data: string } };
    const got = Buffer.from(d.data, "base64");
    return { ok: d.encoding === "base64" && got.byteLength === CHUNK && sha(got) === data.hashes[i % data.chunks], bytes: got.byteLength };
  });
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
      // The data cycles when more is asked than it holds (the speed table's 1 GiB).
      for (let at = 0; at < bytes; at += CHUNK) {
        const from = ((at / CHUNK) % data.chunks) * CHUNK;
        await s.write(data.raw.subarray(from, from + Math.min(CHUNK, bytes - at)));
      }
      s.end();
    })().catch(() => s.abort("pull failed"));
  });
}

function summary(samples: number[]): string {
  if (samples.length === 0) return "none finished";
  const s = [...samples].sort((x, y) => x - y);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
  return `min ${ms(s[0]!)} med ${ms(at(0.5))} p95 ${ms(at(0.95))} max ${ms(s[s.length - 1]!)} ms`;
}

/** `n` small request/answer pairs one after another (after five not counted); the samples are kept as they finish. */
async function roundTrips(link: Link, n: number, priority: LinkPriority, out: number[], limit: number): Promise<void> {
  const run = async () => {
    for (let i = 0; i < 5; i++) await link.request("echo", { n: i }, { priority });
    for (let i = 0; i < n; i++) {
      const t = performance.now();
      await link.request("echo", { n: i, text: "ping" }, { priority });
      out.push(performance.now() - t);
    }
  };
  await within(run(), limit, `${n} round trips on ${priority}`);
}

/** `count` messages of 1 MiB of file data as the live folder moves them (a read answered with base64, a write carrying it),
 *  `inflight` at once on the files lane; every message's hash is checked. Seconds for all of them. */
async function viaRequests(link: Link, kind: "read" | "write", data: Data, count: number, inflight: number, limit: number): Promise<number> {
  let next = 0;
  const t0 = performance.now();
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= count) return;
      if (kind === "read") {
        const r = await link.request<{ encoding: string; data: string }>("speed.read", { i }, { priority: "files", timeoutMs: limit });
        const got = Buffer.from(r.data, "base64");
        if (r.encoding !== "base64" || got.byteLength !== CHUNK || sha(got) !== data.hashes[i % data.chunks]) throw new Mismatch(`message ${i} of the read came back changed`);
      } else {
        const r = await link.request<{ ok: boolean; bytes: number }>("speed.write", { i, data: { encoding: "base64", data: data.b64[i % data.chunks]! } }, { priority: "files", timeoutMs: limit });
        if (!r.ok || r.bytes !== CHUNK) throw new Mismatch(`message ${i} of the write arrived changed`);
      }
    }
  };
  await within(Promise.all(Array.from({ length: inflight }, worker)), limit, `${count} MiB ${kind} with ${inflight} in flight`);
  return (performance.now() - t0) / 1000;
}

/** One read of `bytes` bytes on the files lane, answered as a base64 TreeData; seconds, hash checked. */
async function blob(link: Link, data: Data, bytes: number, limit: number): Promise<number> {
  const t0 = performance.now();
  const r = await within(link.request<{ encoding: string; data: string }>("speed.blob", { bytes }, { priority: "files", timeoutMs: limit }), limit, `a read of ${bytes} bytes`);
  const got = Buffer.from(r.data, "base64");
  if (got.byteLength !== bytes || sha(got) !== sha(data.raw.subarray(0, bytes))) throw new Mismatch(`the read of ${bytes} bytes came back changed`);
  return (performance.now() - t0) / 1000;
}

/** What a sidecar says of its paths' congestion state, short (the window, the bandwidth it estimates, the packets it lost). */
async function pathState(w: SidecarWire): Promise<string> {
  try {
    const st = await within(w.stats(), 5_000, "stats");
    const paths = st.sidecar.conns.flatMap((c) => c.paths.map((p) => ({ kind: p.kind, selected: p.selected, rttUs: p.rttUs, cwnd: p.cwnd, bandwidth: p.bandwidth, lostPackets: p.lostPackets })));
    return `${JSON.stringify(paths)} core streams ${st.core.streams} queued ${st.core.queuedWrites} unacked ${st.core.unackedWrites} sidecar streams ${st.sidecar.streams} queued ${st.sidecar.queuedWrites}`.slice(0, 700);
  } catch (e) {
    return `unavailable (${why(e)})`;
  }
}

let nextId = 1;
/** A sends `bytes` to B on one `files` stream in 1 MiB frames (the file copy's way); B hashes. Seconds from the open to B's end. */
async function streamPush(link: Link, data: Data, bytes: number, pushes: Pushes, limit: number): Promise<number> {
  const id = nextId++;
  const done = new Promise<Pushed>((resolve) => pushes.set(id, resolve));
  const t0 = performance.now();
  const s = link.openStream("speed.push", "files", { id });
  const send = (async () => {
    for (let at = 0; at < bytes; at += CHUNK) await s.write(data.raw.subarray(at, Math.min(bytes, at + CHUNK)));
    s.end();
  })();
  const [r] = await within(Promise.all([done, send]), limit, `a ${bytes / MiB} MiB stream push`);
  pushes.delete(id);
  if (r.bytes !== bytes || r.hash !== sha(data.raw.subarray(0, bytes))) throw new Mismatch("the pushed stream arrived changed");
  return (r.at - t0) / 1000;
}

/** A asks B for `bytes` on one `files` stream; B fills it in 1 MiB frames and A hashes. */
async function streamPull(link: Link, data: Data, bytes: number, limit: number): Promise<number> {
  const t0 = performance.now();
  const s = link.openStream("speed.pull", "files", { bytes });
  const h = new Bun.CryptoHasher("sha256");
  let n = 0;
  const done = new Promise<number>((resolve, reject) => {
    s.onData((c) => { h.update(c); n += c.byteLength; });
    s.onEnd((e) => (e ? reject(e) : resolve(performance.now())));
  });
  const at = await within(done, limit, `a ${bytes / MiB} MiB stream pull`);
  if (n !== bytes || h.digest("hex") !== sha(data.raw.subarray(0, bytes))) throw new Mismatch("the pulled stream arrived changed");
  return (at - t0) / 1000;
}

const pathText = (v: { path?: string; relay?: string; rttMs?: number }) => `${v.path ?? "none"}${v.relay ? ` via ${v.relay}` : ""}${v.rttMs === undefined ? "" : ` quic-rtt ${ms(v.rttMs)} ms`}`;
const isRelay = (v: LinkView) => v.up && v.path === "relay" && typeof v.relay === "string" && v.relay.length > 0;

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
    const data = makeData(32);
    const pushes: Pushes = new Map();
    serve(tb, data, pushes);
    const link = await ta.connect(b.key.id);
    const before = link.view();
    const control: number[] = [];
    const filesLane: number[] = [];
    await roundTrips(link, 200, "control", control, 30_000);
    await roundTrips(link, 200, "files", filesLane, 30_000);
    const read1 = await viaRequests(link, "read", data, 32, 1, 60_000);
    const write1 = await viaRequests(link, "write", data, 32, 1, 60_000);
    const read4 = await viaRequests(link, "read", data, 32, 4, 60_000);
    const write4 = await viaRequests(link, "write", data, 32, 4, 60_000);
    const pushS = await streamPush(link, data, 32 * MiB, pushes, 60_000);
    const pullS = await streamPull(link, data, 32 * MiB, 60_000);
    const after = link.view();
    console.log(
      `LINK-SPEED direct (loopback, relay off, dialled by its direct addresses; ${process.platform}-${process.arch}): ` +
      `round trip, 200 small requests: control lane ${summary(control)}; files lane ${summary(filesLane)}; ` +
      `bulk as the live folder moves it (requests on the files lane, 1 MiB per message, base64, 32 MiB): ` +
      `read B to A one at a time ${rate(32 * MiB, read1)}, write A to B one at a time ${rate(32 * MiB, write1)}; ` +
      `4 in flight: read ${rate(32 * MiB, read4)}, write ${rate(32 * MiB, write4)}; ` +
      `raw stream on the files lane (the file copy's way, 32 MiB): A to B ${rate(32 * MiB, pushS)}, B to A ${rate(32 * MiB, pullS)}; ` +
      `sha256 of every message and stream matched; path before: ${pathText(before)}; after: ${pathText(after)}`,
    );
    expect(control.length).toBe(200);
  }, 200_000);

  test("relayed: round trips and bulk throughput through n0's public relays, with no IP transport so the relay is the only path", async () => {
    const say = (s: string) => console.log(`LINK-SPEED relayed (through n0's default relays; ${process.platform}-${process.arch}): ${s}`);
    const { a, b, wa, wb } = await pairedOnLoopback();
    // The loopback wires only paired them. Same keys and registries, new endpoints on the relays with no IP transport.
    await wa.w.close();
    await wb.w.close();
    const logs: string[] = [];
    const data = makeData(2);
    const pushes: Pushes = new Map();
    const seen = new Set<string>();
    const wires: { name: string; w: SidecarWire }[] = [];
    const reports: string[] = [];
    let link: Link;
    let ips = 0;
    let homes = "";
    let startedAt = 0;
    try {
      const start = async (d: Dev) => {
        const w = await SidecarWire.start({ binary: BIN, key: d.key, relay: "default", n0Lookup: false, spawn: noIpSpawn(logs) });
        stops.push(() => w.close());
        stops.push(followRegistry(w, d.registry));
        wires.push({ name: d.name, w });
        // Its home relay, once it is connected to one.
        let report = await w.netReport();
        const end = Date.now() + 20_000;
        while (report.relay === undefined && Date.now() < end) {
          await Bun.sleep(250);
          report = await w.netReport();
        }
        reports.push(`${d.name}: home relay ${report.relay ?? "none"}, ip addresses ${report.direct.length}, public address ${report.globalV4 ?? "none"}`);
        ips += report.direct.length;
        return { w, relay: report.relay };
      };
      const ra = await start(a);
      const rb = await start(b);
      if (ra.relay === undefined || rb.relay === undefined) throw new Error("an endpoint had no home relay within 20 s");
      homes = `${ra.relay} and ${rb.relay}`;
      const peers = new Map([[a.key.id, { key: a.key.publicKey, relay: ra.relay }], [b.key.id, { key: b.key.publicKey, relay: rb.relay }]]);
      const mk = (d: Dev, w: SidecarWire) => {
        const t = new MossLinkTransport({ self: d.key.id, wire: w, registry: d.registry, clock, dialTimeoutMs: 20_000, directory: { target: (id) => peers.get(id) } });
        stops.push(() => t.close());
        return t;
      };
      const ta = mk(a, ra.w);
      const tb = mk(b, rb.w);
      ta.watch((v) => { if (v.up) seen.add(`${v.path}${v.relay ? ` via ${v.relay}` : ""}`); });
      serve(tb, data, pushes);
      startedAt = Date.now();
      link = await within(ta.connect(b.key.id), 40_000, "the relayed link");
    } catch (e) {
      say(`NOT MEASURED: the relayed link could not be had (${why(e)}); ${reports.join("; ") || "no endpoint reported"}; the sidecars' last lines: ${logs.join(" | ") || "none"}`);
      return;
    }
    const before = link.view();
    const out: { control: number[]; read1?: number; write1?: number; read4?: number; stream?: number } = { control: [] };
    const ladder: string[] = [];
    let stopped: string | undefined;
    let stalled: string | undefined;
    try {
      await within((async () => {
        await roundTrips(link, 50, "control", out.control, 30_000);
        // One read of each size first, so a size where the relay stops answering is named rather than a whole row lost.
        let all = true;
        for (const bytes of [16 * 1024, 64 * 1024, 256 * 1024, CHUNK]) {
          try {
            const sec = await blob(link, data, bytes, 40_000);
            if (bytes === CHUNK) out.read1 = sec;
            ladder.push(`${bytes / 1024} KiB read ${ms(sec * 1000)} ms`);
          } catch (e) {
            if (e instanceof Mismatch) throw e;
            ladder.push(`${bytes / 1024} KiB read: ${why(e)}`);
            all = false;
            stalled = await Promise.all(wires.map(async ({ name, w }) => `${name} ${await pathState(w)}`)).then((l) => l.join(" || "));
            break;
          }
        }
        if (all) {
          // Small on purpose: the relay's rate (see the line) makes eight times this a minute and a half.
          out.write1 = await viaRequests(link, "write", data, 1, 1, 40_000);
          const t4 = performance.now();
          await within(Promise.all([0, 1, 2, 3].map(() => blob(link, data, 256 * 1024, 40_000))), 40_000, "four reads of 256 KiB at once");
          out.read4 = (performance.now() - t4) / 1000;
        }
        // The file copy's stream, 1 MiB, whether or not the requests got through.
        try {
          out.stream = await streamPull(link, data, MiB, 40_000);
        } catch (e) {
          if (e instanceof Mismatch) throw e;
          ladder.push(`1 MiB stream pull: ${why(e)}`);
        }
      })(), 150_000, "the relayed measurement");
    } catch (e) {
      if (e instanceof Mismatch) throw e;
      stopped = why(e);
    }
    const after = link.view();
    // What each sidecar itself lists for its connection's paths, as a second witness.
    const listed = await Promise.all(wires.map(async ({ name, w }) => {
      try {
        const st = await within(w.stats(), 5_000, "stats");
        const kinds = st.sidecar.conns.flatMap((c) => c.paths.map((p) => `${String(p.kind)}${p.selected === true ? "*" : ""}`));
        return `${name} ${kinds.join(",") || "none"}`;
      } catch (e) {
        return `${name} unavailable (${why(e)})`;
      }
    }));
    const throughout = isRelay(before) && isRelay(after) && seen.size > 0 && [...seen].every((s) => s.startsWith("relay via ")) && ips === 0;
    const note = throughout
      ? "RELAYED THROUGHOUT (relay URL reported before and after, no other path ever reported, no IP address on either endpoint)"
      : `NOT RELAYED THROUGHOUT (this sample is not called relayed): before ${pathText(before)}, after ${pathText(after)}, ip addresses ${ips}`;
    say(
      `${note}; home relays ${homes}; round trip, ${out.control.length} small requests, control lane: ${summary(out.control)}; ` +
      `bulk as the live folder moves it (requests on the files lane, 1 MiB per message, base64): ` +
      `read B to A 1 MiB one message ${rate(MiB, out.read1)}, write A to B 1 MiB one message ${rate(MiB, out.write1)}; ` +
      `4 reads of 256 KiB in flight at once (1 MiB in all) ${rate(MiB, out.read4)}; ` +
      `one read of each size: ${ladder.join(", ") || "not reached"}; raw stream of 1 MiB on the files lane ${rate(MiB, out.stream)}; ` +
      `sha256 of every finished message matched${stopped ? `; stopped early: ${stopped}` : ""}${stalled ? `; where it stopped answering, each sidecar's paths: ${stalled}` : ""}; ` +
      `path before: ${pathText(before)}; after: ${pathText(after)}; every path the link reported: ${[...seen].join(" / ") || "none"}; ` +
      `paths the sidecars list (* selected): ${listed.join("; ")}; ${((Date.now() - startedAt) / 1000).toFixed(1)} s from the dial to the end`,
    );
    expect(true).toBe(true);
  }, 300_000);
});


// ---- THE SPEED TABLE (`only=speed-table`, MOSS_SPEED_TABLE=1): one big file over the real link, four ways, plus a control message's delay while it moves.
// Printed as `SPEED-TABLE …` lines (never judged: a row fails only when bytes arrive changed). The numbers are what the live folder and the file copy
// ask of the link, on the same path: the raw stream is the yardstick (`%` of it), the bulk requests are the live folder's way (base64, 1 MiB a message,
// four in flight), and the file copy's way is a raw stream on the files lane, so it is the yardstick itself (the engines' own `cp`, through a real
// mount, is the acceptance row beside MOUNT_BIG_STEP). MOSS_SPEED_LABEL names the link (`fast`, or the shaping the job put on loopback).
const SPEED_MIB = Number(process.env.MOSS_SPEED_MIB ?? 1024);
const speedLabel = process.env.MOSS_SPEED_LABEL ?? "fast";

/** A sends `mib` MiB (the data cycled) on one `files` stream; B hashes. Seconds from the open to B's end; the hash checked against the cycled data. */
async function bigPush(link: Link, data: Data, mib: number, pushes: Pushes, limit: number): Promise<number> {
  const id = nextId++;
  const done = new Promise<Pushed>((resolve) => pushes.set(id, resolve));
  const t0 = performance.now();
  const s = link.openStream("speed.push", "files", { id });
  const send = (async () => {
    for (let i = 0; i < mib; i++) await s.write(data.raw.subarray((i % data.chunks) * CHUNK, ((i % data.chunks) + 1) * CHUNK));
    s.end();
  })();
  const [r] = await within(Promise.all([done, send]), limit, `a ${mib} MiB stream push`);
  pushes.delete(id);
  const h = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < mib; i++) h.update(data.raw.subarray((i % data.chunks) * CHUNK, ((i % data.chunks) + 1) * CHUNK));
  if (r.bytes !== mib * MiB || r.hash !== h.digest("hex")) throw new Mismatch("the pushed stream arrived changed");
  return (r.at - t0) / 1000;
}

/** A asks B for `mib` MiB on one `files` stream (the data cycled); A hashes. */
async function bigPull(link: Link, data: Data, mib: number, limit: number): Promise<number> {
  const t0 = performance.now();
  const s = link.openStream("speed.pull", "files", { bytes: mib * MiB });
  const h = new Bun.CryptoHasher("sha256");
  let n = 0;
  const done = new Promise<number>((resolve, reject) => {
    s.onData((c) => { h.update(c); n += c.byteLength; });
    s.onEnd((e) => (e ? reject(e) : resolve(performance.now())));
  });
  const at = await within(done, limit, `a ${mib} MiB stream pull`);
  const want = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < mib; i++) want.update(data.raw.subarray((i % data.chunks) * CHUNK, ((i % data.chunks) + 1) * CHUNK));
  if (n !== mib * MiB || h.digest("hex") !== want.digest("hex")) throw new Mismatch("the pulled stream arrived changed");
  return (at - t0) / 1000;
}

const median = (xs: number[]): number => (xs.length === 0 ? NaN : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!);
const p95 = (xs: number[]): number => (xs.length === 0 ? NaN : [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))]!);

describe.skipIf(!built || process.env.MOSS_SPEED_TABLE !== "1")("the speed table (printed, never judged)", () => {
  test(`${SPEED_MIB} MiB over the link, four ways, with a control message's delay while it moves`, async () => {
    const { a, b, wa, wb } = await pairedOnLoopback();
    const peers = new Map([[a.key.id, { key: a.key.publicKey, direct: wa.direct }], [b.key.id, { key: b.key.publicKey, direct: wb.direct }]]);
    const mk = (d: Dev, w: SidecarWire) => {
      const t = new MossLinkTransport({ self: d.key.id, wire: w, registry: d.registry, clock, directory: { target: (id) => peers.get(id) } });
      stops.push(() => t.close());
      return t;
    };
    const ta = mk(a, wa.w);
    const tb = mk(b, wb.w);
    const data = makeData(32);
    const pushes: Pushes = new Map();
    serve(tb, data, pushes);
    const link = await ta.connect(b.key.id);
    const limit = 40 * 60_000;
    const idle: number[] = [];
    await roundTrips(link, 60, "control", idle, 60_000);
    // Raw A to B, with a control message every ~50 ms meanwhile: its delay above idle while a big file moves.
    const during: number[] = [];
    let stop = false;
    const probe = (async () => {
      while (!stop) {
        const t = performance.now();
        try { await link.request("echo", { n: 1 }, { priority: "control", timeoutMs: 30_000 }); } catch { /* counted by its absence */ }
        during.push(performance.now() - t);
        await Bun.sleep(50);
      }
    })();
    const rawPush = await bigPush(link, data, SPEED_MIB, pushes, limit);
    stop = true;
    await probe;
    const rawPull = await bigPull(link, data, SPEED_MIB, limit);
    const read = await viaRequests(link, "read", data, SPEED_MIB, 4, limit);
    const write = await viaRequests(link, "write", data, SPEED_MIB, 4, limit);
    const bytes = SPEED_MIB * MiB;
    const pct = (sec: number, rawSec: number) => `${((rawSec / sec) * 100).toFixed(0)}% of raw`;
    const idleMed = median(idle);
    console.log(
      `SPEED-TABLE link ${process.platform}-${process.arch} [${speedLabel}] ${SPEED_MIB} MiB, idle control round trip median ${ms(idleMed)} ms (this is the link's own RTT: ~20 ms when shaped as asked): ` +
      `raw stream A to B ${rate(bytes, rawPush)} (100%), B to A ${rate(bytes, rawPull)} (${pct(rawPull, rawPush)}); ` +
      `read as the live folder moves it (B to A, 4 in flight, 1 MiB base64 messages) ${rate(bytes, read)} (${pct(read, rawPull)}, against the raw B to A); ` +
      `write as the live folder moves it (A to B, 4 in flight) ${rate(bytes, write)} (${pct(write, rawPush)}, against the raw A to B); ` +
      `the file copy's way (a raw stream on the files lane) is the raw stream itself: ${rate(bytes, rawPush)}; ` +
      `control message during the raw transfer: median ${ms(median(during))} ms, p95 ${ms(p95(during))} ms over ${during.length} samples, i.e. ${ms(median(during) - idleMed)} ms above idle (target: under 50)`,
    );
  }, 3_000_000);
});


// ---- THE TRANSFER TABLE (`only=transfer-speed`, MOSS_TRANSFER_SPEED=1): the file copy itself (`tree.copy` of a 1 GiB file between two real computer nodes:
// the destination's `tree.receive` pulls it through the source's `tree.send` stream) against the raw stream of the same link in the same direction, both ways,
// the disk alone (the limit when it is slower than the link), and a control message's delay above idle while it moves. Printed as `TRANSFER-SPEED …`, never
// judged: a row fails only when the file arrives different. MOSS_SPEED_LABEL names the link (`fast`, or the shaping the job put on loopback).
const sha256File = (path: string): string => {
  const h = new Bun.CryptoHasher("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(MiB);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally { closeSync(fd); }
  return h.digest("hex");
};

/** Writes `mib` MiB of `data` (cycled) to `path`; seconds including the flush to the disk. */
function writeBig(path: string, data: Data, mib: number): number {
  const t0 = performance.now();
  const fd = openSync(path, "w");
  try {
    for (let i = 0; i < mib; i++) writeSync(fd, data.raw.subarray((i % data.chunks) * CHUNK, ((i % data.chunks) + 1) * CHUNK));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  return (performance.now() - t0) / 1000;
}

describe.skipIf(!built || process.env.MOSS_TRANSFER_SPEED !== "1")("transfer_files speed (printed, never judged)", () => {
  test(`${SPEED_MIB} MiB file: the raw link, tree.copy both ways, the disk alone, a control message while it moves`, async () => {
    const { a, b, wa, wb } = await pairedOnLoopback();
    const peers = new Map([[a.key.id, { key: a.key.publicKey, direct: wa.direct }], [b.key.id, { key: b.key.publicKey, direct: wb.direct }]]);
    const mk = (d: Dev, w: SidecarWire) => {
      const t = new MossLinkTransport({ self: d.key.id, wire: w, registry: d.registry, clock, directory: { target: (id) => peers.get(id) } });
      stops.push(() => t.close());
      return t;
    };
    const ta = mk(a, wa.w);
    const tb = mk(b, wb.w);
    const data = makeData(32);
    const pushes: Pushes = new Map();
    serve(tb, data, pushes);
    // Two real computer nodes (the folder tree, `tree.receive` and the `tree.send` stream) on the same two transports.
    const root = mkdtempSync(join(tmpdir(), "moss-transfer-speed-"));
    const node = (d: Dev, t: MossLinkTransport) => {
      const home = join(root, d.name, "home");
      const mossHome = join(home, ".moss");
      mkdirSync(mossHome, { recursive: true });
      const n = startComputerNode({ clock, transport: t, self: { name: d.name, device: d.key.id, os: hostOs() }, home, mossHome, devices: d.registry, bots: () => [], lease: null });
      stops.push(() => n.close());
      return { n, home };
    };
    const studio = node(a, ta);
    const laptop = node(b, tb);
    const link = await ta.connect(b.key.id);
    // Both computers at fully automatic, as a person sets a pair to run a file copy with no card; the holder's guard is not touched.
    await studio.n.registry.setLevel(a.name, "automatic", { via: "terminal" });
    await laptop.n.registry.setLevel(b.name, "automatic", { via: "terminal" });
    await waitFor(() => studio.n.registry.get(b.name)?.level === "automatic" && laptop.n.registry.get(a.name)?.level === "automatic", 30_000);
    await waitFor(() => studio.n.peers.roots(b.key.id) !== undefined && laptop.n.peers.roots(a.key.id) !== undefined, 30_000);
    const limit = 40 * 60_000;
    const bytes = SPEED_MIB * MiB;
    const USER = { kind: "user", client: "app" } as const;
    // The disk alone: the source file written once (and flushed), read back and hashed.
    const srcA = join(studio.home, "big.bin");
    const srcB = join(laptop.home, "big.bin");
    const diskWrite = writeBig(srcA, data, SPEED_MIB);
    const tr = performance.now();
    const want = sha256File(srcA);
    const diskRead = (performance.now() - tr) / 1000;
    writeBig(srcB, data, SPEED_MIB);
    const idle: number[] = [];
    await roundTrips(link, 60, "control", idle, 60_000);
    /** `f` while a control message goes every ~50 ms: its seconds and the control messages' delays. Only the messages sent while the transfer itself ran
     *  count (what the test does after, hashing a file, blocks this thread and is not the link's). */
    const withProbe = async (f: () => Promise<number>): Promise<{ sec: number; during: number[] }> => {
      const sent: { at: number; ms: number }[] = [];
      let stop = false;
      const t0 = performance.now();
      const probe = (async () => {
        while (!stop) {
          const t = performance.now();
          try { await link.request("echo", { n: 1 }, { priority: "control", timeoutMs: 30_000 }); } catch { /* counted by its absence */ }
          sent.push({ at: t, ms: performance.now() - t });
          await Bun.sleep(50);
        }
      })();
      try {
        const sec = await f();
        return { sec, during: sent.filter((m) => m.at < t0 + sec * 1000).map((m) => m.ms) };
      } finally { stop = true; await probe; }
    };
    /** The copy, timed; its file is checked after (outside the timed path). */
    const copy = (from: string, to: string) => async () => {
      const t0 = performance.now();
      await within(studio.n.tree.copy(from, to, { as: USER, level: "automatic" }), limit, `copy ${from} to ${to}`);
      return (performance.now() - t0) / 1000;
    };
    const same = (into: string, to: string) => {
      if (statSync(into).size !== bytes || sha256File(into) !== want) throw new Mismatch(`${to} arrived different`);
    };
    const rawPush = await withProbe(() => bigPush(link, data, SPEED_MIB, pushes, limit));
    const rawPull = await withProbe(() => bigPull(link, data, SPEED_MIB, limit));
    // B's file to A: the data flows B to A (the raw pull's direction); A's to B flows A to B (the raw push's).
    // What the destination saw of each copy: the stream phase and the flush at its end (src/tree/transfer.ts `phasesSeen`).
    const seenPhases: string[] = [];
    phasesSeen.on = (p) => seenPhases.push(`stream ${ms(p.streamMs)} ms (${p.flushesDuring} flush(es) started meanwhile), final flush wait ${ms(p.flushMs)} ms`);
    stops.push(() => { phasesSeen.on = undefined; });
    const toA = await withProbe(copy("home/Laptop/big.bin", "home/Studio/in.bin"));
    same(join(studio.home, "in.bin"), "home/Studio/in.bin");
    const toB = await withProbe(copy("home/Studio/big.bin", "home/Laptop/in.bin"));
    same(join(laptop.home, "in.bin"), "home/Laptop/in.bin");
    const idleMed = median(idle);
    // Against the slower of the raw link (that direction) and the disk's write with flush: the rate the copy can reach at best.
    const verdict = (r: { sec: number }, rawSec: number) => {
      const best = Math.min(bytes / rawSec, bytes / diskWrite);
      const share = bytes / r.sec / best;
      return `${(share * 100).toFixed(0)}% of min(raw, disk write) ${rate(bytes, bytes / best)}: ${share >= 0.8 ? "meets 80%" : "below 80%"}`;
    };
    const row = (name: string, r: { sec: number; during: number[] }, rawSec: number | undefined) =>
      `${name} ${rate(bytes, r.sec)}${rawSec === undefined ? "" : ` (${((rawSec / r.sec) * 100).toFixed(0)}% of raw; ${verdict(r, rawSec)})`}, control message meanwhile: median ${ms(median(r.during))} ms, p95 ${ms(p95(r.during))} ms over ${r.during.length}, ${ms(median(r.during) - idleMed)} ms above idle`;
    console.log(
      `TRANSFER-SPEED ${process.platform}-${process.arch} [${speedLabel}] ${SPEED_MIB} MiB, idle control round trip median ${ms(idleMed)} ms: ` +
      `${row("raw stream A to B", rawPush, undefined)}; ${row("raw stream B to A", rawPull, undefined)}; ` +
      `${row("tree.copy, data A to B (tree.receive on B, tree.send from A)", toB, rawPush.sec)}; ${row("tree.copy, data B to A", toA, rawPull.sec)}; ` +
      `destination's phases, B-to-A copy then A-to-B copy: ${seenPhases.join(" / ")}; ` +
      `the disk alone: write with flush ${rate(bytes, diskWrite)}, read and hash ${rate(bytes, diskRead)} (the limit when it is under the link's rate); ` +
      `each copied file's size and sha256 matched the source`,
    );
    expect(true).toBe(true);
  }, 3_000_000);
});
