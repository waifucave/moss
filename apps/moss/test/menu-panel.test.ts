import { expect, test } from "bun:test";
import { botPixels, currentBot, needsAttention } from "../src/main/bot-item";
import { panelFrame, panelTarget } from "../../../packages/app-release/src/menu-motion";

const bots = ["A", "B"].map(name => ({ name, id: name, mood: "idle" as const, unread: false }));
const item = { x: 440, y: 0, width: 24, height: 24 };
const area = { x: 0, y: 24, width: 900, height: 600 };

test("the panel selects the current bot and falls back when it goes away", () => {
  expect(currentBot(bots, "B")).toBe(bots[1]);
  expect(currentBot(bots, "missing")).toBe(bots[0]);
});

test("attention fills the same monochrome circle and cuts the eyes out at both scales", () => {
  expect(needsAttention(bots, false)).toBe(false);
  expect(needsAttention([{ ...bots[0]!, unread: true }], false)).toBe(true);
  expect(needsAttention(bots, true)).toBe(true);
  for (const scale of [1, 2] as const) {
    const normal = botPixels(false, false, scale);
    const filled = botPixels(true, false, scale);
    const at = (x: number, y: number) => ((18 * scale * y + x) * scale) * 4 + 3;
    expect(normal.length).toBe(18 * 18 * scale * scale * 4);
    expect(normal[at(9, 11)]).toBe(0);
    expect(filled[at(9, 11)]).toBe(255);
    expect(normal[at(8, 7)]).toBe(255);
    expect(filled[at(8, 7)]).toBe(0);
    expect(normal[at(1, 9)]).toBeGreaterThan(220);
    expect(filled.every((value, i) => i % 4 === 3 || !value)).toBe(true);
  }
});

test("the panel moves, grows and appears together, or just fades", () => {
  const end = panelTarget(item, area, 185);
  expect(end).toEqual({ x: 282, y: 29, width: 340, height: 185 });
  expect(panelFrame(item, end, 0, false)).toEqual({ bounds: item, alpha: 0 });
  expect(panelFrame(item, end, 1, false)).toEqual({ bounds: end, alpha: 1 });
  expect(panelFrame(item, end, .3, true)).toEqual({ bounds: end, alpha: .3 });
  const mid = panelFrame(item, end, .25, false);
  expect(mid.bounds.width).toBe(Math.round(24 + 316 * mid.alpha));
  expect(mid.bounds.y).toBe(Math.round(29 * mid.alpha));
  expect(panelTarget({ ...item, x: 880 }, area, 900)).toEqual({ ...end, x: 560, height: 587 });
});

test("closing the panel retires its card frame and leaves the full window's frame alone", async () => {
  const { SealedFrames, OWN_ELEMENT } = await import("../src/main/sealed");
  const frames = new SealedFrames();
  frames.fromCore({ id: "waiting", hash: "test", options: [] });
  const token = (id: number) => frames.mint("waiting", OWN_ELEMENT, { parent: { processId: id, routingId: 1 } }, id)!.token;
  const full = token(1);
  const panel = token(2);
  frames.forgetWindow(2);
  expect(frames.serve(panel)).toBeUndefined();
  expect(frames.serve(full)?.windowId).toBe(1);
  expect(frames.serve(token(3))?.windowId).toBe(3);
});

test("the shortcut can reverse an opening and the closed panel draws no more frames", async () => {
  const { PanelMotion } = await import("../../../packages/app-release/src/menu-motion");
  let time = 0, frames = 0, closed = 0;
  const ticks = new Set<() => void>();
  const motion = new PanelMotion(() => time, tick => {
    ticks.add(tick);
    return () => { ticks.delete(tick); };
  });
  const toggle = (close: boolean) => motion.move(close, false, () => { frames++; }, () => { closed++; });
  const advance = (ms: number) => {
    time += ms;
    for (const tick of [...ticks]) { ticks.delete(tick); tick(); }
  };
  toggle(false);
  advance(180);
  expect(motion.progress).toBe(.5);
  toggle(true);
  advance(135);
  expect(closed).toBe(1);
  expect(ticks.size).toBe(0);
  advance(1000);
  expect(frames).toBe(2);
  toggle(false);
  advance(360);
  expect(motion.progress).toBe(1);
  expect(ticks.size).toBe(0);
});

test("the panel grows up from a bottom tray and stays on its display", async () => {
  const { panelMaterial } = await import("../../../packages/app-release/src/menu-motion");
  expect(panelTarget({ ...item, x: -40, y: 625 }, { ...area, x: -900 }, 300)).toEqual({ x: -340, y: 319, width: 340, height: 300 });
  expect(panelMaterial("win32", "10.0.22621")).toHaveProperty("backgroundMaterial", "acrylic");
  expect(panelMaterial("win32", "10.0.19045")).not.toHaveProperty("backgroundMaterial");
  expect(panelMaterial("linux", "6.1")).not.toHaveProperty("vibrancy");
  expect(panelMaterial("darwin", "25")).toHaveProperty("vibrancy", "popover");
});

test("the mark starts at the tray and lands on the face even when the panel hits the screen edge", async () => {
  const { markFrame } = await import("../../../packages/app-release/src/menu-motion");
  for (const x of [-1450, -900, -474]) {
    const icon = { x, y: -300, width: 24, height: 24 };
    const target = panelTarget(icon, { x: -1450, y: -276, width: 1000, height: 720 }, 190);
    const first = markFrame(icon, target, 0);
    const last = markFrame(icon, target, 1);
    expect([first.x + 9, first.y + 9]).toEqual([x + 12, -288]);
    expect([last.x + 17, last.y + 17]).toEqual([target.x + 170, target.y + 25]);
    expect(last.opacity).toBe(0);
  }
});

test("every mount of a waiting card gets its height, with growth slack local to that frame", async () => {
  const { CardFrameHeights } = await import("../src/main/press");
  const heights = new CardFrameHeights();
  expect(heights.report("conversation", 320)).toBe(320);
  for (const mount of ["first", "second", "third"]) {
    expect(heights.report(mount, 262)).toBe(262);
    expect(heights.report(mount, 263)).toBeUndefined();
    expect(heights.report(mount, 280)).toBe(280);
  }
  expect(heights.report("conversation", 319)).toBeUndefined();
});
