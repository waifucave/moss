// The channel's wire (`./index.ts`): a message is a frame on a byte stream, cut by the stream's own pieces anywhere, so a
// reader puts the frames back together by their lengths.
//
//   | u32 BE header length | u32 BE payload length | header (JSON, UTF-8) | payload (bytes) |
//
// The header says what the frame is (`k`), which request it belongs to (`i`) and carries the message (`m`), a failure's
// text (`e`) or a farewell's reason (`x`); the payload is the message's bytes, none for most. Types and plain functions
// only: nothing here touches the plugin API.

/** What a frame is: a message, a request, its reply, its failure, a farewell before the sender closes. */
export type FrameKind = "m" | "q" | "r" | "f" | "x";

export interface FrameHeader {
  k: FrameKind;
  /** A request's number, on the request and on its answer. */
  i?: number;
  /** The message (any JSON value). */
  m?: unknown;
  /** Why a request failed. */
  e?: string;
  /** Why the sender closed. */
  x?: string;
  /** The sender gave bytes, though there may be none in them: an empty array arrives as an empty array, no array as none. */
  b?: true;
}

export interface Frame {
  header: FrameHeader;
  bytes: Uint8Array | undefined;
}

/** A frame's prefix: the header's length and the payload's. */
export const FRAME_PREFIX_BYTES = 8;

const KINDS: ReadonlySet<string> = new Set<FrameKind>(["m", "q", "r", "f", "x"]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** A frame as one array (its own copy of the payload, so the sender's buffer is free the moment `send` returns).
 *  Throws `RangeError` when the whole frame would pass `max`. */
export function encodeFrame(header: FrameHeader, bytes: Uint8Array | undefined, max: number): Uint8Array {
  const text = JSON.stringify(bytes !== undefined ? { ...header, b: true } : header);
  const head = encoder.encode(text);
  const payload = bytes?.length ?? 0;
  const total = FRAME_PREFIX_BYTES + head.length + payload;
  if (total > max) throw new RangeError(`a channel message is at most ${max} bytes; this one is ${total}`);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, head.length);
  view.setUint32(4, payload);
  out.set(head, FRAME_PREFIX_BYTES);
  if (bytes !== undefined && payload > 0) out.set(bytes, FRAME_PREFIX_BYTES + head.length);
  return out;
}

/** The two lengths a frame's prefix gives. */
export function readPrefix(prefix: Uint8Array): { header: number; payload: number } {
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  return { header: view.getUint32(0), payload: view.getUint32(4) };
}

/** A frame's header from its bytes; throws `Error` for anything that isn't one. */
export function parseHeader(bytes: Uint8Array): FrameHeader {
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new Error("a channel frame's header isn't JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("a channel frame's header isn't an object");
  const h = value as FrameHeader;
  if (typeof h.k !== "string" || !KINDS.has(h.k)) throw new Error("a channel frame of an unknown kind");
  if ((h.k === "q" || h.k === "r" || h.k === "f") && (typeof h.i !== "number" || !Number.isSafeInteger(h.i))) throw new Error("a channel request frame without its number");
  return h;
}

/** What a stream's reader gives, as far as the channel uses it (a structural type: a plugin's own type libraries may name
 *  a stream's reader differently from this package's). */
export interface ChunkReader {
  read(): Promise<{ done: false; value: Uint8Array } | { done: true; value?: unknown }>;
}

/** Reads exact lengths from a stream whose pieces fall anywhere. */
export class ByteReader {
  readonly #reader: ChunkReader;
  #rest: Uint8Array | undefined;

  constructor(reader: ChunkReader) {
    this.#reader = reader;
  }

  /** The next `n` bytes, filled piece by piece into one array made once. At the very start of a frame (`boundary`) the
   *  stream ending is a plain end (`undefined`); anywhere else it is an error. */
  async read(n: number, boundary = false): Promise<Uint8Array | undefined> {
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const rest = this.#rest;
      if (rest === undefined || rest.length === 0) {
        const next = await this.#reader.read();
        if (next.done) {
          if (at === 0 && boundary) return undefined;
          throw new Error("the channel's stream ended in the middle of a message");
        }
        this.#rest = next.value;
        continue;
      }
      const take = Math.min(n - at, rest.length);
      out.set(rest.subarray(0, take), at);
      at += take;
      this.#rest = rest.subarray(take);
    }
    return out;
  }
}

/** The next whole frame, or `undefined` when the stream ended between two frames. Throws `Error` for a frame past `max`, a
 *  header that isn't one, or a stream that ended inside a frame. */
export async function readFrame(reader: ByteReader, max: number): Promise<Frame | undefined> {
  const prefix = await reader.read(FRAME_PREFIX_BYTES, true);
  if (prefix === undefined) return undefined;
  const { header: headerLength, payload } = readPrefix(prefix);
  if (FRAME_PREFIX_BYTES + headerLength + payload > max) throw new Error(`the other end sent a message past the channel's ${max} bytes`);
  const header = parseHeader((await reader.read(headerLength))!);
  const read = payload > 0 ? await reader.read(payload) : undefined;
  return { header, bytes: read ?? (header.b === true ? new Uint8Array(0) : undefined) };
}
