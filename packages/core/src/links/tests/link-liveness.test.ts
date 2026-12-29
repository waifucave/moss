// How soon a silent link reads as offline (timings.ts): the engine-level check, on the memory wire with a fake clock.
// A muted pair stays open and carries nothing, like a dropped forward or a computer that went to sleep.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeClock, advanceAndSettle } from "../../contracts/fakes/clock";
import { makeLinkCluster } from "../testing";
import { ContractError, isContractError } from "../../contracts/common";
import { LEGACY_IDLE_TIMEOUT_MS, LINK_IDLE_TIMEOUT_MS, LINK_KEEPALIVE_MS } from "../timings";
import { recordFor } from "../testing";
import { offlineAs } from "../../tree/remote";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function pair() {
  const clock = new FakeClock();
  const c = await makeLinkCluster(["a", "b"], { clock });
  closers.push(() => c.close());
  const a = c.devices.get("a")!;
  const b = c.devices.get("b")!;
  b.transport.handle("who", () => "b");
  a.transport.handle("who", () => "a");
  const link = await a.transport.connect(b.id);
  await advanceAndSettle(clock, 500, 250);
  expect(await link.request<string>("who", null)).toBe("b");
  return { clock, c, a, b, link };
}

describe("a silent link", () => {
  test("the timings are the measured ones: a probe every 2 s, silence over 10 s is offline", () => {
    expect(LINK_KEEPALIVE_MS).toBe(2_000);
    expect(LINK_IDLE_TIMEOUT_MS).toBe(10_000);
  });

  test("reads as offline within the bound once the path goes silent without a close", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.mute(a.key.publicKey, b.key.publicKey);
    let at: number | undefined;
    const start = clock.monotonic();
    for (let t = 0; t < 16_000 && at === undefined; t += 250) {
      await advanceAndSettle(clock, 250);
      if (!link.view().up) at = clock.monotonic() - start;
    }
    expect(at).toBeDefined();
    expect(at!).toBeGreaterThan(LINK_IDLE_TIMEOUT_MS - 1);
    expect(at!).toBeLessThanOrEqual(LINK_IDLE_TIMEOUT_MS + LINK_KEEPALIVE_MS);
  });

  test("is not declared offline when the peer stalls for 8 s, and answers after", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.mute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 8_000, 250);
    expect(link.view().up).toBe(true);
    c.net.unmute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 4_000, 250);
    expect(link.view().up).toBe(true);
    expect(await link.request<string>("who", null)).toBe("b");
  });

  test("is not declared offline while a long transfer trickles across it over 20 s", async () => {
    const { clock, a, b, link } = await pair();
    // One 16 MiB frame on a slow link: its chunks arrive 1.5 s apart for 21 s, longer than the idle timeout three
    // times over. Any bytes heard count as life, so the link stays up whatever the probes do.
    let got = 0;
    a.transport.onStream("bulk", (s) => s.onData((c) => (got += c.length)));
    const s = (await b.transport.connect(a.id)).openStream("bulk", "files");
    for (let i = 0; i < 14; i++) {
      await s.write(new Uint8Array(1024));
      await advanceAndSettle(clock, 1_500, 250);
      expect(link.view().up).toBe(true);
    }
    expect(got).toBe(14 * 1024);
    s.end();
  });

  test("a link carried by a relay keeps the legacy pair: silent for 15 s it is still up, and it reads offline only past 20 s", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.setPath(a.key.publicKey, b.key.publicKey, { kind: "relay", rttMs: 80, relay: "https://relay.test/" });
    c.net.mute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 15_000, 250);
    expect(link.view().up).toBe(true);
    await advanceAndSettle(clock, LEGACY_IDLE_TIMEOUT_MS - 15_000 + 3_000, 250);
    expect(link.view().up).toBe(false);
  });

  test("a phone's link keeps the legacy pair too", async () => {
    const clock = new FakeClock();
    // The phone is the test's stand-in: its own side (an app, not this transport) keeps the legacy pair too.
    const c = await makeLinkCluster(["a", "p"], { clock, pairAll: false, perDevice: { p: { directKeepaliveMs: 5_000, directIdleTimeoutMs: 20_000 } } });
    closers.push(() => c.close());
    const a = c.devices.get("a")!;
    const p = c.devices.get("p")!;
    await a.registry.add({ ...recordFor(p.key, "p"), kind: "phone", runsCore: false, app: "moss" } as never, { via: "terminal" });
    await p.registry.add(recordFor(a.key, "a"), { via: "terminal" });
    a.transport.handle("who", () => "a");
    p.transport.handle("who", () => "p");
    const link = await a.transport.connect(p.id);
    await advanceAndSettle(clock, 500, 250);
    c.net.mute(a.key.publicKey, p.key.publicKey);
    await advanceAndSettle(clock, 15_000, 250);
    expect(link.view().up).toBe(true);
    await advanceAndSettle(clock, 8_000, 250);
    expect(link.view().up).toBe(false);
  });
});

