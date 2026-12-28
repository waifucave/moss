// An invented view as a PNG, for pictures of a conversation: a sky, a sun and two hills, in a colour of its own.
import { deflateSync } from "node:zlib";

const crcs = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array): number => { let c = 0xffffffff; for (const x of b) c = crcs[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}
function rgb(hue: number, saturation: number, value: number): number[] {
  return [5, 3, 1].map((n) => { const k = (n + hue / 60) % 6; return Math.round(255 * value * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)))); });
}

export function drawnView(n: number, width: number, height: number): string {
  const hue = (n * 61) % 360, sky = rgb(hue, 0.28, 0.97), far = rgb(hue, 0.55, 0.75), near = rgb(hue, 0.55, 0.55), sun = [255, 255, 255], r = Math.min(width, height) * 0.09;
  const rows = Buffer.alloc(height * (1 + width * 3));
  const under = (x: number, y: number, from: number): boolean => ((x / width - (1.15 - from)) / 0.95) ** 2 + ((y / height - from - 0.5) / 0.5) ** 2 < 1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const c = under(x, y, 0.72) ? near : under(x, y, 0.55) ? far : (x - width * 0.7) ** 2 + (y - height * 0.28) ** 2 < r * r ? sun : sky;
    rows.set(c, y * (1 + width * 3) + 1 + x * 3);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array())]).toString("base64");
}
