// A channel between a plugin's component and its own host half (`./index.ts`): the one object both ends hold. It is made
// of two byte streams, one each way (`../api/streams.ts`), and puts messages on them as frames (`./framing.ts`): in
// order, whole, of any size up to `maxMessageBytes`, each a JSON value and optional bytes, with request and reply.
import type { Unsubscribe } from "../api/plugin-api";
import { ByteReader, encodeFrame, parseHeader, readPrefix, type ChunkReader, type Frame, type FrameHeader } from "./framing";

/** The most a whole message (its header and its bytes) may be, unless the plugin says otherwise. */
export const CHANNEL_MESSAGE_MAX_BYTES = 128 * 1024 * 1024;
/** How long a `request` waits for its answer, unless it says otherwise. */
export const CHANNEL_REQUEST_TIMEOUT_MS = 30_000;
/** How long `openChannel` waits for the other half, unless it says otherwise. */
export const CHANNEL_OPEN_TIMEOUT_MS = 10_000;
/** What arrives before the first `on` is kept, at most this many bytes; the channel stops reading past it (and the
 *  stream's own back-pressure holds the sender) until a listener is there. */
export const CHANNEL_EARLY_MAX_BYTES = 8 * 1024 * 1024;
/** A closing end waits this long for its farewell to be taken and for the other end to answer it, then cuts the streams. */
const CLOSE_GRACE_MS = 5_000;
const TIMER_MAX_MS = 2_147_483_647;

/** Why a channel call failed: `closed` (the channel is over: closed here, closed or gone there, a stream aborted),
 *  `timeout`, `aborted` (the caller's signal), `failed` (the other end answered a request with a failure, its text the
 *  message), `unavailable` (the other half isn't accepting, or the open was refused), `too_large`, `invalid`. */
export type ChannelErrorCode = "closed" | "timeout" | "aborted" | "failed" | "unavailable" | "too_large" | "invalid";

export class ChannelError extends Error {
  override readonly name = "ChannelError";
  constructor(readonly code: ChannelErrorCode, message: string) {
    super(message);
  }
}

/** What a request is answered with. `bytes` is undefined when the answer carried none. */
export interface ChannelMessage<T = unknown> {
  msg: T;
  bytes?: Uint8Array;
}

/** What a handler is given to answer a request: call it with the answer (once; later calls do nothing), or `fail` with
 *  a text the requester's promise rejects with. */
export interface ChannelReply {
  (msg: unknown, bytes?: Uint8Array): Promise<void>;
  fail(message: string): Promise<void>;
}

/** A message from the other end: its JSON value, its bytes (undefined when none), and, when it is a request, the
 *  function that answers it. A handler that throws (or rejects) on a request answers it with that failure. Handlers are
 *  called in the order the messages came and never awaited, so one may itself `request` on the same channel. */
export type ChannelHandler = (msg: unknown, bytes: Uint8Array | undefined, reply: ChannelReply | undefined) => void | Promise<void>;

export interface RequestOptions {
  /** Rejects with `timeout` after this long (default 30 s). A late answer is dropped. */
  timeoutMs?: number;
  /** Aborted: rejects with `aborted`. */
  signal?: AbortSignal;
}

export interface Channel {
  /** The channel's own id: the same at both ends, and what tells channels of one name apart (a host half holds one for each open frame). */
  readonly id: string;
  /** The name it was opened by. */
  readonly name: string;
  /** What the opener said about itself (`openChannel`'s `meta`): the same at both ends. */
  readonly meta: Record<string, unknown>;
  /** Whether it is open: false once either end closed it, a half went or a stream aborted. */
  readonly open: boolean;
  /** Why it is over, once it is. */
  readonly reason: string | undefined;
  /** Sends a message. Resolves once the stream has taken it (its back-pressure: a reader that isn't keeping up holds it);
   *  rejects with `closed` when the channel is over. Messages arrive in the order they were sent. */
  send(msg: unknown, bytes?: Uint8Array): Promise<void>;
  /** Sends a request and resolves with its answer. Rejects with `timeout`, `aborted`, `failed` (the other end said so) or
   *  `closed` (the channel ended first, with its reason). */
  request(msg: unknown, bytes?: Uint8Array, options?: RequestOptions): Promise<ChannelMessage>;
  /** Hears the other end's messages and requests. Messages that came before the first handler are kept (up to
   *  `CHANNEL_EARLY_MAX_BYTES`) and given to it, in order. Returns the function that removes it. */
  on(handler: ChannelHandler): Unsubscribe;
  /** Closes it: what was sent before is delivered first, then the other end hears `reason` and its streams end. Pending
   *  requests here reject with `closed`. Resolves once both streams are done (at most a few seconds). */
  close(reason?: string): Promise<void>;
  /** Hears why the channel ended, once (at once, if it already has). Returns the function that removes it. */
  onClose(listener: (reason: string) => void): Unsubscribe;
}

