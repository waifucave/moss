// The picture of a page beside the conversation: the browser's drawing laid over the window's at its place, and how much of a drawing has the page's colour.
import { expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { BAND, laidOver, shareOf } from "./agent-terminal-step";
import { readPng } from "./ui-steps";

/** A picture of one colour, RGBA as a capture gives it. (The reader looks at no checksum.) */
function plain(width: number, height: number, [r, g, b]: readonly number[]): Buffer {
  const chunk = (kind: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(kind, "latin1"), data, Buffer.alloc(4)]); };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r!, g!, b!, 255]).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

test("the drawing stands at its place, also on a display of two pixels a point; the window stays round it", () => {
  const { rows, width, height } = readPng(laidOver(plain(200, 100, [255, 255, 255]), 100, plain(20, 10, BAND), { x: 40, y: 10, width: 20, height: 10 }));
  const at = (x: number, y: number) => [...rows[y]!.subarray(x * 3, x * 3 + 3)];
  expect([width, height]).toEqual([200, 100]);
  expect([at(80, 20), at(119, 39)]).toEqual([[...BAND], [...BAND]]);
  expect([at(79, 20), at(120, 39), at(80, 19), at(119, 40)]).toEqual(Array.from({ length: 4 }, () => [255, 255, 255]));
});

test("a drawing with the page's colour has it; one of MOSS's own ground, light or dark, has none", () => {
  expect([shareOf(plain(40, 40, BAND)), shareOf(plain(40, 40, [230, 230, 230])), shareOf(plain(40, 40, [30, 30, 30]))]).toEqual([1, 0, 0]);
});
