// The two general doors to the engine's named streams: a plugin's component or host half (`streams.fromEngine`,
// `streams.intoEngine`, gated on the offer's capability) and the app window (`stream.open` and its kin, the person's own
// connection). The hub's flow control is the same for both. The first rows use a bare offer (nothing here knows the screen);
// the last carry a screen session's frames through the window door, on two in-memory engines.
import { afterEach, describe, expect, test } from "bun:test";
import { STREAM_EVENT_NOTIFICATION, SCREEN_FRAME_INPUT } from "@waifucave/moss-protocol";
import { encodeStreamFrame } from "../../src/browser/stream";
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
function viewerEngines(o: { deviceOf?: (n: string) => string | undefined } = {}) {
  const net = new FakeLinkNetwork();
  const helper = new FakeHelper();
  const b = mountScreen({ transport: net.endpoint("B"), helper: { spawn: helper.spawn }, tuning: { idleMs: 25 }, helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 } });
  net.endpoint("B").handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => b.handlers[method]!(p, { caller }),
  }, params, from));
  const remote = new ScreenRemote({ transport: net.endpoint("A"), deviceOf: o.deviceOf ?? ((n) => (n === "Studio" ? "B" : undefined)), streamWaitMs: 300 });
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
  test("only a computer on the person's own device list is reached: an unpaired or revoked one is not found, and nothing is opened", async () => {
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
    const name = `screen.remote/${answer.session}`;
    e.api["streams.fromEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}]);
    expect(() => e.api["streams.intoEngine"]!(ctxOf(["screen.remote"], "viewer-b"), [name, {}, () => {}])).toThrow(/another viewer/);
    expect(() => e.api["streams.fromEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}])).toThrow(/already open/);
    // Without the capability a plugin opens none.
    expect(() => e.api["streams.intoEngine"]!(ctxOf([], "viewer-a"), [name, {}, () => {}])).toThrow(/holds screen.remote/);
    e.api["streams.intoEngine"]!(ctxOf(["screen.remote"], "viewer-a"), [name, {}, () => {}]);
    expect(e.remote.list()[0]!.attached).toBe(true);
  });

  test("a relayed link gives the window stills, or says why not, and never stalls: B sends JPEG pictures and the window reads them", async () => {
    const e = viewerEngines();
    e.net.setPath("A", "B", "relay");
    const answer = await e.remote.watch(7, { computer: "Studio", display: 1 });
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
