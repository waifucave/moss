// The helper's wire (native/screen/README.md, "The wire"): frames in both directions on the helper's stdin and stdout,
// each a big-endian u32 length (the type byte and the payload), then the type byte, then the payload. Type 0 is a JSON
// control message; type 1 (helper to engine only) is one frame of the browser stream's format, which the engine writes
// onto a viewer's link stream as it is. This file has no import from the rest of the core, so the helper's client can
// run on its own.

export const WIRE_CONTROL = 0;
export const WIRE_VIDEO = 1;
/** A video message's payload is at most a 16 MiB frame and its 16-byte header; a length over this (plus the type byte) or of 0 breaks the stream. */
export const WIRE_MAX_PAYLOAD = 16 * 1024 * 1024 + 16;

export interface WireMessage {
  type: number;
  payload: Uint8Array;
}

/** The stream's frame header (`packages/core/src/browser/stream.ts`): version, kind, flags, reserved, i64 timestamp (µs), u32 length. */
export const FRAME_HEADER_BYTES = 16;
export const FRAME_KIND = { config: 1, frame: 2, ended: 3, sound: 7 } as const;

const utf8 = new TextEncoder();

export function encodeWire(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, payload.byteLength + 1);
  out[4] = type;
  out.set(payload, 5);
  return out;
}

/** One control message (`{"op": …}` from the engine, `{"ev": …}` from the helper) as a wire frame. */
export function encodeControl(message: Record<string, unknown>): Uint8Array {
  return encodeWire(WIRE_CONTROL, utf8.encode(JSON.stringify(message)));
}

export class WireBroken extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireBroken";
  }
}

/** Cuts the helper's output into messages; the bytes may arrive in any pieces. A length of 0 or over the cap throws `WireBroken`, and the reader reads nothing after. */
export class WireReader {
  private buf = new Uint8Array(64 * 1024);
  private start = 0;
  private end = 0;
  private broken = false;

  push(bytes: Uint8Array): WireMessage[] {
    if (this.broken) return [];
    this.append(bytes);
    const out: WireMessage[] = [];
    for (;;) {
      if (this.end - this.start < 4) break;
      const n = new DataView(this.buf.buffer, this.buf.byteOffset + this.start, 4).getUint32(0);
      if (n === 0 || n > WIRE_MAX_PAYLOAD + 1) {
        this.broken = true;
        throw new WireBroken(`a wire message of ${n} bytes`);
      }
      if (this.end - this.start - 4 < n) break;
      const type = this.buf[this.start + 4]!;
      out.push({ type, payload: this.buf.slice(this.start + 5, this.start + 4 + n) });
      this.start += 4 + n;
    }
    if (this.start === this.end) {
      this.start = 0;
      this.end = 0;
    }
    return out;
  }

  private append(bytes: Uint8Array): void {
    if (this.end + bytes.byteLength > this.buf.byteLength) {
      const live = this.end - this.start;
      if (live + bytes.byteLength > this.buf.byteLength) {
        const grown = new Uint8Array(Math.max(this.buf.byteLength * 2, live + bytes.byteLength));
        grown.set(this.buf.subarray(this.start, this.end), 0);
        this.buf = grown;
      } else {
        this.buf.copyWithin(0, this.start, this.end);
      }
      this.start = 0;
      this.end = live;
    }
    this.buf.set(bytes, this.end);
    this.end += bytes.byteLength;
  }
}

/** What the engine reads of a frame it forwards untouched: its kind, whether it is a keyframe, its timestamp. */
export interface FrameHead {
  kind: 1 | 2 | 3 | 7;
  key: boolean;
  timestamp: number;
}

/** The head of one stream frame, or undefined when the bytes aren't exactly one well-formed frame (version 1, a known kind, a length that matches). */
export function peekFrame(frame: Uint8Array): FrameHead | undefined {
  if (frame.byteLength < FRAME_HEADER_BYTES) return undefined;
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (view.getUint8(0) !== 1) return undefined;
  const kind = view.getUint8(1);
  if (kind !== FRAME_KIND.config && kind !== FRAME_KIND.frame && kind !== FRAME_KIND.ended && kind !== FRAME_KIND.sound) return undefined;
  if (view.getUint32(12) !== frame.byteLength - FRAME_HEADER_BYTES) return undefined;
  return { kind, key: (view.getUint8(2) & 1) === 1, timestamp: Number(view.getBigInt64(4)) };
}

/** Which of the sounds asked for a packet is (`n` in the helper's `sounds`), which the helper writes in the flags' place. */
export const soundNumber = (frame: Uint8Array): number => frame[2]!;
/** The same packet as a viewer gets it: its flags are 0. */
export function plainSound(frame: Uint8Array): Uint8Array {
  if (frame[2] === 0) return frame;
  const out = frame.slice();
  out[2] = 0;
  return out;
}
