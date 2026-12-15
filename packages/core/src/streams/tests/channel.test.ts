// The plugin SDK's channel (`openChannel` in a component, `acceptChannels` in its host half) on the daemon's real stream
// hub: both halves reach the hub through its `streams.*` handlers, the component's with its arguments and every value
// crossing as the layer's wire carries them (bytes as base64) and each value arriving later; a frame going is its watches
// ending. The same rows on the SDK's in-memory streams are in packages/plugin-sdk/test/channel.test.ts.
import { describe, expect, test } from "bun:test";
import {
  acceptChannels, acceptStreams, ChannelError, fromLayerWire, openChannel, openStream, STREAMS_OPEN_PER_PLUGIN, toLayerWire,
  type Channel, type ChannelApi, type StreamsTransport,
} from "@waifucave/moss-plugin-sdk";
import { handlerOf, type ApiCallContext, type ApiHandlers } from "../../plugin-host/api/router";
import { streamsApi } from "../api";
import { StreamHub } from "../hub";

const PLUGIN = "tarot";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const pattern = (n: number, seed = 7): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);
const same = (a: Uint8Array | undefined, b: Uint8Array): boolean => a !== undefined && a.length === b.length && Buffer.compare(a, b) === 0;
const until = async (cond: () => boolean, what: string, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
};
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof ChannelError ? e.code : `other: ${String(e)}`;
  }
};

/** A half's door to the hub, as the daemon serves it: `process` "ui" for a component (arguments and values through the
 *  layer's wire, each value delivered a moment later), "shared" for the host half. Its watches are kept, to end them. */
function door(handlers: readonly ApiHandlers[], process: "ui" | "shared") {
  const stops = new Set<() => void>();
  const ctx = (path: string) => ({ pluginId: PLUGIN, process, path }) as unknown as ApiCallContext;
  const handle = async (path: string, args: unknown[], listener?: { at: number; fn: (v: unknown) => void }) => {
    const fn = handlerOf(handlers, path as never);
    if (fn === undefined) throw new Error(`${path} is not served`);
    const wire = (process === "ui" ? (fromLayerWire(toLayerWire(args.map((a, i) => (i === listener?.at ? null : a)))) as unknown[]) : [...args]);
    if (listener !== undefined) wire[listener.at] = listener.fn;
    return await fn(ctx(path), wire);
  };
  const transport: StreamsTransport = {
    call: async (path, args) => (process === "ui" ? fromLayerWire(toLayerWire(await handle(path, args))) : await handle(path, args)),
    watch: (path, args, at) => {
      const listener = args[at] as (v: unknown) => void;
      const deliver = (v: unknown) => {
        const wire = process === "ui" ? toLayerWire(v) : v;
        queueMicrotask(() => listener(process === "ui" ? fromLayerWire(wire) : wire));
      };
      let stop: (() => void) | undefined;
      let stopped = false;
      const end = () => {
        stopped = true;
        stops.delete(end);
        stop?.();
      };
      stops.add(end);
      const opened = handle(path, args, { at, fn: deliver }).then((fn) => {
        stop = fn as () => void;
        if (stopped) stop();
      });
      return { stop: end, opened, ended: new Promise<string>(() => {}) };
    },
  };
  const api: ChannelApi = {
    streams: {
      open: (name, options, onEvent) => openStream(transport, name, options, onEvent),
      accept: (name, onStream) => acceptStreams(transport, name, onStream),
    },
  };
  /** The frame goes: every watch it holds ends, as its connection closing ends them. */
  const drop = () => void [...stops].forEach((end) => end());
  return { api, drop };
}

function rig() {
  const hub = new StreamHub();
  const handlers: ApiHandlers[] = [streamsApi({ hub })];
  return { hub, host: door(handlers, "shared"), frame: () => door(handlers, "ui") };
}

/** Every message a channel hears, in order. */
function hear(ch: Channel, answer?: Parameters<Channel["on"]>[0]) {
  const got: { msg: unknown; bytes: Uint8Array | undefined }[] = [];
  ch.on((msg, bytes, reply) => {
    got.push({ msg, bytes });
    return answer?.(msg, bytes, reply);
  });
  return got;
}

async function pair(name: string, meta?: Record<string, unknown>) {
  const r = rig();
  const frame = r.frame();
  const made: Channel[] = [];
  const handle = acceptChannels(r.host.api, name, (c) => made.push(c));
  await handle.opened;
  const ui = await openChannel(frame.api, name, meta);
  await until(() => made.length === 1, "the host half's channel");
  return { ...r, frame, ui, host: made[0]!, handle, hostDoor: r.host };
}

