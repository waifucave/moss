// A small JPEG of a picture file, made by the runtime's own decoder (`Bun.Image`, part of the engine on every system): what a preview
// is made with where there is no `sips` (Linux, Windows). PNG, JPEG, WebP, GIF (its first frame) and BMP are read everywhere; TIFF, HEIC
// and AVIF only where the system brings their codec (Windows; Linux has none), and such a picture then has no preview.
import { inflateSync } from "node:zlib";

/** One picture is decoded at a time: a large one takes hundreds of megabytes while it is open. */
let last: Promise<unknown> = Promise.resolve();
export function oneAtATime<T>(make: () => Promise<T>): Promise<T> {
  const next = last.then(make, make);
  last = next.catch(() => undefined);
  return next;
}

/** Whether a PNG has see-through pixels to give a ground: an 8-bit one with an alpha channel. */
const hasAlpha = (png: Uint8Array): boolean => png[24] === 8 && (png[25] === 6 || png[25] === 4);

/** An 8-bit PNG with alpha, laid on white, as a 24-bit BMP. JPEG has no see-through, and the decoder would turn it black; `sips` gives white. */
export function onWhite(png: Uint8Array): Uint8Array | undefined {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = v.getUint32(16), height = v.getUint32(20), bpp = png[25] === 6 ? 4 : 2;
  if (!hasAlpha(png) || png[28] !== 0) return undefined;
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= png.length;) {
    const len = v.getUint32(at);
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) return undefined;
  const row = Math.ceil((width * 3) / 4) * 4;
  const bmp = Buffer.alloc(54 + row * height);
  bmp.write("BM", 0, "latin1");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  let above = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0, b = above[i]!, c = i >= bpp ? above[i - bpp]! : 0;
      if (filter === 1) line[i] = line[i]! + a;
      else if (filter === 2) line[i] = line[i]! + b;
      else if (filter === 3) line[i] = line[i]! + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        line[i] = line[i]! + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
    }
    for (let x = 0; x < width; x++) {
      const at = x * bpp, alpha = line[at + bpp - 1]! / 255, to = 54 + (height - 1 - y) * row + x * 3;
      for (let k = 0; k < 3; k++) bmp[to + k] = Math.round(line[bpp === 4 ? at + 2 - k : at]! * alpha + 255 * (1 - alpha));
    }
    above = line;
  }
  return bmp;
}

/** The picture shrunk to `side` on its longest side, JPEG, at most `maxBytes`; undefined when it can't be read or doesn't fit. */
export function shrinkPicture(realPath: string, limits: { side: number; maxBytes: number; maxPixels: number }): Promise<Uint8Array | undefined> {
  return oneAtATime(async () => {
    const small = await new Bun.Image(realPath, { maxPixels: limits.maxPixels }).resize(limits.side, limits.side, { fit: "inside", withoutEnlargement: true }).png().bytes();
    const ground = hasAlpha(small) ? onWhite(small) ?? small : small;
    for (const quality of [70, 45, 25]) {
      const bytes = await new Bun.Image(ground).jpeg({ quality }).bytes();
      if (bytes.length <= limits.maxBytes) return bytes;
    }
    return undefined;
  });
}
