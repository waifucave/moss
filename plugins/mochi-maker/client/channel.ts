// The panel's link to its host half, behind one small interface (`PanelChannel`). Requests go over the plugin channel
// (`openChannel`: ordered, lossless messages of any size with request and reply); the host half's requests for a tool call's
// session come by `host.on`, because a message sent inside a call carries the call's session and a channel message does not.
import type { PanelRequest } from "../shared/protocol";
import { CHANNEL_NAME, REQUEST_EVENT } from "../shared/protocol";

export { CHANNEL_NAME };

/** Whose call a host half's message was sent inside: the session, as the core recorded it. */
export interface CallOf { session: string }

export interface PanelChannel {
  /** The most bytes one message carries (its JSON, serialized): `Infinity` on the plugin channel, which takes 128 MiB. */
  readonly limit: number;
  /** A request to the host half: its handler's answer. `bytes` travel beside the JSON, whole. */
  request<R = unknown>(method: string, args?: unknown, opts?: { timeoutMs?: number; bytes?: Uint8Array }): Promise<R>;
  /** The host half's requests, each with the session of the tool call it was sent inside (if it was sent inside one). */
  onRequest(listener: (request: PanelRequest, call?: CallOf) => void): () => void;
}

export class ChannelTooLarge extends Error {
  constructor(method: string, readonly size: number, readonly limit: number) {
    super(`${method} is ${size} bytes; the link to the host half carries ${limit} bytes in a message.`);
    this.name = "ChannelTooLarge";
  }
}

/** The slice of the plugin API's `host` this uses: the messages a host half sends inside a call. */
export interface HostEvents {
  on(event: string, listener: (data: unknown, call?: CallOf) => void): () => void;
}

/** The part of the plugin SDK's `Channel` this uses: a request with a JSON message and bytes. */
export interface ChannelLike {
  request(msg: unknown, bytes?: Uint8Array, options?: { timeoutMs?: number }): Promise<{ msg: unknown; bytes?: Uint8Array }>;
}

const bytesOf = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v ?? null)).length;

/** The panel's link on an open channel. `limit` is `Infinity` unless a smaller one is asked for (a test of the picture fallback). */
export function channelAdapter(channel: ChannelLike, host: HostEvents, limit: number = Infinity): PanelChannel {
  return {
    limit,
    async request<R = unknown>(method: string, args?: unknown, opts?: { timeoutMs?: number; bytes?: Uint8Array }): Promise<R> {
      const size = bytesOf(args);
      if (size > limit) throw new ChannelTooLarge(method, size, limit);
      const { msg } = await channel.request({ method, args: args ?? null }, opts?.bytes, opts?.timeoutMs === undefined ? undefined : { timeoutMs: opts.timeoutMs });
      return msg as R;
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
