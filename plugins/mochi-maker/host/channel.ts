// The host half's end of the panel's channel (`acceptChannels(api, CHANNEL_NAME, serveChannel(ui))`): each request is
// `{ method, args }` with optional bytes, answered by the handler of that name in the `ui` table, the same handlers
// `host.call` reaches.
export interface ChannelHandlerLike {
  onClose?(listener: (reason: string) => void): () => void;
  on(handler: (msg: unknown, bytes: Uint8Array | undefined, reply: (((msg: unknown) => Promise<void>) & { fail(message: string): Promise<void> }) | undefined) => void | Promise<void>): () => void;
}

export function serveChannel(handlers: Record<string, (args: unknown, bytes?: Uint8Array) => unknown>): (channel: ChannelHandlerLike) => void {
  return (channel) => {
    channel.on(async (msg, bytes, reply) => {
      if (reply === undefined) return;
      const m = (msg !== null && typeof msg === "object" ? msg : {}) as { method?: unknown; args?: unknown };
      const handler = typeof m.method === "string" && Object.hasOwn(handlers, m.method) ? handlers[m.method] : undefined;
      if (handler === undefined) return reply.fail(`no handler ${String(m.method).slice(0, 64)}`);
      try {
        await reply((await handler(m.args, bytes)) ?? null);
      } catch (err) {
        await reply.fail(err instanceof Error ? err.message : String(err));
      }
    });
  };
}
