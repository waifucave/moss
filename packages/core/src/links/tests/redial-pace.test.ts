// How soon a lost link is dialled again (timings.ts `redialDelayMs`, PeerLink's redial timer): a knock on the addresses kept for the peer
// (no directory, no relay) goes every 5 s for the first ten minutes after it went away and again after this computer's own wake or network change;
// the full dial (the directory, the relay) keeps today's ladder, and after the window there are no knocks. The rule as numbers, and the transport on short timings so no row waits ten minutes.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { FAST_REDIAL_STEP_MS, FAST_REDIAL_WINDOW_MS, redialDelayMs } from "../timings";
import { makeLinkCluster } from "../testing";

describe("the rule (redialDelayMs)", () => {
  test("with knocks on: the wait is the early ladder, then 5 s while inside the ten minutes; after it, today's ladder (10 s, 30 s)", () => {
    const inside = (attempt: number) => redialDelayMs(attempt, { knocking: true, sinceWindowMs: 60_000 });
    expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map(inside)).toEqual([0, 250, 1_000, 2_000, 5_000, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS]);
    const after = (attempt: number) => redialDelayMs(attempt, { knocking: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 1 });
    expect([0, 4, 5, 6, 7, 40].map(after)).toEqual([0, 5_000, 10_000, 30_000, 30_000, 30_000]);
  });

  test("with no knocks (no kept addresses): today's ladder at every phase", () => {
    for (const sinceWindowMs of [0, 60_000, FAST_REDIAL_WINDOW_MS + 1]) {
      expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map((a) => redialDelayMs(a, { knocking: false, sinceWindowMs }))).toEqual([0, 250, 1_000, 2_000, 5_000, 10_000, 30_000, 30_000, 30_000]);
      expect([5, 6, 40].map((a) => redialDelayMs(a, { sinceWindowMs }))).toEqual([10_000, 30_000, 30_000]);
    }
  });

  test("a window that restarts (a wake or a network change) is a window of its own: the same attempt number paces by the time since it began", () => {
    expect(redialDelayMs(40, { knocking: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 5_000 })).toBe(30_000);
    expect(redialDelayMs(40, { knocking: true, sinceWindowMs: 1_000 })).toBe(FAST_REDIAL_STEP_MS);
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

describe("the transport on short timings (window 1.5 s, step 100 ms, full-dial ladder [0, 50, 700, 700] ms)", () => {
  /** A cluster whose studio dials laptop through a directory that DOES answer, with an address and a relay (the real setup), and notes when each full
   *  dial asks for its target and when each knock asks for the kept addresses. `knocks: false`: a directory with no kept addresses to knock on. */
  async function world(knocks: boolean) {
    const full: number[] = [];
    const knock: number[] = [];
    let holder: Awaited<ReturnType<typeof makeLinkCluster>> | undefined;
    const c = await makeLinkCluster(["studio", "laptop"], {
      clock: new SystemClock(),
      transport: { failFastMs: 10, dialTimeoutMs: 200, redialBackoffMs: [0, 50, 700, 700], fastRedialWindowMs: 1_500, fastRedialStepMs: 100 },
      perDevice: {
        studio: {
          directory: {
            target: (id: string) => { full.push(Date.now()); const d = holder?.devices.get("laptop"); return d && d.id === id ? { key: d.key.publicKey, direct: ["203.0.113.9:4000"], relay: "https://relay.test/" } : undefined; },
            ...(knocks ? { knownTarget: (id: string) => { knock.push(Date.now()); const d = holder?.devices.get("laptop"); return d && d.id === id ? { key: d.key.publicKey, direct: ["203.0.113.9:4000"] } : undefined; } } : {}),
          },
        },
      },
    });
    holder = c;
    closers.push(() => c.close());
    return { c, full, knock, studio: c.devices.get("studio")!, laptop: c.devices.get("laptop")! };
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("inside the window: knocks every ~100 ms while the full dial keeps its ladder; after it no knocks; a network change starts them again", async () => {
    const w = await world(true);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    const began = Date.now();
    await sleep(1_300);
    const knocksInside = w.knock.filter((t) => t - began < 1_300).length;
    const fullInside = w.full.filter((t) => t - began < 1_300).length;
    // Knocks are cheap and frequent; the full dials are the ladder's few (the one of connect(), then 0, 50 and 700 ms after).
    expect(knocksInside).toBeGreaterThanOrEqual(6);
    expect(fullInside).toBeLessThanOrEqual(5);
    expect(knocksInside).toBeGreaterThan(fullInside);
    await sleep(1_100);
    const atEnd = w.knock.length;
    await sleep(1_000);
    expect(w.knock.length).toBe(atEnd);
    // The full dial goes on, at the slow step.
    const slowFull = w.full.filter((t) => t - began > 2_400);
    expect(slowFull.length).toBeGreaterThanOrEqual(1);
    w.studio.transport.networkChanged();
    const mark = w.knock.length;
    await sleep(900);
    expect(w.knock.length - mark).toBeGreaterThanOrEqual(5);
  }, 30_000);

  test("with no kept addresses to knock on, the same outage keeps today's ladder and no knock is made", async () => {
    const w = await world(false);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    const began = Date.now();
    await sleep(2_400);
    expect(w.knock).toHaveLength(0);
    const times = w.full.map((t) => t - began);
    expect(times.length).toBeLessThanOrEqual(7);
    const gaps = w.full.slice(1).map((t, i) => t - w.full[i]!);
    for (const g of gaps.slice(2)) expect(g).toBeGreaterThanOrEqual(600);
  }, 30_000);
});
