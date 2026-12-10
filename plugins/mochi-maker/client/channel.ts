// The panel's link to its host half, behind one small interface (`PanelChannel`), so that the transport can change without
// the code that uses it. Today it is `host.call` and `host.on`: a message carries 64 KiB at most. The plugin channel
// (lane L5: messages of any size, ordered, request and reply over core streams) replaces `hostCallChannel` with a
// channel of the same interface and the same `limit` read from it; nothing else here changes.
import type { PanelRequest } from "../shared/protocol";
import { REQUEST_EVENT } from "../shared/protocol";

/** Whose call a host half's message was sent inside: the session, as the core recorded it. */
export interface CallOf { session: string }

export interface PanelChannel {
  /** The most bytes one message carries (its JSON, serialized). A channel of any size says `Infinity`. */
  readonly limit: number;
  /** A request to the host half: its handler's answer. */
  request<R = unknown>(method: string, args?: unknown, opts?: { timeoutMs?: number }): Promise<R>;
  /** The host half's requests, each with the session of the tool call it was sent inside (if it was sent inside one). */
  onRequest(listener: (request: PanelRequest, call?: CallOf) => void): () => void;
}

export class ChannelTooLarge extends Error {
  constructor(method: string, readonly size: number, readonly limit: number) {
    super(`${method} is ${size} bytes; the link to the host half carries ${limit} bytes in a message until the plugin channel is in use.`);
    this.name = "ChannelTooLarge";
  }
}

/** The slice of the plugin API's `host` this adapter uses. */
export interface HostCalls {
  call<R = unknown>(name: string, args?: unknown, opts?: { timeoutMs?: number }): Promise<R>;
  on(event: string, listener: (data: unknown, call?: CallOf) => void): () => void;
}

/** Leaves room under the core's 64 KiB for the call's own envelope. */
export const HOST_CALL_LIMIT = 60 * 1024;

const bytesOf = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v ?? null)).length;

export function hostCallChannel(host: HostCalls, limit: number = HOST_CALL_LIMIT): PanelChannel {
  return {
    limit,
    request<R = unknown>(method: string, args?: unknown, opts?: { timeoutMs?: number }): Promise<R> {
      const size = bytesOf(args);
      if (size > limit) return Promise.reject(new ChannelTooLarge(method, size, limit));
      return host.call<R>(method, args, opts);
    },
    onRequest(listener) {
      return host.on(REQUEST_EVENT, (data, call) => {
        const r = data as Partial<PanelRequest> | null;
        if (r === null || typeof r !== "object" || typeof r.id !== "string" || typeof r.tool !== "string") return;
        listener(r as PanelRequest, call);
      });
    },
  };
}

/** The part of the plugin SDK's `Channel` (lane L5's `openChannel`) this adapter uses: requests with a JSON message. */
export interface ChannelLike {
  request(msg: unknown, bytes?: Uint8Array, options?: { timeoutMs?: number }): Promise<{ msg: unknown; bytes?: Uint8Array }>;
}

/** The panel's link once the plugin channel is in use: requests go over `channel` (any size up to its own cap); the host
 *  half's requests for a call's session still come by `host.on` (a message sent inside the call carries its session).
 *  Wiring it is: `openChannel(api, CHANNEL_NAME)` in the panel, `serveChannel` in the host half, and this in place of
 *  `hostCallChannel`. */
export function channelAdapter(channel: ChannelLike, host: Pick<HostCalls, "on">, limit: number = Infinity): PanelChannel {
  return {
    limit,
    async request<R = unknown>(method: string, args?: unknown, opts?: { timeoutMs?: number }): Promise<R> {
      const size = bytesOf(args);
      if (size > limit) throw new ChannelTooLarge(method, size, limit);
      return (await channel.request({ method, args: args ?? null }, undefined, opts)).msg as R;
    },
    onRequest: (listener) => hostCallChannel({ call: () => Promise.reject(new Error("unused")), on: host.on }).onRequest(listener),
  };
}

/** The name the panel opens its channel by. */
export const CHANNEL_NAME = "mochi";
