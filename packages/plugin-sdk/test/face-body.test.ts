// Faces that stand in one column (`FaceCanvas`'s `body`): every bot is as long as asked at its longest side, whatever its shape, and its
// canvas has room for all of it.
import { describe, expect, test } from "bun:test";
import { FRAME, SHAPES, fitBody, makeBot } from "../src/ui/faces";

describe("a face drawn as long as asked", () => {
  test("holds for every shape, by its name or by pinned traits, with its eyes drawn for that size", () => {
    for (const shape of SHAPES) for (const name of ["Luna", "Fig", "Marlow"]) {
      const { scale, eyesAt } = fitBody(name, { shape }, 48, 40), bot = makeBot(name, { shape });
      const long = (axis: 0 | 1) => { const v = bot.outline.map((p) => p[axis]!); return ((Math.max(...v) - Math.min(...v)) / 1000) * FRAME * 48 * scale; };
      expect(Math.max(long(0), long(1))).toBeCloseTo(40, 3);
      expect(Math.min(long(0), long(1))).toBeLessThan(40.001);
      expect(eyesAt).toBe(40);
    }
  });
});
