// A workbench product theme needs a web font. Build a single, private-use WOFF directly
// from MOSS's paths, without a font installation, outline assets or an icon dependency.
// https://www.w3.org/TR/WOFF/ and https://learn.microsoft.com/typography/opentype/spec/
import { deflateSync } from "node:zlib";
import { outline, type Contour } from "../icon-contours";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };

export type Icon = keyof typeof art.paths;
export const FIRST = 0xe000;
const EM = 2048;
const TOP = 1792;
const BOTTOM = TOP - EM;
type Point = [number, number];
const { PI, sin, cos, atan2, round } = Math;

// On an open contour one rail rounds the far end and continues along the other.
// For a closed shape the two rails have opposite winding, leaving the middle open.
// At an inside corner the two strips overlap, as they do at a cross or T joint.
function stroke({ points, closed }: Contour): Point[][] {
  const scale = EM / art.grid;
  const r = art.stroke * 0.5;
  function rail(line: Point[]): Point[] {
    const n = line.length;
    const out: Point[] = [];
    const direction = (i: number) => {
      const [x, y] = line[(i + n) % n]!, [toX, toY] = line[(i + n + 1) % n]!;
      return atan2(toY - y, toX - x) - PI / 2;
    };
    for (let i = 0; i < n; i++) {
      const [cx, cy] = line[i]!;
      const start = i === 0 && !closed ? direction(0) : direction(i - 1);
      const turn = direction(i) - start;
      const sweep = !closed && i === n - 1 ? PI : atan2(sin(turn), cos(turn));
      const steps = sweep === 0 ? 0 : Math.max(1, Math.ceil(sweep * 8 / PI));
      for (let j = 0; j <= steps; j++) {
        const a = start + (steps ? sweep * j / steps : 0);
        const x = round((cx + r * cos(a)) * scale);
        const y = TOP - round((cy + r * sin(a)) * scale);
        const last = out.at(-1);
        if (!last || last[0] !== x || last[1] !== y) out.push([x, y]);
      }
    }
    return out;
  }
  const front = rail(points), back = rail([...points].reverse());
  return closed ? [front, back] : [front.concat(back)];
}

function shorts(...values: number[]) {
  const out = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => out.writeUInt16BE(v & 0xffff, i * 2));
  return out;
}
function longs(...values: number[]) {
  const out = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => out.writeUInt32BE(v >>> 0, i * 4));
  return out;
}
const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc(-b.length & 3)]);
const checksum = (b: Buffer) => {
  let n = 0;
  for (let i = 0; i < b.length; i += 4) n = (n + b.readUInt32BE(i)) >>> 0;
  return n;
};

function glyph(id: Icon) {
  const contours = outline(art.paths[id]).flatMap(stroke);
  const pts = contours.flat();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const left = Math.min(...xs), right = Math.max(...xs);
  const bottom = Math.min(...ys), top = Math.max(...ys);
  if (!pts.length || left < 0 || right > EM || top > TOP || bottom < BOTTOM) throw new Error("Clipped editor icon " + id);
  const delta = (a: number[]) => shorts(...a.map((p, i) => p - (a[i - 1] ?? 0)));
  const flags = Buffer.alloc(pts.length, 1); // all vertices on the curve
  flags[0] = 0x41; // OVERLAP_SIMPLE on the first flag
  let end = -1;
  const data = pad(Buffer.concat([
    shorts(contours.length, left, bottom, right, top),
    shorts(...contours.map(c => end += c.length)), shorts(0),
    flags, delta(xs), delta(ys),
  ]));
  return { data, left, right, bottom, top, points: pts.length, contours: contours.length };
}

function names() {
  const records = ["MOSS Controls", "Regular", "MOSS Controls Regular 1.0", "MOSS Controls Regular", "Version 1.0", "MOSSControls-Regular"];
  const strings = records.map(name => Buffer.from(name, "utf16le").swap16());
  let offset = 0;
  const entries = strings.map((s, i) => {
    const entry = shorts(3, 1, 0x409, i + 1, s.length, offset);
    offset += s.length;
    return entry;
  });
  return Buffer.concat([shorts(0, entries.length, 6 + 12 * entries.length), ...entries, ...strings]);
}

