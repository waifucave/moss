// The small JPEG of a picture made by the runtime's own decoder, as on every system without `sips`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shrinkPicture } from "../picture-shrink";
import { headerDimensions } from "../reply-files";

let dir = "";
/** A picture of `width` x `height`: its left half red, its right half see-through where the kind can be. */
async function source(width: number, height: number): Promise<Uint8Array> {
  const row = width * 4;
  const bmp = Buffer.alloc(14 + 108 + row * height);
  bmp.write("BM", 0, "latin1");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(122, 10);
  bmp.writeUInt32LE(108, 14); // BITMAPV4HEADER: with an alpha mask
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(32, 28);
  bmp.writeUInt32LE(3, 30);
  bmp.writeUInt32LE(0x00ff0000, 54);
  bmp.writeUInt32LE(0x0000ff00, 58);
  bmp.writeUInt32LE(0x000000ff, 62);
  bmp.writeUInt32LE(0xff000000, 66);
  for (let y = 0; y < height; y++) for (let x = 0; x < width / 2; x++) bmp.writeUInt32LE(0xffd03020, 122 + y * row + x * 4);
  return bmp;
}
beforeAll(async () => {
  Bun.Image.backend = "bun";
  dir = mkdtempSync(join(tmpdir(), "moss-shrink-"));
  const from = await source(1200, 800);
  writeFileSync(join(dir, "a.png"), await new Bun.Image(from).png().bytes());
  writeFileSync(join(dir, "a.webp"), await new Bun.Image(from).webp({ lossless: true }).bytes());
  writeFileSync(join(dir, "a.jpg"), await new Bun.Image(from).jpeg().bytes());
  writeFileSync(join(dir, "a.bmp"), from);
  writeFileSync(join(dir, "words.png"), "not a picture");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const limits = { side: 480, maxBytes: 32 * 1024, maxPixels: 100_000_000 };
/** The colour at a place of a JPEG, through a BMP-free way: shrunk to one pixel of that half. */
async function pixels(jpeg: Uint8Array): Promise<{ left: number[]; right: number[] }> {
  const png = await new Bun.Image(jpeg).resize(2, 1, { filter: "box" }).png({ compressionLevel: 0 }).bytes();
  const { inflateSync } = await import("node:zlib");
  const at = Buffer.from(png).indexOf("IDAT");
  const len = Buffer.from(png).readUInt32BE(at - 4);
  const raw = inflateSync(png.subarray(at + 4, at + 4 + len));
  const bpp = (raw.length - 1) / 2;
  const left = [...raw.subarray(1, 4)], right = [...raw.subarray(1 + bpp, 4 + bpp)];
  return { left, right: raw[0] === 1 ? right.map((v, i) => (v + left[i]!) & 255) : right };
}

describe("a picture shrunk by the runtime", () => {
  for (const kind of ["png", "webp", "jpg", "bmp"]) {
    test(`${kind}: longest side 480, JPEG, within its bytes`, async () => {
      const out = (await shrinkPicture(join(dir, `a.${kind}`), limits))!;
      expect([...out.subarray(0, 2)]).toEqual([0xff, 0xd8]);
      expect(headerDimensions(out)).toEqual({ width: 480, height: 320 });
      expect(out.length).toBeLessThanOrEqual(limits.maxBytes);
      expect((await pixels(out)).left[0]!).toBeGreaterThan(180);
    });
  }

  test("what is see-through lies on white", async () => {
    const { left, right } = await pixels((await shrinkPicture(join(dir, "a.png"), limits))!);
    expect(Math.min(...right)).toBeGreaterThan(235);
    expect(left[2]!).toBeLessThan(90);
  });

  test("a small one stays its size; one over the pixel limit, one that fits no quality and a file that is no picture give none", async () => {
    expect(headerDimensions((await shrinkPicture(join(dir, "a.png"), { ...limits, side: 4000, maxBytes: 200_000 }))!)).toEqual({ width: 1200, height: 800 });
    await expect(shrinkPicture(join(dir, "a.png"), { ...limits, maxPixels: 1000 })).rejects.toThrow();
    expect(await shrinkPicture(join(dir, "a.png"), { ...limits, maxBytes: 100 })).toBeUndefined();
    await expect(shrinkPicture(join(dir, "words.png"), limits)).rejects.toThrow();
  });
});
