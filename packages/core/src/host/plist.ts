// A string from the top dictionary of a binary property list (`bplist00`, what Xcode writes for an app's Info.plist), read
// in this process: the engine's start asked `plutil` for it, a child process on the event loop that a busy Mac took seconds
// to answer. Only what an Info.plist's version needs: the trailer, the offset table, a dictionary, ASCII and UTF-16 strings.
// Anything else, or anything out of bounds, is undefined (the caller then treats the bundle as unreadable, as before).

const HEADER = "bplist00";
const TRAILER_BYTES = 32;
/** More objects than any Info.plist holds: a file claiming more is not read. */
const MAX_OBJECTS = 1_000_000;

/** The string value under `key` in the top dictionary of the binary plist `buf`, or undefined. */
export function binaryPlistString(buf: Uint8Array, key: string): string | undefined {
  try {
    return read(buf, key);
  } catch {
    return undefined;
  }
}

function read(buf: Uint8Array, key: string): string | undefined {
  if (buf.length < HEADER.length + TRAILER_BYTES) return undefined;
  if (Buffer.from(buf.subarray(0, HEADER.length)).toString("latin1") !== HEADER) return undefined;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const t = buf.length - TRAILER_BYTES;
  const offsetSize = buf[t + 6]!;
  const refSize = buf[t + 7]!;
  const objects = uint(view, t + 8, 8);
  const top = uint(view, t + 16, 8);
  const tableAt = uint(view, t + 24, 8);
  if (![1, 2, 4, 8].includes(offsetSize) || ![1, 2, 4, 8].includes(refSize)) return undefined;
  if (objects === undefined || top === undefined || tableAt === undefined || objects > MAX_OBJECTS || top >= objects) return undefined;
  if (tableAt + objects * offsetSize > t) return undefined;
  const offsetOf = (ref: number): number | undefined => (ref < objects ? uint(view, tableAt + ref * offsetSize, offsetSize) : undefined);

  const topAt = offsetOf(top);
  if (topAt === undefined || topAt >= t) return undefined;
  const marker = buf[topAt]!;
  if (marker >> 4 !== 0xd) return undefined;
  const count = lengthAt(view, buf, topAt, t);
  if (count === undefined) return undefined;
  const keysAt = count.next;
  const valuesAt = keysAt + count.n * refSize;
  if (valuesAt + count.n * refSize > t) return undefined;
  for (let i = 0; i < count.n; i++) {
    const k = uint(view, keysAt + i * refSize, refSize);
    if (k === undefined) return undefined;
    const kAt = offsetOf(k);
    if (kAt === undefined || stringAt(view, buf, kAt, t) !== key) continue;
    const v = uint(view, valuesAt + i * refSize, refSize);
    const vAt = v === undefined ? undefined : offsetOf(v);
    return vAt === undefined ? undefined : stringAt(view, buf, vAt, t);
  }
  return undefined;
}

/** A big-endian unsigned integer of `size` bytes at `at`, or undefined past the end or past a safe integer. */
function uint(view: DataView, at: number, size: number): number | undefined {
  if (at < 0 || at + size > view.byteLength) return undefined;
  let n = 0;
  for (let i = 0; i < size; i++) n = n * 256 + view.getUint8(at + i);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** An object's count (the marker's low nibble, or the int object after it when that is 0xF) and where its content starts. */
function lengthAt(view: DataView, buf: Uint8Array, at: number, end: number): { n: number; next: number } | undefined {
  const low = buf[at]! & 0x0f;
  if (low !== 0x0f) return { n: low, next: at + 1 };
  const intMarker = buf[at + 1];
  if (intMarker === undefined || intMarker >> 4 !== 0x1) return undefined;
  const size = 1 << (intMarker & 0x0f);
  if (size > 8 || at + 2 + size > end) return undefined;
  const n = uint(view, at + 2, size);
  return n === undefined ? undefined : { n, next: at + 2 + size };
}

/** The ASCII or UTF-16 string object at `at`, or undefined for any other object. */
function stringAt(view: DataView, buf: Uint8Array, at: number, end: number): string | undefined {
  if (at >= end) return undefined;
  const type = buf[at]! >> 4;
  if (type !== 0x5 && type !== 0x6) return undefined;
  const len = lengthAt(view, buf, at, end);
  if (len === undefined) return undefined;
  const bytes = type === 0x5 ? len.n : len.n * 2;
  if (len.next + bytes > end) return undefined;
  if (type === 0x5) return Buffer.from(buf.subarray(len.next, len.next + bytes)).toString("latin1");
  let out = "";
  for (let i = 0; i < len.n; i++) out += String.fromCharCode(view.getUint16(len.next + i * 2, false));
  return out;
}
