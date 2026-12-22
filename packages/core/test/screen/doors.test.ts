// The two general doors to the engine's named streams: a plugin's component or host half (`streams.fromEngine`,
// `streams.intoEngine`, gated on the offer's capability) and the app window (`stream.open` and its kin, the person's own
// connection). The hub's flow control is the same for both. The first rows use a bare offer (nothing here knows the screen);
// the last carry a screen session's frames through the window door, on two in-memory engines.
import { afterEach, describe, expect, test } from "bun:test";
import { STREAM_EVENT_NOTIFICATION, SCREEN_FRAME_INPUT } from "@waifucave/moss-protocol";
import { encodeStreamFrame } from "../../src/browser/stream";
import { FrameSplitter } from "../../src/screen/remote";
import { peekFrame } from "../../src/screen/wire";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import type { MossConn } from "../../src/ipc/moss";
import { peerCall } from "../../src/links/peer-call";
import { mountScreen, RemoteHubPorts, ScreenRemote, encodeJsonFrame, screenStreamOffer } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { ENGINE, StreamHub, type StreamEvent } from "../../src/streams/hub";
import { streamsApi } from "../../src/streams/api";
import { streamWindowHandlers } from "../../src/streams/window-door";
import type { ApiCallContext } from "../../src/plugin-host/api/router";
import { FakeHelper, configFrame, flush, frameBytes, until } from "./fakes";

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0).reverse()) s();
});

const ctxOf = (granted: string[], pluginId = "viewer"): ApiCallContext => ({ pluginId, process: "ui", caller: { kind: "user", client: "app" }, record: { granted } as never, path: "streams.fromEngine" as never });

/** A bare offer: the engine writes whatever the test says into `out`, and reads what the plugin writes into `received`. */
function bareOffer(hub: StreamHub) {
  const received: Uint8Array[] = [];
  const reads: { id: string }[] = [];
  const writes: { id: string }[] = [];
  const stopOffer = hub.offer({
    prefix: "demo/",
    capability: "demo.watch",
    from: (who, _rest, listener) => {
      const s = hub.openFromEngine({ ...who, listener }, "demo/out");
      writes.push({ id: s.id });
      return s.stop;
    },
    into: (who, _rest, listener) => {
      const s = hub.openIntoEngine({ ...who, listener }, "demo/in", (e) => {
        if (e.type === "chunk") {
          received.push(e.data);
          hub.ack(e.id, ENGINE, e.data.length);
        }
      });
      reads.push({ id: s.id });
      return s.stop;
    },
  });
  return { received, reads, writes, stopOffer };
}

describe("a plugin's component reaches a stream a core feature offers", () => {
  test("it reads what the engine writes when its OK granted the offer's capability, and is refused one it didn't grant", async () => {
    const hub = new StreamHub();
    stops.push(() => hub.close());
    const offer = bareOffer(hub);
    const api = streamsApi({ hub });
    const got: Uint8Array[] = [];
    let id: string | undefined;
    const listener = (e: StreamEvent) => {
      if (e.type === "opened") id = e.id;
      if (e.type === "chunk") {
        got.push(e.data);
        hub.ack(e.id, { pluginId: "viewer", side: "ui" }, e.data.length);
      }
    };
    expect(() => api["streams.fromEngine"]!(ctxOf([]), ["demo/one", {}, listener])).toThrow(/holds demo.watch/);
    expect(() => api["streams.fromEngine"]!(ctxOf(["files"]), ["demo/one", {}, listener])).toThrow(/holds demo.watch/);
    expect(() => api["streams.fromEngine"]!(ctxOf(["demo.watch"]), ["nothing-offered/x", {}, listener])).toThrow(/no stream named/);
    const stop = api["streams.fromEngine"]!(ctxOf(["demo.watch"]), ["demo/one", {}, listener]) as () => void;
    await hub.write(offer.writes[0]!.id, ENGINE, new Uint8Array([1, 2, 3]));
    await until(() => got.length === 1);
    expect([...got[0]!]).toEqual([1, 2, 3]);
    expect(id).toBe(offer.writes[0]!.id);
    stop();
  });

  test("it writes what the engine reads (`into`), and a name offered only to read is not found to write", async () => {
    const hub = new StreamHub();
    stops.push(() => hub.close());
    const offer = bareOffer(hub);
    const api = streamsApi({ hub });
    let up: string | undefined;
    api["streams.intoEngine"]!(ctxOf(["demo.watch"]), ["demo/one", {}, (e: StreamEvent) => { if (e.type === "open") up = e.id; }]);
    await until(() => up !== undefined);
    await hub.write(up!, { pluginId: "viewer", side: "ui" }, new Uint8Array([9, 8]));
    await until(() => offer.received.length === 1);
    expect([...offer.received[0]!]).toEqual([9, 8]);
    offer.stopOffer();
    expect(() => api["streams.intoEngine"]!(ctxOf(["demo.watch"]), ["demo/one", {}, () => {}])).toThrow(/no stream named/);
  });

  test("an offer's prefix can't be taken twice, nor overlap another's", () => {
    const hub = new StreamHub();
    hub.offer({ prefix: "a/", capability: "x" });
    expect(() => hub.offer({ prefix: "a/", capability: "y" })).toThrow(/already offered/);
    expect(() => hub.offer({ prefix: "a/b/", capability: "y" })).toThrow(/already offered/);
    expect(() => hub.offer({ prefix: "no-slash", capability: "y" })).toThrow(/ending in/);
    hub.close();
  });
});

