import { expect, test } from "bun:test";
import { cellsOf, shapeGrid, SHAPE_CELLS } from "../src/ui/drawn-shape";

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
