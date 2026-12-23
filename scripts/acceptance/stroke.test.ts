// What the stroke row (creative-step.ts, stroke.ts) takes for the stroke that was drawn, and what it doesn't.
import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { inkOf, strayFrom } from "./stroke";

const way = Array.from({ length: 21 }, (_, i) => [300 + i * 9, 400 - i * 3] as [number, number]);

test("the way that was given passes at any scale and either way up; one point anywhere else does not", () => {
  expect(strayFrom(way)).toBeUndefined();
  expect(strayFrom(way.map(([x, y]) => [x * 0.75, 90 - y * 0.75]))).toBeUndefined();
  expect(strayFrom([...way.slice(0, 11), [120, 120], ...way.slice(11)])).toContain("beside it: 120.0, 120.0");
  expect(strayFrom([...way, [120, 120]])).toContain("down for each step across");
  expect(strayFrom([way[0]!])).toBe("only 1 point(s)");
  expect(strayFrom([])).toBe("only 0 point(s)");
});

test("the points of a PDF's freehand mark are read from its file", () => {
  expect(inkOf(new TextEncoder().encode("5 0 obj\n<</Type/Annot/Subtype/Ink/InkList [[1 2.5 3 4 5 -6]]/C[0 0 0]>>\nendobj"))).toEqual([[1, 2.5], [3, 4], [5, -6]]);
  expect(inkOf(new TextEncoder().encode("%PDF-1.4"))).toEqual([]);
  const packed = deflateSync(Buffer.from("7 0 <</Subtype/Ink/InkList[[10 20 30 40.5]]>>"));
  expect(inkOf(Buffer.concat([Buffer.from("%PDF-1.7\n4 0 obj\n<</Length 3>>\nstream\nabc\nendstream\nendobj\n6 0 obj\n<</Type/ObjStm/Filter/FlateDecode>>\nstream\n"), packed, Buffer.from("\nendstream\nendobj")]))).toEqual([[10, 20], [30, 40.5]]);
});