describe("the app window's door", () => {
  function conn(id = 1) {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const follows = new Map<string, () => void>();
    const c = { connId: id, role: "app", caller: { kind: "user", client: "app" }, features: [], clientName: "test", areas: new Set(), send() {}, notify: (method: string, params: Record<string, unknown>) => sent.push({ method, params }), follows } as unknown as MossConn;
    return { c, sent, follows };
  }

  test("a window reads what the engine writes in pieces it acknowledges, and back-pressure holds the writer until it does", async () => {
    const hub = new StreamHub();
    stops.push(() => hub.close());
    const offer = bareOffer(hub);
    const door = streamWindowHandlers({ hub });
    const w = conn();
    const { stream } = (await door["stream.open"]!(w.c, { name: "demo/one", dir: "from" })) as { stream: string };
    expect(stream).toBe(offer.writes[0]!.id);
    // 600 KiB written while the window acknowledges nothing: the hub sends at most a window ahead, and the writer waits.
    const piece = new Uint8Array(32 * 1024);
    let written = 0;
    const writer = (async () => {
      for (let i = 0; i < 19; i++) {
        await hub.write(stream, ENGINE, piece);
        written++;
      }
    })();
    await flush();
    await flush();
    const events = () => w.sent.filter((m) => m.method === STREAM_EVENT_NOTIFICATION && m.params.type === "chunk");
    const delivered = events().length * 32 * 1024;
    expect(delivered).toBeLessThanOrEqual(192 * 1024 + 32 * 1024);
    expect(delivered).toBeGreaterThan(0);
    expect(written).toBeLessThan(19);
    // The window consumes: more comes, until the writer is done.
    let acked = 0;
    while (written < 19 || events().length < 19) {
      const n = events().length;
      for (let i = acked; i < n; i++) await door["stream.ack"]!(w.c, { stream, bytes: 32 * 1024 });
      acked = n;
      await flush();
      if (n === events().length && written === 19) break;
    }
    await writer;
    expect(events().length).toBe(19);
  });

  test("a window writes what the engine reads, a read-only name is refused, another window can't touch the stream, and closing ends it", async () => {
    const hub = new StreamHub();
    stops.push(() => hub.close());
    const offer = bareOffer(hub);
    const door = streamWindowHandlers({ hub });
    const w = conn(1);
    const other = conn(2);
    const { stream } = (await door["stream.open"]!(w.c, { name: "demo/one", dir: "into" })) as { stream: string };
    expect(await door["stream.write"]!(w.c, { stream, data: Buffer.from([5, 6, 7]).toString("base64") })).toEqual({ ok: true });
    await until(() => offer.received.length === 1);
    expect([...offer.received[0]!]).toEqual([5, 6, 7]);
    await expect(door["stream.write"]!(other.c, { stream, data: "AA==" })).rejects.toMatchObject({ code: -32004 });
    await expect(door["stream.ack"]!(w.c, { stream, bytes: 1 })).rejects.toBeDefined();
    await expect(door["stream.open"]!(w.c, { name: "nothing/x", dir: "from" })).rejects.toMatchObject({ code: -32004 });
    for (const stop of w.follows.values()) stop(); // the window closes
    await until(() => !hub.has(stream));
  });
});

