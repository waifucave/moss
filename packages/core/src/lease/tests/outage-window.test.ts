// Past the record's end while the handshake can't be reached (spec §6.4's exception to fencing): the holder, linked to
// every other computer since before its deadline, acts on (`canAct`, the bots' `runsHere`), and another computer takes
// its acts while the same rule holds on that computer's own links and clock (lease.ts `outlasting`), from the holder
// alone. Computers on the in-memory wire, each with its coordinator over one lease record in memory, on real time with
// short leases; the fence is the product's own (`leaseFence(fencingLease(...))`, tree/fencing.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FencingToken } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { fencingLease } from "../../links/node";
import { makeLinkCluster } from "../../links/testing";
import { leaseFence } from "../../tree/fencing";
import { startMainComputer, type MainComputerHandle } from "../main";
import { MemoryLeaseService } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const TIMINGS = { ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100 };

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

/** Studio, the main, holds the lease; then the handshake stops answering every computer, and the rows run past the
 *  record's end with every link up. */
async function inWindow(names = ["Studio", "Laptop", "Server"]) {
  const c = await makeLinkCluster(names, { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
  stops.push(() => c.close());
  const service = new MemoryLeaseService(clock, { minTtlSec: 0 });
  const mc = new Map<string, MainComputerHandle>();
  const fences = new Map<string, ReturnType<typeof leaseFence>>();
  for (const n of names) {
    const d = c.devices.get(n)!;
    const scope = service.scope(d.id);
    const m = startMainComputer({
      home: mkdtempSync(join(tmpdir(), "moss-m15-window-")), self: d.id, registry: d.registry, transport: d.transport, clock,
      scope: () => scope, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS,
    });
    stops.push(() => m.close());
    mc.set(n, m);
    const f = leaseFence(fencingLease(m.lease));
    stops.push(() => f.close());
    fences.set(n, f);
  }
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) await c.devices.get(names[i]!)!.transport.connect(c.devices.get(names[j]!)!.id);
  const id = (n: string) => c.devices.get(n)!.id;
  const m = (n: string) => mc.get(n)!;
  await m("Studio").coordinator.chooseSelf();
  await waitFor(() => service.record.holder === id("Studio") && m("Studio").lease.canAct() && names.every((n) => m(n).lease.state().holder === id("Studio")));
  const epoch = service.record.epoch;
  for (const n of names) service.cutOff(id(n), true);
  const end = service.record.expiresAt!;
  await waitFor(() => Date.now() > end + 150 && names.every((n) => m(n).lease.state().holder === null));
  /** `to`'s fence judging an act `from` asks of it with `token`. */
  const check = (to: string, token: FencingToken | undefined, from: string, returnLeg = false) => fences.get(to)!.check(token, id(from), returnLeg);
  return { c, service, m, id, epoch, check, token: (n: string) => fences.get(n)!.token() };
}

describe("past the record's end, with the handshake out of reach and every link up", () => {
  test("the holder acts on and carries its record's token; another environment takes that token from the holder, and names no one else", async () => {
    const w = await inWindow();
    expect(w.m("Studio").lease.canAct()).toBe(true);
    const token = w.token("Studio");
    expect(token).toEqual({ scope: "memory", epoch: w.epoch, holder: w.id("Studio") });
    for (const n of ["Laptop", "Server"]) {
      expect(w.check(n, token, "Studio")).toBe("ok");
      // Its own lease names Studio, never itself: it doesn't act.
      expect(w.m(n).lease.outlasting()).toEqual({ scope: "memory", epoch: w.epoch, holder: w.id("Studio") });
      expect(w.m(n).lease.canAct()).toBe(false);
    }
  }, 30_000);

  test("the same token from an environment that isn't the holder is refused, at the holder too, but for a return leg of the holder's own act", async () => {
    const w = await inWindow();
    const token = w.token("Studio");
    // Server asks Laptop, and Laptop asks Studio, each with the token naming Studio.
    expect(w.check("Laptop", token, "Server")).toBe("lapsed");
    expect(w.check("Studio", w.token("Laptop"), "Laptop")).toBe("lapsed");
    // At Studio, the leg back of an act Studio started there is taken.
    expect(w.check("Studio", w.token("Laptop"), "Laptop", true)).toBe("ok");
    // Laptop never takes a leg back to itself: it isn't the holder.
    expect(w.check("Laptop", token, "Server", true)).toBe("lapsed");
  }, 30_000);

  test("an act without a token, as an older holder sends, is refused as a lapsed lease", async () => {
    const w = await inWindow();
    expect(w.check("Laptop", undefined, "Studio")).toBe("lapsed");
  }, 30_000);

  test("an environment whose own link to a third environment drops refuses the holder's acts, while the holder, still linked to both, acts on", async () => {
    const w = await inWindow();
    const token = w.token("Studio");
    w.c.net.partition(w.c.devices.get("Laptop")!.key.publicKey, w.c.devices.get("Server")!.key.publicKey);
    await waitFor(() => !w.c.devices.get("Laptop")!.transport.links().some((l) => l.peer === w.id("Server") && l.up));
    expect(w.m("Studio").lease.canAct()).toBe(true);
    expect(w.check("Laptop", token, "Studio")).toBe("lapsed");
    expect(w.m("Laptop").lease.outlasting()).toBeUndefined();
  }, 30_000);

  test("an environment whose link to the holder is down refuses the holder's token, and still does once the link is back, up only since after the record's end", async () => {
    const w = await inWindow(["Studio", "Laptop"]);
    const token = w.token("Studio");
    const [lk, sk] = [w.c.devices.get("Laptop")!.key.publicKey, w.c.devices.get("Studio")!.key.publicKey];
    w.c.net.partition(lk, sk);
    await waitFor(() => !w.c.devices.get("Laptop")!.transport.links().some((l) => l.up));
    expect(w.check("Laptop", token, "Studio")).toBe("lapsed");
    w.c.net.heal(lk, sk);
    await w.c.devices.get("Laptop")!.transport.connect(w.id("Studio")).catch(() => undefined);
    await waitFor(() => w.c.devices.get("Laptop")!.transport.links().some((l) => l.peer === w.id("Studio") && l.up));
    expect(w.check("Laptop", token, "Studio")).toBe("lapsed");
    expect(w.m("Laptop").lease.outlasting()).toBeUndefined();
  }, 30_000);

  test("a peer's claim of a later epoch makes an environment refuse the holder's acts", async () => {
    const w = await inWindow();
    const token = w.token("Studio");
    expect(w.check("Laptop", token, "Studio")).toBe("ok");
    const link = await w.c.devices.get("Server")!.transport.connect(w.id("Laptop"));
    link.notify("link.lease.epoch", { scope: "memory", epoch: w.epoch + 5 });
    await waitFor(() => w.m("Laptop").lease.claimOpen());
    expect(w.check("Laptop", token, "Studio")).toBe("lapsed");
  }, 30_000);

  test("once the service answers again, the holder's renewed lease is taken the ordinary way, and its token from then on", async () => {
    const w = await inWindow(["Studio", "Laptop"]);
    for (const n of ["Studio", "Laptop"]) w.service.cutOff(w.id(n), false);
    await waitFor(() => w.m("Laptop").lease.state().holder === w.id("Studio") && w.m("Studio").lease.state().holder === w.id("Studio"));
    const now = w.token("Studio")!;
    expect(w.check("Laptop", now, "Studio")).toBe("ok");
    // The window is over: nothing names an outlasting holder.
    expect(w.m("Laptop").lease.outlasting()).toBeUndefined();
    if (now.epoch !== w.epoch) expect(w.check("Laptop", { ...now, epoch: w.epoch }, "Studio")).toBe("stale");
  }, 30_000);
});
