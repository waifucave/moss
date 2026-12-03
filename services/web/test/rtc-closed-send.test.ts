// The link's three sends that the data channel's library can refuse with "DataChannel is closed" after the link's own state check said open: each is a handled offline LinkError, never the library's exception
// escaping. Fake channels whose send throws; nothing here opens a connection.
import { describe, expect, test } from "bun:test";
import { LinkError, RtcLink, RtcStream, type ChannelLike, type PeerConnectionLike } from "../protocol/rtc-link";

const CLOSED = "libdatachannel error while sending data channel message: DataChannel is closed";

function channel(label: string, sends: () => void): ChannelLike {
  return {
    label, readyState: "open", binaryType: "arraybuffer", bufferedAmount: 0, bufferedAmountLowThreshold: 0,
    send() { sends(); }, close() {}, onopen: null, onclose: null, onmessage: null, onbufferedamountlow: null,
  };
}
const refusing = (label = "s:1"): ChannelLike => channel(label, () => { throw new Error(CLOSED); });

describe("a send on a channel that closed under it", () => {
  test("(1) a stream's write (rtc-link.ts RtcStream.write) fails with a handled offline error", async () => {
    const stream = new RtcStream("1", "file", "files", refusing());
    const err = await stream.write(new Uint8Array(10)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LinkError);
    expect((err as LinkError).code).toBe("offline");
  });

  test("(2) a frame (rtc-link.ts RtcLink.sendFrame, by notify and request) fails with a handled offline error", async () => {
    const pc: PeerConnectionLike = { createDataChannel: () => refusing(), close() {} };
    const link = new RtcLink({ peer: "p", pc, control: refusing("control"), tokens: refusing("tokens") });
    let thrown: unknown;
    try { link.notify("event", {}); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(LinkError);
    expect((thrown as LinkError).code).toBe("offline");
    const asked = await link.request("echo", {}, { timeoutMs: 1_000 }).catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(LinkError);
    expect((asked as LinkError).code).toBe("offline");
  });

  test("(3) a stream's first frame when its channel opens already closed (RtcLink.openStream onopen) makes the stream offline; the open event does not throw", async () => {
    let opened: ChannelLike | undefined;
    const pc: PeerConnectionLike = { createDataChannel: (label) => (opened = refusing(label)), close() {} };
    const link = new RtcLink({ peer: "p", pc, control: channel("control", () => {}), tokens: channel("tokens", () => {}) });
    const stream = link.openStream("file", "files");
    expect(() => opened!.onopen!({})).not.toThrow();
    const err = await stream.write(new Uint8Array(4)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LinkError);
    expect((err as LinkError).code).toBe("offline");
  });

  test("a stream's end and abort on a channel that refuses do not throw", () => {
    expect(() => new RtcStream("1", "file", "files", refusing()).end()).not.toThrow();
    expect(() => new RtcStream("2", "file", "files", refusing()).abort("x")).not.toThrow();
  });

  test("a write waiting for the buffer to drain wakes when the stream ends or its channel closes, and fails; it does not wait for ever", async () => {
    const ch = channel("s:1", () => {});
    ch.bufferedAmount = 2 * 1024 * 1024; // over the high-water mark: the write waits for `onbufferedamountlow`
    const stream = new RtcStream("1", "file", "files", ch);
    const pending = stream.write(new Uint8Array(10)).catch((e: unknown) => e);
    await Bun.sleep(20);
    stream.finish(new LinkError("offline", "the stream's channel closed")); // what the channel's close does (openStream's onclose)
    const err = await Promise.race([pending, Bun.sleep(1_000).then(() => "still waiting")]);
    expect(err).toBeInstanceOf(LinkError);
  });

  test("a write issued before the channel's open event waits for it, then sends in order (the late open the page's peers can have)", async () => {
    let opened: ChannelLike | undefined;
    const sent: unknown[] = [];
    const pc: PeerConnectionLike = { createDataChannel: (label) => (opened = channel(label, () => {}) ), close() {} };
    const link = new RtcLink({ peer: "p", pc, control: channel("control", () => {}), tokens: channel("tokens", () => {}) });
    const stream = link.openStream("file", "files");
    opened!.send = (d) => { sent.push(typeof d === "string" ? "head" : "data"); };
    const wrote = stream.write(new Uint8Array(3));
    await Bun.sleep(30);
    expect(sent).toEqual([]); // nothing goes before the open event
    opened!.onopen!({});
    await wrote;
    expect(sent).toEqual(["head", "data"]); // the first frame names the stream, then the data
  });
});