describe("a screen session's frames through the window door", () => {
  test("the window reads B's frames byte for byte on `from`, its acks and an input go up on `into`, back-pressure and stop included", async () => {
    const net = new FakeLinkNetwork();
    const helper = new FakeHelper();
    const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
    net.endpoint("B").handle("peer.call", (params, from) => peerCall({
      computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
      dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
    }, params, from));
    const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: (n) => (n === "Studio" ? "B" : undefined), streamWaitMs: 300 });
    const hub = new StreamHub();
    const ports = new RemoteHubPorts({ hub, remote });
    hub.offer(screenStreamOffer(ports));
    const door = streamWindowHandlers({ hub });
    stops.push(() => { remote.close(); b.close(); hub.close(); });
    const w = { sent: [] as { method: string; params: Record<string, unknown> }[], follows: new Map<string, () => void>() };
    const c = { connId: 7, role: "app", caller: { kind: "user", client: "app" }, features: [], clientName: "t", areas: new Set(), send() {}, notify: (method: string, params: Record<string, unknown>) => w.sent.push({ method, params }), follows: w.follows } as unknown as MossConn;

    const answer = await remote.watch(7, { computer: "Studio", display: 1 });
    const down = (await door["stream.open"]!(c, { name: `screen.remote/${answer.session}`, dir: "from" })) as { stream: string };
    const up = (await door["stream.open"]!(c, { name: `screen.remote/${answer.session}`, dir: "into" })) as { stream: string };
    expect(remote.list()[0]!.attached).toBe(true);

    const config = configFrame();
    const key = frameBytes(true, 1000);
    helper.video(config);
    helper.video(key);
    await until(() => w.sent.filter((m) => m.params.type === "chunk").length >= 1);
    const bytes = Buffer.concat(w.sent.filter((m) => m.params.type === "chunk").map((m) => Buffer.from(String(m.params.data), "base64")));
    for (const m of w.sent) await door["stream.ack"]!(c, { stream: down.stream, bytes: Buffer.from(String(m.params.data), "base64").length });
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array([...config, ...key]));

    const upBytes = new Uint8Array([...encodeScreenAck(1000), ...encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 1, y: 2 })]);
    await door["stream.write"]!(c, { stream: up.stream, data: Buffer.from(upBytes).toString("base64") });
    await until(() => helper.ops("input").length === 1 && helper.ops("ack").length === 1);
    expect(helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 1, y: 2 }]);
    expect(helper.ops("ack").map((o) => o.timestamp)).toEqual([1000]);

    remote.stop(7, answer.session);
    await until(() => w.sent.some((m) => m.params.type === "end" || m.params.type === "aborted"));
    await until(() => helper.ops("stop").length === 1);
  });
});

/** Two engines on the in-memory network, the hub with the screen's offer, and the window door: what both doors stand on. */
function viewerEngines(o: { deviceOf?: (n: string) => string | undefined; backlogMax?: number } = {}) {
  const net = new FakeLinkNetwork();
  const helper = new FakeHelper();
  const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
  net.endpoint("B").handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
  }, params, from));
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: o.deviceOf ?? ((n) => (n === "Studio" ? "B" : undefined)), streamWaitMs: 300, ...(o.backlogMax !== undefined ? { backlogMax: o.backlogMax } : {}) });
  const hub = new StreamHub();
  hub.offer(screenStreamOffer(new RemoteHubPorts({ hub, remote })));
  const door = streamWindowHandlers({ hub });
  stops.push(() => { remote.close(); b.close(); hub.close(); });
  const window = (connId: number) => {
    const sent: { method: string; params: Record<string, unknown> }[] = [];
    const c = { connId, role: "app", caller: { kind: "user", client: "app" }, features: [], clientName: "t", areas: new Set(), send() {}, notify: (method: string, params: Record<string, unknown>) => sent.push({ method, params }), follows: new Map<string, () => void>() } as unknown as MossConn;
    return { c, sent };
  };
  return { net, helper, b, remote, hub, door, window, api: streamsApi({ hub }) };
}

