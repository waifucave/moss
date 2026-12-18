// `openChannel` (a component) and `acceptChannels` (its host half): a channel made from two streams of the plugin API.
//
// The component registers an acceptor for a name of its own making, `<name>/<id>`, which only this frame knows, then opens
// `<name>` to its host half with `{ channel: <id>, meta }`. The host half, which hears every frame's open on the one name,
// answers by opening `<name>/<id>` back: the daemon picks the newest acceptor of a name, and this name has one. The
// component's channel is made once that stream arrives; the host half's, once its own open is taken. A frame going ends
// both streams, so both ends hear the channel close.
import type { StreamMeta, StreamsApi, Unsubscribe } from "../api/plugin-api";
import { STREAM_META_MAX_BYTES, STREAM_NAME } from "../api/streams";
import { CHANNEL_MESSAGE_MAX_BYTES, CHANNEL_OPEN_TIMEOUT_MS, ChannelError, ChannelImpl, type Channel } from "./channel";

/** What both functions need of the plugin API: its streams (a host half's `api` and a component's `usePluginApi()` both have it). */
export interface ChannelApi {
  readonly streams: Pick<StreamsApi, "open" | "accept">;
}

export interface OpenChannelOptions {
  /** How long to wait for the host half to take the channel (default 10 s). */
  timeoutMs?: number;
  /** Aborted while it opens: rejects with `aborted`. */
  signal?: AbortSignal;
  /** The most a message may be, whole (default 128 MiB). The other end's limit is its own. */
  maxMessageBytes?: number;
}

export interface AcceptChannelsOptions {
  /** The most a message may be, whole (default 128 MiB). */
  maxMessageBytes?: number;
  /** How long to wait for the frame to take the stream back (default 10 s). */
  timeoutMs?: number;
}

/** What `acceptChannels` returns: stop accepting (every channel it made closes), `opened` (settles once the name is
 *  accepted: a frame that opens before then is refused), and the channels open now, one for each frame. */
export type ChannelAcceptHandle = Unsubscribe & {
  readonly opened: Promise<void>;
  channels(): readonly Channel[];
};

const ID = /^[0-9a-f]{16}$/;
/** A name's longest: the stream name `<name>/<16 hex>` must stay within a stream's 128 characters. */
const NAME_MAX = 128 - 17;

function randomId(): string {
  const bytes = new Uint8Array(8);
  const c = (globalThis as { crypto?: { getRandomValues?(a: Uint8Array): Uint8Array } }).crypto;
  if (c?.getRandomValues !== undefined) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function checkName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !STREAM_NAME.test(name) || name.length > NAME_MAX) {
    throw new ChannelError("invalid", `a channel's name is 1 to ${NAME_MAX} characters: a letter or digit, then letters, digits and . _ / : -`);
  }
}

function checkMax(n: number | undefined): number {
  if (n === undefined) return CHANNEL_MESSAGE_MAX_BYTES;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 1024) throw new ChannelError("invalid", "maxMessageBytes is a number of at least 1024");
  return Math.floor(n);
}

const text = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/** Opens a channel named `name` to this plugin's host half (it must `acceptChannels` the same name; its handle's `opened`
 *  has settled). `meta` (plain JSON; with the channel's id it must fit a stream's 4 KiB) is what the host half's callback
 *  is given. Resolves with the channel once both streams are up. Rejects with `unavailable` when nobody accepts the name
 *  or a cap is reached, `timeout` or `aborted`. */
