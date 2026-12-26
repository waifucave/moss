// The window that goes small while an agent works with the screen (small-window.ts), over a stand-in for Electron's window.
import { describe, expect, test } from "bun:test";
import { SmallWindow, smallPlace, useShown, type Rect, type Win } from "../src/small-window";

const AREA: Rect = { x: 0, y: 25, width: 1440, height: 800 };
const PLACE: Rect = { x: 100, y: 80, width: 1200, height: 700 };
const SMALL: Rect = { x: 1044, y: 289, width: 380, height: 520 };
const USE = { session: "s_1", since: 1 };

function world(o: { platform?: NodeJS.Platform; full?: boolean; maximized?: boolean; visible?: boolean; minimized?: boolean } = {}) {
  const now = { bounds: { ...PLACE }, min: [640, 420], top: false, full: o.full ?? false, maximized: o.maximized ?? false, visible: o.visible ?? true, minimized: o.minimized ?? false, hidden: false };
  const told: boolean[] = [];
  let left: (() => void) | undefined;
  const win: Win = {
    isDestroyed: () => false, isVisible: () => now.visible, isMinimized: () => now.minimized, isMaximized: () => now.maximized, isFullScreen: () => now.full, isAlwaysOnTop: () => now.top,
    getBounds: () => (now.full || now.maximized ? { ...AREA } : { ...now.bounds }), getNormalBounds: () => ({ ...now.bounds }), setBounds: (b) => { now.bounds = { ...b }; },
    getMinimumSize: () => now.min, setMinimumSize: (w, h) => { now.min = [w, h]; }, setAlwaysOnTop: (on) => { now.top = on; },
    setFullScreen: (on) => { now.full = on; if (!on) left?.(); }, maximize: () => { now.maximized = true; }, unmaximize: () => { now.maximized = false; }, setContentProtection: (on) => { now.hidden = on; },
  };
  const small = new SmallWindow(win, { platform: o.platform ?? "darwin", area: () => AREA, tell: (s) => { told.push(s); }, leftFullScreen: (then) => { left = then; }, backMs: 20 });
  return { now, told, small };
}

describe("the window goes small and back", () => {
  test("it stands bottom right, above the others, and is back exactly as it was a moment after the screen was let go", async () => {
    const w = world();
    w.small.follow(USE);
    expect([w.now.bounds, w.now.top, w.now.min, w.told]).toEqual([SMALL, true, [320, 360], [true]]);
    w.small.follow(undefined);
    expect(w.now.bounds).toEqual(SMALL);
    await Bun.sleep(50);
    expect([w.now.bounds, w.now.top, w.now.min, w.told]).toEqual([PLACE, false, [640, 420], [true, false]]);
  });

  test("taken again before that moment is over, it stays small", async () => {
    const w = world();
    w.small.follow(USE);
    w.small.follow(undefined);
    w.small.follow(USE);
    await Bun.sleep(50);
    expect([w.now.bounds, w.told]).toEqual([SMALL, [true]]);
  });

  test("where the person put it, it stays; at the end it is back at its own place, and that is the place to remember", async () => {
    const w = world();
    w.small.follow(USE);
    w.now.bounds = { x: 20, y: 40, width: 500, height: 600 };
    w.small.follow(USE);
    expect([w.now.bounds, w.small.placeOf()]).toEqual([{ x: 20, y: 40, width: 500, height: 600 }, PLACE]);
    w.small.follow(undefined);
    await Bun.sleep(50);
    expect(w.now.bounds).toEqual(PLACE);
  });

  test("made large by the person, it is left alone for that turn, also after a pause; the next turn's use makes it small again", () => {
    const w = world();
    w.small.follow(USE);
    w.small.enlarge();
    expect([w.now.bounds, w.now.top]).toEqual([PLACE, false]);
    w.small.follow(USE);
    w.small.follow(undefined);
    w.small.follow(USE);
    expect(w.now.bounds).toEqual(PLACE);
    w.small.follow({ ...USE, since: 2 });
    expect(w.now.bounds).toEqual(SMALL);
  });

  test("a minimized or hidden window is left as it is", () => {
    for (const o of [{ minimized: true }, { visible: false }]) {
      const w = world(o);
      w.small.follow(USE);
      expect([w.now.bounds, w.told]).toEqual([PLACE, []]);
    }
  });

  test("on a Mac it leaves full screen first and goes back in at the end", async () => {
    const w = world({ full: true });
    w.small.follow(USE);
    expect([w.now.full, w.now.bounds]).toEqual([false, SMALL]);
    w.small.follow(undefined);
    await Bun.sleep(50);
    expect([w.now.full, w.now.bounds]).toEqual([true, PLACE]);
  });

  test("on Windows a maximized one is maximized again, and only while it is small it is left out of pictures", async () => {
    const w = world({ platform: "win32", maximized: true });
    w.small.follow(USE);
    expect([w.now.maximized, w.now.hidden, w.now.bounds]).toEqual([false, true, SMALL]);
    w.small.follow(undefined);
    await Bun.sleep(50);
    expect([w.now.maximized, w.now.hidden, w.now.bounds]).toEqual([true, false, PLACE]);
  });
});

test("a screen smaller than the small window holds it whole", () => {
  expect(smallPlace({ x: 10, y: 0, width: 300, height: 400 })).toEqual({ x: 10, y: 0, width: 300, height: 400 });
});

test("a window shows a use by its session, or by its bot", () => {
  const list = [{ session: "a", since: 1 }, { session: "b:side", bot: "b", since: 2 }];
  expect([useShown(list, { session: "a" }), useShown(list, { bot: "b" }), useShown(list, { session: "c" }), useShown(list, {})]).toEqual([list[0], list[1], undefined, undefined]);
});
