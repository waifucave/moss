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
    expect((err as LinkError).code).toBe("offline"); // the error the close carried: callers that branch on `offline` (the lease, the bot relay) see it
  });

  test("a woken write fails with what ended the stream: closed for an end from either side, cancelled for an abort, offline for a closed channel; a write after the end fails the same way", async () => {
    const codes: string[] = [];
    for (const end of [(s: RtcStream) => s.end(), (s: RtcStream) => s.receive("end"), (s: RtcStream) => s.receive(JSON.stringify({ abort: "no" })), (s: RtcStream) => s.finish(new LinkError("offline", "closed"))]) {
      const ch = channel("s:1", () => {});
      ch.bufferedAmount = 2 * 1024 * 1024;
      const stream = new RtcStream("1", "file", "files", ch);
      const pending = stream.write(new Uint8Array(10)).catch((e: unknown) => e);
      await Bun.sleep(10);
      end(stream);
      const err = (await Promise.race([pending, Bun.sleep(1_000).then(() => "still waiting")])) as LinkError;
      const later = (await stream.write(new Uint8Array(1)).catch((e: unknown) => e)) as LinkError;
      codes.push(`${err.code}/${later.code}`);
    }
    expect(codes).toEqual(["closed/closed", "closed/closed", "cancelled/cancelled", "offline/offline"]);
  });

  test("two writes queued on one stream are both woken by the stream's end and by the buffer draining; neither waits for ever", async () => {
    const closing = channel("s:1", () => {});
    closing.bufferedAmount = 2 * 1024 * 1024;
    const a = new RtcStream("1", "file", "files", closing);
    const p1 = a.write(new Uint8Array(10)).catch((e: unknown) => e);
    const p2 = a.write(new Uint8Array(10)).catch((e: unknown) => e);
    await Bun.sleep(10);
    a.finish(new LinkError("offline", "the stream's channel closed"));
    const both = await Promise.race([Promise.all([p1, p2]), Bun.sleep(1_000).then(() => "still waiting")]);
    expect(both).not.toBe("still waiting");
    expect((both as LinkError[]).map((e) => e.code)).toEqual(["offline", "offline"]);
    // and a drain: both go on and send
    let sent = 0;
    const draining = channel("s:2", () => { sent++; });
    draining.bufferedAmount = 2 * 1024 * 1024;
    const b = new RtcStream("2", "file", "files", draining);
    const w1 = b.write(new Uint8Array(10));
    const w2 = b.write(new Uint8Array(10));
    await Bun.sleep(10);
    draining.bufferedAmount = 0;
    draining.onbufferedamountlow!({});
    const done = await Promise.race([Promise.all([w1, w2]).then(() => "both done"), Bun.sleep(1_000).then(() => "still waiting")]);
    expect(done).toBe("both done");
    expect(sent).toBe(2);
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

describe("a peer that sends a frame that makes no sense", () => {
  const linked = () => {
    const sent: string[] = [];
    const control = channel("control", () => undefined);
    control.send = (data: unknown) => void sent.push(String(data));
    const link = new RtcLink({ peer: "computer", pc: { createDataChannel: () => channel("s:1", () => undefined), close() {} } as PeerConnectionLike, control, tokens: channel("tokens", () => undefined), requestTimeoutMs: 300 });
    return { link, control, sent };
  };
  const soon = <T>(p: Promise<T>): Promise<unknown> => Promise.race([p.then((v) => ({ v }), (e: unknown) => ({ e })), new Promise((r) => setTimeout(() => r("still waiting"), 150))]);

  test("an error with nothing in it still ends its request, as a failure", async () => {
    const { link, control, sent } = linked();
    const asked = link.request("bot.list", {});
    const id = (JSON.parse(sent[0]!) as { id: number }).id;
    expect(() => control.onmessage!({ data: JSON.stringify({ t: "err", id }) })).not.toThrow();
    const outcome = (await soon(asked)) as { e?: unknown };
    expect(outcome.e).toBeInstanceOf(LinkError);
    expect((outcome.e as LinkError).code).toBe("failed");
  });

  test("a frame that is no object is left alone, and the link goes on", async () => {
    const { link, control, sent } = linked();
    for (const data of ["nonsense", "null", "7", '"text"', "[]"]) expect(() => control.onmessage!({ data })).not.toThrow();
    const asked = link.request("bot.list", {});
    control.onmessage!({ data: JSON.stringify({ t: "res", id: (JSON.parse(sent[0]!) as { id: number }).id, result: "ok" }) });
    expect(await asked).toBe("ok");
  });
});
