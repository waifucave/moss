// Demand-driven shared face ticker (packages/plugin-sdk/src/ui/faces/ticker.ts):
// verifies 0 frames when hidden/paused/off-screen, low shared frame rate when idle/asleep,
// full rate for active moods and short transitions/pokes, and one shared ticker across many faces.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ASLEEP_INTERVAL_MS,
  IDLE_INTERVAL_MS,
  POKE_ACTIVE_MS,
  TRANSITION_MS,
  createFaceTicker,
  type TickerClock,
} from "../src/ui/faces/ticker";

interface FakeDoc {
  visibilityState: "visible" | "hidden";
  documentElement: {
    attrs: Set<string>;
    hasAttribute(name: string): boolean;
    toggleAttribute(name: string, force?: boolean): boolean;
  };
  listeners: Map<string, Set<() => void>>;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  dispatchEvent(ev: { type: string }): void;
}

class FakeClock implements TickerClock {
  t = 0;
  /** The time from one display frame to the next, in turn. */
  frames: number[] = [16];
  private shown = 0;
  private nextId = 1;
  private rafs = new Map<number, (now: number) => void>();
  private timers = new Map<number, { at: number; cb: () => void }>();

  now(): number {
    return this.t;
  }

  requestFrame(cb: (now: number) => void): number {
    const id = this.nextId++;
    this.rafs.set(id, cb);
    return id;
  }

  cancelFrame(id: number): void {
    this.rafs.delete(id);
  }

