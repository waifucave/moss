// An in-memory `streams` for a plugin's tests (`@waifucave/moss-plugin-sdk/ui/testing` exports it): a host half and any
// number of component frames, joined as the daemon joins them. It keeps the daemon's rules a channel stands on: the
// newest acceptor of a name on the other side is picked and none is a refusal, a stream's buffer is at most
// STREAM_BUFFER_MAX (a `write` waits while the reader hasn't read: the back-pressure), pieces are at most
// STREAM_CHUNK_MAX, one writer and one reader, the caps, and a frame going (`drop`) ends its streams and tells the other
// end. `fakeApi({ streams: fake.host })` gives a part's API this host half; `fake.frame()` is a component's `streams`.
import type { StreamMeta, StreamOpenEvent, StreamOpenOptions, StreamsAcceptHandle, StreamsApi } from "../api/plugin-api";
import { STREAM_ACCEPTORS_PER_PLUGIN, STREAM_BUFFER_MAX, STREAM_CHUNK_MAX, STREAM_META_MAX_BYTES, STREAM_NAME, STREAMS_OPEN_PER_PLUGIN } from "../api/streams";
import { acceptChannels, openChannel } from "./open";
import type { AcceptChannelsOptions, OpenChannelOptions } from "./open";
import type { Channel } from "./channel";

type Half = { kind: "host" } | { kind: "frame"; id: number };

interface Pipe {
  id: string;
  name: string;
  producer: Half;
  consumer: Half;
  queue: Uint8Array[];
  buffered: number;
  ended: boolean;
  over: string | undefined;
  wakeReader?: () => void;
  wakeWriter?: () => void;
  readerCtl?: ReadableStreamDefaultController<Uint8Array>;
  writerCtl?: WritableStreamDefaultController;
  /** The writer's `onEvent`. */
  told?: (event: StreamOpenEvent) => void;
}

interface Acceptor {
  name: string;
  half: Half;
  seq: number;
  onStream: (stream: ReadableStream<Uint8Array>, meta: StreamMeta) => void;
  reading: Set<Pipe>;
}

/** A component frame's `streams`, with the control a test has over it. */
export interface FakeFrameStreams extends StreamsApi {
  readonly id: number;
  /** The frame goes (closed, reloaded, asleep): its acceptors stop and its streams end, and the other end hears why. */
  drop(reason?: string): void;
}

export interface FakeStreams {
  /** The host half's `streams`. */
  readonly host: StreamsApi;
  /** A new component frame of the plugin. */
  frame(): FakeFrameStreams;
  /** The host half goes: its acceptors stop and its streams end. */
  dropHost(reason?: string): void;
  /** Streams open now. */
  readonly openStreams: number;
  /** Names accepted now, over every half. */
  readonly acceptors: number;
  /** Bytes written and not yet read, over every stream, now. */
  buffered(): number;
  /** The most bytes one stream held written and unread at once (never past STREAM_BUFFER_MAX). */
  readonly peakBuffered: number;
}

const same = (a: Half, b: Half): boolean => a.kind === b.kind && (a.kind === "host" || a.id === (b as { id: number }).id);
const reasonText = (r: unknown, fallback: string): string => (r instanceof Error ? r.message : typeof r === "string" && r !== "" ? r : fallback).slice(0, 500);