describe("a channel on the daemon's stream hub", () => {
  test("a message goes both ways with the meta; 5 MB arrives intact and in order; the streams end when it closes", async () => {
    const { hub, ui, host } = await pair("doc", { path: "a.docx" });
    expect(host.meta).toEqual({ path: "a.docx" });
    const atHost = hear(host);
    const atUi = hear(ui);
    const big = pattern(5_000_000);
    await Promise.all([ui.send({ n: 1 }), ui.send({ n: 2 }, big), ui.send({ n: 3 }), host.send({ back: true }, pattern(300_000, 3))]);
    await until(() => atHost.length === 3 && atUi.length === 1, "the messages");
    expect(atHost.map((m) => (m.msg as { n: number }).n)).toEqual([1, 2, 3]);
    expect(same(atHost[1]!.bytes, big)).toBe(true);
    expect(same(atUi[0]!.bytes, pattern(300_000, 3))).toBe(true);
    expect(hub.size).toBe(2);
    const hostClosed = new Promise<string>((resolve) => host.onClose(resolve));
    await ui.close("saved");
    expect(await hostClosed).toBe("saved");
    await until(() => hub.size === 0, "both streams to end");
  });

  test("100 interleaved requests, answered out of order, each get their own reply", async () => {
    const { ui, host } = await pair("rpc");
    hear(host, async (msg, bytes, reply) => {
      const n = (msg as { n: number }).n;
      await sleep((100 - n) % 7);
      await reply!({ doubled: n * 2 }, bytes);
    });
    const answers = await Promise.all(Array.from({ length: 100 }, (_, n) => ui.request({ n }, pattern(n % 5 === 0 ? 40_000 : 3, n))));
    for (let n = 0; n < 100; n++) {
      expect(answers[n]!.msg).toEqual({ doubled: n * 2 });
      expect(same(answers[n]!.bytes, pattern(n % 5 === 0 ? 40_000 : 3, n))).toBe(true);
    }
  });

  test("a request the page never answers times out; the host half asks the page something and gets the page's answer", async () => {
    const { ui, host } = await pair("ask");
    hear(ui, (msg, _b, reply) => {
      if ((msg as { silent?: boolean }).silent !== true) void reply!({ title: "Q4 report" });
    });
    expect((await host.request({ what: "title" })).msg).toEqual({ title: "Q4 report" });
    expect(await code(host.request({ silent: true }, undefined, { timeoutMs: 40 }))).toBe("timeout");
    expect((await host.request({ what: "again" })).msg).toEqual({ title: "Q4 report" });
  });

  test("two frames each have their own channel at the host half; one going closes only its channel, with why", async () => {
    const r = rig();
    const made: { ch: Channel; doc: string }[] = [];
    const handle = acceptChannels(r.host.api, "editor", (ch, meta) => made.push({ ch, doc: String(meta.doc) }));
    await handle.opened;
    const frameA = r.frame();
    const frameB = r.frame();
    const uiA = await openChannel(frameA.api, "editor", { doc: "a" });
    const uiB = await openChannel(frameB.api, "editor", { doc: "b" });
    await until(() => made.length === 2, "two channels");
    const atA = hear(uiA);
    const atB = hear(uiB);
    const chA = made.find((m) => m.doc === "a")!.ch;
    const chB = made.find((m) => m.doc === "b")!.ch;
    await chA.send({ for: "a" });
    await chB.send({ for: "b" });
    await until(() => atA.length === 1 && atB.length === 1, "one message each");
    expect(atA[0]!.msg).toEqual({ for: "a" });
    expect(atB[0]!.msg).toEqual({ for: "b" });
    const closed = new Promise<string>((resolve) => chA.onClose(resolve));
    const asking = chA.request({ q: 1 }, undefined, { timeoutMs: 5000 }).then(() => "answered", (e: ChannelError) => e);
    await sleep(10);
    frameA.drop();
    const err = await asking;
    expect(err).toBeInstanceOf(ChannelError);
    expect((err as ChannelError).code).toBe("closed");
    expect(await closed).toContain("went");
    await until(() => handle.channels().length === 1, "the first channel to leave the list");
    await chB.send({ still: "here" });
    await until(() => atB.length === 2, "the second frame's message");
    // Only the second frame's two streams are left.
    await until(() => r.hub.size === 2, "the first frame's streams to end");
  });

  test("a host half's stream the frame never reads holds the sender: sends wait, and everything arrives once the page listens", async () => {
    const { ui, host } = await pair("pressure");
    const piece = pattern(1024 * 1024);
    const done: boolean[] = [];
    const sends = Array.from({ length: 20 }, (_, i) => ui.send({ i }, piece).then(() => void (done[i] = true)));
    await sleep(300);
    const taken = done.filter(Boolean).length;
    expect(taken).toBeLessThan(20);
    const got = hear(host);
    await Promise.all(sends);
    await until(() => got.length === 20, "twenty messages");
    expect(got.map((m) => (m.msg as { i: number }).i)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(got.every((m) => m.bytes?.length === piece.length)).toBe(true);
  });

  test("opening a name nobody accepts is refused and leaves nothing; a plugin's streams are bounded, and a refused channel leaves them as they were", async () => {
    const r = rig();
    const frame = r.frame();
    expect(await code(openChannel(frame.api, "nobody"))).toBe("unavailable");
    expect(r.hub.size).toBe(0);
    expect(r.hub.acceptors).toBe(0);
    const handle = acceptChannels(r.host.api, "many", () => undefined);
    await handle.opened;
    const open: Channel[] = [];
    for (let i = 0; i < STREAMS_OPEN_PER_PLUGIN / 2; i++) open.push(await openChannel(frame.api, "many"));
    expect(r.hub.size).toBe(STREAMS_OPEN_PER_PLUGIN);
    expect(await code(openChannel(frame.api, "many"))).toBe("unavailable");
    expect(r.hub.size).toBe(STREAMS_OPEN_PER_PLUGIN);
    await open[0]!.close();
    await until(() => r.hub.size === STREAMS_OPEN_PER_PLUGIN - 2, "a closed channel's streams to end");
    expect(await code(openChannel(frame.api, "many"))).toBe("ok");
  });

  test("the host half's handle stopping closes the channels it made, and their streams end", async () => {
    const { hub, ui, host, handle } = await pair("stop");
    handle();
    expect(host.open).toBe(false);
    await until(() => !ui.open, "the page's end");
    await until(() => hub.size === 0, "the streams to end");
  });
});
