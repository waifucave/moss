// Bytes to base64 and base64 to pieces for the calls the panel makes to its host half (a call carries 64 KiB), and the
// pacing of those calls (the plugin's calls are 20 a second in all; the panel sends at most 10 pieces a second).
import { CHUNK_B64 } from "../shared/contract";

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x6000) out += btoa(String.fromCharCode(...bytes.subarray(i, i + 0x6000)));
  return out;
}

/** The pieces of a base64 string, each at most `size` characters (a multiple of 4, so each decodes alone); at least one. */
export function chunkBase64(b64: string, size = CHUNK_B64): string[] {
  if (size % 4 !== 0) throw new Error("a piece's size must be a multiple of 4");
  const pieces: string[] = [];
  for (let i = 0; i < b64.length; i += size) pieces.push(b64.slice(i, i + size));
  return pieces.length === 0 ? [""] : pieces;
}

/** Bytes as base64 in pieces a call carries; appending the pieces' decoded bytes gives the bytes back. */
export function chunkBytes(bytes: Uint8Array, size = CHUNK_B64): string[] {
  return chunkBase64(toBase64(bytes), size);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Sends each piece, one call after the other, at most `perSecond` a second. Stops at the first failure and says it. */
export async function sendPaced<T>(pieces: readonly T[], send: (piece: T, seq: number, last: boolean) => Promise<unknown>, perSecond = 10): Promise<{ ok: true } | { ok: false; error: string }> {
  const gap = Math.ceil(1000 / perSecond);
  for (let i = 0; i < pieces.length; i++) {
    const started = Date.now();
    try {
      await send(pieces[i]!, i, i === pieces.length - 1);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const spent = Date.now() - started;
    if (i < pieces.length - 1 && spent < gap) await sleep(gap - spent);
  }
  return { ok: true };
}
