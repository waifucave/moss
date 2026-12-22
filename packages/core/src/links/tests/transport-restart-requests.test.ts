// What a request gets while a link's connections change under it, on the in-memory wire: a request sent just after the link
// came back up from a restart, or while a duplicate connection (both computers dialled at once) is being retired, is
// answered, never ended with "can't be reached" because it went out on the connection that was being closed.
// Each row fails with the list of the requests that were not answered and what each was told.
import { afterEach, describe, expect, test } from "bun:test";
import { advanceAndSettle, FakeClock } from "../../contracts/fakes/clock";
import { SystemClock } from "../../clock/system-clock";
import { MemoryNetwork } from "../memory-wire";
import { makeLinkCluster } from "../testing";
import { killPair } from "./restart-support";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const said = (r: PromiseSettledResult<unknown>): string => (r.status === "fulfilled" ? `answered ${String(r.value)}` : r.reason instanceof Error ? r.reason.message : String(r.reason));

describe("requests while connections are being retired", () => {
  test("after a restart the link is up and requests sent through the old connection's retirement are all answered (S6.8)", async () => {
    const clock = new FakeClock();
    const settle = async (ms = 250) => {
      for (let i = 0; i < 4; i++) {
        await Bun.sleep(15);
        await advanceAndSettle(clock, ms / 4, ms / 4);
      }
      await Bun.sleep(15);
    };
    const p = await killPair(clock);
    closers.push(() => p.close());
    p.other.transport.handle("who", () => "other");
    const link = await p.observer.transport.connect(p.other.id);
    await settle(500);
    expect(link.view().up).toBe(true);
    // The other computer's engine dies without a word and a new one dials in on the same key.
    p.other.restart();
    p.other.transport.handle("who", () => "other, started again");
    await p.other.transport.connect(p.observer.id);
    await settle();
    expect(link.view().up).toBe(true);
    // From the moment the link reads up again, one request every 250 ms of the clock for 12 s: past the retired
    // connection's 5 s grace and its end.
    const asked: Promise<string>[] = [];
    for (let i = 0; i < 48; i++) {
      asked.push(link.request<string>("who", null));
      await settle();
    }
    const results = await Promise.allSettled(asked);
    const bad = results.flatMap((r, i) => (r.status === "fulfilled" && r.value === "other, started again" ? [] : [`#${i}: ${said(r)}`]));
    expect(bad).toEqual([]);
  }, 60_000);

  test("both environments dialling at once: every request sent meanwhile is answered (S6.9)", async () => {
    const clock = new SystemClock();
    const c = await makeLinkCluster(["a", "b"], { clock });
    closers.push(() => c.close());
    const a = c.devices.get("a")!;
    const b = c.devices.get("b")!;
    b.transport.handle("who", () => "b");
    const link = await a.transport.connect(b.id);
    expect(await link.request<string>("who", null)).toBe("b");
    // Not asserted: that a duplicate connection existed or when it closed (that depends on timing); the row proves only
    // that no request sent while the connections changed is lost.
    // Both sides' networks changed: each dials, and one of the two new connections outranks the other and the old.
    a.transport.networkChanged();
    b.transport.networkChanged();
    const asked: Promise<string>[] = [];
    const end = Date.now() + 1_500;
    while (Date.now() < end) {
      asked.push(link.request<string>("who", null));
      await Bun.sleep(3);
    }
    const results = await Promise.allSettled(asked);
    const bad = results.flatMap((r, i) => (r.status === "fulfilled" ? [] : [`#${i}: ${said(r)}`]));
    expect(asked.length).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  }, 30_000);

  test("a request sent on the old connection while the news of the newer one is still on its way is answered (S6.10)", async () => {
    const clock = new FakeClock();
    const net = new MemoryNetwork();
    let stall: (() => void) | undefined;
    // b's answer to a hello asks for its epoch just before it is sent: the path stalls there, so b has the newer connection and a does not know yet.
    const c = await makeLinkCluster(["a", "b"], { clock, net, perDevice: { b: { epoch: () => { stall?.(); return 1; } } } });
    closers.push(() => c.close());
    const a = c.devices.get("a")!;
    const b = c.devices.get("b")!;
    b.transport.handle("who", () => "b");
    // The first connection is b's dial, so b is the side that closes it once a newer one has taken over.
    await b.transport.connect(a.id);
    const link = await a.transport.connect(b.id);
    expect(await link.request<string>("who", null)).toBe("b");
    let stalled = false;
    stall = () => { stall = undefined; stalled = true; net.mute(a.key.publicKey, b.key.publicKey); };
    a.transport.networkChanged();
    for (let i = 0; i < 200 && !stalled; i++) await Bun.sleep(1);
    expect(stalled).toBe(true);
    const asked = link.request<string>("who", null);
    // Longer than a retired connection's linger, shorter than its grace.
    for (let i = 0; i < 4; i++) { await advanceAndSettle(clock, 100, 100); await Bun.sleep(5); }
    net.unmute(a.key.publicKey, b.key.publicKey);
    const [r] = await Promise.allSettled([asked]);
    expect(said(r!)).toBe("answered b");
    // And the old connection still goes, once both sides use the newer one.
    const sessions = () => (a.transport.link(b.id) as unknown as { sessions: Set<unknown> }).sessions.size;
    for (let i = 0; i < 20 && sessions() > 1; i++) { await advanceAndSettle(clock, 50, 50); await Bun.sleep(5); }
    expect(sessions()).toBe(1);
    expect(await link.request<string>("who", null)).toBe("b");
  }, 30_000);
});