/** The streams one end of a channel stands on. */
export interface ChannelEnds {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface ChannelInit extends ChannelEnds {
  id: string;
  name: string;
  meta: Record<string, unknown>;
  maxMessageBytes: number;
  /** Called once the channel is over, for what the opener holds (an acceptor, a list). */
  released: () => void;
}

const reasonText = (r: unknown, fallback: string): string => {
  const text = r instanceof Error ? r.message : typeof r === "string" ? r : r === undefined ? "" : String(r);
  return (text === "" ? fallback : text).slice(0, 500);
};

const isThenable = (v: unknown): v is PromiseLike<unknown> => typeof v === "object" && v !== null && typeof (v as { then?: unknown }).then === "function";

interface Pending {
  resolve(m: ChannelMessage): void;
  reject(err: unknown): void;
  timer: ReturnType<typeof setTimeout>;
  detach(): void;
}

interface Early {
  msg: unknown;
  bytes: Uint8Array | undefined;
  reply: ChannelReply | undefined;
}

/** The writer and reader of a stream, as far as the channel uses them (structural: see `ChunkReader`). */
interface ChunkWriter {
  readonly closed: Promise<unknown>;
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}
interface ChunkSource extends ChunkReader {
  cancel(reason?: unknown): Promise<void>;
}

export class ChannelImpl implements Channel {
  readonly id: string;
  readonly name: string;
  readonly meta: Record<string, unknown>;
  readonly #max: number;
  readonly #released: () => void;
  readonly #writer: ChunkWriter;
  readonly #reader: ChunkSource;
  readonly #bytes: ByteReader;
  /** open: both ends talk; closing: this end closed (nothing more is sent or delivered) and waits for the other to finish;
   *  closed: both streams are done. */
  #state: "open" | "closing" | "closed" = "open";
  #reason: string | undefined;
  /** The writes in line: one frame at a time, so frames never interleave on the stream. */
  #chain: Promise<void> = Promise.resolve();
  #writerEnded = false;
  #nextRequest = 1;
  readonly #pending = new Map<number, Pending>();
  readonly #handlers: ChannelHandler[] = [];
  readonly #early: Early[] = [];
  #earlyBytes = 0;
  #unblock: (() => void) | undefined;
  readonly #closeListeners = new Set<(reason: string) => void>();
  #done!: Promise<void>;
  #finished!: () => void;
  #grace: ReturnType<typeof setTimeout> | undefined;

  constructor(init: ChannelInit) {
    this.id = init.id;
    this.name = init.name;
    this.meta = init.meta;
    this.#max = init.maxMessageBytes;
    this.#released = init.released;
    this.#writer = init.writable.getWriter();
    this.#reader = init.readable.getReader();
    this.#bytes = new ByteReader(this.#reader);
    this.#done = new Promise<void>((resolve) => (this.#finished = resolve));
    // The writer's stream erroring (the other end's reader cancelled, its frame went) ends the channel; nobody else reads this.
    this.#writer.closed.catch((err: unknown) => this.#fail(reasonText(err, "the channel's stream ended")));
  }

  /** Starts reading: after the owner has had its say (a host half's `on` is usually set in the accept callback). */
  start(): void {
    void this.#readLoop();
  }

  get open(): boolean {
    return this.#state === "open";
  }

  get reason(): string | undefined {
    return this.#reason;
  }

  send(msg: unknown, bytes?: Uint8Array): Promise<void> {
    return this.#post({ k: "m", m: msg ?? null }, bytes);
  }

