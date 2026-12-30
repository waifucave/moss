// Bytes inside JSON (base64), for what a call between the halves carries. Chunked, so a large array never overflows the stack.
const CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The files of a project or an export: a relative path and its bytes. */
export type Files = [string, Uint8Array][];

/** The most of a file that one message carries: a larger write waits for the disk on Windows. */
export const PIECE = 8 * 1024 * 1024;