// What a person's call meets when the peer's machine is busy (the owner's has sat at a load of 300): the call in flight on
// a link that stalls, and the call that is only slow.
describe("a call in flight on a busy peer", () => {
  async function slowPair(ms: number) {
    const w = await pair();
    // The handler answers after `ms` of the fake clock, the way a slow tool does.
    w.b.transport.handle("slow", () => new Promise<string>((resolve) => w.clock.setTimeout(() => resolve("done"), ms)));
    return w;
  }

  test("a call that is merely slow (8 s, the link alive) is neither failed nor retried", async () => {
    const { clock, c, link } = await slowPair(8_000);
    const dialsBefore = c.net.dials.length;
    const call = link.request<string>("slow", null);
    let result: string | undefined;
    void call.then((r) => (result = r));
    await advanceAndSettle(clock, 9_000, 250);
    expect(result).toBe("done");
    expect(link.view().up).toBe(true);
    expect(c.net.dials.length).toBe(dialsBefore);
  });

  test("a peer stalled for 8 s (under the 10 s bound) answers the call afterwards: nothing was lost", async () => {
    const { clock, c, a, b, link } = await slowPair(1_000);
    const call = link.request<string>("slow", null);
    c.net.mute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 8_000, 250);
    expect(link.view().up).toBe(true);
    c.net.unmute(a.key.publicKey, b.key.publicKey);
    let result: string | undefined;
    void call.then((r) => (result = r));
    await advanceAndSettle(clock, 2_000, 250);
    expect(result).toBe("done");
  });

  test("a peer stalled for 12 s (over the bound): the call fails as lost in flight at about 10 s, is NOT retried, and a new call works once the link is back", async () => {
    const { clock, c, a, b, link } = await slowPair(1_000);
    const call = link.request<string>("slow", null);
    const failure = call.then(() => undefined, (e: unknown) => e);
    c.net.mute(a.key.publicKey, b.key.publicKey);
    let failedAt: number | undefined;
    const t0 = clock.monotonic();
    void failure.then(() => { failedAt = clock.monotonic() - t0; });
    await advanceAndSettle(clock, 12_000, 250);
    const e = await failure;
    expect(isContractError(e) && e.code === "offline").toBe(true);
    expect(isContractError(e) && (e.detail as { lostInFlight?: boolean } | undefined)?.lostInFlight).toBe(true);
    // What the bot is told, through the tree layer: not "offline" (which reads as not run).
    const told = offlineAs("Beta", e);
    expect(isContractError(told) && told.code).toBe("computer_offline");
    expect((told as Error).message).toBe("the link to Beta was lost while the command ran; it may have run there; check before running it again");
    expect(failedAt).toBeGreaterThanOrEqual(LINK_IDLE_TIMEOUT_MS - 1);
    expect(failedAt).toBeLessThanOrEqual(LINK_IDLE_TIMEOUT_MS + LINK_KEEPALIVE_MS);
    // The stall lasts 12 s but the call was already failed at about 10 s. The caller's
    // next call goes through once the link has dialled again.
    c.net.unmute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 3_000, 250);
    await expect(link.request<string>("who", null)).resolves.toBe("b");
  });
});

describe("this engine's own stall", () => {
  test("a local loop stalled for 12 s while the peer keeps sending does not close a healthy link", async () => {
    const { clock, c, a, b, link } = await pair();
    // The peer's bytes wait unread (the stalled loop has not run its I/O), and 12 s pass with no timer firing.
    c.net.mute(a.key.publicKey, b.key.publicKey);
    // The peer keeps sending through the stall (its probes, here a call of its own): held, unread by A until its loop runs again.
    const fromPeer = (await b.transport.connect(a.id)).request<string>("who", null);
    clock.stall(12_000);
    // The overdue liveness checks run first, as timers do on a runtime that runs them before pending I/O.
    await advanceAndSettle(clock, 1, 1);
    expect(link.view().up).toBe(true);
    // Then the I/O has its turn: the peer's held bytes are read, and the link was never closed.
    c.net.unmute(a.key.publicKey, b.key.publicKey);
    await advanceAndSettle(clock, 3_000, 250);
    expect(link.view().up).toBe(true);
    expect(await fromPeer).toBe("a");
    expect(await link.request<string>("who", null)).toBe("b");
  });

  test("a peer that really is silent is still noticed once this engine's checks run on time", async () => {
    const { clock, c, a, b, link } = await pair();
    c.net.mute(a.key.publicKey, b.key.publicKey);
    clock.stall(12_000);
    await advanceAndSettle(clock, 1, 1);
    expect(link.view().up).toBe(true); // the late check waited
    await advanceAndSettle(clock, 12_000, 250); // never unmuted: silence
    expect(link.view().up).toBe(false);
  });
});

describe("a late liveness check", () => {
  test("says so at most once a minute, and still sends this side's probe", async () => {
    const clock = new FakeClock();
    const lines: string[] = [];
    const c = await makeLinkCluster(["a", "b"], { clock, perDevice: { a: { log: (l: string) => lines.push(l) } } });
    closers.push(() => c.close());
    const a = c.devices.get("a")!;
    const b = c.devices.get("b")!;
    b.transport.handle("who", () => "b");
    const link = await a.transport.connect(b.id);
    await advanceAndSettle(clock, 500, 250);
    for (let i = 0; i < 5; i++) {
      clock.stall(4_000); // each check after it runs 4 s late (over a probe interval)
      await advanceAndSettle(clock, 1, 1);
      await advanceAndSettle(clock, 250, 250);
    }
    expect(lines.filter((l) => l.includes("ran ") && l.includes(" late"))).toHaveLength(1);
    expect(link.view().up).toBe(true);
  });
});

test("a read cut off mid-call is told as the computer offline, not as a command that may have run", () => {
  const cut = (method: string) => (offlineAs("Beta", new ContractError("offline", "the link was lost", { method, lostInFlight: true })) as Error).message;
  for (const method of ["tree.stat", "tree.read", "tree.list", "tree.walk", "tree.grep"]) expect([method, cut(method)]).toEqual([method, "Beta is offline"]);
  for (const method of ["tree.write", "tree.remove", "tree.move"]) expect(cut(method)).toContain("it may have run there");
});
