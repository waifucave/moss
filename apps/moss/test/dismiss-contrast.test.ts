import { expect, test } from "bun:test";
import { dismissContrast } from "../scripts/dismiss-contrast";

test("the red notification's Dismiss measurement reads the captured colours at double scale and ignores single pixels", () => {
  const width = 400, height = 100, data = Buffer.alloc(width * height * 4);
  const box = { x: 10, y: 5, width: 180, height: 36, viewport: 200 };
  const image = { getSize: () => ({ width, height }), toBitmap: () => data };
  for (const [ground, ink, expected] of [[0xedd3d2, 0xb02018, 4.843], [0x472825, 0xffa69e, 7.008]] as const) {
    for (let i = 0; i < data.length; i += 4) data.writeUInt32LE(ground, i);
    expect(dismissContrast(image, box)).toBeUndefined();
    for (let x = 180; x < 220; x++) data.writeUInt32LE(ink, (width * 50 + x) * 4);
    data.writeUInt32LE(0, width * 50 * 4 + 800);
    expect(dismissContrast(image, box)?.ratio).toBeCloseTo(expected, 2);
  }
});
