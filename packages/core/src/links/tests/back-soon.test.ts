// How long a computer that was off, asleep or on another address takes to be used again, measured over the real link sidecar on loopback
// (two engines' links on one machine, no relay). The clock starts when the far side is reachable again (the new engine's links reported ready, or
// SIGCONT sent). Two modes per case, never mixed, because a command dials by itself:
//   * "by itself": nothing is sent; the link comes up on its own redial or the far side's dial (caught from the transport's watch), and the apps'
//     device list (`deviceView().online`, polled every 20 ms from then) says online; then one command is sent and timed;
//   * "command first": a command is tried every 100 ms from the start of the clock (each one dials when the link is down), and the first to succeed is timed.
// Each row prints what happened (a link that was never seen down is said so) and asserts only that the command works in the end, under ten minutes:
// a measurement, not a limit. Runs where the sidecar is built (CI's link job), POSIX only (SIGSTOP: Windows skips, and says so).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { deviceView } from "../../devices/rpc";
import { boundLinkPort } from "../link-port";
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
if (process.platform === "win32") console.log("[back-soon] skipped on Windows: the rows stop and continue the far side's link process with SIGSTOP and SIGCONT, which Windows has no counterpart of");

async function waitFor(cond: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

// Let the endpoint own the port from allocation onwards. A probe that closes
// its socket before either side starts can hand both sides the same port.
function boundPort(links: DeviceLinks): number {
  const port = boundLinkPort(links.localAddresses().direct);
  if (port === undefined) throw new Error("no bound loopback address");
  return port;
}

interface Side { name: string; home: string; store: MemorySecretStore; links?: DeviceLinks; port?: number }

/** Two paired computers: Alpha measures, Beta goes away and comes back. `staleDirectory`: Alpha's directory keeps the address Beta had when they paired (a Wi-Fi change that Alpha has not heard of). */
async function pair(o: { staleDirectory?: boolean; noDirectory?: boolean } = {}) {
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
      home: s.home, store: s.store, clock, self: { name: s.name }, ...(o.noDirectory === true ? {} : { directory }),
      sidecar: { binary: BIN, relay: "disabled", bind, n0Lookup: false },
    });
    s.links = l;
    where.set(l.key.id, l);
    stops.push(() => l.close());
    return l;
  };
  const a = side("Alpha");
  const b = side("Beta");
  const la = await start(a, "127.0.0.1:0");
  const lb = await start(b, "127.0.0.1:0");
  a.port = boundPort(la);
  b.port = boundPort(lb);
  expect(a.port).not.toBe(b.port);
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


type Mode = "by itself" | "command first";

/** What the near side's transport said about the far side from now on: every up and down, with when. */
function record(from: DeviceLinks, peer: string): { events: { t: number; up: boolean }[]; stop: () => void } {
  const events: { t: number; up: boolean }[] = [];
  const off = from.transport.watch((v) => { if (v.peer === peer) events.push({ t: Date.now(), up: v.up }); });
  stops.push(() => off());
  return { events, stop: () => off() };
}

const CASE_LIMIT_MS = BOUND_MS + 300_000;

/** The measured part, from `t0` (the far side reachable again). Prints one line and asserts the command works in the end. */
async function measure(label: string, mode: Mode, from: DeviceLinks, peer: string, rec: ReturnType<typeof record>, goneAt: number, t0: number, other?: { downT: number }): Promise<{ up: number | undefined; online: number | undefined; command: number | undefined }> {
  // `other`: the near side is itself the restarted engine, whose transport is new; the link's loss was seen by the far side's transport.
  const down = other !== undefined ? { t: other.downT } : rec.events.find((e) => !e.up && e.t >= goneAt);
  let seenUp: number | undefined;
  const neverDown = down === undefined;
  const limit = Date.now() + BOUND_MS;
  let online: number | undefined;
  let command: number | undefined;
  const tryOnce = async (): Promise<boolean> => {
    try {
      const l = await from.transport.connect(peer);
      return (await l.request<string>("who", null, { timeoutMs: 3_000 })) === "beta";
    } catch { return false; }
  };
  const onlineNow = (): boolean => {
    const rec2 = from.registry.get(peer);
    return rec2 !== undefined && deviceView(rec2, from.key.id, from.transport.links().find((l) => l.peer === peer)).online;
  };
  const upSince = (): number | undefined => {
    const l = from.transport.links().find((x) => x.peer === peer);
    if (other !== undefined && seenUp === undefined && l?.up === true) seenUp = Date.now();
    return other !== undefined ? seenUp : rec.events.find((e) => e.up && e.t >= goneAt && (down === undefined || e.t >= down.t))?.t;
  };
  if (mode === "command first") {
    let lastTry = 0;
    while (command === undefined && Date.now() < limit) {
      const now = Date.now();
      if (online === undefined && onlineNow() && down !== undefined && upSince() !== undefined) online = now - t0;
      if (now - lastTry >= 100) { lastTry = now; if (await tryOnce()) command = Date.now() - t0; }
      await Bun.sleep(20);
    }
    // The command's own dial brought the link up: the device list must agree. Polled on after the command worked (the loop above stops at it).
    const agree = Date.now() + 10_000;
    while (online === undefined && Date.now() < agree) {
      if (onlineNow()) online = Date.now() - t0;
      else await Bun.sleep(20);
    }
  } else {
    // Nothing is sent until the link has come up by itself (or the bound ends): a send would dial.
    while (Date.now() < limit) {
      if (neverDown ? true : upSince() !== undefined) { if (onlineNow()) { online = Date.now() - t0; break; } }
      await Bun.sleep(20);
    }
    if (online !== undefined) {
      const sent = Date.now();
      while (command === undefined && Date.now() < limit) {
        if (await tryOnce()) command = Date.now() - sent;
        else await Bun.sleep(100);
      }
    }
  }
  const up = upSince();
  const rel = (t: number | undefined) => (t === undefined ? "n/a" : `${sec(t - t0)}${t < t0 ? " (before the clock started: during the new engine's start)" : ""}`);
  console.log(`[back-soon] ${label} (${mode}): ${neverDown ? "the link was never seen to go down" : `the link read down ${sec(down.t - goneAt)} after the far side went`}; `
    + `link up ${neverDown ? "(it never went down)" : rel(up)} after the far side was reachable again; the app's device list online ${online === undefined ? "never" : sec(online)}; `
    + `${mode === "command first" ? "first command that worked" : "one command sent once it was online, took"} ${command === undefined ? "NEVER" : sec(command)}`);
  expect(command).toBeDefined();
  return { up: up === undefined ? undefined : up - t0, online, command };
}

