// A channel between a component and its host half, on the SDK's in-memory streams (`channel/testing`): messages both ways,
// big payloads whole and in order, interleaved requests, timeouts, a frame going, one channel for each frame, the
// stream's back-pressure, and the refusals. The same code on the daemon's real hub is in
// packages/core/src/streams/tests/channel.test.ts.
import { describe, expect, test } from "bun:test";
import { acceptChannels, openChannel, ChannelError, CHANNEL_EARLY_MAX_BYTES, STREAM_BUFFER_MAX, STREAM_META_MAX_BYTES, STREAMS_OPEN_PER_PLUGIN, type Channel, type ChannelHandler } from "../src";
import { channelPair, fakeStreams } from "../src/channel/testing";

const pattern = (n: number, seed = 7): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ChannelError ? e.code : `other: ${String(e)}`;
  }
};
const until = async (cond: () => boolean, what: string, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
};
const same = (a: Uint8Array | undefined, b: Uint8Array): boolean => a !== undefined && a.length === b.length && Buffer.compare(a, b) === 0;

/** Everything a channel's `on` hears, in order. */
function hear(ch: Channel, answer?: ChannelHandler) {
  const got: { msg: unknown; bytes: Uint8Array | undefined; request: boolean }[] = [];
  ch.on((msg, bytes, reply) => {
    got.push({ msg, bytes, request: reply !== undefined });
    return answer?.(msg, bytes, reply);
  });
  return got;
}

describe("a channel: messages", () => {
  test("a message goes both ways, with the opener's meta on both ends and one id", async () => {
    const { host, ui } = await channelPair("doc", { path: "a.docx" });
    expect(host.meta).toEqual({ path: "a.docx" });
    expect(ui.meta).toEqual({ path: "a.docx" });
    expect(host.id).toBe(ui.id);
    expect(host.name).toBe("doc");
    const atHost = hear(host);
    const atUi = hear(ui);
    await ui.send({ hello: "host" });
    await host.send({ hello: "page" }, new Uint8Array([1, 2, 3]));
    await until(() => atHost.length === 1 && atUi.length === 1, "both messages");
    expect(atHost[0]).toMatchObject({ msg: { hello: "host" }, bytes: undefined, request: false });
    expect(atUi[0]!.msg).toEqual({ hello: "page" });
    expect([...atUi[0]!.bytes!]).toEqual([1, 2, 3]);
  });

  test("a 5 MB payload arrives intact, and messages sent after it arrive after it, in order", async () => {
    const { host, ui } = await channelPair("big");
    const atHost = hear(host);
    const big = pattern(5_000_000);
    const sends = [ui.send({ n: 1 }), ui.send({ n: 2 }, big), ui.send({ n: 3 }), ui.send({ n: 4 }, pattern(70_000, 3))];
    await Promise.all(sends);
    await until(() => atHost.length === 4, "four messages");
    expect(atHost.map((m) => (m.msg as { n: number }).n)).toEqual([1, 2, 3, 4]);
    expect(same(atHost[1]!.bytes, big)).toBe(true);
    expect(same(atHost[3]!.bytes, pattern(70_000, 3))).toBe(true);
    expect(atHost[0]!.bytes).toBeUndefined();
  });

  test("bytes that were sent empty arrive as an empty array; none sent arrive as undefined", async () => {
    const { host, ui } = await channelPair("empty");
    const got = hear(host);
    await ui.send({ n: 1 }, new Uint8Array(0));
    await ui.send({ n: 2 });
    await until(() => got.length === 2, "two messages");
    expect(got[0]!.bytes).toBeInstanceOf(Uint8Array);
    expect(got[0]!.bytes!.length).toBe(0);
    expect(got[1]!.bytes).toBeUndefined();
  });

  test("a message sent before the other end set its handler waits for it and is given to it, in order", async () => {
    const { host, ui } = await channelPair("early");
    for (let i = 0; i < 5; i++) await ui.send({ i });
    await sleep(20);
    const got = hear(host);
    await until(() => got.length === 5, "the kept messages");
    expect(got.map((m) => (m.msg as { i: number }).i)).toEqual([0, 1, 2, 3, 4]);
  });

  test("a message past the channel's limit is refused before anything is written; bytes must be bytes", async () => {
    const streams = fakeStreams();
    const accepted: Channel[] = [];
    acceptChannels({ streams: streams.host }, "small", (c) => accepted.push(c));
    const ui = await openChannel({ streams: streams.frame() }, "small", undefined, { maxMessageBytes: 4096 });
    expect(await code(ui.send({ a: 1 }, new Uint8Array(5000)))).toBe("too_large");
    expect(await code(ui.send({ a: 1 }, "text" as unknown as Uint8Array))).toBe("invalid");
    expect(await code(ui.send({ big: 1n } as unknown))).toBe("invalid");
    expect(await code(ui.send({ a: 1 }, new Uint8Array(1000)))).toBe("ok");
    expect(streams.openStreams).toBe(2);
  });
});

