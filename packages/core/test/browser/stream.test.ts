import { describe, expect, test } from "bun:test";
import type { LinkView } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream, LinkTransport } from "../../src/contracts/link-transport";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import type { AppTabCommand, StreamChunk, TabView } from "../../src/browser/contract";
import type { AppTabPort } from "../../src/browser/service";
import {
  decodeStreamFrame, encodeStreamAck, encodeStreamFrame, StreamAckReader, STREAM_LINK_LABEL, StreamFrameReader, TabStreams, type StreamLinkMeta,
  STREAM_MAX_PAYLOAD,
} from "../../src/browser/stream";

/** A viewer's link stream whose writes resolve only when the test says so (a slow link), or at once. */
class SlowStream implements LinkStream {
  readonly id: string;
  readonly written: StreamChunk[] = [];
  readonly pending: (() => void)[] = [];
  auto = true;
  ended = false;
  aborted: string | undefined;
  private endFns = new Set<(error?: Error) => void>();

  constructor(readonly label: string, readonly priority: LinkPriority, readonly meta: unknown, n: number) {
    this.id = `ls_${n}`;
  }

  write(chunk: Uint8Array): Promise<void> {
    if (this.ended || this.aborted !== undefined) return Promise.reject(new Error("closed"));
    this.written.push(decodeStreamFrame(chunk));
    if (this.auto) return Promise.resolve();
    return new Promise((resolve) => this.pending.push(resolve));
  }

  /** The link takes what was written. */
  async drain(): Promise<void> {
    for (const r of this.pending.splice(0)) r();
    await flush();
  }

  end(): void {
    this.ended = true;
  }

  abort(reason?: string): void {
    this.aborted = reason ?? "aborted";
  }

  private dataFns = new Set<(b: Uint8Array) => void>();
  onData(fn: (b: Uint8Array) => void): () => void {
    this.dataFns.add(fn);
    return () => this.dataFns.delete(fn);
  }

  /** The receiver acknowledges the frame stamped `timestamp`. */
  ack(timestamp: number, needKeyframe = false): void {
    for (const fn of this.dataFns) fn(encodeStreamAck(timestamp, needKeyframe ? { needKeyframe } : {}));
  }

  onEnd(fn: (error?: Error) => void): () => void {
    this.endFns.add(fn);
    return () => this.endFns.delete(fn);
  }

  /** The receiver went away. */
  cut(): void {
    for (const fn of this.endFns) fn(new Error("closed"));
  }

  kinds(): string[] {
    return this.written.map((c) => (c.kind === "frame" ? (c.key ? "key" : "delta") : c.kind));
  }
}

class FakeTransport implements Pick<LinkTransport, "connect" | "watch"> {
  readonly streams: SlowStream[] = [];
  private watchers = new Set<(v: LinkView) => void>();
  offline = new Set<string>();
  /** The path the link takes (`relay` for the stills); none says nothing, as an older transport did. */
  path: "lan" | "direct" | "relay" | undefined;

  async connect(peer: string): Promise<Link> {
    if (this.offline.has(peer)) throw new Error(`${peer} can't be reached`);
    const streams = this.streams;
    return {
      peer,
      view: () => ({ peer, up: true, ...(this.path !== undefined ? { path: this.path } : {}) }),
      request: async () => undefined as never,
      notify: () => {},
      openStream: (label: string, priority: LinkPriority, meta?: unknown) => {
        const s = new SlowStream(label, priority, meta, streams.length + 1);
        streams.push(s);
        return s;
      },
    };
  }

