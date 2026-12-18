// A tab's pictures to the engine (spec revision 19, §12.1, item 111; the controller's ruling on `host.tab.frame`; lane
// HS). The browser's own tab streamer (`stream.ts`, the jpeg mode the engine asks for with `codecs: ["jpeg"]`) hands its
// chunks here; each whole JPEG picture goes to the engine as one `host.tab.frame`, at most one in flight per stream and
// only the newest waiting, so a slow engine drops pictures, never queues them. The picture's size is read from its own
// header, as the engine checks it.
//
// The program that runs the browser's pages sends these: today MOSS Code's window, the background host once it runs
// them. The engine takes them only from that one connection (`packages/core/src/host/tab-frames.ts`, `pagesOwner`).
import type { StreamChunk } from "./contract";

export interface HostTabFrameParams {
  stream: string;
  seq: number;
  format: "jpeg";
  width: number;
  height: number;
  data: string;
  at: number;
}

/** A JPEG's size from its first SOF marker, or undefined when the bytes aren't a JPEG this reader knows. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  const u16 = (i: number) => (b[i]! << 8) | b[i + 1]!;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1]!;
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) return i + 8 < b.length ? { width: u16(i + 7), height: u16(i + 5) } : undefined;
    i += 2 + u16(i + 2);
  }
  return undefined;
}

interface StreamState { jpeg: boolean; seq: number; busy: boolean; pending?: HostTabFrameParams }

export class TabFrameSender {
  readonly #streams = new Map<string, StreamState>();

  constructor(private readonly send: (params: HostTabFrameParams) => Promise<unknown>, private readonly now: () => number = Date.now, private readonly log: (line: string) => void = () => {}) {}

  /** One chunk of a tab stream; only a jpeg stream's pictures go on (video chunks are the other devices' stream). */
  chunk(stream: string, chunk: StreamChunk): void {
    if (chunk.kind === "config") {
      this.#streams.set(stream, { jpeg: chunk.codec === "jpeg", seq: 0, busy: false });
      this.log(`browser: a tab's stream ${stream} started (${chunk.codec})`);
      return;
    }
    if (chunk.kind === "ended") {
      this.#streams.delete(stream);
      return;
    }
    const s = this.#streams.get(stream);
    if (s === undefined || !s.jpeg) return;
    const size = jpegSize(chunk.data);
    if (size === undefined) return;
    const frame: HostTabFrameParams = { stream, seq: ++s.seq, format: "jpeg", ...size, data: Buffer.from(chunk.data).toString("base64"), at: this.now() };
    if (s.busy) { s.pending = frame; return; }
    this.#go(s, frame);
  }

  #go(s: StreamState, frame: HostTabFrameParams): void {
    s.busy = true;
    void this.send(frame).catch((e: unknown) => { if (s.seq <= 3) this.log(`browser: the engine refused a tab's picture (${frame.width}x${frame.height}): ${(e as Error).message}`); }).finally(() => {
      s.busy = false;
      const next = s.pending;
      s.pending = undefined;
      if (next !== undefined && this.#streams.get(frame.stream) === s) this.#go(s, next);
    });
  }
}

// -------------------------------------------------------------------------------------------------
// The encoded video for the person's other devices (`browser.stream.data`)
// -------------------------------------------------------------------------------------------------

/** The engine's own pictures for the windows' views start their stream ids with this (`host/tab-frames.ts`): those go on
 *  as `host.tab.frame` and are never the other devices' stream. */
export const WINDOW_VIEW_STREAM_PREFIX = "frames-";
/** Chunks sent and not yet answered, per stream, before the sender stops sending (a stalled engine never makes it queue). */
export const VIDEO_IN_FLIGHT_MAX = 60;
/** The most a frame's bytes may be here: its base64 and the request around it must fit the app connection's 8 MiB line
 *  (`NDJSON_MAX_LINE_BYTES`), which the link format's own 16 MiB cap doesn't. A larger frame is dropped, as when the queue is full. */
export const VIDEO_FRAME_MAX_BYTES = 5 * 1024 * 1024;
/** Consecutive refusals after which a stream sends nothing more (the engine isn't taking this program's chunks). */
export const VIDEO_FAILS_MAX = 5;