describe("a channel: requests", () => {
  test("100 interleaved requests, answered out of order, each get their own reply", async () => {
    const { host, ui } = await channelPair("rpc");
    hear(host, async (msg, bytes, reply) => {
      const n = (msg as { n: number }).n;
      // The later ones answer first.
      await sleep((100 - n) % 7);
      await reply!({ doubled: n * 2 }, bytes);
    });
    const asks = Array.from({ length: 100 }, (_, n) => ui.request({ n }, pattern(n % 5 === 0 ? 40_000 : 3, n)));
    const answers = await Promise.all(asks);
    for (let n = 0; n < 100; n++) {
      expect(answers[n]!.msg).toEqual({ doubled: n * 2 });
      expect(same(answers[n]!.bytes, pattern(n % 5 === 0 ? 40_000 : 3, n))).toBe(true);
    }
  });

  test("a request the other end never answers rejects with a timeout, and a late answer is dropped", async () => {
    const { host, ui } = await channelPair("slow");
    let late: ((m: unknown) => Promise<void>) | undefined;
    hear(host, (msg, _b, reply) => {
      if ((msg as { late?: boolean }).late === true) late = reply;
      else void reply!("fast");
    });
    expect(await code(ui.request({ late: true }, undefined, { timeoutMs: 30 }))).toBe("timeout");
    await late!("too late");
    expect((await ui.request({ late: false })).msg).toBe("fast");
    expect(await code(ui.request({}, undefined, { timeoutMs: 0 }))).toBe("invalid");
  });

  test("a handler that throws or calls fail answers the request with a failure; a second answer does nothing", async () => {
    const { host, ui } = await channelPair("fails");
    hear(host, async (msg, _b, reply) => {
      const how = (msg as { how: string }).how;
      if (how === "throw") throw new Error("the document is locked");
      if (how === "fail") return reply!.fail("no such sheet");
      await reply!("first");
      await reply!("second");
    });
    const error = async (p: Promise<unknown>) => p.then(() => undefined, (e: ChannelError) => `${e.code}: ${e.message}`);
    expect(await error(ui.request({ how: "throw" }))).toBe("failed: the document is locked");
    expect(await error(ui.request({ how: "fail" }))).toBe("failed: no such sheet");
    expect((await ui.request({ how: "twice" })).msg).toBe("first");
  });

  test("a handler may itself request on the same channel before it answers", async () => {
    const { host, ui } = await channelPair("both-ways");
    hear(ui, async (msg, _b, reply) => void (await reply!({ page: (msg as { ask: string }).ask })));
    hear(host, async (msg, _b, reply) => {
      const back = await host.request({ ask: (msg as { ask: string }).ask });
      await reply!({ host: back.msg });
    });
    expect((await ui.request({ ask: "title" }, undefined, { timeoutMs: 2000 })).msg).toEqual({ host: { page: "title" } });
  });

  test("an aborted request rejects with aborted", async () => {
    const { host, ui } = await channelPair("abort");
    hear(host, () => undefined);
    const ctl = new AbortController();
    const asking = code(ui.request({}, undefined, { signal: ctl.signal, timeoutMs: 5000 }));
    ctl.abort(new Error("never mind"));
    expect(await asking).toBe("aborted");
    expect(await code(ui.request({}, undefined, { signal: ctl.signal }))).toBe("aborted");
  });
});

