import { expect, test } from "bun:test";
import { cellsOf, shapeGrid, shapeHolds, SHAPE_CELLS } from "../src/ui/drawn-shape";

test("a frame is cut in near square cells, the most along its longer side", () => {
  expect(shapeGrid(640, 320)).toEqual({ columns: SHAPE_CELLS, rows: SHAPE_CELLS / 2 });
  expect(shapeGrid(100, 400)).toEqual({ columns: SHAPE_CELLS / 4, rows: SHAPE_CELLS });
  expect(shapeGrid(0, 0)).toEqual({ columns: 1, rows: 1 });
});

test("a cell counts when anything in it is drawn, a thin line too; what is nearly clear doesn't", () => {
  const fine = 2, columns = 3, rows = 1, rgba = new Uint8ClampedArray(columns * fine * rows * fine * 4);
  const alpha = (x: number, y: number, a: number) => { rgba[(y * columns * fine + x) * 4 + 3] = a; };
  alpha(1, 1, 255); // one pixel of the first cell
  alpha(4, 0, 10); // a breath in the third
  expect(cellsOf(rgba, columns, rows, fine)).toBe("100");
});

test("a figure that breathes or drops a leaf still stands as it was said; an arm that is raised, one that went, or another frame doesn't", () => {
  const columns = 12, rows = 8;
  const shape = (drawn: (c: number, r: number) => boolean) => ({ columns, rows, cells: Array.from({ length: columns * rows }, (_, i) => (drawn(i % columns, Math.floor(i / columns)) ? "1" : "0")).join("") });
  const body = (c: number, r: number) => c >= 4 && c <= 6 && r >= 3, said = shape(body);
  expect(shapeHolds(undefined, said)).toBe(false);
  expect(shapeHolds(said, shape(body))).toBe(true);
  expect(shapeHolds(said, shape((c, r) => c >= 3 && c <= 6 && r >= 2))).toBe(true); // a cell wider and higher
  expect(shapeHolds(said, shape((c, r) => body(c, r) || (r === 0 && (c === 0 || c === 9))))).toBe(true); // two drops in the air
  expect(shapeHolds(said, shape((c, r) => body(c, r) || (r === 3 && c > 6)))).toBe(false); // an arm
  expect(shapeHolds(shape((c, r) => body(c, r) || (r === 3 && c > 6)), said)).toBe(false); // and down again
  expect(shapeHolds(said, { ...shape(body), columns: 8, rows: 12 })).toBe(false);
  // Slow steps add up against what was SAID, never against the last one looked at.
  expect([1, 2].map((d) => shapeHolds(said, shape((c, r) => c >= 4 + d && c <= 6 + d && r >= 3)))).toEqual([true, false]);
});
