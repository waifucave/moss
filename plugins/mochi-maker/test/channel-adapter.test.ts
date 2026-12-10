// The plugin channel's shape fits the two adapters: a request over it reaches the host half's handler by name and its answer
// comes back, with no limit of 64 KiB.
import { describe, expect, test } from "bun:test";
import { channelAdapter, type ChannelLike } from "../client/channel";
import { serveChannel } from "../host/channel";

describe("the plugin channel", () => {
  test("a large request goes over the channel to the host half's handler and its answer returns", async () => {
    let onMsg: Parameters<ReturnType<typeof serveChannel>>[0]["on"] extends (h: infer H) => unknown ? H : never = async () => {};
    serveChannel({ echo: (a) => ({ size: JSON.stringify(a).length }), boom: () => { throw new Error("nope"); } })({ on: (h) => { onMsg = h; return () => {}; } });
    const channel: ChannelLike = {
      request: (msg) => new Promise((resolve, reject) => {
        const reply = Object.assign(async (m: unknown) => resolve({ msg: m }), { fail: async (t: string) => reject(new Error(t)) });
        void onMsg(msg, undefined, reply);
      }),
    };
    const a = channelAdapter(channel, { on: () => () => {} });
    expect(await a.request<{ size: number }>("echo", { data: "x".repeat(500_000) })).toEqual({ size: 500_011 });
    await expect(a.request("boom")).rejects.toThrow("nope");
    await expect(a.request("missing")).rejects.toThrow(/no handler/);
  });
});