describe("a channel: ending", () => {
  test("the frame going rejects the host's pending request with why, and both ends hear one close", async () => {
    const { host, frame, streams } = await channelPair("gone");
    hear(host, () => undefined);
    const closes: string[] = [];
    host.onClose((r) => closes.push(r));
    const asking = host.request({ q: 1 }, undefined, { timeoutMs: 5000 }).then(() => "answered", (e: ChannelError) => e);
    await sleep(5);
    frame.drop();
    const err = await asking;
    expect(err).toBeInstanceOf(ChannelError);
    expect((err as ChannelError).code).toBe("closed");
    expect((err as ChannelError).message).toContain("went");
    await until(() => closes.length === 1, "the host's close");
    expect(closes[0]).toContain("went");
    expect(host.open).toBe(false);
    expect(await code(host.send({}))).toBe("closed");
    await sleep(20);
    expect(closes).toHaveLength(1);
    // Nothing is left open in the daemon.
    await until(() => streams.openStreams === 0, "the streams to end");
  });

  test("the host half going rejects the page's pending request", async () => {
    const { host, ui, streams } = await channelPair("host-gone");
    hear(host, () => undefined);
    const asking = ui.request({ q: 1 }, undefined, { timeoutMs: 5000 }).then(() => "answered", (e: ChannelError) => e.code);
    await sleep(5);
    streams.dropHost();
    expect(await asking).toBe("closed");
    expect(ui.reason).toContain("went");
  });

  test("close() delivers what was sent before it, then the other end hears the reason, and both ends finish", async () => {
    const { host, ui, streams } = await channelPair("bye");
    const atHost = hear(host);
    const hostClosed = new Promise<string>((resolve) => host.onClose(resolve));
    const pending = ui.request({ never: true }, undefined, { timeoutMs: 5000 }).then(() => "answered", (e: ChannelError) => e.code);
    await ui.send({ last: 1 }, pattern(100_000));
    await ui.close("document saved");
    expect(await pending).toBe("closed");
    expect(await hostClosed).toBe("document saved");
    expect(atHost.some((m) => (m.msg as { last?: number }).last === 1 && m.bytes?.length === 100_000)).toBe(true);
    expect(ui.open).toBe(false);
    expect(await code(ui.send({}))).toBe("closed");
    expect(await code(ui.request({}))).toBe("closed");
    await until(() => streams.openStreams === 0, "the streams to end");
    // Closing again, and from the other end, is harmless.
    await ui.close();
    await host.close();
  });

  test("onClose after the channel is over is heard at once", async () => {
    const { host, ui } = await channelPair("late-listener");
    await host.close("done here");
    const heard = await new Promise<string>((resolve) => host.onClose(resolve));
    expect(heard).toBe("done here");
    await until(() => !ui.open, "the page's end");
  });

  test("the host's handle stopping closes every channel it made", async () => {
    const streams = fakeStreams();
    const made: Channel[] = [];
    const handle = acceptChannels({ streams: streams.host }, "stop", (c) => made.push(c));
    await handle.opened;
    const ui = await openChannel({ streams: streams.frame() }, "stop");
    await until(() => made.length === 1, "the host's channel");
    expect(handle.channels()).toEqual(made);
    handle();
    expect(made[0]!.open).toBe(false);
    expect(made[0]!.reason).toBe("this half stopped accepting");
    await until(() => !ui.open, "the page's end");
    expect(handle.channels()).toEqual([]);
  });
});

describe("a channel: one for each frame", () => {
  test("the host half holds a channel for each open frame and addresses each separately", async () => {
    const streams = fakeStreams();
    const mine: { ch: Channel; meta: unknown }[] = [];
    const handle = acceptChannels({ streams: streams.host }, "editor", (ch, meta) => mine.push({ ch, meta }));
    await handle.opened;
    const a = streams.frame();
    const b = streams.frame();
    const uiA = await openChannel({ streams: a }, "editor", { doc: "a" });
    const uiB = await openChannel({ streams: b }, "editor", { doc: "b" });
    await until(() => mine.length === 2, "two channels at the host");
    expect(mine.map((m) => (m.meta as { doc: string }).doc).sort()).toEqual(["a", "b"]);
    expect(new Set(mine.map((m) => m.ch.id)).size).toBe(2);
    const atA = hear(uiA);
    const atB = hear(uiB);
    await mine.find((m) => (m.meta as { doc: string }).doc === "a")!.ch.send({ for: "a" });
    await mine.find((m) => (m.meta as { doc: string }).doc === "b")!.ch.send({ for: "b" });
    await until(() => atA.length === 1 && atB.length === 1, "one message each");
    expect(atA[0]!.msg).toEqual({ for: "a" });
    expect(atB[0]!.msg).toEqual({ for: "b" });
    // A request goes to its frame and is answered by it.
    hear(uiB, async (msg, _b, reply) => void (await reply!({ from: "b", got: msg })));
    const chB = mine.find((m) => (m.meta as { doc: string }).doc === "b")!.ch;
    expect((await chB.request({ q: 1 })).msg).toEqual({ from: "b", got: { q: 1 } });
    // One frame going leaves the other's channel working, and drops out of the handle's list.
    a.drop();
    await until(() => handle.channels().length === 1, "the first frame's channel to go");
    expect(handle.channels()[0]).toBe(chB);
    await chB.send({ still: "here" });
    await until(() => atB.some((m) => (m.msg as { still?: string }).still === "here"), "the second frame's message");
    expect(uiB.open).toBe(true);
  });
});