  request(msg: unknown, bytes?: Uint8Array, options?: RequestOptions): Promise<ChannelMessage> {
    if (this.#state !== "open") return Promise.reject(this.#over());
    const wanted = options?.timeoutMs ?? CHANNEL_REQUEST_TIMEOUT_MS;
    if (typeof wanted !== "number" || !(wanted > 0)) return Promise.reject(new ChannelError("invalid", "a request's timeoutMs is a number above 0"));
    const timeoutMs = Math.min(wanted, TIMER_MAX_MS);
    const signal = options?.signal;
    if (signal?.aborted) return Promise.reject(new ChannelError("aborted", reasonText(signal.reason, "aborted")));
    const id = this.#nextRequest++;
    return new Promise<ChannelMessage>((resolve, reject) => {
      const onAbort = () => settle(() => reject(new ChannelError("aborted", reasonText(signal?.reason, "aborted"))));
      const detach = () => signal?.removeEventListener("abort", onAbort);
      const settle = (fn: () => void) => {
        const p = this.#pending.get(id);
        if (p === undefined) return;
        this.#pending.delete(id);
        clearTimeout(p.timer);
        p.detach();
        fn();
      };
      const timer = setTimeout(() => settle(() => reject(new ChannelError("timeout", `the request got no answer in ${timeoutMs} ms`))), timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, detach });
      signal?.addEventListener("abort", onAbort);
      this.#post({ k: "q", i: id, m: msg ?? null }, bytes).catch((err: unknown) => settle(() => reject(err)));
    });
  }

  on(handler: ChannelHandler): Unsubscribe {
    this.#handlers.push(handler);
    if (this.#early.length > 0) queueMicrotask(() => this.#flushEarly());
    return () => {
      const at = this.#handlers.indexOf(handler);
      if (at >= 0) this.#handlers.splice(at, 1);
    };
  }

  onClose(listener: (reason: string) => void): Unsubscribe {
    if (this.#state !== "open") {
      const reason = this.#reason ?? "closed";
      queueMicrotask(() => {
        try {
          listener(reason);
        } catch {
          // the plugin's own
        }
      });
      return () => undefined;
    }
    this.#closeListeners.add(listener);
    return () => void this.#closeListeners.delete(listener);
  }

  close(reason = "closed"): Promise<void> {
    if (this.#state !== "open") return this.#done;
    const why = reasonText(reason, "closed");
    this.#end(why);
    // The farewell goes behind everything sent before it, then the stream ends: the other end hears it all, then why.
    this.#grace = setTimeout(() => this.#teardown(true), CLOSE_GRACE_MS);
    this.#chain = this.#chain.then(async () => {
      if (this.#state === "closed") return;
      await this.#writer.write(encodeFrame({ k: "x", x: why }, undefined, this.#max));
      await this.#writer.close();
      this.#writerEnded = true;
    }).catch(() => this.#teardown(true));
    return this.#done;
  }

  /** The channel ends from outside (its half stopped accepting): both streams are cut. */
  abort(reason: string): void {
    this.#fail(reason);
  }

  // ---- sending ----

  #post(header: FrameHeader, bytes?: Uint8Array): Promise<void> {
    if (this.#state !== "open") return Promise.reject(this.#over());
    if (bytes !== undefined && !(bytes instanceof Uint8Array)) return Promise.reject(new ChannelError("invalid", "a message's bytes are a Uint8Array"));
    let frame: Uint8Array;
    try {
      frame = encodeFrame(header, bytes, this.#max);
    } catch (err) {
      return Promise.reject(err instanceof RangeError ? new ChannelError("too_large", err.message) : new ChannelError("invalid", "a channel message is a JSON value"));
    }
    return this.#write(frame);
  }

  #write(frame: Uint8Array): Promise<void> {
    const run = this.#chain.then(() => this.#writer.write(frame));
    this.#chain = run.then(() => undefined, () => undefined);
    return run.catch((err: unknown) => {
      this.#fail(reasonText(err, "the channel's stream ended"));
      throw this.#over();
    });
  }

  /** An answer: nobody is waiting on one once the channel is over, so it isn't an error. */
  #answer(header: FrameHeader, bytes?: Uint8Array): Promise<void> {
    if (this.#state !== "open") return Promise.resolve();
    return this.#post(header, bytes).catch((err: unknown) => {
      if (err instanceof ChannelError && err.code === "closed") return;
      throw err;
    });
  }

  #over(): ChannelError {
    return new ChannelError("closed", `the channel is closed: ${this.#reason ?? "closed"}`);
  }

  // ---- receiving ----