  watch(fn: (v: LinkView) => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  /** The link fell back to a relay (or got back to a direct path): the transport tells its watchers. */
  pathNow(peer: string, path: "lan" | "direct" | "relay"): void {
    this.path = path;
    for (const fn of this.watchers) fn({ peer, up: true, path });
  }

  down(peer: string): void {
    for (const fn of this.watchers) fn({ peer, up: false });
  }
}

class FakeApp implements AppTabPort {
  readonly commands: { id: string; command: AppTabCommand }[] = [];
  fail?: Error;
  async configure(): Promise<void> {}
  async open(): Promise<TabView> {
    throw new Error("not here");
  }
  async command(id: string, command: AppTabCommand): Promise<unknown> {
    this.commands.push({ id, command });
    if (this.fail) throw this.fail;
    return null;
  }
  async list(): Promise<TabView[]> {
    return [];
  }
  of(kind: AppTabCommand["kind"]): AppTabCommand[] {
    return this.commands.filter((c) => c.command.kind === kind).map((c) => c.command);
  }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const config: StreamChunk = { kind: "config", codec: "h264", width: 1280, height: 800, codecString: "avc1.42E028" };
const frame = (key: boolean, t: number, size = 1000): StreamChunk => ({ kind: "frame", key, timestamp: t * 33_333, data: new Uint8Array(size).fill(key ? 7 : 3) });

function setup(tuning: Record<string, number> = {}) {
  const transport = new FakeTransport();
  const app = new FakeApp();
  let now = 1_000_000;
  let n = 0;
  const ended: { stream: string; reason: string }[] = [];
  const streams = new TabStreams({
    computer: "Studio", transport, app: () => app, now: () => now, newId: () => `id_${++n}`,
    tuning: { highWaterBytes: 10_000, lowerFactor: 0.6, lowerEveryMs: 1000, raiseFactor: 1.25, raiseAfterMs: 4000, ...tuning }, ended: (e) => ended.push(e),
  });
  const appStream = (): string => {
    const c = app.of("stream").at(-1) as Extract<AppTabCommand, { kind: "stream" }>;
    return c.stream;
  };
  return { transport, app, streams, appStream, ended, tick: (ms: number) => { now += ms; } };
}

describe("the link stream's frame format", () => {
  test("every kind round-trips, the key flag and the timestamp included", () => {
    const chunks: StreamChunk[] = [
      config,
      { kind: "config", codec: "vp8", width: 1001, height: 77, codecString: "vp8" },
      { kind: "frame", key: true, timestamp: 0, data: new Uint8Array([0, 0, 0, 1, 0x67, 0x42]) },
      { kind: "frame", key: false, timestamp: 9_007_199_254_740, data: new Uint8Array(70_000).fill(9) },
      { kind: "frame", key: false, timestamp: 5, data: new Uint8Array(0) },
      { kind: "ended", reason: "stopped" },
      { kind: "ended", reason: "failed", message: "the encoder failed: no memory" },
    ];
    for (const c of chunks) expect(decodeStreamFrame(encodeStreamFrame(c))).toEqual(c);
  });

  test("the header is what the file documents", () => {
    const bytes = encodeStreamFrame({ kind: "frame", key: true, timestamp: 0x0102030405, data: new Uint8Array([0xaa, 0xbb]) });
    expect([...bytes]).toEqual([1, 2, 1, 0, 0, 0, 0, 0x01, 0x02, 0x03, 0x04, 0x05, 0, 0, 0, 2, 0xaa, 0xbb]);
    const cfg = encodeStreamFrame(config);
    expect(cfg[1]).toBe(1);
    expect(JSON.parse(new TextDecoder().decode(cfg.subarray(16)))).toEqual({ codec: "h264", width: 1280, height: 800, codecString: "avc1.42E028" });
  });

  test("bad bytes are refused", () => {
    const good = encodeStreamFrame(frame(true, 1));
    expect(() => decodeStreamFrame(good.subarray(0, 10))).toThrow();
    expect(() => decodeStreamFrame(good.subarray(0, good.length - 1))).toThrow(/length/);
    const v2 = good.slice();
    v2[0] = 2;
    expect(() => decodeStreamFrame(v2)).toThrow(/version/);
    const k9 = good.slice();
    k9[1] = 9;
    expect(() => decodeStreamFrame(k9)).toThrow(/kind/);
  });

  test("a reader splits frames that arrive as one run, cut anywhere", () => {
    const chunks = [config, frame(true, 0, 300), frame(false, 1, 20), { kind: "ended", reason: "closed" } as StreamChunk];
    const all = new Uint8Array(chunks.reduce((n, c) => n + encodeStreamFrame(c).length, 0));
    let at = 0;
    for (const c of chunks) {
      const b = encodeStreamFrame(c);
      all.set(b, at);
      at += b.length;
    }
    const reader = new StreamFrameReader();
    const out: StreamChunk[] = [];
    for (let i = 0; i < all.length; i += 7) out.push(...reader.push(all.subarray(i, i + 7)));
    expect(out).toEqual(chunks);
  });
});

describe("TabStreams", () => {
  test("a stream opens a low-priority link stream, asks the app, and starts with a config and a keyframe", async () => {
    const { transport, app, streams, appStream } = setup();
    const { stream } = await streams.start({ tab: "tab_1", device: "phone", maxKbps: 3000, codecs: ["h264"] });
    const link = transport.streams[0]!;
    expect(link.label).toBe(STREAM_LINK_LABEL);
    expect(link.priority).toBe("screenshots");
    expect(link.meta as StreamLinkMeta).toEqual({ v: 1, stream, tab: "tab_1", computer: "Studio", acks: true });
    expect(app.commands).toEqual([{ id: "tab_1", command: { kind: "stream", stream: appStream(), on: true, maxKbps: 3000, codecs: ["h264"] } }]);
    // Deltas before the first keyframe (or anything before the config) never reach the viewer.
    streams.data(appStream(), frame(false, 0));
    streams.data(appStream(), config);
    streams.data(appStream(), frame(false, 1));
    streams.data(appStream(), frame(true, 2));
    streams.data(appStream(), frame(false, 3));
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta"]);
    expect(streams.list()[0]).toMatchObject({ stream, codec: "h264", kbps: 3000, waitingForKey: false, sent: 2 });
    // The same pair again answers the same stream.
    expect((await streams.start({ tab: "tab_1", device: "phone" })).stream).toBe(stream);
    expect(transport.streams.length).toBe(1);
  });

  test("falling behind drops deltas until a keyframe, asks for one and lowers the bitrate; keeping up raises it", async () => {
    const { transport, app, streams, appStream, tick } = setup();
    await streams.start({ tab: "tab_1", device: "phone", maxKbps: 2000 });
    const link = transport.streams[0]!;
    const s = appStream();
    streams.data(s, config);
    streams.data(s, frame(true, 0, 4000));
    await flush();
    link.auto = false; // the link slows down
    for (let i = 1; i <= 3; i++) streams.data(s, frame(false, i, 4000)); // 12 KB written, unanswered (high mark 10 KB)
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta", "delta", "delta"]);
    tick(33);
    streams.data(s, frame(false, 5, 4000)); // over the mark: behind
    streams.data(s, frame(false, 6, 4000));
    await flush();
    expect(link.kinds().length).toBe(5); // both dropped
    expect(streams.list()[0]).toMatchObject({ waitingForKey: true, kbps: 1200, lowered: 1 });
    const controls = app.of("stream-control");
    expect(controls).toContainEqual({ kind: "stream-control", stream: s, kbps: 1200 });
    // A keyframe while the link is still full is dropped too: newest only.
    streams.data(s, frame(true, 7, 4000));
    await flush();
    expect(link.kinds().length).toBe(5);
    // The link catches up: a keyframe is asked for at once, and deltas still wait for it.
    await link.drain();
    expect(app.of("stream-control")).toContainEqual({ kind: "stream-control", stream: s, keyframe: true });
    link.auto = true;
    streams.data(s, frame(false, 8));
    streams.data(s, frame(true, 9));
    streams.data(s, frame(false, 10));
    await flush();
    expect(link.kinds().slice(5)).toEqual(["key", "delta"]);
    expect(streams.list()[0]).toMatchObject({ waitingForKey: false, kbps: 1200 });
    // Kept up for the while: raised, step by step, never past maxKbps.
    let t = 11;
    for (let k = 0; k < 6; k++) {
      tick(4100);
      streams.data(s, frame(false, t++));
    }
    await flush();
    const kbps = app.of("stream-control").flatMap((c) => (c.kind === "stream-control" && c.kbps !== undefined ? [c.kbps] : []));
    expect(kbps).toEqual([1200, 1500, 1875, 2000]);
    expect(streams.list()[0]).toMatchObject({ kbps: 2000, raised: 3 });
  });

  test("a lowering happens at most once a second, and never below the floor", async () => {
    const { transport, streams, appStream, tick } = setup({ minKbps: 500 });
    await streams.start({ tab: "tab_1", device: "phone", maxKbps: 1000 });
    const link = transport.streams[0]!;
    const s = appStream();
    streams.data(s, config);
    streams.data(s, frame(true, 0));
    link.auto = false;
    for (let i = 1; i < 40; i++) {
      tick(100);
      streams.data(s, frame(i % 10 === 0, i, 3000));
    }
    await flush();
    const info = streams.list()[0]!;
    expect(info.kbps).toBe(500);
    expect(info.lowered).toBe(2); // 1000 → 600 → 500, then the floor
    expect(info.waitingForKey).toBe(true);
  });

  test("a second device on the same tab shares the encoder, at the lower bitrate, with its own config and keyframe", async () => {
    const { transport, app, streams, appStream } = setup();
    await streams.start({ tab: "tab_1", device: "phone", maxKbps: 3000 });
    const s = appStream();
    streams.data(s, config);
    streams.data(s, frame(true, 0));
    await streams.start({ tab: "tab_1", device: "laptop", maxKbps: 800 });
    expect(app.of("stream").length).toBe(1);
    expect(app.of("stream-control")).toEqual([{ kind: "stream-control", stream: s, keyframe: true }, { kind: "stream-control", stream: s, kbps: 800 }]);
    streams.data(s, frame(false, 1));
    streams.data(s, frame(true, 2));
    await flush();
    expect(transport.streams[0]!.kinds()).toEqual(["config", "key", "delta", "key"]);
    expect(transport.streams[1]!.kinds()).toEqual(["config", "key"]);
    // A viewer that decodes only VP8 gets an encoder of its own.
    await streams.start({ tab: "tab_1", device: "tablet", codecs: ["vp8"] });
    expect(app.of("stream").length).toBe(2);
    // The first viewer stopping leaves the encoder to the second, at its own bitrate; the last one stops it.
    await streams.stop({ tab: "tab_1", device: "laptop" });
    expect(app.of("stream").length).toBe(2);
    await streams.stop({ tab: "tab_1", device: "phone" });
    expect(app.of("stream").at(-1)).toEqual({ kind: "stream", stream: s, on: false });
  });

  test("stop, the tab closing and the device going each end the stream; the app hears `off` only when it should", async () => {
    const { transport, app, streams, appStream, ended } = setup();
    // Stop: an `ended` frame, the link stream ended, the app's encoder off.
    await streams.start({ tab: "tab_1", device: "phone" });
    const s1 = appStream();
    streams.data(s1, config);
    await streams.stop({ tab: "tab_1", device: "phone" });
    await flush();
    expect(transport.streams[0]!.written.at(-1)).toEqual({ kind: "ended", reason: "stopped" });
    expect(transport.streams[0]!.ended).toBe(true);
    expect(app.of("stream").at(-1)).toEqual({ kind: "stream", stream: s1, on: false });
    // The tab closes: `ended` closed; nothing to stop in the app.
    await streams.start({ tab: "tab_2", device: "phone" });
    const s2 = appStream();
    const before = app.commands.length;
    streams.tabClosed("tab_2");
    await flush();
    expect(transport.streams[1]!.written.at(-1)).toEqual({ kind: "ended", reason: "closed" });
    expect(transport.streams[1]!.ended).toBe(true);
    expect(app.commands.length).toBe(before);
    streams.data(s2, frame(true, 1)); // late chunks go nowhere
    expect(transport.streams[1]!.written.length).toBe(1);
    // The device's link goes down: its streams go quietly, and the app's encoder stops.
    await streams.start({ tab: "tab_3", device: "phone" });
    const s3 = appStream();
    transport.down("phone");
    expect(transport.streams[2]!.aborted).toBeDefined();
    expect(app.of("stream").at(-1)).toEqual({ kind: "stream", stream: s3, on: false });
    // The receiver ends its side: the same.
    await streams.start({ tab: "tab_4", device: "phone" });
    const s4 = appStream();
    transport.streams[3]!.cut();
    expect(app.of("stream").at(-1)).toEqual({ kind: "stream", stream: s4, on: false });
    // The app's own `ended` (its encoder failed) goes to the viewer and ends the stream; nothing to stop.
    await streams.start({ tab: "tab_5", device: "phone" });
    const s5 = appStream();
    const n5 = app.commands.length;
    streams.data(s5, { kind: "ended", reason: "failed", message: "encoder error" });
    await flush();
    expect(transport.streams[4]!.written.at(-1)).toEqual({ kind: "ended", reason: "failed", message: "encoder error" });
    expect(app.commands.length).toBe(n5);
    expect(streams.list()).toEqual([]);
    // The app goes away (restarts): its encoders are gone, so its streams end, and there is nothing to stop.
    await streams.start({ tab: "tab_6", device: "phone" });
    const n6 = app.commands.length;
    streams.appGone();
    await flush();
    expect(transport.streams[5]!.written.at(-1)).toEqual({ kind: "ended", reason: "failed", message: "the MOSS app stopped" });
    expect(transport.streams[5]!.ended).toBe(true);
    expect(app.commands.length).toBe(n6);
    expect(ended.map((e) => e.reason)).toEqual(["stopped", "closed", "gone", "gone", "failed", "failed"]);
  });

  test("an offline device, no app or an app that can't stream fail the start and leave nothing behind", async () => {
    const { transport, app, streams } = setup();
    transport.offline.add("phone");
    await expect(streams.start({ tab: "tab_1", device: "phone" })).rejects.toThrow(/reached/);
    transport.offline.clear();
    app.fail = new Error("this app doesn't stream tabs yet");
    await expect(streams.start({ tab: "tab_1", device: "phone" })).rejects.toMatchObject({ code: "app_failed" });
    expect(transport.streams[0]!.aborted).toBeDefined();
    expect(streams.list()).toEqual([]);
    const none = new TabStreams({ computer: "Studio", transport, app: () => undefined });
    await expect(none.start({ tab: "tab_1", device: "phone" })).rejects.toMatchObject({ code: "no_app" });
  });

  test("over the in-memory link network: the receiving device reads config, keyframe and deltas; a partition ends it", async () => {
    const net = new FakeLinkNetwork();
    const studio = net.endpoint("studio");
    const phone = net.endpoint("phone");
    const got: StreamChunk[] = [];
    let ended: Error | undefined | null = null;
    let meta: unknown;
    phone.onStream(STREAM_LINK_LABEL, (stream, m) => {
      meta = m;
      stream.onData((b) => got.push(decodeStreamFrame(b)));
      stream.onEnd((e) => { ended = e; });
    });
    const app = new FakeApp();
    const streams = new TabStreams({ computer: "Studio", transport: studio, app: () => app });
    const { stream } = await streams.start({ tab: "tab_1", device: "phone" });
    const s = (app.of("stream")[0] as Extract<AppTabCommand, { kind: "stream" }>).stream;
    streams.data(s, config);
    streams.data(s, frame(true, 0));
    streams.data(s, frame(false, 1));
    await flush();
    expect((meta as StreamLinkMeta).stream).toBe(stream);
    expect(got.map((c) => c.kind === "frame" ? (c.key ? "key" : "delta") : c.kind)).toEqual(["config", "key", "delta"]);
    net.partition("studio", "phone");
    await flush();
    expect(streams.list()).toEqual([]);
    expect(app.of("stream").at(-1)).toEqual({ kind: "stream", stream: s, on: false });
    expect(ended).not.toBeNull();
  });
});

describe("the payload cap (lane I's receivers refuse more than 16 MiB)", () => {
  test("no frame over 16 MiB is written or read; a reader refuses a header that claims more before buffering it", () => {
    expect(STREAM_MAX_PAYLOAD).toBe(16 * 1024 * 1024);
    expect(() => encodeStreamFrame({ kind: "frame", key: true, timestamp: 0, data: new Uint8Array(STREAM_MAX_PAYLOAD + 1) })).toThrow(/at most/);
    const header = new Uint8Array(16);
    const view = new DataView(header.buffer);
    view.setUint8(0, 1);
    view.setUint8(1, 2);
    view.setUint32(12, STREAM_MAX_PAYLOAD + 1);
    expect(() => new StreamFrameReader().push(header)).toThrow(/at most/);
    expect(() => decodeStreamFrame(header)).toThrow(/at most/);
  });
});

describe("a config's or ended frame's JSON must be an object (as lane I's receivers read it)", () => {
  test("a number, a string, null or an array is a format error, never an ended frame", () => {
    for (const kind of [1, 3]) {
      for (const json of ["3", "\"stopped\"", "null", "[]", "{"]) {
        const payload = new TextEncoder().encode(json);
        const frame = new Uint8Array(16 + payload.byteLength);
        const view = new DataView(frame.buffer);
        view.setUint8(0, 1);
        view.setUint8(1, kind);
        view.setUint32(12, payload.byteLength);
        frame.set(payload, 16);
        expect(() => decodeStreamFrame(frame)).toThrow(/JSON/);
      }
    }
  });
});

describe("frame acknowledgements", () => {
  test("the ack reader takes acks cut anywhere, and skips what isn't one", () => {
    const r = new StreamAckReader();
    const a = encodeStreamAck(1_000_000), b = encodeStreamAck(2_000_000);
    const all = new Uint8Array([...a, ...b]);
    expect(r.push(all.slice(0, 5))).toEqual([]);
    expect(r.push(all.slice(5, 20))).toEqual([1_000_000]);
    expect(r.push(all.slice(20))).toEqual([2_000_000]);
  });

  test("once the receiver acks, at most two frames are out; the rest wait for a keyframe", async () => {
    const { transport, streams, appStream } = setup();
    await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"] });
    const link = transport.streams[0]!;
    streams.data(appStream(), config);
    streams.data(appStream(), frame(true, 0));
    streams.data(appStream(), frame(false, 1));
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta"]);
    link.ack(0); // the first ack: the window now applies, one frame is out
    streams.data(appStream(), frame(false, 2));
    streams.data(appStream(), frame(false, 3)); // two out already: dropped
    streams.data(appStream(), frame(false, 4)); // and so is every delta until a keyframe
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta", "delta"]);
    link.ack(1 * 33_333);
    link.ack(2 * 33_333);
    streams.data(appStream(), frame(false, 5)); // acked, but the dropped ones need a keyframe first
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta", "delta"]);
    streams.data(appStream(), frame(true, 6));
    await flush();
    expect(link.kinds().at(-1)).toBe("key");
  });

  /** A viewer that has acked once, then is offered `n` more deltas without another ack: how many got through. */
  async function deltasThrough(window: number | undefined, n: number): Promise<{ sent: number; got: { stream: string; window: number }; meta: StreamLinkMeta }> {
    const { transport, streams, appStream } = setup();
    const got = await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"], ...(window !== undefined ? { window } : {}) });
    const link = transport.streams[0]!;
    streams.data(appStream(), config);
    streams.data(appStream(), frame(true, 0));
    await flush();
    link.ack(0); // the window applies from the first ack, and nothing is out
    for (let i = 1; i <= n; i++) streams.data(appStream(), frame(false, i));
    await flush();
    return { sent: link.kinds().filter((k) => k === "delta").length, got, meta: link.meta as StreamLinkMeta };
  }

  test("the window is the receiver's to ask for: none asked is two, as before; a larger one lets that many frames be out", async () => {
    const old = await deltasThrough(undefined, 10);
    expect(old.sent).toBe(2);
    expect(old.got.window).toBe(2);
    expect(old.meta).toEqual({ v: 1, stream: old.got.stream, tab: "tab_1", computer: "Studio", acks: true }); // an older receiver's meta is untouched
    const six = await deltasThrough(6, 10);
    expect(six.sent).toBe(6);
    expect(six.got.window).toBe(6);
    expect(six.meta).toMatchObject({ acks: true, window: 6 });
  });

  test("a window is at least the default and at most 8", async () => {
    expect((await deltasThrough(1, 20)).sent).toBe(2);
    expect((await deltasThrough(0, 20)).got.window).toBe(2);
    expect((await deltasThrough(8, 20)).sent).toBe(8);
    expect((await deltasThrough(100, 20)).sent).toBe(8);
    expect((await deltasThrough(100, 20)).got.window).toBe(8);
  });

  test("a stream already running for the tab and the device keeps its window", async () => {
    const { streams } = setup();
    const first = await streams.start({ tab: "tab_1", device: "phone", window: 5 });
    const again = await streams.start({ tab: "tab_1", device: "phone", window: 8 });
    expect(again).toEqual(first);
    expect(first.window).toBe(5);
  });

  for (const end of ["stay", "leave", "end"]) test(`a still tab serves requests at 0 and 100 ms at 0 and 500 ms unless interrupted: ${end}`, async () => {
    const clock = new FakeClock(), transport = new FakeTransport(), app = new FakeApp();
    const streams = new TabStreams({ computer: "Studio", transport, app: () => app, now: () => clock.monotonic(), keyframeClock: clock });
    const target = { tab: "tab_1", device: "phone" };
    await streams.start(target);
    const id = streams.list()[0]!.appStream;
    streams.data(id, config);
    streams.data(id, frame(true, 0));
    await flush();
    const request = () => transport.streams[0]!.ack(0, true);
    const asks = () => app.of("stream-control").filter((c) => c.kind === "stream-control" && c.keyframe).length;
    request();
    clock.advance(100);
    request();
    request();
    clock.advance(100);
    expect(asks()).toBe(1);
    if (end === "leave") await streams.stop(target);
    if (end === "end") streams.data(id, { kind: "ended", reason: "stopped" });
    expect(clock.pending()).toBe(end === "stay" ? 1 : 0);
    clock.advance(299);
    expect(asks()).toBe(1);
    clock.advance(1);
    expect(asks()).toBe(end === "stay" ? 2 : 1);
    clock.advance(1_000);
    expect(asks()).toBe(end === "stay" ? 2 : 1);
    expect(clock.pending()).toBe(0);
    streams.close();
  });

  test("two viewers share the encoder but keep independent keyframe deadlines", async () => {
    const clock = new FakeClock(), transport = new FakeTransport(), app = new FakeApp();
    const streams = new TabStreams({ computer: "Studio", transport, app: () => app, keyframeClock: clock });
    await streams.start({ tab: "tab_1", device: "first" });
    await streams.start({ tab: "tab_1", device: "second" });
    const [a, b] = transport.streams;
    const asks = () => app.of("stream-control").filter((c) => c.kind === "stream-control" && c.keyframe).length;
    const joined = asks();
    a!.ack(0, true);
    clock.advance(100);
    a!.ack(0, true);
    b!.ack(0, true);
    expect(asks()).toBe(joined + 2);
    clock.advance(100);
    b!.ack(0, true);
    streams.deviceGone("first");
    expect(clock.pending()).toBe(1);
    clock.advance(399);
    expect(asks()).toBe(joined + 2);
    clock.advance(1);
    expect(asks()).toBe(joined + 3);
    streams.close();
  });

  test("an ack with flags bit 0 asks for a keyframe: deltas wait for it, the encoder is asked at once, at most every 500 ms, the bitrate is not lowered; plain acks ask for nothing", async () => {
    const { transport, app, streams, appStream, tick } = setup();
    await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"] });
    const link = transport.streams[0]!;
    const keyAsks = () => app.of("stream-control").filter((c) => (c as { keyframe?: boolean }).keyframe === true).length;
    streams.data(appStream(), config);
    streams.data(appStream(), frame(true, 0));
    streams.data(appStream(), frame(false, 1));
    await flush();
    link.ack(0);
    link.ack(1 * 33_333);
    const before = keyAsks();
    streams.data(appStream(), frame(false, 2));
    await flush();
    expect(keyAsks()).toBe(before); // plain acks ask for nothing
    expect(link.kinds()).toEqual(["config", "key", "delta", "delta"]);
    const kbps = streams.list()[0]!.kbps;
    link.ack(2 * 33_333, true); // the receiver couldn't decode: it needs a keyframe
    expect(keyAsks()).toBe(before + 1);
    streams.data(appStream(), frame(false, 3));
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta", "delta"]); // the delta waits
    tick(100);
    link.ack(2 * 33_333, true);
    expect(keyAsks()).toBe(before + 1); // inside 500 ms: not asked again
    tick(600);
    link.ack(2 * 33_333, true);
    expect(keyAsks()).toBe(before + 2);
    streams.data(appStream(), frame(true, 4));
    await flush();
    expect(link.kinds().at(-1)).toBe("key");
    expect(streams.list()[0]!.kbps).toBe(kbps);
    expect(streams.list()[0]!.lowered).toBe(0);
  });

  test("the ack's flags byte is bit 0 of offset 2, and the reader still returns the timestamps", () => {
    const plain = encodeStreamAck(5_000_000);
    const asking = encodeStreamAck(5_000_000, { needKeyframe: true });
    expect([plain[1], plain[2], asking[1], asking[2]]).toEqual([4, 0, 4, 1]);
    const r = new StreamAckReader();
    expect(r.push(plain)).toEqual([5_000_000]);
    expect(r.takeKeyRequest()).toBe(false);
    expect(r.push(asking)).toEqual([5_000_000]);
    expect(r.takeKeyRequest()).toBe(true);
    expect(r.takeKeyRequest()).toBe(false);
  });

  test("a receiver that never acks is not held to the window", async () => {
    const { transport, streams, appStream } = setup();
    await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"] });
    const link = transport.streams[0]!;
    streams.data(appStream(), config);
    streams.data(appStream(), frame(true, 0));
    for (let i = 1; i < 8; i++) streams.data(appStream(), frame(false, i));
    await flush();
    expect(link.kinds().length).toBe(9);
  });

  test("an ack with a payload over 1 KiB is refused; a small one is skipped by its length, across chunks, without a buffer of the stream", () => {
    const r = new StreamAckReader();
    const withPayload = (ts: number, n: number): Uint8Array => {
      const a = encodeStreamAck(ts);
      new DataView(a.buffer).setUint32(12, n);
      return new Uint8Array([...a, ...new Uint8Array(n)]);
    };
    const stream = new Uint8Array([...encodeStreamAck(1), ...withPayload(2, 500), ...encodeStreamAck(3)]);
    const got: number[] = [];
    for (let i = 0; i < stream.length; i += 7) got.push(...r.push(stream.slice(i, i + 7)));
    expect(got).toEqual([1, 2, 3]);
    expect(() => new StreamAckReader().push(withPayload(4, 2048).slice(0, 16))).toThrow();
  });

  test("a viewer's config over the area cap (7680x4320) is refused, though each side is under 16384", () => {
    const big = encodeStreamFrame({ kind: "config", codec: "h264", width: 16384, height: 16384, codecString: "avc1.42E028" });
    expect(() => decodeStreamFrame(big)).toThrow();
    expect(() => decodeStreamFrame(encodeStreamFrame({ kind: "config", codec: "h264", width: 7680, height: 4320, codecString: "avc1.42E028" }))).not.toThrow();
  });
});

describe("a relayed link: stills, no video", () => {
  const jpegConfig: StreamChunk = { kind: "config", codec: "jpeg", width: 960, height: 600, codecString: "jpeg" };
  const still = (t: number, size: number): StreamChunk => ({ kind: "frame", key: true, timestamp: t * 1000, data: new Uint8Array(size).fill(size % 251) });
  const streamCmds = (app: FakeApp) => app.of("stream") as Extract<AppTabCommand, { kind: "stream" }>[];

  test("on a relay the stream is jpeg stills whatever was asked, scaled and slow, and the answer and the meta say so", async () => {
    const { transport, app, streams } = setup();
    transport.path = "relay";
    const got = await streams.start({ tab: "tab_1", device: "phone", maxKbps: 5000, codecs: ["h264", "vp8"] });
    expect(got).toMatchObject({ mode: "stills" });
    expect((transport.streams[0]!.meta as StreamLinkMeta)).toEqual({ v: 1, stream: got.stream, tab: "tab_1", computer: "Studio", acks: true, relayed: true, mode: "stills" });
    expect(streamCmds(app)[0]).toMatchObject({ on: true, codecs: ["jpeg"], maxKbps: 120, maxWidth: 960 });
  });

  test("a picture is looked at once a second and sent when the page changed, or after 5 s whatever it did", async () => {
    const { transport, streams, appStream, tick } = setup();
    transport.path = "relay";
    await streams.start({ tab: "tab_1", device: "phone" });
    const link = transport.streams[0]!;
    streams.data(appStream(), jpegConfig);
    streams.data(appStream(), still(0, 2000)); // the first goes at once
    streams.data(appStream(), still(1, 2100)); // changed, but looked at less than a second after the last look: dropped for now
    await flush();
    expect(link.kinds()).toEqual(["config", "key"]);
    tick(1000);
    streams.data(appStream(), still(2, 2000)); // the same picture as the one sent: not sent
    await flush();
    expect(link.kinds()).toEqual(["config", "key"]);
    tick(1000);
    streams.data(appStream(), still(3, 2300)); // changed: sent
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "key"]);
    tick(1000);
    streams.data(appStream(), still(4, 2300)); // unchanged, 1 s after the last send
    await flush();
    expect(link.kinds()).toHaveLength(3);
    tick(4000);
    streams.data(appStream(), still(5, 2300)); // unchanged, 5 s after the last send: sent anyway
    await flush();
    expect(link.kinds()).toHaveLength(4);
  });

