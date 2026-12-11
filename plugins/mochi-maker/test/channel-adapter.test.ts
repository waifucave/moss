// The plugin channel's shape fits the two adapters: a request over it reaches the host half's handler by name, with its bytes
// beside it, and its answer comes back, whatever the size.
import { describe, expect, test } from "bun:test";
import { channelAdapter, ChannelTooLarge, type ChannelLike } from "../client/channel";
import { serveChannel } from "../host/channel";

function pair(handlers: Parameters<typeof serveChannel>[0]): ChannelLike {
  let onMsg: ((msg: unknown, bytes: Uint8Array | undefined, reply: never) => void | Promise<void>) | undefined;
  serveChannel(handlers)({ on: (h) => { onMsg = h as typeof onMsg; return () => {}; } });
  return {
    request: (msg, bytes) => new Promise((resolve, reject) => {
      const reply = Object.assign(async (m: unknown) => resolve({ msg: m }), { fail: async (t: string) => reject(new Error(t)) });
      void onMsg?.(msg, bytes, reply as never);
    }),
  };
}

describe("the plugin channel", () => {
  test("a large request and its bytes go over the channel to the host half's handler and its answer returns", async () => {
    const a = channelAdapter(pair({ echo: (x, b) => ({ size: JSON.stringify(x).length, bytes: b?.length ?? 0 }), boom: () => { throw new Error("nope"); } }), { on: () => () => {} });
    expect(await a.request("echo", { data: "x".repeat(500_000) }, { bytes: new Uint8Array(5_000_000) })).toEqual({ size: 500_011, bytes: 5_000_000 });
    await expect(a.request("boom")).rejects.toThrow("nope");
    await expect(a.request("missing")).rejects.toThrow(/no handler/);
  });

  test("a limit asked for is held to, and the channel's own is none", async () => {
    const link = pair({ echo: () => 1 });
    expect(channelAdapter(link, { on: () => () => {} }).limit).toBe(Infinity);
    await expect(channelAdapter(link, { on: () => () => {} }, 100).request("echo", "x".repeat(200))).rejects.toBeInstanceOf(ChannelTooLarge);
  });
});
