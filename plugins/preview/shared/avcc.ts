// Baguette's AVCC framing on `stream --format avcc`: chunks of a 4-byte big-endian length (covering the tag and the payload),
// a 1-byte tag and the payload. Not implemented yet.
export const AVCC_TAG = { config: 1, key: 2, delta: 3, seed: 4 } as const;
export interface AvccChunk { tag: number; payload: Uint8Array }
export class AvccReader {
  push(_bytes: Uint8Array): AvccChunk[] {
    return [];
  }
}