describe("a channel: back-pressure", () => {
  test("a reader with no handler holds the sender: the stream's buffer never passes its limit and the sends wait, until it listens", async () => {
    const { host, ui, streams } = await channelPair("pressure");
    const piece = pattern(1024 * 1024);
    const sends: Promise<void>[] = [];
    const done: boolean[] = [];
    for (let i = 0; i < 20; i++) sends.push(ui.send({ i }, piece).then(() => void (done[i] = true)));
    await sleep(100);
    // What the page's end may keep for a late handler is bounded, and so is the stream.
    expect(streams.peakBuffered).toBeLessThanOrEqual(STREAM_BUFFER_MAX);
    const taken = done.filter(Boolean).length;
    expect(taken).toBeGreaterThan(0);
    expect(taken).toBeLessThan(20);
    expect(taken * piece.length).toBeLessThanOrEqual(CHANNEL_EARLY_MAX_BYTES + 2 * STREAM_BUFFER_MAX + 2 * piece.length);
    // Listening frees it: everything arrives, in order, whole.
    const got = hear(host);
    await Promise.all(sends);
    await until(() => got.length === 20, "twenty messages");
    expect(got.map((m) => (m.msg as { i: number }).i)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(got.every((m) => m.bytes?.length === piece.length)).toBe(true);
    expect(streams.peakBuffered).toBeLessThanOrEqual(STREAM_BUFFER_MAX);
  });
});

describe("a channel: refusals", () => {
  test("opening a name no host half accepts is refused, with why", async () => {
    const streams = fakeStreams();
    const err = await openChannel({ streams: streams.frame() }, "nobody").then(() => undefined, (e: ChannelError) => e);
    expect(err).toBeInstanceOf(ChannelError);
    expect(err!.code).toBe("unavailable");
    expect(err!.message).toContain("accepting a stream named");
    // Nothing is left behind: no acceptor for the channel's own name, no stream.
    expect(streams.openStreams).toBe(0);
    // The acceptor a failed open made for its own stream is gone: only the host's own remains.
    const again = fakeStreams();
    again.host.accept("late", () => undefined);
    for (let i = 0; i < 60; i++) await openChannel({ streams: again.frame() }, "nobody").catch(() => undefined);
    expect(again.acceptors).toBe(1);
  });

  test("a name that can't be a stream's, and a meta that doesn't fit, are refused", async () => {
    const streams = fakeStreams();
    const frame = { streams: streams.frame() };
    expect(await code(openChannel(frame, "bad name"))).toBe("invalid");
    expect(await code(openChannel(frame, "n".repeat(120)))).toBe("invalid");
    expect(await code(openChannel(frame, "ok", { big: "x".repeat(STREAM_META_MAX_BYTES) }))).toBe("invalid");
    expect(() => acceptChannels({ streams: streams.host }, "bad name", () => undefined)).toThrow(ChannelError);
  });

  test("a stream opened to the channel's name that is not a channel is cancelled", async () => {
    const streams = fakeStreams();
    const made: Channel[] = [];
    acceptChannels({ streams: streams.host }, "strict", (c) => made.push(c));
    const w = await streams.frame().open("strict", { meta: { channel: "not-an-id" } });
    await expect(w.getWriter().write(new Uint8Array(4))).rejects.toThrow();
    expect(made).toEqual([]);
  });

  test("the channels a plugin may hold at once are bounded by its streams, and a refused one leaves nothing open", async () => {
    const streams = fakeStreams();
    const accepted: Channel[] = [];
    acceptChannels({ streams: streams.host }, "many", (c) => accepted.push(c));
    const frame = streams.frame();
    const open: Channel[] = [];
    for (let i = 0; i < STREAMS_OPEN_PER_PLUGIN / 2; i++) open.push(await openChannel({ streams: frame }, "many"));
    expect(streams.openStreams).toBe(STREAMS_OPEN_PER_PLUGIN);
    expect(await code(openChannel({ streams: frame }, "many"))).toBe("unavailable");
    expect(streams.openStreams).toBe(STREAMS_OPEN_PER_PLUGIN);
    await open[0]!.close();
    await until(() => streams.openStreams === STREAMS_OPEN_PER_PLUGIN - 2, "a channel's two streams to end");
    expect(await code(openChannel({ streams: frame }, "many"))).toBe("ok");
  });

  test("an open that is not taken in time rejects with a timeout, and one aborted rejects with aborted", async () => {
    const streams = fakeStreams();
    // A host half that accepts the name but never answers on the channel's own stream.
    streams.host.accept("silent", () => undefined);
    expect(await code(openChannel({ streams: streams.frame() }, "silent", undefined, { timeoutMs: 40 }))).toBe("timeout");
    const ctl = new AbortController();
    const opening = code(openChannel({ streams: streams.frame() }, "silent", undefined, { signal: ctl.signal }));
    ctl.abort();
    expect(await opening).toBe("aborted");
    await until(() => streams.openStreams === 0, "the half-open streams to end");
  });
});