/** One chunk as `browser.stream.data` takes it: a frame's bytes in base64. */
export type HostStreamChunk =
  | { kind: "config"; codec: "h264" | "vp8" | "jpeg"; width: number; height: number; codecString: string }
  | { kind: "frame"; key: boolean; timestamp: number; data: string }
  | { kind: "ended"; reason: "stopped" | "closed" | "failed"; message?: string };

export interface HostStreamDataParams {
  stream: string;
  chunk: HostStreamChunk;
}

interface VideoState {
  config: Extract<StreamChunk, { kind: "config" }>;
  inflight: number;
  /** Something was dropped or refused: the config goes again before the next frame, which tells the engine to wait for a keyframe. */
  resync: boolean;
  fails: number;
  dead: boolean;
}

/** A tab stream's chunks to the engine, for the viewers on the person's other devices: every chunk, in order, one request
 *  each (the server takes no client notification), and unlike a picture for a window none is replaced by a later one,
 *  as a video's deltas need the frames before them. The queue is bounded: with `VIDEO_IN_FLIGHT_MAX` unanswered a frame
 *  is dropped, and the stream's config is sent again before the next frame that goes, which the engine takes as "a new
 *  keyframe next" (it drops deltas and asks the encoder for one). Whether a stream is a viewer's is the engine's to say:
 *  it drops a chunk of a stream it doesn't know. */
export class TabVideoSender {
  readonly #streams = new Map<string, VideoState>();
  dropped = 0;

  constructor(private readonly send: (params: HostStreamDataParams) => Promise<unknown>) {}

  chunk(stream: string, chunk: StreamChunk): void {
    if (stream.startsWith(WINDOW_VIEW_STREAM_PREFIX)) return;
    if (chunk.kind === "config") {
      const before = this.#streams.get(stream);
      const s: VideoState = before ?? { config: chunk, inflight: 0, resync: false, fails: 0, dead: false };
      s.config = chunk;
      s.dead = false;
      s.fails = 0;
      s.resync = false;
      this.#streams.set(stream, s);
      this.#go(stream, s, { kind: "config", codec: chunk.codec, width: chunk.width, height: chunk.height, codecString: chunk.codecString });
      return;
    }
    const s = this.#streams.get(stream);
    if (chunk.kind === "ended") {
      if (s === undefined) return;
      this.#streams.delete(stream);
      this.#go(stream, s, { kind: "ended", reason: chunk.reason, ...(chunk.message !== undefined ? { message: chunk.message } : {}) });
      return;
    }
    if (s === undefined || s.dead) return;
    if (s.inflight >= VIDEO_IN_FLIGHT_MAX || chunk.data.byteLength > VIDEO_FRAME_MAX_BYTES) {
      this.dropped++;
      s.resync = true;
      return;
    }
    if (s.resync) {
      s.resync = false;
      this.#go(stream, s, { kind: "config", codec: s.config.codec, width: s.config.width, height: s.config.height, codecString: s.config.codecString });
    }
    this.#go(stream, s, { kind: "frame", key: chunk.key, timestamp: Math.round(chunk.timestamp), data: Buffer.from(chunk.data).toString("base64") });
  }

  #go(stream: string, s: VideoState, chunk: HostStreamChunk): void {
    s.inflight++;
    void this.send({ stream, chunk }).then(
      () => {
        s.inflight--;
        s.fails = 0;
      },
      () => {
        s.inflight--;
        s.resync = true;
        if (++s.fails >= VIDEO_FAILS_MAX) s.dead = true;
      },
    );
  }
}

/** `createBrowserHost`'s `streamData`: every chunk goes to the windows' picture sender exactly as it always did, and to
 *  the engine as `browser.stream.data` for the other devices watching the tab. */
export function tabStreamData(frames: Pick<TabFrameSender, "chunk">, send: (params: HostStreamDataParams) => Promise<unknown>): (stream: string, chunk: StreamChunk) => void {
  const video = new TabVideoSender(send);
  return (stream, chunk) => {
    frames.chunk(stream, chunk);
    video.chunk(stream, chunk);
  };
}