describe("the checks the hub already makes hold on both doors", () => {
  test("only an environment on the person's own device list is reached: an unpaired or revoked one is not found, and nothing is opened", async () => {
    // `deviceOf` in daemon-parts.ts answers only `links.registry.list()` entries that are not revoked and run the core (`list()`: "Devices still paired");
    // B's `screen.*` calls come only on a paired link through `peer.call` (links/peer-call.ts: "who calls is the device the link authenticated").
    const e = viewerEngines({ deviceOf: () => undefined });
    await expect(e.remote.watch(1, { computer: "Studio", display: 1 })).rejects.toMatchObject({ code: "not_found" });
    await expect(e.remote.displays("Studio")).rejects.toMatchObject({ code: "not_found" });
    expect(e.helper.spawned).toBe(0);
    expect(e.net.endpoint("A").links()).toEqual([]);
  });

  test("a window can't open another window's session, nor an unknown one", async () => {
    const e = viewerEngines();
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1 });
    const other = e.window(8);
    for (const dir of ["from", "into"] as const) {
      await expect(e.door["stream.open"]!(other.c, { name: `screen.remote/${answer.session}`, dir })).rejects.toMatchObject({ message: expect.stringContaining("another window's") });
    }
    await expect(e.door["stream.open"]!(other.c, { name: "screen.remote/sr_nobody", dir: "from" })).rejects.toMatchObject({ message: expect.stringContaining("no such screen session") });
    expect(e.hub.size).toBe(0);
    // The window that started it opens it.
    const own = e.window(7);
    expect(await e.door["stream.open"]!(own.c, { name: `screen.remote/${answer.session}`, dir: "from" })).toMatchObject({ stream: expect.any(String) });
  });

  test("a plugin can't take over the other half of a session another viewer opened, and a half is opened once", async () => {
    const e = viewerEngines();
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1 });
    const name = `screen.remote/${answer.session}/${answer.viewer}`;
    e.api["streams.fromEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}]);
    expect(() => e.api["streams.intoEngine"]!(ctxOf(["screen.remote"], "viewer-b"), [name, {}, () => {}])).toThrow(/another viewer/);
    expect(() => e.api["streams.fromEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}])).toThrow(/already open/);
    // Without the capability a plugin opens none.
    expect(() => e.api["streams.intoEngine"]!(ctxOf([], "viewer-a"), [name, {}, () => {}])).toThrow(/holds screen.remote/);
    e.api["streams.intoEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}]);
    expect(e.remote.list()[0]!.attached).toBe(true);
  });

  test("a preview on a relayed link gives the window stills and never stalls: B sends JPEG pictures and the window reads them", async () => {
    const e = viewerEngines();
    e.net.setPath("A", "B", "relay");
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1, preview: true });
    expect(answer).toMatchObject({ relayed: true, mode: "stills" });
    expect(e.helper.ops("start")[0]).toMatchObject({ codec: "jpeg", fps: 1, scale: 0.5 });
    const w = e.window(7);
    const down = (await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "from" })) as { stream: string };
    await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "into" });
    const jpegConfig = encodeStreamFrame({ kind: "config", codec: "jpeg", width: 1440, height: 900, codecString: "jpeg" });
    const picture = frameBytes(true, 5, [0xff, 0xd8, 0xff, 0xd9]);
    e.helper.video(jpegConfig);
    e.helper.video(picture);
    await until(() => Buffer.concat(w.sent.filter((m) => m.params.type === "chunk").map((m) => Buffer.from(String(m.params.data), "base64"))).length >= jpegConfig.byteLength + picture.byteLength);
    const bytes = new Uint8Array(Buffer.concat(w.sent.filter((m) => m.params.type === "chunk").map((m) => Buffer.from(String(m.params.data), "base64"))));
    expect(bytes).toEqual(new Uint8Array([...jpegConfig, ...picture]));
    await e.door["stream.ack"]!(w.c, { stream: down.stream, bytes: bytes.length });
    // A window that stops reading doesn't stall B: the pictures after the full window are dropped on the way (one at a time), not queued.
    const many = Array.from({ length: 12 }, (_, i) => frameBytes(true, 100 + i, Array(40_000).fill(1)));
    for (const f of many) e.helper.video(f);
    await flush();
    await flush();
    expect(e.remote.list()[0]!.backlog).toBeLessThan(8 * 1024 * 1024);
  });
});

