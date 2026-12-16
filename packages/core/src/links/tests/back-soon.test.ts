// How long a computer that was off, asleep or on another address takes to be used again, measured over the real link sidecar on loopback
// (two engines' links on one machine, no relay): from "the other side is reachable again" to (i) the link up, (ii) what the apps' device list reads
// (`deviceView().online`, polled every 50 ms), (iii) the first command that succeeds. Each row prints what happened and asserts only that the
// command works in the end, under ten minutes: a measurement, not a limit. Runs where the sidecar is built (CI's link job), POSIX only (SIGSTOP).
import { afterEach, describe, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { deviceView } from "../../devices/rpc";
import { type DeviceLinks, startDeviceLinks } from "../node";

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);
const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const BOUND_MS = 10 * 60_000;

async function waitFor(cond: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

async function freePort(): Promise<number> {
  const sock = createSocket("udp4");
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", () => r()));
  const port = sock.address().port;
  await new Promise<void>((r) => sock.close(() => r()));
  return port;
}

interface Side { name: string; home: string; store: MemorySecretStore; links?: DeviceLinks; port?: number }

/** Two paired computers: Alpha measures, Beta goes away and comes back. `staleDirectory`: Alpha's directory keeps the address Beta had when they paired (a Wi-Fi change that Alpha has not heard of). */
async function pair(o: { staleDirectory?: boolean } = {}) {
  const where = new Map<string, DeviceLinks>();
  const old = new Map<string, string[]>();
  const directory = {
    target: (id: string) => {
      const p = where.get(id);
      if (!p) return undefined;
      const direct = o.staleDirectory === true && old.has(id) ? old.get(id)! : p.localAddresses().direct;
      return { key: p.key.publicKey, direct };
    },
  };
  const side = (name: string): Side => ({ name, home: mkdtempSync(join(tmpdir(), `moss-back-${name}-`)), store: new MemorySecretStore() });
  const start = async (s: Side, bind: string): Promise<DeviceLinks> => {
    const l = await startDeviceLinks({
      home: s.home, store: s.store, clock, self: { name: s.name }, directory,
      sidecar: { binary: BIN, relay: "disabled", bind, n0Lookup: false },
    });
    s.links = l;
    where.set(l.key.id, l);
    stops.push(() => l.close());
    return l;
  };
  const a = side("Alpha");
  const b = side("Beta");
  a.port = await freePort();
  b.port = await freePort();
  const la = await start(a, `127.0.0.1:${a.port}`);
  const lb = await start(b, `127.0.0.1:${b.port}`);
  // Paired as a person pairs: A's QR, B's join, the four words confirmed on both.
  const view = await la.pairing.begin();
  const joined = await lb.pairing.join(view.qr!);
  await waitFor(() => la.pairing.get(view.pairingId)?.status === "words", 20_000, "the words");
  await Promise.all([la.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), lb.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor(() => la.registry.get(lb.key.id) !== undefined && lb.registry.get(la.key.id) !== undefined, 20_000, "both registries");
  la.transport.handle("who", () => "alpha");
  lb.transport.handle("who", () => "beta");
  old.set(lb.key.id, lb.localAddresses().direct);
  old.set(la.key.id, la.localAddresses().direct);
  // The link is up and a command goes through before anything is taken away.
  const first = await la.transport.connect(lb.key.id);
  expect(await first.request<string>("who", null)).toBe("beta");
  return { a, b, start, where };
}

/** From `t0` (the far side reachable again), polls Alpha's view of Beta every 50 ms and tries a command every 200 ms; prints when each first happens. */
async function measure(label: string, from: DeviceLinks, to: DeviceLinks, t0: number, downAt: number | undefined): Promise<void> {
  let up: number | undefined;
  let online: number | undefined;
  let command: number | undefined;
  const peer = to.key.id;
  const limit = Date.now() + BOUND_MS;
  let lastTry = 0;
  while (command === undefined && Date.now() < limit) {
    const now = Date.now();
    const link = from.transport.links().find((l) => l.peer === peer);
    if (up === undefined && link?.up === true) up = now - t0;
    const rec = from.registry.get(peer);
    if (online === undefined && rec !== undefined && deviceView(rec, from.key.id, link).online) online = now - t0;
    if (now - lastTry >= 200) {
      lastTry = now;
      try {
        const l = await from.transport.connect(peer);
        if ((await l.request<string>("who", null, { timeoutMs: 3_000 })) === "beta") command = Date.now() - t0;
      } catch { /* not yet */ }
    }
    await Bun.sleep(50);
  }
  console.log(`[back-soon] ${label}: ${downAt === undefined ? "the link never read down" : `the link read down ${sec(downAt)} after the far side went`}; link up ${up === undefined ? "n/a" : sec(up)} after it was reachable again; the app's device list online ${online === undefined ? "n/a" : sec(online)}; first command ${command === undefined ? "NEVER" : sec(command)}`);
  expect(command).toBeDefined();
}

describe.skipIf(!built || process.platform === "win32")("a computer that comes back is used again by itself (measured; prints the times)", () => {
  const downWatch = (l: DeviceLinks, peer: string): { took: () => number | undefined; reset: (at: number) => void } => {
    let since = 0;
    let at: number | undefined;
    const off = l.transport.watch((v) => { if (v.peer === peer && !v.up && at === undefined) at = Date.now() - since; });
    stops.push(() => off());
    return { took: () => at, reset: (t) => { since = t; at = undefined; } };
  };

  test("Beta's engine restarts (same address)", async () => {
    const w = await pair();
    const gone = downWatch(w.a.links!, w.b.links!.key.id);
    gone.reset(Date.now());
    await w.b.links!.close();
    await waitFor(() => gone.took() !== undefined, 60_000, "Alpha reading the link down");
    const down = gone.took();
    const lb = await w.start(w.b, `127.0.0.1:${w.b.port}`);
    lb.transport.handle("who", () => "beta");
    await measure("Beta restarts", w.a.links!, lb, Date.now(), down);
  }, BOUND_MS + 120_000);

  test("Alpha's engine restarts (same address)", async () => {
    const w = await pair();
    const gone = downWatch(w.b.links!, w.a.links!.key.id);
    gone.reset(Date.now());
    await w.a.links!.close();
    await waitFor(() => gone.took() !== undefined, 60_000, "Beta reading the link down");
    const down = gone.took();
    const la = await w.start(w.a, `127.0.0.1:${w.a.port}`);
    la.transport.handle("who", () => "alpha");
    // Alpha's own view of Beta after its restart.
    await measure("Alpha restarts", la, w.b.links!, Date.now(), down);
  }, BOUND_MS + 120_000);

  for (const [label, ms] of [["30 s", 30_000], ["3 min", 180_000]] as const) {
    test(`Beta sleeps ${label} (its link process stopped, then continued)`, async () => {
      const w = await pair();
      const pid = w.b.links!.sidecarPid()!;
      stops.push(() => { try { process.kill(pid, "SIGCONT"); } catch { /* gone */ } });
      const gone = downWatch(w.a.links!, w.b.links!.key.id);
      gone.reset(Date.now());
      process.kill(pid, "SIGSTOP");
      await Bun.sleep(ms);
      const down = gone.took();
      const t0 = Date.now();
      process.kill(pid, "SIGCONT");
      await measure(`Beta sleeps ${label}`, w.a.links!, w.b.links!, t0, down);
    }, BOUND_MS + ms + 120_000);
  }

  test("Beta comes back on another address (Wi-Fi change: Alpha's directory still has the old one)", async () => {
    const w = await pair({ staleDirectory: true });
    const gone = downWatch(w.a.links!, w.b.links!.key.id);
    gone.reset(Date.now());
    await w.b.links!.close();
    await waitFor(() => gone.took() !== undefined, 60_000, "Alpha reading the link down");
    const down = gone.took();
    w.b.port = await freePort();
    const lb = await w.start(w.b, `127.0.0.1:${w.b.port}`);
    lb.transport.handle("who", () => "beta");
    await measure("Beta on another address", w.a.links!, lb, Date.now(), down);
  }, BOUND_MS + 120_000);
});
