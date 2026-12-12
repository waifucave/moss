// The 15-minute stop: the server stops that long after the last panel closed, never while a panel beats, and a panel that
// went away without closing counts as closed once its lease runs out. A fake clock runs the quarter hour in no time.
import { describe, expect, test } from "bun:test";
import { IdleStop, type IdleClock } from "../host/idle";
import { BEAT_MS, IDLE_STOP_MS, LEASE_MS } from "../shared/protocol";

function fakeClock(): IdleClock & { advance(ms: number): void; pending(): number } {
  let now = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (h) => void timers.delete(h as number),
    pending: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

const MIN = 60_000;
const setup = () => {
  const clock = fakeClock();
  const stops: number[] = [];
  const idle = new IdleStop({ clock, idleMs: IDLE_STOP_MS, leaseMs: LEASE_MS, stop: () => void stops.push(clock.now()) });
  return { clock, stops, idle };
};

describe("the idle stop", () => {
  test("the numbers are 15 minutes, a beat every 30 s and a lease of three beats", () => {
    expect([IDLE_STOP_MS, BEAT_MS, LEASE_MS]).toEqual([15 * MIN, 30_000, 90_000]);
  });

  test("the server stops 15 minutes after the last panel closed, not a moment before", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    clock.advance(5 * MIN);
    idle.release("a");
    clock.advance(15 * MIN - 1);
    expect(stops).toEqual([]);
    clock.advance(1);
    expect(stops).toHaveLength(1);
    expect(idle.open()).toBe(0);
  });

  test("while a panel beats the server never stops; it stops 15 minutes after the last one closes", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    for (let i = 0; i < 100; i++) {
      clock.advance(BEAT_MS);
      idle.touch("a");
    }
    expect(stops).toEqual([]);
    expect(idle.open()).toBe(1);
    idle.release("a");
    clock.advance(14 * MIN);
    expect(stops).toEqual([]);
    clock.advance(1 * MIN);
    expect(stops).toHaveLength(1);
  });

  test("two panels share it: one closing changes nothing, the last closing starts the count", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    idle.touch("b");
    expect(idle.open()).toBe(2);
    idle.release("a");
    for (let i = 0; i < 60; i++) {
      clock.advance(BEAT_MS);
      idle.touch("b");
    }
    expect(stops).toEqual([]);
    expect(idle.open()).toBe(1);
    idle.release("b");
    clock.advance(15 * MIN);
    expect(stops).toHaveLength(1);
  });

  test("a panel that went away without closing counts as closed when its lease runs out, so the stop comes a lease plus 15 minutes after its last beat", () => {
    const { clock, stops, idle } = setup();
    idle.touch("gone");
    clock.advance(LEASE_MS);
    expect(idle.open()).toBe(0);
    clock.advance(15 * MIN - 1);
    expect(stops).toEqual([]);
    clock.advance(1);
    expect(stops).toHaveLength(1);
  });

  test("the count runs from the start: a host half started again with no panel stops the server 15 minutes later", () => {
    const { clock, stops } = setup();
    clock.advance(15 * MIN - 1);
    expect(stops).toEqual([]);
    clock.advance(1);
    expect(stops).toHaveLength(1);
  });

  test("a panel that opens after a stop starts the count again, and it stops again", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    idle.release("a");
    clock.advance(15 * MIN);
    expect(stops).toHaveLength(1);
    idle.touch("b");
    idle.release("b");
    clock.advance(15 * MIN);
    expect(stops).toHaveLength(2);
  });

  test("closing the count cancels the timer", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    idle.close();
    expect(clock.pending()).toBe(0);
    clock.advance(60 * MIN);
    expect(stops).toEqual([]);
  });

  test("releasing a lease it never saw changes nothing", () => {
    const { clock, stops, idle } = setup();
    idle.touch("a");
    idle.release("nobody");
    clock.advance(10 * MIN);
    idle.touch("a");
    clock.advance(14 * MIN);
    expect(stops).toEqual([]);
  });
});