  test("a change inside the gap is shown at the end of the gap: the app is asked for its newest picture then, and only then", async () => {
    const { transport, app, streams, appStream, tick } = setup();
    transport.path = "relay";
    await streams.start({ tab: "tab_1", device: "phone" });
    const link = transport.streams[0]!;
    const asks = () => app.of("stream-control").filter((c) => (c as { keyframe?: boolean }).keyframe === true).length;
    streams.data(appStream(), jpegConfig);
    streams.data(appStream(), still(0, 2000));
    tick(300);
    streams.data(appStream(), still(1, 2100)); // changed, inside the second: passed over
    await flush();
    const before = asks();
    streams.refreshStills();
    expect(asks()).toBe(before); // the gap hasn't ended
    tick(700);
    streams.refreshStills();
    expect(asks()).toBe(before + 1); // it has: the app is asked
    streams.refreshStills();
    expect(asks()).toBe(before + 1); // once
    streams.data(appStream(), still(1, 2100)); // the app's newest picture comes, and is shown
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "key"]);
    // A page that sent nothing inside the gap asks for nothing.
    tick(1000);
    streams.refreshStills();
    expect(asks()).toBe(before + 1);
    streams.close();
  });

  test("a page that draws nothing: after 5 s the app is asked for its newest picture", async () => {
    const { transport, app, streams, appStream, tick } = setup();
    transport.path = "relay";
    await streams.start({ tab: "tab_1", device: "phone" });
    streams.data(appStream(), jpegConfig);
    streams.data(appStream(), still(0, 2000));
    await flush();
    const asks = () => app.of("stream-control").filter((c) => (c as { keyframe?: boolean }).keyframe === true).length;
    const before = asks();
    tick(3000);
    streams.refreshStills();
    expect(asks()).toBe(before);
    tick(2000);
    streams.refreshStills();
    expect(asks()).toBe(before + 1);
    // Due, it is asked for once, not on every tick; the next refresh asks again if nothing came.
    for (let i = 0; i < 8; i++) { tick(250); streams.refreshStills(); }
    expect(asks()).toBe(before + 1);
    tick(3000);
    streams.refreshStills();
    expect(asks()).toBe(before + 2);
    streams.close();
  });

  test("a still passed over later in the loop (the link's window is full) is fetched again at the next gap, not at the 5 s refresh", async () => {
    const { transport, app, streams, appStream, tick } = setup();
    transport.path = "relay";
    await streams.start({ tab: "tab_1", device: "phone" });
    const link = transport.streams[0]!;
    const asks = () => app.of("stream-control").filter((c) => (c as { keyframe?: boolean }).keyframe === true).length;
    streams.data(appStream(), jpegConfig);
    streams.data(appStream(), still(0, 2000));
    streams.data(appStream(), still(1, 2100)); // inside the gap
    await flush();
    link.ack(0); // the window applies now: the receiver has acked once
    tick(1000);
    streams.data(appStream(), still(2, 2200)); // looked at, changed, and sent: one frame is out unacked
    tick(1000);
    streams.data(appStream(), still(3, 2300)); // sent too: two are out, the window (2) is full
    tick(1000);
    streams.data(appStream(), still(4, 2400)); // changed, but the window is full: passed over
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "key", "key"]);
    const before = asks();
    tick(1000);
    streams.refreshStills();
    expect(asks()).toBe(before + 1); // fetched at the gap's end, long before the 5 s
    streams.close();
  });

  test("a direct link is as it was: video, no stills fields in the meta, no scaling asked of the app", async () => {
    const { transport, app, streams } = setup();
    transport.path = "direct";
    const got = await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"] });
    expect(got).toEqual({ stream: got.stream, window: 2 });
    expect(transport.streams[0]!.meta as StreamLinkMeta).toEqual({ v: 1, stream: got.stream, tab: "tab_1", computer: "Studio", acks: true });
    expect(streamCmds(app)[0]).toEqual({ kind: "stream", stream: streamCmds(app)[0]!.stream, on: true, maxKbps: 2500, codecs: ["h264"] });
    streams.close();
  });

  test("a link that falls back to a relay mid-stream turns its viewer to stills: a jpeg config, then pictures; the video encoder stops", async () => {
    const { transport, app, streams, appStream } = setup();
    transport.path = "direct";
    await streams.start({ tab: "tab_1", device: "phone", codecs: ["h264"] });
    const link = transport.streams[0]!;
    const videoStream = appStream();
    streams.data(videoStream, config);
    streams.data(videoStream, frame(true, 0));
    await flush();
    expect(link.kinds()).toEqual(["config", "key"]);
    transport.pathNow("phone", "relay");
    await flush();
    const cmds = streamCmds(app);
    expect(cmds.at(-2)).toMatchObject({ stream: videoStream, on: false });
    expect(cmds.at(-1)).toMatchObject({ on: true, codecs: ["jpeg"], maxKbps: 120, maxWidth: 960 });
    const stillsStream = cmds.at(-1)!.stream;
    expect(stillsStream).not.toBe(videoStream);
    streams.data(videoStream, frame(false, 1)); // the old encoder's last chunks go nowhere
    streams.data(stillsStream, jpegConfig);
    streams.data(stillsStream, still(2, 2000));
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "config", "key"]);
    expect(link.written[2]).toMatchObject({ kind: "config", codec: "jpeg", width: 960 });
    expect(streams.list()).toHaveLength(1);
    // And a viewer already on stills stays one when the watcher says relay again.
    transport.pathNow("phone", "relay");
    await flush();
    expect(streamCmds(app).at(-1)!.stream).toBe(stillsStream);
    streams.close();
  });

  test("a relay viewer and a direct jpeg viewer of one tab never share an encoder", async () => {
    const { transport, app, streams } = setup();
    transport.path = "relay";
    await streams.start({ tab: "tab_1", device: "phone" });
    transport.path = "direct";
    await streams.start({ tab: "tab_1", device: "laptop", codecs: ["jpeg"] });
    expect(streamCmds(app).map((c) => c.maxWidth)).toEqual([960, undefined]);
    streams.close();
  });
});
