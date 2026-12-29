// Whether some bytes are a small still picture (PNG, JPEG or WebP), by their own header and never by a name or a type somebody states: for a picture
// that comes from outside, a plugin's files or a connector's address. An SVG is never one.
/** The most an icon's file may be. */
export const ICON_MAX_BYTES = 256 * 1024;
/** The most an icon may be, each way, in pixels (the ruling: an icon needs no more). */
export const ICON_MAX_SIDE = 1024;

export type RasterType = "image/png" | "image/jpeg" | "image/webp";

/** Pictures in one user.send, also read in the desktop app's sandboxed preload. The byte limits still apply. */
export const USER_SEND_PICTURES_MAX = 8;

/** The picture type of `bytes` by their first bytes: PNG, JPEG or WebP; undefined for anything else. */
export function rasterType(bytes: Uint8Array): RasterType | undefined {
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
  return undefined;
}

/** What a JPEG's tag (EXIF 0x0112) says: 2 to 8, that its pixels lie turned or mirrored; 1, that they don't, as one that says nothing. */
export function jpegTurn(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    const length = (b[at + 2]! << 8) | b[at + 3]!;
    if (marker === 0xd9 || marker === 0xda || length < 2) return 1;
    if (marker === 0xe1 && ascii(b, at + 4, 6) === "Exif\0\0") return turnIn(b.subarray(at + 10, at + 2 + length));
    at += 2 + length;
  }
  return 1;
}

function turnIn(tiff: Uint8Array): number {
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (tiff.length < 8 || (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d))) return 1;
  const v = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const first = v.getUint32(4, little);
  if (first + 2 > tiff.length) return 1;
  for (let i = 0, n = v.getUint16(first, little); i < n; i++) {
    const at = first + 2 + i * 12;
    if (at + 12 > tiff.length) return 1;
    if (v.getUint16(at, little) !== 0x0112) continue;
    const turn = v.getUint16(at + 8, little);
    return turn >= 2 && turn <= 8 ? turn : 1;
  }
  return 1;
}

function ascii(b: Uint8Array, at: number, n: number): string {
  let s = "";
  for (let i = at; i < at + n && i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}
const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) + b[at + 1]!;
const le16 = (b: Uint8Array, at: number) => b[at]! + (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number) => b[at]! + (b[at + 1]! << 8) + (b[at + 2]! << 16);
const le32 = (b: Uint8Array, at: number) => (b[at]! + (b[at + 1]! << 8) + (b[at + 2]! << 16) + (b[at + 3]! << 24)) >>> 0;

/** A picture's size from its own header, and whether it moves; undefined for a header that can't be read. */
export interface PictureInfo { width: number; height: number; animated: boolean }

/** PNG: the `IHDR` first, then every chunk before the image data for `acTL` (an animated PNG). */
function pngInfo(b: Uint8Array): PictureInfo | undefined {
  if (b.length < 33 || ascii(b, 12, 4) !== "IHDR" || be32(b, 8) !== 13) return undefined;
  const width = be32(b, 16);
  const height = be32(b, 20);
  let animated = false;
  for (let at = 8; at + 8 <= b.length;) {
    const len = be32(b, at);
    const type = ascii(b, at + 4, 4);
    if (type === "acTL") animated = true;
    if (type === "IDAT" || type === "IEND") break;
    const next = at + 12 + len;
    if (len > b.length || next <= at) return undefined;
    at = next;
  }
  return { width, height, animated };
}

/** JPEG: the segments walked from the start to the first frame header (SOF0–SOF15 but DHT, JPG and DAC); none before
 *  the scan is no size. */
function jpegInfo(b: Uint8Array): PictureInfo | undefined {
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return undefined;
    let marker = b[at + 1]!;
    // Fill bytes before a marker.
    while (marker === 0xff && at + 2 < b.length) {
      at++;
      marker = b[at + 1]!;
    }
    // Markers with no length: TEM and RST0–RST7.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined; // the end, or the scan, before a frame header
    if (at + 4 > b.length) return undefined;
    const len = be16(b, at + 2);
    if (len < 2) return undefined;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (at + 9 > b.length) return undefined;
      return { height: be16(b, at + 5), width: be16(b, at + 7), animated: false };
    }
    at += 2 + len;
  }
  return undefined;
}

/** WebP: a simple file's `VP8 ` or `VP8L` frame; an extended one's `VP8X` canvas and animation flag, and any frame in
 *  it (an `ANIM` or `ANMF` chunk is animation too). */
function webpInfo(b: Uint8Array): PictureInfo | undefined {
  const frame = (at: number, type: string): { width: number; height: number } | undefined => {
    const d = at + 8;
    if (type === "VP8 ") {
      if (d + 10 > b.length || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return undefined;
      return { width: le16(b, d + 6) & 0x3fff, height: le16(b, d + 8) & 0x3fff };
    }
    if (type === "VP8L") {
      if (d + 5 > b.length || b[d] !== 0x2f) return undefined;
      const bits = le32(b, d + 1);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    return undefined;
  };
  const first = ascii(b, 12, 4);
  if (first === "VP8 " || first === "VP8L") {
    const f = frame(12, first);
    return f === undefined ? undefined : { ...f, animated: false };
  }
  if (first !== "VP8X") return undefined;
  if (b.length < 30) return undefined;
  const flags = b[20]!;
  let width = le24(b, 24) + 1;
  let height = le24(b, 27) + 1;
  let animated = (flags & 0x02) !== 0;
  // The chunks after it: a frame larger than the canvas counts at its own size; any animation chunk moves.
  for (let at = 12 + 8 + le32(b, 16) + (le32(b, 16) & 1); at + 8 <= b.length;) {
    const type = ascii(b, at, 4);
    const len = le32(b, at + 4);
    if (type === "ANIM" || type === "ANMF") animated = true;
    if (type === "VP8 " || type === "VP8L") {
      const f = frame(at, type);
      if (f === undefined) return undefined;
      width = Math.max(width, f.width);
      height = Math.max(height, f.height);
    }
    const next = at + 8 + len + (len & 1);
    if (next <= at) return undefined;
    at = next;
  }
  return { width, height, animated };
}

/** A picture's size and motion, read from its header. */
export function pictureInfo(bytes: Uint8Array, type: RasterType): PictureInfo | undefined {
  return type === "image/png" ? pngInfo(bytes) : type === "image/jpeg" ? jpegInfo(bytes) : webpInfo(bytes);
}

/** Whether a picture may be shown: a size it states, 1 to ICON_MAX_SIDE each way, and still. */
export function pictureAllowed(bytes: Uint8Array): RasterType | undefined {
  const type = rasterType(bytes);
  if (type === undefined) return undefined;
  const info = pictureInfo(bytes, type);
  if (info === undefined || info.animated) return undefined;
  if (info.width < 1 || info.height < 1 || info.width > ICON_MAX_SIDE || info.height > ICON_MAX_SIDE) return undefined;
  return type;
}
