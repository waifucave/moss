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
});