  setTimer(cb: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = this.nextId++;
    this.timers.set(id, { at: this.t + ms, cb });
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimer(id: ReturnType<typeof setTimeout>): void {
    this.timers.delete(id as unknown as number);
  }

  pendingCounts(): { rafs: number; timers: number } {
    return { rafs: this.rafs.size, timers: this.timers.size };
  }

  /** Advance virtual time by `ms`, firing scheduled rAFs (every 16 ms unless `frames` says otherwise) and due timers in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    while (this.t < end) {
      let nextTimerAt = Number.POSITIVE_INFINITY;
      let nextTimerId: number | undefined;
      for (const [id, entry] of this.timers) {
        if (entry.at < nextTimerAt) {
          nextTimerAt = entry.at;
          nextTimerId = id;
        }
      }
      const nextRafAt = this.rafs.size > 0 ? this.t + this.frames[this.shown % this.frames.length]! : Number.POSITIVE_INFINITY;
      const stepTo = Math.min(end, nextTimerAt, nextRafAt);
      if (stepTo > end || (!Number.isFinite(nextTimerAt) && !Number.isFinite(nextRafAt))) {
        this.t = end;
        break;
      }
      this.t = stepTo;
      if (nextTimerId !== undefined && nextTimerAt <= this.t) {
        const entry = this.timers.get(nextTimerId);
        this.timers.delete(nextTimerId);
        entry?.cb();
      } else if (this.rafs.size > 0 && nextRafAt <= this.t) {
        const batch = [...this.rafs.entries()];
        this.rafs.clear();
        this.shown++;
        for (const [, cb] of batch) cb(this.t);
      }
    }
  }
}

interface FakeCanvas {
  el: HTMLCanvasElement;
  draws: number;
  drawTimes: number[];
}

function makeFakeCanvas(size = 44): FakeCanvas {
  const attrs = new Map<string, string>();
  const record: FakeCanvas = { el: null as unknown as HTMLCanvasElement, draws: 0, drawTimes: [] };
  const ctx = {
    clearRect: () => { record.draws++; record.drawTimes.push(currentClock.t); },
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => {},
    clip: () => {},
    fillStyle: "",
  };
  const canvas = {
    clientWidth: size,
    clientHeight: size,
    width: size,
    height: size,
    getContext: () => ctx,
    hasAttribute: (k: string) => attrs.has(k),
    setAttribute: (k: string, v: string) => { attrs.set(k, v); },
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: size, height: size }),
  };
  record.el = canvas as unknown as HTMLCanvasElement;
  return record;
}

let currentClock: FakeClock;
let fakeDoc: FakeDoc;
let ioCallback: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | null = null;
const origDoc = (globalThis as Record<string, unknown>).document;
const origWin = (globalThis as Record<string, unknown>).window;
const origIO = (globalThis as Record<string, unknown>).IntersectionObserver;
const origRO = (globalThis as Record<string, unknown>).ResizeObserver;

function makeFakeDoc(): FakeDoc {
  const attrs = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    visibilityState: "visible",
    documentElement: {
      attrs,
      hasAttribute: (n) => attrs.has(n),
      toggleAttribute: (n, force) => {
        const on = force ?? !attrs.has(n);
        if (on) attrs.add(n); else attrs.delete(n);
        return on;
      },
    },
    listeners,
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) { set = new Set(); listeners.set(type, set); }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn();
    },
  };
}

function setIntersecting(targets: { el: HTMLCanvasElement; visible: boolean }[]): void {
  ioCallback?.(targets.map((t) => ({ target: t.el as unknown as Element, isIntersecting: t.visible })));
}

/** Group individual canvas draws within 8 ms into distinct shared paint frames. */
function countSharedFrames(allTimes: number[]): number {
  const sorted = [...allTimes].sort((a, b) => a - b);
  let frames = 0;
  let last = -1e9;
  for (const t of sorted) {
    if (t - last > 8) {
      frames++;
      last = t;
    }
  }
  return frames;
}

describe("demand-driven shared face ticker", () => {
  beforeEach(() => {
    currentClock = new FakeClock();
    fakeDoc = makeFakeDoc();
    ioCallback = null;
    (globalThis as Record<string, unknown>).document = fakeDoc;
    (globalThis as Record<string, unknown>).window = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
    (globalThis as Record<string, unknown>).IntersectionObserver = class {
      constructor(cb: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        ioCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).ResizeObserver = undefined;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).document = origDoc;
    (globalThis as Record<string, unknown>).window = origWin;
    (globalThis as Record<string, unknown>).IntersectionObserver = origIO;
    (globalThis as Record<string, unknown>).ResizeObserver = origRO;
  });

  test("a window resize refreshes a still sleeper once even when the canvas stays 44px", () => {
    const ticker = createFaceTicker(currentClock, 12);
    const c = makeFakeCanvas();
    ticker.mount(c.el, "Onyx", { mood: "asleep", calm: true, dark: true });
    setIntersecting([{ el: c.el, visible: true }]);
    currentClock.advance(2000);
    const before = c.draws;
    expect(before).toBeGreaterThan(0);
    window.dispatchEvent(new Event("resize"));
    currentClock.advance(100);
    expect(c.draws).toBe(before);
    window.dispatchEvent(new Event("resize"));
    const preview = makeFakeCanvas(34);
    ticker.mount(preview.el, "Juniper", { mood: "idle", calm: true });
    setIntersecting([{ el: preview.el, visible: true }]);
    currentClock.advance(2000);
    expect(preview.drawTimes.at(-1)).toBe(c.drawTimes.at(-1));
    expect(c.draws).toBe(before + 1);
    expect(ticker.stats().mode).toBe("stopped");
    ticker.dispose();
  });

  test("draws 0 frames when document is hidden or paused by main process, and resumes when visible again", () => {
    const ticker = createFaceTicker(currentClock);
    const c = makeFakeCanvas();
    ticker.mount(c.el, "Juniper", { mood: "working" });
    setIntersecting([{ el: c.el, visible: true }]);
    currentClock.advance(500);
    expect(c.draws).toBeGreaterThan(20);

    // 1. Page Visibility API hidden (minimized / occluded / Space)
    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatchEvent({ type: "visibilitychange" });
    expect(ticker.stats().mode).toBe("stopped");
    expect(currentClock.pendingCounts()).toEqual({ rafs: 0, timers: 0 });
    const atHidden = c.draws;
    currentClock.advance(3_000);
    expect(c.draws).toBe(atHidden);

    // Resume
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatchEvent({ type: "visibilitychange" });
    currentClock.advance(300);
    expect(c.draws).toBeGreaterThan(atHidden + 10);

    // 2. Electron main-process pause attribute (hide / minimize / lock-screen / suspend)
    fakeDoc.documentElement.toggleAttribute("data-moss-paused", true);
    fakeDoc.dispatchEvent({ type: "moss:visibilitychange" });
    expect(ticker.stats().mode).toBe("stopped");
    expect(currentClock.pendingCounts()).toEqual({ rafs: 0, timers: 0 });
    const atPaused = c.draws;
    currentClock.advance(3_000);
    expect(c.draws).toBe(atPaused);

    // Resume from main-process pause
    fakeDoc.documentElement.toggleAttribute("data-moss-paused", false);
    fakeDoc.dispatchEvent({ type: "moss:visibilitychange" });
    currentClock.advance(300);
    expect(c.draws).toBeGreaterThan(atPaused + 10);

    ticker.dispose();
  });

  test("a face that stands in the window is drawn as it is made, before the observer says so; one further down waits", () => {
    Object.assign(window, { innerWidth: 800, innerHeight: 600 });
    const ticker = createFaceTicker(currentClock, 24);
    const at = (top: number) => {
      const c = makeFakeCanvas(36);
      (c.el as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ left: 20, right: 56, top, bottom: top + 36, width: 36, height: 36 });
      return c;
    };
    const here = at(100), below = at(700);
    ticker.mount(here.el, "Juniper", { mood: "idle", calm: true });
    ticker.mount(below.el, "Maple", { mood: "idle", calm: true });
    expect([here.draws, below.draws]).toEqual([1, 0]);
    // A scroller hides the first after all, and shows the second.
    setIntersecting([{ el: here.el, visible: false }, { el: below.el, visible: true }]);
    currentClock.advance(500);
    expect(here.draws).toBe(1);
    expect(below.draws).toBeGreaterThan(0);
    ticker.dispose();
  });

  test("draws 0 frames for faces scrolled out of view and stops ticker when none are visible", () => {
    const ticker = createFaceTicker(currentClock);
    const c1 = makeFakeCanvas();
    const c2 = makeFakeCanvas();
    ticker.mount(c1.el, "Juniper", { mood: "working" });
    ticker.mount(c2.el, "Maple", { mood: "working" });

    // Only c1 is visible; c2 is off-screen.
    setIntersecting([{ el: c1.el, visible: true }, { el: c2.el, visible: false }]);
    currentClock.advance(500);
    expect(c1.draws).toBeGreaterThan(20);
    expect(c2.draws).toBe(0);

    // Scroll c1 out of view too -> loop stops completely.
    setIntersecting([{ el: c1.el, visible: false }]);
    expect(ticker.stats().mode).toBe("stopped");
    expect(currentClock.pendingCounts()).toEqual({ rafs: 0, timers: 0 });
    const c1After = c1.draws;
    currentClock.advance(3_000);
    expect(c1.draws).toBe(c1After);
    expect(c2.draws).toBe(0);

    // Scroll c2 into view -> wakes immediately.
    setIntersecting([{ el: c2.el, visible: true }]);
    currentClock.advance(300);
    expect(c2.draws).toBeGreaterThan(10);
    expect(c1.draws).toBe(c1After);

    ticker.dispose();
  });

  test("9 idle faces share one low-rate ticker (<= 3.5 fps) after settling; asleep draws ~1 fps; reduced-motion rests at 0 fps", () => {
    const ticker = createFaceTicker(currentClock);
    const names = ["Juniper", "Kite", "Maple", "Cobalt", "Fern", "Brook", "Ada", "Onyx", "Juniper"];
    const canvases = names.map(() => makeFakeCanvas());
    canvases.forEach((c, i) => {
      ticker.mount(c.el, names[i]!, { mood: names[i] === "Onyx" ? "asleep" : "idle", calm: false });
    });
    setIntersecting(canvases.map((c) => ({ el: c.el, visible: true })));

    // Settle past initial mount transition.
    currentClock.advance(TRANSITION_MS + 200);
    expect(ticker.stats().mode).toBe("timer");
    // Only ONE timer for all 9 faces combined.
    expect(currentClock.pendingCounts()).toEqual({ rafs: 0, timers: 1 });

    // Measure 10 seconds of idle bot-list drawing.
    for (const c of canvases) { c.draws = 0; c.drawTimes = []; }
    currentClock.advance(10_000);
    const allTimes = canvases.flatMap((c) => c.drawTimes);
    const sharedFramesPerSec = countSharedFrames(allTimes) / 10;
    expect(sharedFramesPerSec).toBeGreaterThanOrEqual(1000 / IDLE_INTERVAL_MS - 0.5);
    expect(sharedFramesPerSec).toBeLessThanOrEqual(3.5);
    // Asleep bot (Onyx, index 7) draws at ~1 fps, not idle rate.
    const onyxFps = canvases[7]!.draws / 10;
    expect(onyxFps).toBeGreaterThanOrEqual(0.8);
    expect(onyxFps).toBeLessThanOrEqual(1.2);
    ticker.dispose();

    // Reduced motion (calm: true) rests completely (0 fps) after settling.
    const calmTicker = createFaceTicker(currentClock);
    const calmCanvas = makeFakeCanvas();
    calmTicker.mount(calmCanvas.el, "Ada", { mood: "idle", calm: true });
    setIntersecting([{ el: calmCanvas.el, visible: true }]);
    currentClock.advance(TRANSITION_MS + 200);
    expect(calmTicker.stats().mode).toBe("stopped");
    const calmBefore = calmCanvas.draws;
    currentClock.advance(5_000);
    expect(calmCanvas.draws).toBe(calmBefore);
    calmTicker.dispose();
  });

  test("a mood that just goes on is drawn at half the pace; a change of mood, a poke and a look at the full one, on the same display frames", () => {
    const ticker = createFaceTicker(currentClock, 24, 12);
    const c = makeFakeCanvas(56), h = ticker.mount(c.el, "Juniper", { mood: "thinking", calm: false });
    setIntersecting([{ el: c.el, visible: true }]);
    currentClock.advance(TRANSITION_MS + 1_000);
    const drawn = (ms: number): number => { const before = c.draws; currentClock.advance(ms); return c.draws - before; };
    const steady = drawn(5_000);
    expect(steady).toBeGreaterThanOrEqual(58);
    expect(steady).toBeLessThanOrEqual(61);
    h.setMood("working");
    expect(drawn(TRANSITION_MS)).toBeGreaterThanOrEqual(17);
    drawn(1_000);
    expect(drawn(5_000)).toBeLessThanOrEqual(61);
    h.poke();
    expect(drawn(1_000)).toBeGreaterThanOrEqual(23);
    drawn(2_000);
    h.lookAt(0.5, 0.2, 1);
    expect(drawn(500)).toBeGreaterThanOrEqual(11);
    ticker.dispose();
  });

  test("on a slow, uneven display the pace holds: a picture it had no frame for is drawn in a later one, never two at once, never above the pace", () => {
    // Nineteen frames a second on the average, as a hosted Mac shows them, now and then more than one picture's time apart.
    currentClock.frames = [40, 45, 95, 38, 50, 110, 42, 36, 48, 30, 45];
    const ticker = createFaceTicker(currentClock, 24, 12);
    const c = makeFakeCanvas(56), h = ticker.mount(c.el, "Juniper", { mood: "working", calm: false });
    setIntersecting([{ el: c.el, visible: true }]);
    currentClock.advance(TRANSITION_MS + 2_000);
    const from = c.drawTimes.length;
    currentClock.advance(20_000);
    const times = c.drawTimes.slice(from), gaps = times.slice(1).map((t, i) => t - times[i]!);
    expect(times.length).toBeGreaterThanOrEqual(236);
    expect(times.length).toBeLessThanOrEqual(241);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1000 / 12 / 3);
    // A standstill of ten seconds is not made up: three pictures at the most.
    currentClock.frames = [16];
    currentClock.t += 10_000;
    const before = c.draws;
    currentClock.advance(5_000);
    expect(c.draws - before).toBeLessThanOrEqual(64);
    // At rest nothing is owed, and what moves next starts at its own pace.
    h.setMood("idle");
    currentClock.advance(TRANSITION_MS + 8_000);
    h.setMood("working");
    currentClock.advance(TRANSITION_MS + 1_000);
    const again = c.draws;
    currentClock.advance(5_000);
    expect(c.draws - again).toBeLessThanOrEqual(61);
    ticker.dispose();
  });

  test("a display that gives most of its frames 33 ms apart and stands still now and then: every stretch of three seconds has its pictures", () => {
    // As a busy hosted Mac shows them at its worst (18 a second). A frame that comes 33 ms after a picture is taken for one that is owed, so what a standstill cost is
    // made up before the next one. Let go by, as it was, ten of the twelve were left.
    currentClock.frames = [33, 33, 33, 33, 33, 33, 100, 33, 33, 33, 200];
    const ticker = createFaceTicker(currentClock, 24, 12);
    const c = makeFakeCanvas(56);
    ticker.mount(c.el, "Juniper", { mood: "working", calm: false });
    setIntersecting([{ el: c.el, visible: true }]);
    currentClock.advance(TRANSITION_MS + 1_000);
    const seen: number[] = [];
    for (let i = 0; i < 40; i++) { const before = c.draws; currentClock.advance(3_000); seen.push((c.draws - before) / 3); }
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(11);
    expect(seen.reduce((n, x) => n + x, 0) / seen.length).toBeGreaterThanOrEqual(11.8);
    expect(seen.reduce((n, x) => n + x, 0) / seen.length).toBeLessThanOrEqual(12.05);
    ticker.dispose();
  });

  for (const fps of [12, 24, 30]) test(`list, header and card share one ${fps} fps clock and react on the next frame`, () => {
    const ticker = createFaceTicker(currentClock, fps);
    const faces = [44, 56, 32].map((size) => makeFakeCanvas(size));
    const handles = faces.map((c) => ticker.mount(c.el, "Juniper", { mood: "thinking" }));
    setIntersecting(faces.map((c) => ({ el: c.el, visible: true })));
    currentClock.advance(2_000);
    expect(currentClock.pendingCounts()).toEqual({ rafs: 1, timers: 0 });
    const first = faces[0]!;
    expect(first.draws).toBeGreaterThanOrEqual(2 * fps - 2);
    expect(first.draws).toBeLessThanOrEqual(2 * fps);
    for (const c of faces) expect(c.drawTimes).toEqual(first.drawTimes);
    const before = first.draws;
    for (const h of handles) h.setMood("asking");
    currentClock.advance(16);
    expect(first.draws).toBe(before + 1);
    setIntersecting(faces.map((c) => ({ el: c.el, visible: false })));
    expect(currentClock.pendingCounts()).toEqual({ rafs: 0, timers: 0 });
    currentClock.advance(1_000);
    expect(first.draws).toBe(before + 1);
    ticker.dispose();
  });

  test("one working bot runs at full rate without dragging 8 idle siblings up to 60 fps", () => {
    const ticker = createFaceTicker(currentClock);
    const worker = makeFakeCanvas();
    const idlers = ["Kite", "Maple", "Cobalt", "Fern", "Brook", "Ada", "Onyx", "Lark"].map((name) => ({
      name,
      c: makeFakeCanvas(),
    }));
    const workerHandle = ticker.mount(worker.el, "Juniper", { mood: "idle", calm: false });
    for (const x of idlers) ticker.mount(x.c.el, x.name, { mood: x.name === "Onyx" ? "asleep" : "idle", calm: false });
    setIntersecting([{ el: worker.el, visible: true }, ...idlers.map((x) => ({ el: x.c.el, visible: true }))]);

    // Settle into idle rest.
    currentClock.advance(TRANSITION_MS + 200);
    expect(ticker.stats().mode).toBe("timer");

    // Switch Juniper to working -> ticker upgrades to rAF.
    workerHandle.setMood("working");
    expect(ticker.stats().mode).toBe("raf");
    worker.draws = 0;
    for (const x of idlers) x.c.draws = 0;
    currentClock.advance(3_000);

    // Working bot paints at ~60 fps while idle siblings remain at ~2-3 fps (asleep at ~1 fps).
    expect(worker.draws / 3).toBeGreaterThan(50);
    for (const x of idlers) {
      const cap = x.name === "Onyx" ? 1.5 : 4;
      expect(x.c.draws / 3).toBeLessThanOrEqual(cap);
    }

    // Returning Juniper to idle runs a short transition at rAF then drops back to timer.
    workerHandle.setMood("idle");
    expect(ticker.stats().mode).toBe("raf");
    currentClock.advance(TRANSITION_MS + 200);
    expect(ticker.stats().mode).toBe("timer");

    // Poke wakes to rAF briefly then rests again.
    workerHandle.poke();
    expect(ticker.stats().mode).toBe("raf");
    currentClock.advance(POKE_ACTIVE_MS + 200);
    expect(ticker.stats().mode).toBe("timer");

    // Asleep interval constant sanity check.
    expect(ASLEEP_INTERVAL_MS).toBeGreaterThan(IDLE_INTERVAL_MS);

    ticker.dispose();
  });
});
