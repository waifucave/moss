// The limits a part that draws by itself keeps: a quarter of the time at most, never under 10 pictures a second.
import { expect, test } from "bun:test";
import { DRAW_FLOOR_FPS, DRAW_SCALE_MIN, DRAW_SHARE, DrawBudget, DrawMeter } from "../src/ui/draw-budget";

test("as many pictures as wanted while they are cheap, fewer when each costs more", () => {
  const b = new DrawBudget();
  expect(b.fps(60)).toBe(60);
  b.spent(2);
  expect(b.fps(60)).toBe(60);
  for (let i = 0; i < 100; i++) b.spent(10);
  expect(b.fps(60)).toBeCloseTo(25, 1);
  expect((b.fps(60) / 1000) * 10).toBeLessThanOrEqual(DRAW_SHARE + 0.001);
  expect(b.shrinks()).toBe(false);
});

test("never under 10 a second: from there on each picture gets smaller, down to a floor", () => {
  const b = new DrawBudget();
  let asked = 0;
  for (; b.scale === 1 && asked < 100; asked++) { b.spent(60); expect(b.fps(60)).toBeGreaterThanOrEqual(DRAW_FLOOR_FPS); b.shrinks(); }
  expect([asked, b.scale]).toEqual([20, 0.75]);
  for (let i = 0; i < 400; i++) { b.spent(60); b.shrinks(); }
  expect(b.scale).toBe(DRAW_SCALE_MIN);
  // (What is wanted slower than that stays as slow.)
  expect(b.fps(5)).toBe(5);
});

test("the graphics processor's time counts where the driver says it, the page's own where it doesn't", () => {
  let clock = 0;
  const costs: number[] = [], budget = { spent: (ms: number) => { costs.push(ms); } } as unknown as DrawBudget;
  const page = () => { clock += 3; };
  new DrawMeter(budget, () => clock).draw({ getContext: () => null } as never, page);
  expect(costs).toEqual([3]);
  const gl = {
    QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2, getExtension: () => ({ TIME_ELAPSED_EXT: 5, GPU_DISJOINT_EXT: 6 }), isContextLost: () => false, createQuery: () => ({}), deleteQuery: () => {},
    beginQuery: () => {}, endQuery: () => {}, getQueryParameter: (_q: unknown, k: number) => (k === 1 ? true : 12e6), getParameter: () => false,
  };
  const m = new DrawMeter(budget, () => clock);
  m.draw({ getContext: () => gl } as never, page);
  m.draw({ getContext: () => gl } as never, page);
  expect(costs).toEqual([3, 12]);
  // A library that measures it by itself says it: no second measuring is begun in its context.
  const own = new DrawMeter(budget, () => clock, () => 7);
  own.draw({ getContext: () => { throw new Error("asked"); } } as never, page);
  expect(costs).toEqual([3, 12, 7]);
});