  async #readLoop(): Promise<void> {
    try {
      for (;;) {
        const prefix = await this.#bytes.read(8, true);
        if (prefix === undefined) return this.#peerGone("closed by the other end");
        const { header: headerLength, payload } = readPrefix(prefix);
        if (8 + headerLength + payload > this.#max) throw new Error(`the other end sent a message past the channel's ${this.#max} bytes`);
        const head = parseHeader((await this.#bytes.read(headerLength))!);
        const bytes = payload > 0 ? await this.#bytes.read(payload) : undefined;
        if (head.k === "x") return this.#peerGone(typeof head.x === "string" && head.x !== "" ? head.x : "closed by the other end");
        if (this.#state !== "open") continue;
        await this.#deliver({ header: head, bytes });
      }
    } catch (err) {
      this.#fail(reasonText(err, "the channel's stream ended"));
    }
  }

  async #deliver({ header, bytes }: Frame): Promise<void> {
    if (header.k === "r" || header.k === "f") {
      const p = this.#pending.get(header.i!);
      if (p === undefined) return; // late, after its timeout or abort
      this.#pending.delete(header.i!);
      clearTimeout(p.timer);
      p.detach();
      if (header.k === "r") p.resolve({ msg: header.m ?? null, ...(bytes !== undefined ? { bytes } : {}) });
      else p.reject(new ChannelError("failed", typeof header.e === "string" ? header.e : "the request failed"));
      return;
    }
    const reply = header.k === "q" ? this.#replier(header.i!) : undefined;
    const item: Early = { msg: header.m ?? null, bytes, reply };
    if (this.#handlers.length === 0 || this.#early.length > 0) {
      this.#early.push(item);
      this.#earlyBytes += (bytes?.length ?? 0) + 64;
      // Past what is kept for a handler that isn't there: stop reading until it is (or the channel ends), so the stream's
      // back-pressure holds the sender.
      if (this.#earlyBytes > CHANNEL_EARLY_MAX_BYTES) await new Promise<void>((resolve) => (this.#unblock = resolve));
      return;
    }
    this.#call(item);
  }

  #flushEarly(): void {
    while (this.#early.length > 0 && this.#handlers.length > 0 && this.#state === "open") {
      const item = this.#early.shift()!;
      this.#earlyBytes -= (item.bytes?.length ?? 0) + 64;
      this.#call(item);
    }
    if (this.#earlyBytes <= CHANNEL_EARLY_MAX_BYTES) this.#resume();
  }

  #resume(): void {
    const unblock = this.#unblock;
    this.#unblock = undefined;
    unblock?.();
  }

  #call({ msg, bytes, reply }: Early): void {
    const failed = (err: unknown) => void reply?.fail(reasonText(err, "the handler failed"));
    for (const handler of [...this.#handlers]) {
      try {
        const out = handler(msg, bytes, reply);
        if (isThenable(out)) out.then(undefined, failed);
      } catch (err) {
        failed(err);
      }
    }
  }

  #replier(id: number): ChannelReply {
    let answered = false;
    const once = (header: FrameHeader, bytes?: Uint8Array): Promise<void> => {
      if (answered) return Promise.resolve();
      answered = true;
      return this.#answer(header, bytes);
    };
    return Object.assign((msg: unknown, bytes?: Uint8Array) => once({ k: "r", i: id, m: msg ?? null }, bytes), {
      fail: (message: string) => once({ k: "f", i: id, e: reasonText(message, "the request failed") }),
    });
  }

  // ---- ending ----

  /** This end's say that the channel is over: nothing is sent or delivered any more, requests reject, listeners hear why. */
  #end(reason: string): boolean {
    if (this.#state !== "open") return false;
    this.#state = "closing";
    this.#reason = reason;
    for (const [id, p] of [...this.#pending]) {
      this.#pending.delete(id);
      clearTimeout(p.timer);
      p.detach();
      p.reject(new ChannelError("closed", `the channel is closed: ${reason}`));
    }
    this.#early.length = 0;
    this.#earlyBytes = 0;
    this.#resume();
    for (const l of [...this.#closeListeners]) {
      try {
        l(reason);
      } catch {
        // the plugin's own
      }
    }
    this.#closeListeners.clear();
    return true;
  }

  /** The other end closed (or its stream ended): this end ends its own side in turn, after what it already sent. */
  #peerGone(reason: string): void {
    if (this.#state === "closed") return;
    this.#end(reason);
    if (this.#writerEnded) return this.#teardown(false);
    this.#chain = this.#chain.then(async () => {
      if (!this.#writerEnded) await this.#writer.close();
      this.#writerEnded = true;
    }).then(() => this.#teardown(false), () => this.#teardown(true));
  }

  /** A stream broke or was cut: the channel is over now, both streams are cut. */
  #fail(reason: string): void {
    if (this.#state === "closed") return;
    this.#end(reason);
    this.#teardown(true);
  }

  /** Both streams are done: the reader is cancelled (a no-op once read to its end) and, when `cut`, the writer aborted. */
  #teardown(cut: boolean): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    clearTimeout(this.#grace);
    const why = this.#reason ?? "closed";
    this.#reader.cancel(why).catch(() => undefined);
    if (cut && !this.#writerEnded) this.#writer.abort(why).catch(() => undefined);
    this.#released();
    this.#finished();
  }
}
