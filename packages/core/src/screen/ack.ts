// The viewer's acknowledgements on a `screen.stream` link stream: the browser stream's ack frame (kind 4, the frame's
// timestamp, no payload, `packages/core/src/browser/stream.ts`), with flags bit 0 = "I need a keyframe". The reader
// here reads the flag; it is the browser reader's walk, copied so the screen stream doesn't wait on the browser's file.
import { STREAM_FRAME_VERSION, STREAM_HEADER_BYTES, STREAM_MAX_ACK_PAYLOAD } from "../browser/stream";

const KIND_ACK = 4;
/** An ack's flags bit 0: the receiver dropped a frame it couldn't decode and needs a keyframe. */
export const ACK_NEED_KEYFRAME = 1;

/** The receiver's ack for the frame stamped `timestamp` (µs). */
export function encodeScreenAck(timestamp: number, opts: { needKeyframe?: boolean } = {}): Uint8Array {
  const out = new Uint8Array(STREAM_HEADER_BYTES);
  const view = new DataView(out.buffer);
  view.setUint8(0, STREAM_FRAME_VERSION);
  view.setUint8(1, KIND_ACK);
  view.setUint8(2, opts.needKeyframe === true ? ACK_NEED_KEYFRAME : 0);
  view.setBigInt64(4, BigInt(Math.round(timestamp)));
  return out;
}

/** Reads acks that may arrive cut anywhere: the timestamps acknowledged, in order, and whether any asked for a keyframe. It holds one header at most. */
export class ScreenAckReader {
  private head = new Uint8Array(STREAM_HEADER_BYTES);
  private have = 0;
  private skip = 0;
  private keyWanted = false;

  /** Whether an ack read since the last call asked for a keyframe (and clears it). */
  takeKeyRequest(): boolean {
    const k = this.keyWanted;
    this.keyWanted = false;
    return k;
  }

  /** Throws on a frame whose payload is longer than an ack's allowance: a broken stream. */
  push(bytes: Uint8Array): number[] {
    const out: number[] = [];
    let at = 0;
    while (at < bytes.byteLength) {
      if (this.skip > 0) {
        const take = Math.min(this.skip, bytes.byteLength - at);
        this.skip -= take;
        at += take;
        continue;
      }
      const take = Math.min(STREAM_HEADER_BYTES - this.have, bytes.byteLength - at);
      this.head.set(bytes.subarray(at, at + take), this.have);
      this.have += take;
      at += take;
      if (this.have < STREAM_HEADER_BYTES) break;
      const view = new DataView(this.head.buffer);
      const length = view.getUint32(12);
      if (length > STREAM_MAX_ACK_PAYLOAD) throw new Error("a bad ack frame");
      if (view.getUint8(0) === STREAM_FRAME_VERSION && view.getUint8(1) === KIND_ACK) {
        out.push(Number(view.getBigInt64(4)));
        if ((view.getUint8(2) & ACK_NEED_KEYFRAME) !== 0) this.keyWanted = true;
      }
      this.skip = length;
      this.have = 0;
    }
    return out;
  }
}