describe.skipIf(!built || process.platform === "win32")("an environment that comes back is used again by itself (measured; prints the times)", () => {
  for (const mode of ["by itself", "command first"] as const) {
    test(`Beta's engine restarts, the same address (${mode})`, async () => {
      const w = await pair();
      const peer = w.b.links!.key.id;
      const rec = record(w.a.links!, peer);
      const goneAt = Date.now();
      await w.b.links!.close();
      await waitFor(() => rec.events.some((e) => !e.up), 60_000, "Alpha reading the link down");
      const lb = await w.start(w.b, `127.0.0.1:${w.b.port}`);
      lb.transport.handle("who", () => "beta");
      await measure("Beta restarts", mode, w.a.links!, peer, rec, goneAt, Date.now());
    }, CASE_LIMIT_MS);

    test(`Alpha's engine restarts, the same address (${mode})`, async () => {
      const w = await pair();
      const peerA = w.a.links!.key.id;
      const peer = w.b.links!.key.id;
      const recB = record(w.b.links!, peerA);
      const goneAt = Date.now();
      await w.a.links!.close();
      await waitFor(() => recB.events.some((e) => !e.up), 60_000, "Beta reading the link down");
      const la = await w.start(w.a, `127.0.0.1:${w.a.port}`);
      la.transport.handle("who", () => "alpha");
      // Measured from the restarted Alpha's side: its view of Beta (its own transport is new, so what it watches starts now).
      const rec = record(la, peer);
      const downT = recB.events.find((e) => !e.up)!.t;
      await measure("Alpha restarts", mode, la, peer, rec, goneAt, Date.now(), { downT });
    }, CASE_LIMIT_MS);

    for (const [label, ms] of [["30 s", 30_000], ["3 min", 180_000]] as const) {
      test(`Beta sleeps ${label} (its link process stopped, then continued) (${mode})`, async () => {
        const w = await pair();
        const peer = w.b.links!.key.id;
        const pid = w.b.links!.sidecarPid()!;
        stops.push(() => { try { process.kill(pid, "SIGCONT"); } catch { /* gone */ } });
        const rec = record(w.a.links!, peer);
        const goneAt = Date.now();
        process.kill(pid, "SIGSTOP");
        await Bun.sleep(ms);
        const t0 = Date.now();
        process.kill(pid, "SIGCONT");
        const r = await measure(`Beta sleeps ${label}`, mode, w.a.links!, peer, rec, goneAt, t0);
        // With the directory answering (the real setup) a knock on the kept addresses goes every 5 s for ten minutes: back within a step and a dial in flight.
        if (ms === 180_000 && mode === "by itself") {
          expect(r.up).toBeDefined();
          expect(r.up!).toBeLessThanOrEqual(12_000);
        }
      }, CASE_LIMIT_MS + ms);
    }

    if (mode === "by itself") {
      // Nobody tells this computer where Beta is (no directory): it knocks on the addresses it kept, in 5 s steps for ten minutes after Beta went away.
      test("Beta sleeps 3 min, and Alpha knows only the addresses it kept (no directory): back within a redial step (by itself)", async () => {
        const w = await pair({ noDirectory: true });
        const peer = w.b.links!.key.id;
        const pid = w.b.links!.sidecarPid()!;
        stops.push(() => { try { process.kill(pid, "SIGCONT"); } catch { /* gone */ } });
        const rec = record(w.a.links!, peer);
        const goneAt = Date.now();
        process.kill(pid, "SIGSTOP");
        await Bun.sleep(180_000);
        const t0 = Date.now();
        process.kill(pid, "SIGCONT");
        const r = await measure("Beta sleeps 3 min, kept addresses only", mode, w.a.links!, peer, rec, goneAt, t0);
        // A dial in flight when Beta woke may take up to its 5 s timeout, then one 5 s step: ten seconds is the bound; the first measured run had 14 s of 30 s steps.
        expect(r.up).toBeDefined();
        expect(r.up!).toBeLessThanOrEqual(12_000);
      }, CASE_LIMIT_MS + 180_000);
    }

    test(`Beta comes back on another address; Alpha's directory still has the old one (${mode})`, async () => {
      const w = await pair({ staleDirectory: true });
      const peer = w.b.links!.key.id;
      const rec = record(w.a.links!, peer);
      const goneAt = Date.now();
      await w.b.links!.close();
      await waitFor(() => rec.events.some((e) => !e.up), 60_000, "Alpha reading the link down");
      const lb = await w.start(w.b, "127.0.0.1:0");
      expect(boundPort(lb)).not.toBe(w.b.port);
      lb.transport.handle("who", () => "beta");
      await measure("Beta on another address", mode, w.a.links!, peer, rec, goneAt, Date.now());
    }, CASE_LIMIT_MS);
  }
});
