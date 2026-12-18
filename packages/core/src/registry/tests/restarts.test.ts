// The restart rule a supervised program follows (`restarts.ts`), shared by a plugin's helper and its servers: delays
// that grow and repeat the last, a run that lasted the window starting them over, and giving up after the limit.
import { describe, expect, test } from "bun:test";
import { RestartTracker } from "../restarts";

const rules = { delaysMs: [1_000, 2_000, 5_000], crashLimit: 4, crashWindowMs: 60_000 };

describe("restarts", () => {
  test("the delays grow and the last repeats; the limit inside the window gives up", () => {
    const t = new RestartTracker();
    expect(t.ended(0, rules)).toEqual({ giveUp: false, delayMs: 1_000 });
    expect(t.ended(10, rules)).toEqual({ giveUp: false, delayMs: 2_000 });
    expect(t.ended(20, rules)).toEqual({ giveUp: false, delayMs: 5_000 });
    expect(t.gaveUp).toBe(false);
    expect(t.ended(30, rules)).toEqual({ giveUp: true, ends: 4 });
    expect(t.gaveUp).toBe(true);
  });

  test("ends older than the window don't count; a run that lasted the window starts the delays over", () => {
    const t = new RestartTracker();
    t.ended(0, rules);
    t.ended(1, rules);
    t.started(2);
    expect(t.ended(70_000, rules)).toEqual({ giveUp: false, delayMs: 1_000 });
    t.started(70_001);
    expect(t.ended(70_002, rules)).toEqual({ giveUp: false, delayMs: 2_000 });
  });

  test("reset counts afresh", () => {
    const t = new RestartTracker();
    for (let i = 0; i < 4; i++) t.ended(i, rules);
    expect(t.gaveUp).toBe(true);
    t.reset();
    expect(t.gaveUp).toBe(false);
    expect(t.ended(5, rules)).toEqual({ giveUp: false, delayMs: 1_000 });
  });
});
