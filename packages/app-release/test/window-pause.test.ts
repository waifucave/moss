import { describe, expect, test } from "bun:test";
import { WindowPauseTracker } from "../src/window-pause";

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
