// How soon a lost link is dialled again (timings.ts `redialDelayMs`, PeerLink's redial timer): a knock on the addresses kept for the peer
// (no directory, no relay) goes every 5 s for the first ten minutes after it went away and again after this computer's own wake or network change;
// the full dial (the directory, the relay) follows the ladder, which keeps growing (30 s, 1 min, 2 min, 4 min) to a 5-minute ceiling instead of
// repeating 30 s for ever, and after the window there are no knocks. A network change, a wake, the peer's own dial-in and a person's dialNow all
// reset the ladder and dial at once. The rule as numbers, and the transport on short timings so no row waits ten minutes.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { FAST_REDIAL_STEP_MS, FAST_REDIAL_WINDOW_MS, redialDelayMs } from "../timings";
import { makeLinkCluster } from "../testing";

describe("the rule (redialDelayMs)", () => {
  test("with knocks on: the wait is the early ladder, then 5 s while inside the ten minutes; after it, the ladder keeps growing (30 s, 1 min, 2 min, 4 min) to its 5-minute ceiling", () => {
    const inside = (attempt: number) => redialDelayMs(attempt, { knocking: true, sinceWindowMs: 60_000 });
    expect([0, 1, 2, 3, 4, 5, 6, 7, 40].map(inside)).toEqual([0, 250, 1_000, 2_000, 5_000, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS, FAST_REDIAL_STEP_MS]);
    const after = (attempt: number) => redialDelayMs(attempt, { knocking: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 1 });
    expect([0, 4, 5, 6, 7, 8, 9, 10, 40].map(after)).toEqual([0, 5_000, 10_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  });

  test("with no knocks (no kept addresses): the same growing ladder at every phase, to the 5-minute ceiling and no further", () => {
    for (const sinceWindowMs of [0, 60_000, FAST_REDIAL_WINDOW_MS + 1]) {
      expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 40].map((a) => redialDelayMs(a, { knocking: false, sinceWindowMs }))).toEqual([0, 250, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
      expect([5, 6, 7, 40].map((a) => redialDelayMs(a, { sinceWindowMs }))).toEqual([10_000, 30_000, 60_000, 300_000]);
    }
  });

  test("a window that restarts (a wake or a network change) is a window of its own: the same attempt number paces by the time since it began", () => {
    expect(redialDelayMs(40, { knocking: true, sinceWindowMs: FAST_REDIAL_WINDOW_MS + 5_000 })).toBe(300_000);
    expect(redialDelayMs(40, { knocking: true, sinceWindowMs: 1_000 })).toBe(FAST_REDIAL_STEP_MS);
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });

describe("the transport on short timings (step 100 ms, full-dial ladder scaled)", () => {
  /** A cluster whose studio dials laptop through a directory that DOES answer, with an address and a relay (the real setup), and notes when each full
   *  dial asks for its target and when each knock asks for the kept addresses. `knocks: false`: a directory with no kept addresses to knock on. */
  async function world(knocks: boolean, ladder: readonly number[] = [0, 50, 700, 700], windowMs = 1_500, clock = new SystemClock()) {
    const full: number[] = [];
    const knock: number[] = [];
    let holder: Awaited<ReturnType<typeof makeLinkCluster>> | undefined;
    const c = await makeLinkCluster(["studio", "laptop"], {
      clock,
      transport: { failFastMs: 10, dialTimeoutMs: 200, redialBackoffMs: ladder, fastRedialWindowMs: windowMs, fastRedialStepMs: 100 },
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
  /** Waits until the condition holds (polling), never for a fixed time: a fixed sleep then a count asserts the runner's speed, not the pacing, and a
   *  loaded runner's stall ate the whole fast window before the count was read (run 50479968328). */
  const until = async (what: string, cond: () => boolean, ms = 20_000): Promise<void> => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
      await sleep(10);
    }
  };

  test("inside the window: knocks at the step while the full dial keeps its ladder; after it no knocks; a network change starts them again", async () => {
    const WINDOW = 10_000;
    const w = await world(true, [0, 50, 700, 700], WINDOW);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    const began = Date.now();
    await until("knocks inside the window", () => w.knock.length >= 10);
    const knocksInside = w.knock.length;
    const fullInside = w.full.length;
    // Knocks are cheap and frequent; the full dials are the ladder's few (connect's own, then 0, 50 and 700 ms steps).
    expect(fullInside).toBeGreaterThanOrEqual(2);
    expect(knocksInside).toBeGreaterThan(fullInside);
    // After the window: no new knocks (read once the window has ended by the clock, then again a few steps later).
    await until("the fast window to have ended", () => Date.now() - began > WINDOW + 600);
    const atEnd = w.knock.length;
    await sleep(600);
    expect(w.knock.length).toBe(atEnd);
    // The full dial goes on, at the slow step.
    await until("a full dial after the window", () => w.full.some((t) => t - began > WINDOW));
    // A network change (or a wake) restarts the window: knocks again at once.
    const mark = w.knock.length;
    w.studio.transport.networkChanged();
    await until("knocks after a network change", () => w.knock.length - mark >= 5);
  }, 60_000);

  test("a wait for the full dial that ends a moment early is still the full dial: no knock is made outside the window", async () => {
    // A timer counts whole milliseconds, so it may fire a fraction before its time; here every one is 5 ms early.
    class Early extends SystemClock {
      override setTimeout(fn: () => void, ms: number) { return super.setTimeout(fn, ms - 5); }
    }
    const w = await world(true, [0, 50, 50, 50], 0, new Early());
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    await until("full dials after the window", () => w.full.length >= 6);
    expect(w.knock).toHaveLength(0);
  }, 30_000);

  test("with no kept addresses to knock on, the same outage keeps the ladder and no knock is made", async () => {
    const w = await world(false);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    await until("full dials up the ladder", () => w.full.length >= 4);
    expect(w.knock).toHaveLength(0);
    const gaps = w.full.slice(1).map((t, i) => t - w.full[i]!);
    for (const g of gaps.slice(2)) expect(g).toBeGreaterThanOrEqual(600);
  }, 30_000);

  test("a person's dialNow dials at once and restarts the ladder, not after the long tail's wait", async () => {
    const w = await world(true, [0, 100, 300, 3_000]);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    // Up the ladder: connect's dial, then the 0, 100 and 300 ms steps; the next full dial is not due for 3 s.
    await until("full dials up the ladder", () => w.full.length >= 4);
    const at = Date.now();
    w.studio.transport.dialNow(w.laptop.id);
    await until("the dialNow full dial", () => w.full.length >= 5);
    expect(w.full.at(-1)! - at).toBeLessThan(1_500);
    // And the ladder restarted: the full dial after that one follows the early steps, not the 3 s tail.
    const dialedAt = w.full.at(-1)!;
    await until("the full dial after the restarted ladder's first step", () => w.full.length >= 6);
    expect(w.full.at(-1)! - dialedAt).toBeLessThan(1_500);
  }, 30_000);

  test("the peer's own dial-in resets the ladder: after it was up and drops again, the next full dial is at once, not after the long tail", async () => {
    const w = await world(true, [0, 100, 300, 3_000]);
    w.c.net.partition(w.laptop.key.publicKey);
    await w.studio.transport.connect(w.laptop.id).catch(() => undefined);
    await until("full dials up the ladder", () => w.full.length >= 4);
    w.c.net.heal(w.laptop.key.publicKey);
    await w.laptop.transport.connect(w.studio.id);
    await until("the link up from the peer's dial", () => w.studio.transport.link(w.laptop.id).up === true);
    w.c.net.partition(w.laptop.key.publicKey);
    await until("the link down after the partition", () => w.studio.transport.link(w.laptop.id).up === false);
    const downAt = Date.now();
    const fullsAtDrop = w.full.length;
    await until("a full dial right after the drop", () => w.full.length > fullsAtDrop);
    expect(w.full.at(-1)! - downAt).toBeLessThan(1_500);
  }, 30_000);
});