describe("a window that stops reading never stalls B", () => {
  /** What the window has read so far: the frames (kind, key, timestamp) of the chunks it was sent. */
  const readFrames = (sent: { params: Record<string, unknown> }[]) => {
    const sp = new FrameSplitter();
    const out: { kind: number; key: boolean; ts: number }[] = [];
    for (const m of sent) {
      if (m.params.type !== "chunk") continue;
      for (const f of sp.push(new Uint8Array(Buffer.from(String(m.params.data), "base64")))) {
        const h = peekFrame(f);
        if (h !== undefined) out.push({ kind: h.kind, key: h.key, ts: h.timestamp });
      }
    }
    return out;
  };
  const readBytes = (sent: { params: Record<string, unknown> }[]) => sent.filter((m) => m.params.type === "chunk").reduce((n, m) => n + Buffer.from(String(m.params.data), "base64").length, 0);

  async function opened(e: ReturnType<typeof viewerEngines>, answer: { session: string }) {
    const w = e.window(7);
    const down = (await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "from" })) as { stream: string };
    const up = (await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "into" })) as { stream: string };
    /** The window's decoder acknowledges frame `ts` to B (up the uplink), as a viewer that decoded or dropped it does. */
    const ackUp = (ts: number) => e.door["stream.write"]!(w.c, { stream: up.stream, data: Buffer.from(encodeScreenAck(ts)).toString("base64") });
    /** The window reads what it was sent: every chunk acknowledged on the door. */
    let acked = 0;
    let ackedBytes = 0;
    const readAll = async () => {
      for (;;) {
        const n = w.sent.filter((m) => m.params.type === "chunk").length;
        if (n === acked) return;
        const fresh = w.sent.filter((m) => m.params.type === "chunk").slice(acked, n);
        acked = n;
        for (const m of fresh) {
          const n = Buffer.from(String(m.params.data), "base64").length;
          ackedBytes += n;
          await e.door["stream.ack"]!(w.c, { stream: down.stream, bytes: n });
        }
        await flush();
      }
    };
    return { w, ackUp, readAll, inFlight: () => readBytes(w.sent) - ackedBytes };
  }

  test("video: its backlog stays bounded, B is acknowledged and asked for a keyframe, and when it reads again it gets a keyframe and then current frames, not the backlog", async () => {
    const e = viewerEngines({ backlogMax: 100_000 });
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1, window: 8 });
    const { w, ackUp, readAll, inFlight } = await opened(e, answer);
    const big = (key: boolean, ts: number) => frameBytes(key, ts, Array(40_000).fill(ts % 250));
    e.helper.video(configFrame());
    e.helper.video(big(true, 1));
    await until(() => readFrames(w.sent).length >= 2);
    await readAll();
    await ackUp(1);
    // The window stops reading its downlink (it acknowledges nothing on the door) while B keeps sending 40 KB frames, each one
    // acknowledged up to B by a decoder that kept up: B is never held back.
    const N = 40;
    for (let ts = 2; ts < 2 + N; ts++) {
      e.helper.video(big(false, ts));
      await flush();
      await ackUp(ts);
    }
    await flush();
    await flush();
    const backlog = e.remote.list()[0]!.backlog;
    expect(backlog).toBeLessThan(100_000 + 80_000); // the cap and at most a frame or two past it, never the 1.6 MB B sent
    expect(inFlight()).toBeLessThanOrEqual(192 * 1024 + 32 * 1024); // bytes sent and not acknowledged: the hub's window (192 KiB) and at most one piece (32 KiB) more
    expect(e.helper.ops("keyframe").length).toBeGreaterThan(0); // A asked B for a keyframe
    expect(e.helper.ops("ack").length).toBeGreaterThanOrEqual(N - 2); // B's helper was acknowledged for what it sent: never blocked
    // The window reads again: what the hub holds drains (bounded), then B's keyframe and a delta arrive, and the window ends on them.
    await readAll();
    await until(() => e.remote.list()[0]!.backlog < 25_000);
    e.helper.video(big(true, 1000));
    e.helper.video(frameBytes(false, 1001));
    for (let i = 0; i < 20; i++) {
      await readAll();
      await flush();
    }
    const frames = readFrames(w.sent).filter((f) => f.kind === 2);
    expect(frames.at(-2)).toEqual({ kind: 2, key: true, ts: 1000 });
    expect(frames.at(-1)).toEqual({ kind: 2, key: false, ts: 1001 });
    expect(frames.length).toBeLessThan(N); // not the backlog: the frames dropped while it didn't read are gone
    const stale = frames.filter((f) => f.ts > 1 && f.ts < 1000);
    expect(stale.length).toBeLessThan(N - 20);
  });

  test("a preview's stills on a relayed link: a stalled window just misses pictures, and the next one it reads is current", async () => {
    const e = viewerEngines({ backlogMax: 100_000 });
    e.net.setPath("A", "B", "relay");
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1, preview: true });
    expect(answer).toMatchObject({ relayed: true, mode: "stills" });
    const { w, ackUp, readAll } = await opened(e, answer);
    const picture = (ts: number) => frameBytes(true, ts, [0xff, 0xd8, ...Array(40_000).fill(ts % 250), 0xff, 0xd9]);
    e.helper.video(encodeStreamFrame({ kind: "config", codec: "jpeg", width: 1440, height: 900, codecString: "jpeg" }));
    e.helper.video(picture(1));
    await until(() => readFrames(w.sent).length >= 2);
    await readAll();
    await ackUp(1);
    // 30 pictures while the window reads nothing: each is acknowledged to B (up), and the window's backlog never passes its cap.
    for (let ts = 2; ts < 32; ts++) {
      e.helper.video(picture(ts));
      await flush();
      await ackUp(ts);
    }
    await flush();
    expect(e.remote.list()[0]!.backlog).toBeLessThan(100_000 + 80_000);
    expect(e.helper.ops("ack").length).toBeGreaterThanOrEqual(25); // B's helper was never held waiting for the window
    await readAll();
    await until(() => e.remote.list()[0]!.backlog < 25_000);
    e.helper.video(picture(500));
    for (let i = 0; i < 20; i++) {
      await readAll();
      await flush();
    }
    const frames = readFrames(w.sent).filter((f) => f.kind === 2);
    expect(frames.at(-1)).toEqual({ kind: 2, key: true, ts: 500 }); // the next picture it reads is the current one
    expect(frames.length).toBeLessThan(30); // it missed pictures; it didn't get a backlog
  });
});