export async function openChannel(api: ChannelApi, name: string, meta?: StreamMeta, options: OpenChannelOptions = {}): Promise<Channel> {
  checkName(name);
  const max = checkMax(options.maxMessageBytes);
  const id = randomId();
  const wire: StreamMeta = { channel: id, ...(meta !== undefined ? { meta } : {}) };
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(wire)).length;
  } catch {
    throw new ChannelError("invalid", "a channel's meta is plain JSON data");
  }
  if (size > STREAM_META_MAX_BYTES) throw new ChannelError("invalid", `a channel's meta is at most about ${STREAM_META_MAX_BYTES - 64} bytes of JSON`);
  const signal = options.signal;
  if (signal?.aborted) throw new ChannelError("aborted", text(signal.reason ?? "aborted"));
  const timeoutMs = options.timeoutMs ?? CHANNEL_OPEN_TIMEOUT_MS;
  // One signal for the whole open: the caller's, and the time. It stops mattering once the channel is up.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new ChannelError("timeout", `the host half didn't take the channel "${name}" in ${timeoutMs} ms`)), Math.min(timeoutMs, 2_147_483_647));
  const onCaller = () => stop.abort(new ChannelError("aborted", text(signal?.reason ?? "aborted")));
  signal?.addEventListener("abort", onCaller);
  const aborted = new Promise<never>((_, reject) => {
    const fire = () => reject(stop.signal.reason);
    if (stop.signal.aborted) fire();
    else stop.signal.addEventListener("abort", fire, { once: true });
  });
  aborted.catch(() => undefined);

  // The host half cancelling its end before the channel is up (it took none) ends the wait at once, not at the time limit.
  let broke!: (reason: string) => void;
  const refused = new Promise<never>((_, reject) => (broke = (reason) => reject(new ChannelError("unavailable", reason))));
  refused.catch(() => undefined);
  const got: { down?: ReadableStream<Uint8Array>; up?: WritableStream<Uint8Array> } = {};
  let wake: (() => void) | undefined;
  const down = new Promise<void>((resolve) => (wake = resolve));
  const accepting = api.streams.accept(`${name}/${id}`, (stream) => {
    if (got.down !== undefined) {
      void stream.cancel("one stream only").catch(() => undefined);
      return;
    }
    got.down = stream;
    wake?.();
  });
  try {
    await Promise.race([accepting.opened, aborted]);
    got.up = await Promise.race([api.streams.open(name, { meta: wire, signal: stop.signal }, (e) => void (e.type === "aborted" && broke(e.reason))), aborted]);
    await Promise.race([down, aborted, refused]);
  } catch (err) {
    accepting();
    if (got.up !== undefined) void got.up.abort("the channel didn't open").catch(() => undefined);
    if (got.down !== undefined) void got.down.cancel("the channel didn't open").catch(() => undefined);
    if (stop.signal.aborted && stop.signal.reason instanceof ChannelError) throw stop.signal.reason;
    if (err instanceof ChannelError) throw err;
    throw new ChannelError("unavailable", text(err));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCaller);
  }
  const channel = new ChannelImpl({ id, name, meta: meta ?? {}, readable: got.down!, writable: got.up!, maxMessageBytes: max, released: () => accepting() });
  channel.start();
  return channel;
}

/** Accepts channels named `name` from this plugin's components: `onChannel(channel, meta)` is called for each (one for
 *  each frame that opens one, so a host half holds several and addresses each by its own `Channel`), with the `meta` the
 *  frame gave. Set the channel's `on` handler inside the callback: what the frame sends first waits for it. Each channel
 *  closes when its frame goes. Wait for the handle's `opened` before telling a frame it may open. */
export function acceptChannels(api: ChannelApi, name: string, onChannel: (channel: Channel, meta: StreamMeta) => void, options: AcceptChannelsOptions = {}): ChannelAcceptHandle {
  checkName(name);
  const max = checkMax(options.maxMessageBytes);
  const timeoutMs = options.timeoutMs ?? CHANNEL_OPEN_TIMEOUT_MS;
  const open = new Set<ChannelImpl>();
  let stopped = false;
  const adopt = async (readable: ReadableStream<Uint8Array>, wire: StreamMeta): Promise<void> => {
    const id = wire.channel;
    if (typeof id !== "string" || !ID.test(id) || stopped) {
      void readable.cancel("not a channel").catch(() => undefined);
      return;
    }
    const given = wire.meta;
    const meta: StreamMeta = typeof given === "object" && given !== null && !Array.isArray(given) ? (given as StreamMeta) : {};
    let writable: WritableStream<Uint8Array>;
    // The time bounds the open only: the signal is dropped once the stream is up (an abort later would cut it).
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort("the frame took no channel in time"), Math.min(timeoutMs, 2_147_483_647));
    try {
      writable = await api.streams.open(`${name}/${id}`, { signal: limit.signal });
    } catch {
      // The frame went before the answer, or never accepted: there is no channel to hand over.
      void readable.cancel("the frame took no channel").catch(() => undefined);
      return;
    } finally {
      clearTimeout(timer);
    }
    if (stopped) {
      void readable.cancel("this half stopped accepting").catch(() => undefined);
      void writable.abort("this half stopped accepting").catch(() => undefined);
      return;
    }
    const channel: ChannelImpl = new ChannelImpl({ id, name, meta, readable, writable, maxMessageBytes: max, released: () => void open.delete(channel) });
    open.add(channel);
    try {
      onChannel(channel, meta);
    } catch {
      // the plugin's own callback
    }
    channel.start();
  };
  const handle = api.streams.accept(name, (readable, wire) => void adopt(readable, wire));
  return Object.assign(
    () => {
      if (stopped) return;
      stopped = true;
      handle();
      for (const c of [...open]) c.abort("this half stopped accepting");
    },
    { opened: handle.opened, channels: (): readonly Channel[] => [...open] },
  );
}
