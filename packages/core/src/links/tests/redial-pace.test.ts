// How soon a lost link is dialled again (timings.ts `redialDelayMs`, PeerLink's redial timer): a dial that only knocks on the addresses kept for the
// peer goes in 5 s steps for the first ten minutes after it went away and again after this computer's own wake or network change, then 30 s;
// a directory's or a relay's dial keeps today's ladder. The rule as numbers, and the transport on short timings so no row waits ten minutes.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { FAST_REDIAL_STEP_MS, FAST_REDIAL_WINDOW_MS, redialDelayMs } from "../timings";
import { makeLinkCluster } from "../testing";

describe("the rule (redialDelayMs)", () => {
  test("a known-address dial: the early ladder, then 5 s while inside the ten minutes, then 30 s", () => {
    const inside = (attempt: number) => redialDelayMs(attempt, { knownOnly: true, sinceWindowMs: 60_000 });
    expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map(inside)).toEqual([0, 250, 1_000, 2_000, 5_000, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS]);
    const after = (attempt: number) => redialDelayMs(attempt, { knownOnly: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 1 });
    expect([0, 4, 5, 6, 7, 40].map(after)).toEqual([0, 5_000, 10_000, 30_000, 30_000, 30_000]);
  });

  test("a directory's or a relay's dial keeps today's ladder, inside the window or not", () => {
    for (const sinceWindowMs of [0, 60_000, FAST_REDIAL_WINDOW_MS + 1]) {
      expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map((a) => redialDelayMs(a, { knownOnly: false, sinceWindowMs }))).toEqual([0, 250, 1_000, 2_000, 5_000, 10_000, 30_000, 30_000, 30_000]);
      expect([5, 6, 40].map((a) => redialDelayMs(a, { sinceWindowMs }))).toEqual([10_000, 30_000, 30_000]);
    }
  });

  test("a window that restarts (a wake or a network change) is a window of its own: the same attempt number paces by the time since it began", () => {
    expect(redialDelayMs(40, { knownOnly: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 5_000 })).toBe(30_000);
    expect(redialDelayMs(40, { knownOnly: true, sinceWindowMs: 1_000 })).toBe(FAST_REDIAL_STEP_MS);
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

describe("the transport on short timings (window 1.5 s, step 100 ms, today's tail 700 ms)", () => {
  /** A cluster whose studio dials laptop through a directory that says "only the addresses this computer kept", and notes when each dial asks for a target. */
  async function world(knownOnly: boolean) {
    const calls: number[] = [];
    let holder: Awaited<ReturnType<typeof makeLinkCluster>> | undefined;
    const c = await makeLinkCluster(["studio", "laptop"], {
      clock: new SystemClock(),
      transport: { failFastMs: 10, dialTimeoutMs: 200, redialBackoffMs: [0, 50, 700, 700], fastRedialWindowMs: 1_500, fastRedialStepMs: 100 },
      perDevice: {
        studio: {
          directory: { target: (id: string) => { calls.push(Date.now()); const d = holder?.devices.get("laptop"); return d && d.id === id ? { key: d.key.publicKey, ...(knownOnly ? { knownOnly: true } : {}) } : undefined; } },
        },
      },
    });
    holder = c;
    closers.push(() => c.close());
    return { c, calls, studio: c.devices.get("studio")!, laptop: c.devices.get("laptop")! };
  }
  const gaps = (calls: number[]) => calls.slice(1).map((t, i) => t - calls[i]!);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("a known-address dial: gaps near the step inside the window, near the slow tail after it; a network change starts the step again", async () => {
    const w = await world(true);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    const began = Date.now();
    await sleep(3_200);
    const inside = w.calls.map((t) => t - began).filter((t) => t < 1_400);
    const afterTimes = w.calls.map((t) => t - began).filter((t) => t > 1_800);
    // Inside: the early ladder, then 100 ms steps (many dials); after: far fewer, 700 ms apart.
    expect(inside.length).toBeGreaterThanOrEqual(8);
    const lateGaps = gaps(w.calls.filter((t) => t - began > 1_800));
    expect(afterTimes.length).toBeGreaterThan(0);
    for (const g of lateGaps) expect(g).toBeGreaterThanOrEqual(600);
    // A network change in the slow phase: dials go in short steps again.
    const mark = w.calls.length;
    w.studio.transport.networkChanged();
    await sleep(800);
    expect(w.calls.length - mark).toBeGreaterThanOrEqual(4);
  }, 30_000);

  test("a directory's dial (not only the kept addresses): the same outage, today's ladder, no 100 ms steps", async () => {
    const w = await world(false);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    const began = Date.now();
    await sleep(2_400);
    const times = w.calls.map((t) => t - began);
    // [0, 50, 700, 700, ...]: about 0, 50, 750, 1450, 2150: never more than five dials, never a gap under 600 after the first two.
    expect(times.length).toBeLessThanOrEqual(7);
    for (const g of gaps(w.calls).slice(2)) expect(g).toBeGreaterThanOrEqual(600);
  }, 30_000);
});
