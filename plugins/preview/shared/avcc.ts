// Baguette's AVCC framing on `stream --format avcc`: chunks of a 4-byte big-endian length (covering the tag and the payload),
// a 1-byte tag and the payload. Tags: 1 the avcC description (SPS/PPS), 2 a key frame, 3 a delta frame, 4 a JPEG seed (a picture to
// paint before the first key frame lands).
export const AVCC_TAG = { config: 1, key: 2, delta: 3, seed: 4 } as const;
/** A chunk longer than this is a broken stream. */
export const AVCC_CHUNK_MAX = 16 * 1024 * 1024;

/** The bytes weren't baguette's AVCC framing (a length of none, or longer than a frame can be). Any other error reading a stream is not this. */
export class AvccFramingError extends Error {
  constructor() {
    super("not an AVCC stream");
    this.name = "AvccFramingError";
  }
}

export interface AvccChunk { tag: number; payload: Uint8Array }

/** Cuts bytes that arrive in any pieces into whole chunks. A broken length throws. */
export class AvccReader {
  #buf = new Uint8Array(0);

  push(bytes: Uint8Array): AvccChunk[] {
    const all = new Uint8Array(this.#buf.byteLength + bytes.byteLength);
    all.set(this.#buf, 0);
    all.set(bytes, this.#buf.byteLength);
    const out: AvccChunk[] = [];
    let at = 0;
    while (all.byteLength - at >= 4) {
      const length = new DataView(all.buffer, all.byteOffset + at, 4).getUint32(0);
      if (length < 1 || length > AVCC_CHUNK_MAX) throw new AvccFramingError();
      if (all.byteLength - at - 4 < length) break;
      out.push({ tag: all[at + 4]!, payload: all.slice(at + 5, at + 4 + length) });
      at += 4 + length;
    }
    this.#buf = all.slice(at);
    return out;
  }
}
