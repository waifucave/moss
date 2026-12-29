// A photo as it was held. A camera often keeps the pixels as its sensor lies and says in a tag how to turn them. A model reads no tag
// (nothing of a picture's metadata reaches it), and the runtime's resize keeps the pixels as they lie: such a photo would reach the
// model on its side. So what is put where a model looks has its pixels turned, and no tag.
import { STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES } from "@waifucave/moss-protocol";
import { oneAtATime } from "../sessions/picture-shrink";

/** What a JPEG's tag (EXIF 0x0112) says: 2 to 8, that its pixels lie turned or mirrored; 1, that they don't, as one that says nothing. */
export function jpegTurn(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1]!;
    if (marker === 0xff) { at++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    const length = (b[at + 2]! << 8) | b[at + 3]!;
    if (marker === 0xd9 || marker === 0xda || length < 2) return 1;
    if (marker === 0xe1 && Buffer.from(b.subarray(at + 4, at + 10)).toString("latin1") === "Exif\0\0") return turnIn(b.subarray(at + 10, at + 2 + length));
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

/** `bytes` with the pixels upright, when they are a JPEG that says it lies turned; else `bytes` themselves. What comes out is never more than
 *  one request carries; one that can't be read or made so stays as it is, for the door to judge. */
export async function upright(bytes: Uint8Array): Promise<Uint8Array> {
  if (jpegTurn(bytes) === 1) return bytes;
  return oneAtATime(async () => {
    try {
      // (The engine's own decoder turns by the tag, and writes none.)
      for (const quality of [92, 80, 60]) {
        const out = await new Bun.Image(bytes).jpeg({ quality }).bytes();
        if (out.length <= STAGE_IMAGE_MAX_BYTES) return out;
      }
    } catch { /* not a picture it reads */ }
    return bytes;
  });
}

/** The same for what a request carries. Anything that isn't a turned JPEG comes back unchanged, so every check reads what was sent. */
export async function uprightData(dataBase64: string): Promise<string> {
  // "/9j/": a JPEG's first three bytes.
  if (!dataBase64.startsWith("/9j/") || dataBase64.length > STAGE_IMAGE_B64_MAX_LENGTH) return dataBase64;
  const sent = Buffer.from(dataBase64, "base64");
  const out = await upright(sent);
  return out === sent ? dataBase64 : Buffer.from(out).toString("base64");
}
