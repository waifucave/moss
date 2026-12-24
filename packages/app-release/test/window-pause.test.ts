import { describe, expect, test } from "bun:test";
import { AWAY_AFTER_S, watchAway, WindowPauseTracker } from "../src/window-pause";

describe("WindowPauseTracker", () => {
  test("real windows start paused until shown, then pause on hide or minimize and resume on show or restore", () => {
    const tracker = new WindowPauseTracker();
    const sent: boolean[] = [];
    expect(tracker.register(1, { shown: false, minimized: false, push: (p) => sent.push(p) })).toBe(true);
    expect(tracker.isPaused(1)).toBe(true);
    expect(sent).toEqual([]);

    tracker.setShown(1, true);
    expect(tracker.isPaused(1)).toBe(false);
    expect(sent).toEqual([false]);

    tracker.setMinimized(1, true);
    expect(tracker.isPaused(1)).toBe(true);
    expect(sent).toEqual([false, true]);

    tracker.setMinimized(1, false);
    expect(tracker.isPaused(1)).toBe(false);
    expect(sent).toEqual([false, true, false]);

    tracker.setShown(1, false);
    expect(tracker.isPaused(1)).toBe(true);
    expect(sent).toEqual([false, true, false, true]);
  });

  test("global system signals (suspend, lock-screen, app hide, user inactive) pause every window and only resume once all clear", () => {
    const tracker = new WindowPauseTracker();
    const w1: boolean[] = [];
    const w2: boolean[] = [];
    expect(tracker.register(1, { shown: true, minimized: false, push: (p) => w1.push(p) })).toBe(false);
    expect(tracker.register(2, { shown: true, minimized: false, push: (p) => w2.push(p) })).toBe(false);

    tracker.setScreenLocked(true);
    expect(w1).toEqual([true]);
    expect(w2).toEqual([true]);

    // A second reason while already paused pushes nothing duplicate.
    tracker.setSuspended(true);
    expect(w1).toEqual([true]);
    expect(w2).toEqual([true]);

    // Resuming from suspend while still locked stays paused.
    tracker.setSuspended(false);
    expect(tracker.isPaused(1)).toBe(true);
    expect(w1).toEqual([true]);

    // Unlocking resumes both windows.
    tracker.setScreenLocked(false);
    expect(tracker.isPaused(1)).toBe(false);
    expect(tracker.isPaused(2)).toBe(false);
    expect(w1).toEqual([true, false]);
    expect(w2).toEqual([true, false]);

    // macOS fast user switching pauses and resumes cleanly.
    tracker.setUserInactive(true);
    expect(tracker.isPaused(2)).toBe(true);
    tracker.setUserInactive(false);
    expect(tracker.isPaused(2)).toBe(false);
  });

  test("unregistered windows stop receiving updates and read as not paused", () => {
    const tracker = new WindowPauseTracker();
    const sent: boolean[] = [];
    tracker.register(7, { shown: true, minimized: false, push: (p) => sent.push(p) });
    tracker.unregister(7);
    tracker.setScreenLocked(true);
    expect(sent).toEqual([]);
    expect(tracker.isPaused(7)).toBe(false);
  });
});

describe("a window that can be seen rests", () => {
  test("only when it isn't in front and nobody has touched the computer for some minutes, and goes on with either", () => {
    const tracker = new WindowPauseTracker();
    const rested: string[] = [], paused: boolean[] = [];
    const add = (id: number, front: boolean) => tracker.register(id, { shown: true, minimized: false, push: (p) => paused.push(p), front, rest: (r) => rested.push(`${id} ${r}`) });
    add(1, true);
    add(2, false);
    tracker.setAway(true);
    expect(rested).toEqual(["2 true"]);
    tracker.setFront(1, false);
    tracker.setFront(2, true);
    expect(rested).toEqual(["2 true", "1 true", "2 false"]);
    expect([1, 2].map((id) => tracker.isResting(id))).toEqual([true, false]);
    // One opened meanwhile comes to rest with the others.
    add(3, false);
    expect(tracker.isResting(3)).toBe(true);
    tracker.setAway(false);
    expect(rested.slice(3)).toEqual(["1 false", "3 false"]);
    // That is no pause: nothing is hidden.
    expect(paused).toEqual([]);
  });

  test("away after five minutes with no touch, looked for seldom; back within half a second", () => {
    let now = 0, touched = 0;
    const next: { at: number; fn: () => void }[] = [], said: string[] = [];
    watchAway({ idle: () => (now - touched) / 1_000, away: (on) => said.push(`${now / 1_000} ${on}`), wait: (fn, ms) => next.push({ at: now + ms, fn }) });
    let looks = 0;
    const until = (t: number) => { while (next[0] !== undefined && next[0].at <= t) { const n = next.shift()!; now = n.at; looks++; n.fn(); } now = t; };
    until(200_000);
    touched = 200_000;
    until(400_000);
    expect([said, looks <= 21]).toEqual([[], true]);
    until(600_000);
    expect(said).toEqual([`${200 + AWAY_AFTER_S} true`]);
    touched = 600_100;
    now = 600_100;
    until(601_000);
    expect(said).toHaveLength(2);
    expect(Number(said[1]!.split(" ")[0]) - 600.1).toBeLessThanOrEqual(0.5);
  });
});