export function fakeStreams(): FakeStreams {
  const pipes = new Set<Pipe>();
  const acceptors: Acceptor[] = [];
  let seq = 0;
  let frames = 0;
  let peak = 0;
  const none = (what: string) => async () => {
    throw new Error(`the fake streams have no ${what}`);
  };

  /** The stream ends without the writer's say: both ends but `except` are told. */
  const fail = (pipe: Pipe, reason: string, except?: Half): void => {
    if (pipe.over !== undefined) return;
    pipe.over = reason;
    pipes.delete(pipe);
    pipe.queue.length = 0;
    pipe.buffered = 0;
    if (except === undefined || !same(pipe.consumer, except)) pipe.readerCtl?.error(new Error(reason));
    if (except === undefined || !same(pipe.producer, except)) {
      pipe.writerCtl?.error(new Error(reason));
      try {
        pipe.told?.({ type: "aborted", reason });
      } catch {
        // the plugin's own
      }
    }
    pipe.wakeReader?.();
    pipe.wakeWriter?.();
  };

  const removeAcceptor = (a: Acceptor, reason: string, except?: Half): void => {
    const at = acceptors.indexOf(a);
    if (at >= 0) acceptors.splice(at, 1);
    for (const pipe of [...a.reading]) fail(pipe, reason, except);
  };

  const open = async (half: Half, name: string, options?: StreamOpenOptions, onEvent?: (event: StreamOpenEvent) => void): Promise<WritableStream<Uint8Array>> => {
    if (typeof name !== "string" || !STREAM_NAME.test(name)) throw new Error("a stream's name is 1 to 128 characters: a letter or digit, then letters, digits and . _ / : -");
    const meta = options?.meta ?? {};
    const text = JSON.stringify(meta);
    if (new TextEncoder().encode(text).length > STREAM_META_MAX_BYTES) throw new Error(`a stream's meta is at most ${STREAM_META_MAX_BYTES} bytes`);
    if (options?.signal?.aborted) throw new Error(reasonText(options.signal.reason, "aborted"));
    const target = acceptors.filter((a) => a.name === name && a.half.kind !== half.kind).sort((a, b) => b.seq - a.seq)[0];
    if (target === undefined) throw new Error(`this plugin has no ${half.kind === "frame" ? "host half" : "component"} accepting a stream named "${name}" (the other half calls streams.accept("${name}", …) first)`);
    if (pipes.size >= STREAMS_OPEN_PER_PLUGIN) throw new Error(`this plugin has ${STREAMS_OPEN_PER_PLUGIN} streams open, the most a plugin may; end one first`);
    const pipe: Pipe = { id: `strm_${++seq}`, name, producer: half, consumer: target.half, queue: [], buffered: 0, ended: false, over: undefined, ...(onEvent !== undefined ? { told: onEvent } : {}) };
    pipes.add(pipe);
    target.reading.add(pipe);
    const readable = new ReadableStream<Uint8Array>({
      start: (c) => void (pipe.readerCtl = c),
      pull: async (c) => {
        for (;;) {
          if (pipe.over !== undefined) return;
          const piece = pipe.queue.shift();
          if (piece !== undefined) {
            pipe.buffered -= piece.length;
            pipe.wakeWriter?.();
            c.enqueue(piece);
            return;
          }
          if (pipe.ended) {
            pipes.delete(pipe);
            target.reading.delete(pipe);
            c.close();
            return;
          }
          await new Promise<void>((resolve) => (pipe.wakeReader = resolve));
        }
      },
      cancel: (reason) => void fail(pipe, `the reader cancelled: ${reasonText(reason, "")}`.replace(/: $/, ""), target.half),
    }, new CountQueuingStrategy({ highWaterMark: 0 }));
    const writable = new WritableStream<Uint8Array>({
      start: (c) => void (pipe.writerCtl = c),
      write: async (chunk) => {
        if (!(chunk instanceof Uint8Array)) throw new TypeError("a stream takes bytes (Uint8Array pieces)");
        for (let at = 0; at < chunk.length; at += STREAM_CHUNK_MAX) {
          const piece = chunk.slice(at, at + STREAM_CHUNK_MAX);
          while (pipe.over === undefined && pipe.buffered + piece.length > STREAM_BUFFER_MAX) await new Promise<void>((resolve) => (pipe.wakeWriter = resolve));
          if (pipe.over !== undefined) throw new Error(pipe.over);
          pipe.queue.push(piece);
          pipe.buffered += piece.length;
          peak = Math.max(peak, pipe.buffered);
          pipe.wakeReader?.();
        }
      },
      close: () => {
        if (pipe.over !== undefined) throw new Error(pipe.over);
        pipe.ended = true;
        pipe.wakeReader?.();
      },
      abort: (reason) => void fail(pipe, `the writer cancelled: ${reasonText(reason, "")}`.replace(/: $/, ""), half),
    });
    // A signal aborted after the open took cancels the stream, as the SDK's own does.
    options?.signal?.addEventListener("abort", () => fail(pipe, reasonText(options.signal?.reason, "aborted"), half), { once: true });
    await Promise.resolve();
    target.onStream(readable, JSON.parse(text) as StreamMeta);
    try {
      onEvent?.({ type: "open", id: pipe.id });
    } catch {
      // the plugin's own
    }
    return writable;
  };

  const accept = (half: Half, name: string, onStream: Acceptor["onStream"]): StreamsAcceptHandle => {
    if (typeof name !== "string" || !STREAM_NAME.test(name)) throw new Error("a stream's name is 1 to 128 characters: a letter or digit, then letters, digits and . _ / : -");
    if (acceptors.length >= STREAM_ACCEPTORS_PER_PLUGIN) throw new Error(`this plugin accepts ${STREAM_ACCEPTORS_PER_PLUGIN} streams, the most a plugin's halves may; stop one first`);
    const a: Acceptor = { name, half, seq: ++seq, onStream, reading: new Set() };
    acceptors.push(a);
    return Object.assign(() => removeAcceptor(a, "this half stopped accepting"), { opened: Promise.resolve() });
  };

  const apiOf = (half: Half): StreamsApi => ({
    open: (name, options, onEvent) => open(half, name, options, onEvent),
    accept: (name, onStream) => accept(half, name, onStream),
    // A test pair has no engine to offer a named stream.
    fromEngine: () => Promise.reject(new Error("no engine in a test pair offers streams")),
    intoEngine: () => Promise.reject(new Error("no engine in a test pair offers streams")),
    write: none("streams.write"),
    end: none("streams.end"),
    cancel: none("streams.cancel"),
    ack: none("streams.ack"),
  });

  /** A half goes: its acceptors stop, and every stream it was on ends for the other end. */
  const drop = (half: Half, reason: string): void => {
    for (const a of acceptors.filter((x) => same(x.half, half))) removeAcceptor(a, `the reader went: ${reason}`, half);
    for (const pipe of [...pipes]) {
      const lost = same(pipe.producer, half) ? "writer" : same(pipe.consumer, half) ? "reader" : undefined;
      if (lost !== undefined) fail(pipe, `the ${lost} went: ${reason}`, half);
    }
  };

  const host: Half = { kind: "host" };
  return {
    host: apiOf(host),
    frame: () => {
      const half: Half = { kind: "frame", id: ++frames };
      return Object.assign(apiOf(half), { id: (half as { id: number }).id, drop: (reason = "its half's watch ended (a frame gone)") => drop(half, reason) });
    },
    dropHost: (reason = "its host process exited") => drop(host, reason),
    get openStreams() {
      return pipes.size;
    },
    get acceptors() {
      return acceptors.length;
    },
    buffered: () => [...pipes].reduce((n, p) => n + p.buffered, 0),
    get peakBuffered() {
      return peak;
    },
  };
}

/** A connected channel pair on fake streams: the host half's channel, the component's, and the fakes they stand on (to
 *  drop the frame or look at the buffers). Open more frames with `streams.frame()` and `openChannel`. */
export async function channelPair(name = "channel", meta?: StreamMeta, options?: { open?: OpenChannelOptions; accept?: AcceptChannelsOptions }): Promise<{ host: Channel; ui: Channel; frame: FakeFrameStreams; streams: FakeStreams }> {
  const streams = fakeStreams();
  const frame = streams.frame();
  let got!: (c: Channel) => void;
  const hostSide = new Promise<Channel>((resolve) => (got = resolve));
  const handle = acceptChannels({ streams: streams.host }, name, (c) => got(c), options?.accept);
  await handle.opened;
  const ui = await openChannel({ streams: frame }, name, meta, options?.open);
  return { host: await hostSide, ui, frame, streams };
}