// Contiguous character codes share one format 4 cmap segment. The reserved .notdef
// at index zero has no contours. No kerning, substitutions or hint instructions.
function tables(ids: readonly Icon[]): Record<string, Buffer> {
  const count = ids.length + 1, last = FIRST + count - 2;
  if (!ids.length || last > 0xf8ff || new Set(ids).size !== ids.length) throw new Error("Expected unique private-use glyphs");
  const glyphs = ids.map(glyph);
  type Metric = Exclude<keyof ReturnType<typeof glyph>, "data">;
  const min = (f: Metric) => Math.min(...glyphs.map(g => g[f]));
  const max = (f: Metric) => Math.max(...glyphs.map(g => g[f]));
  const box = shorts(min("left"), min("bottom"), max("right"), max("top"));
  let offset = 0;
  const date = longs(0, 0xe16e7a00); // constant for reproducible builds
  const metrics = Buffer.alloc(96); // OS/2 version 4, regular, normal width, Unicode PUA
  shorts(4, EM, 400, 5, 0).copy(metrics);
  longs(1 << (60 - 32)).copy(metrics, 46);
  metrics.write("MOSS", 58);
  shorts(0xc0, FIRST, last, TOP, BOTTOM, 0, TOP, -BOTTOM).copy(metrics, 62);
  shorts(EM / 2, TOP, 0, FIRST, 1).copy(metrics, 86);
  return {
    "OS/2": metrics,
    cmap: Buffer.concat([
      shorts(0, 1, 3, 1), longs(12),
      shorts(4, 32, 0, 4, 4, 1, 0, last, 0xffff, 0, FIRST, 0xffff, 1 - FIRST, 1, 0, 0),
    ]),
    glyf: Buffer.concat(glyphs.map(g => g.data)),
    head: Buffer.concat([longs(0x10000, 0x10000, 0, 0x5f0f3cf5), shorts(3, EM), date, date, box, shorts(0, 8, 2, 1, 0)]),
    hhea: Buffer.concat([longs(0x10000), shorts(TOP, BOTTOM, 0, EM, 0, EM - max("right"), max("right"), 1, 0, 0, 0, 0, 0, 0, 0, count)]),
    hmtx: Buffer.concat([shorts(EM, 0), ...glyphs.map(g => shorts(EM, g.left))]),
    loca: longs(0, 0, ...glyphs.map(g => offset += g.data.length)),
    maxp: Buffer.concat([longs(0x10000), shorts(count, max("points"), max("contours"), 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: names(),
    post: Buffer.concat([longs(0x30000, 0), shorts(-96, 80), longs(1, 0, 0, 0, 0)]),
  };
}

// Reconstruct the uncompressed sfnt directory for checkSumAdjustment, then store
// each table in the WOFF directory, compressed only if it actually gets smaller.
export function editorFont(ids: readonly Icon[]) {
  const sources = tables(ids);
  const tags = Object.keys(sources).sort();
  const n = tags.length, k = Math.floor(Math.log2(n)), range = 16 << k;
  let sfntSize = 12 + 16 * n;
  let total = checksum(Buffer.concat([longs(0x10000), shorts(n, range, k, 16 * n - range)]));
  const rows = tags.map(tag => {
    const data = sources[tag]!;
    const padded = pad(data);
    const sum = checksum(padded);
    total += sum + checksum(Buffer.concat([Buffer.from(tag), longs(sum, sfntSize, data.length)]));
    sfntSize += padded.length;
    return { tag, data, sum };
  });
  sources["head"]!.writeUInt32BE((0xb1b0afba - total) >>> 0, 8);
  let length = 44 + 20 * n;
  const contents: Buffer[] = [];
  const directory = rows.map(({ tag, data, sum }) => {
    const compressed = deflateSync(data);
    const raw = compressed.length < data.length ? compressed : data;
    const entry = Buffer.concat([Buffer.from(tag), longs(length, raw.length, data.length, sum)]);
    const stored = pad(raw);
    length += stored.length;
    contents.push(stored);
    return entry;
  });
  return Buffer.concat([
    Buffer.from("wOFF"), longs(0x10000, length), shorts(n, 0), longs(sfntSize), shorts(1, 0), longs(0, 0, 0, 0, 0),
    ...directory, ...contents,
  ]);
}
