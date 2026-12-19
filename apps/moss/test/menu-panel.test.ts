import { expect, test } from "bun:test";
import { botPixels, currentBot, needsAttention } from "../src/main/bot-item";
import { panelFrame, panelTarget } from "../src/main/menu-motion";

const bots = ["A", "B"].map(name => ({ name, id: name, mood: "idle" as const, unread: false }));
const item = { x: 440, y: 0, width: 24, height: 24 };
const area = { x: 0, y: 24, width: 900, height: 600 };

test("the item shows the current bot and falls back when it goes away", () => {
  expect(currentBot(bots, "B")).toBe(bots[1]);
  expect(currentBot(bots, "missing")).toBe(bots[0]);
  expect(botPixels({ ...bots[0]!, face: { shape: "ball" } }, false, false))
    .not.toEqual(botPixels({ ...bots[0]!, face: { shape: "tile" } }, false, false));
});

test("an unread reply or a waiting card lights the dot", () => {
  expect(needsAttention(bots, false)).toBe(false);
  expect(needsAttention([{ ...bots[0]!, unread: true }], false)).toBe(true);
  expect(needsAttention(bots, true)).toBe(true);
  expect(botPixels(bots[0], true, false)[(48 * 17 + 41) * 4 + 3]).toBe(255);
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
