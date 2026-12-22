// The size of a PNG or JPEG from its first bytes, so the host half can hold an image to the longest side a tool may
// return without a decoder. Undefined when the bytes are not a picture it can read.
import { fromBase64 } from "../shared/blobs";

const u32 = (b: Uint8Array, at: number): number => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const u16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;

export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  // PNG: the signature, then IHDR holds width and height.
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: u32(bytes, 16), height: u32(bytes, 20) };
  }
  // JPEG: walk the markers to a start-of-frame.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1]!;
      if (marker === 0xff) { at += 1; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: u16(bytes, at + 5), width: u16(bytes, at + 7) };
      }
      at += 2 + u16(bytes, at + 2);
    }
  }
  return undefined;
}

export const imageSizeOfBase64 = (data: string): { width: number; height: number } | undefined => {
  try {
    return imageSize(fromBase64(data.slice(0, 65536)));
  } catch {
    return undefined;
  }
};