describe("a plugin component opens only the session its own window started", () => {
  test("another window's plugin, a guessed id and a wrong token are refused alike; the window's own panel, named or not, opens it", async () => {
    const e = viewerEngines();
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1, viewerPlugin: "moss-view" });
    const open = (plugin: string, name: string) => () => e.api["streams.fromEngine"]!(ctxOf(["screen.remote"], plugin), [name, {}, () => {}]);
    const base = `screen.remote/${answer.session}`;
    // A guessed id: no token. Another window's plugin: it never saw the token. Either way, as if the session didn't exist.
    expect(open("moss-view", base)).toThrow(/no such screen session/);
    expect(open("moss-view", `${base}/not-the-token`)).toThrow(/no such screen session/);
    expect(open("moss-view", "screen.remote/sr_guess/also-guess")).toThrow(/no such screen session/);
    // The token alone doesn't make another plugin the window's panel: the window named its plugin.
    expect(open("other-plugin", `${base}/${answer.viewer}`)).toThrow(/no such screen session/);
    expect(e.hub.size).toBe(0);
    // Its own panel: the plugin the window named, with the token the window was given.
    const stop = open("moss-view", `${base}/${answer.viewer}`)();
    expect(typeof stop).toBe("function");
    // A session with no plugin named takes any plugin that has the token (the window handed it to its own component).
    const f = viewerEngines();
    const open2 = await f.remote.watch(7, { computer: "Studio", display: 1 });
    expect(() => f.api["streams.fromEngine"]!(ctxOf(["screen.remote"], "any-panel"), [`screen.remote/${open2.session}/${open2.viewer}`, {}, () => {}])).not.toThrow();
  });
});

describe("what a window hears, and when", () => {
  test("a window hears no stream.event before the stream.open reply that names its stream, even when frames were waiting", async () => {
    const e = viewerEngines();
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1 });
    e.helper.video(configFrame());
    e.helper.video(frameBytes(true, 1));
    await flush();
    await flush();
    const w = e.window(7);
    const order: string[] = [];
    const orig = (w.c as unknown as { notify: (m: string, p: Record<string, unknown>) => void }).notify.bind(w.c);
    (w.c as unknown as { notify: (m: string, p: Record<string, unknown>) => void }).notify = (m: string, p: Record<string, unknown>) => { order.push(`event:${String(p.type)}`); orig(m, p); };
    // The uplink first, so that opening the downlink attaches the session and the held frames are written inside that very call.
    await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "into" });
    const reply = Promise.resolve(e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "from" })).then(() => order.push("reply"));
    await reply;
    await until(() => order.some((x) => x.startsWith("event:")));
    expect(order[0]).toBe("reply");
  });

  test("a closed window's session ends at once (closeOwner), the window's view told with an ended frame and B stopped", async () => {
    const e = viewerEngines();
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1 });
    const w = e.window(7);
    await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "from" });
    await e.door["stream.open"]!(w.c, { name: `screen.remote/${answer.session}`, dir: "into" });
    expect(e.remote.list()[0]!.attached).toBe(true);
    e.remote.closeOwner(7); // what the daemon's close hook does for a connection that closed
    expect(e.remote.list()).toEqual([]);
    await until(() => e.helper.ops("stop").length === 1);
    await until(() => w.sent.some((m) => m.params.type === "end" || m.params.type === "aborted"));
  });
});
