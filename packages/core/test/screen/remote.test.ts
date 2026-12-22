// The person's own app watching another computer through its own engine (`screen.remote.*`): two engines joined by the
// in-memory link network (A: `ScreenRemote`; B: the real `ScreenHost` behind `peer.call`, with a fake helper) and a fake app
// view on A's end. No process, no screen, no network.
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_FRAME_INPUT, SCREEN_REMOTE_METHODS } from "@waifucave/moss-protocol";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { encodeStreamFrame } from "../../src/browser/stream";
import type { MossConn } from "../../src/ipc/moss";
import { peerCall } from "../../src/links/peer-call";
import { mountScreen, type MountedScreen } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { encodeJsonFrame, FrameSplitter, ScreenRemote } from "../../src/screen/remote";
import { screenRemoteHandlers } from "../../src/screen/remote-methods";
import { AppDuplex, FakeHelper, configFrame, flush, frameBytes, until } from "./fakes";

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0).reverse()) s();
});

const conn = (connId: number): MossConn => ({ connId, role: "app", caller: { kind: "user", client: "app" }, features: [], clientName: "test", areas: new Set(), send() {}, notify() {}, follows: new Map() }) as unknown as MossConn;

function setup(o: { attachMs?: number; backlogMax?: number } = {}) {
  const net = new FakeLinkNetwork();
  const aT = net.endpoint("A");
  const bT = net.endpoint("B");
  const helper = new FakeHelper();
  const b: MountedScreen = mountScreen({
    transport: bT, helper: { spawn: helper.spawn }, tuning: { idleMs: 25 },
    helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300 },
    newId: (() => { let n = 0; return () => `sc_${++n}`; })(),
  });
  // B serves `peer.call` as its door does: the verdict, then the method's own handler as the peer.
  bT.handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => {
      const h = b.handlers[method];
      if (h === undefined) throw new Error(`no ${method}`);
      return h(p, { caller });
    },
  }, params, from));
  const a = new ScreenRemote({
    transport: aT, deviceOf: (name) => (name === "Studio" ? "B" : undefined), streamWaitMs: 300,
    ...(o.attachMs !== undefined ? { attachMs: o.attachMs } : {}), ...(o.backlogMax !== undefined ? { backlogMax: o.backlogMax } : {}),
    newId: (() => { let n = 0; return () => `sr_${++n}`; })(),
  });
  stops.push(() => { a.close(); b.close(); });
  return { net, aT, bT, helper, b, a };
}
type Setup = ReturnType<typeof setup>;

/** Watches display 1 of Studio and attaches a fake view. */
async function watched(s: Setup, owner = 1, args: { display?: number; window?: number } = {}) {
  const answer = await s.a.watch(owner, { computer: "Studio", display: args.display ?? 1, ...(args.window !== undefined ? { window: args.window } : {}) });
  const app = new AppDuplex();
  s.a.attach(answer.session, app);
  return { answer, app };
}

describe("the app's view watches another environment's display through its own engine", () => {
  test("preview has no input, then take over, move and type on the same display and stop", async () => {
    const s = setup();
    const display = (await s.a.displays("Studio")).displays[0]!.id;
    const preview = await s.a.watch(1, { computer: "Studio", display, preview: true });
    expect(preview.mode).toBe("stills");
    const stills = new AppDuplex();
    s.a.attach(preview.session, stills);
    expect(s.helper.ops("start")[0]!.codec).toBe("jpeg");
    stills.up(encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 1, y: 1 }));
    await flush();
    expect(s.helper.ops("input")).toHaveLength(0);
    s.a.stop(1, preview.session);
    const { answer, app } = await watched(s, 1, { display });
    expect(answer.mode).toBeUndefined();
    await until(() => s.b.host.sessions()[0]?.control === true);
    app.up(encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 30, y: 50 }),
      encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "keyDown", code: 36 }),
      encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "keyUp", code: 36 }));
    await until(() => s.helper.ops("input").length === 3);
    expect(s.helper.ops("input").map(op => op.kind)).toEqual(["move", "keyDown", "keyUp"]);
    s.a.stop(1, answer.session);
    await until(() => s.helper.ops("stop").length === 2);
    expect(s.b.host.sessions()).toEqual([]);
    expect(s.a.list()).toEqual([]);
  });
  test("lists B's displays through peer.call as the person", async () => {
    const s = setup();
    const out = await s.a.displays("Studio");
    expect(out.displays.map((d) => d.id)).toEqual([1, 2]);
    await expect(s.a.displays("Nowhere")).rejects.toMatchObject({ code: "not_found" });
  });

  test("it gets B's config, keyframe and frames byte for byte, its acks reach B's helper, and stop cleans up both sides", async () => {
    const s = setup();
    const { answer, app } = await watched(s, 1, { window: 3 });
    expect(answer).toEqual({ session: "sr_1", viewer: expect.any(String), computer: "Studio", display: 1, window: 3 });
    expect(s.helper.ops("start")).toHaveLength(1);
    const config = configFrame();
    const key = frameBytes(true, 1000);
    const delta = frameBytes(false, 2000);
    s.helper.video(config);
    s.helper.video(key);
    s.helper.video(delta);
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "key", "delta"]);
    expect(app.frames()).toEqual([config, key, delta]);

    app.up(encodeScreenAck(1000), encodeScreenAck(2000));
    await flush();
    await flush();
    expect(s.helper.ops("ack").map((o) => o.timestamp)).toEqual([1000, 2000]);

    s.a.stop(1, answer.session);
    await flush();
    await flush();
    expect(app.ended).toBe(true);
    expect(s.b.host.sessions()).toEqual([]);
    expect(s.helper.ops("stop")).toHaveLength(1);
    expect(s.a.list()).toEqual([]);
  });

  test("input from the view reaches B's helper as global points of B's display, and B's cursor comes back as event frames", async () => {
    const s = setup();
    const { app } = await watched(s);
    await flush();
    await flush();
    app.up(
      encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 100, y: 50 }),
      encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "text", text: "hi" }),
      encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "teleport" }),
    );
    await flush();
    await flush();
    expect(s.helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 100, y: 50 }, { op: "input", kind: "text", text: "hi" }]);
    s.helper.event({ ev: "cursorShape", shapeId: "arrow", png: "iVBORw0KGgo=", hotspot: { x: 1, y: 2 } });
    s.helper.event({ ev: "cursor", x: 30, y: 40, shapeId: "arrow" });
    await flush();
    await flush();
    expect(app.events()).toEqual([
      { ev: "cursorShape", shapeId: "arrow", png: "iVBORw0KGgo=", hotspot: { x: 1, y: 2 } },
      { ev: "cursor", x: 30, y: 40, shapeId: "arrow" },
    ]);
  });

  test("frames and cursor that came before the view attached are held and given to it first, in order", async () => {
    const s = setup();
    const answer = await s.a.watch(1, { computer: "Studio", display: 1, window: 8 });
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    s.helper.video(frameBytes(false, 2));
    await flush();
    await flush();
    const app = new AppDuplex();
    s.a.attach(answer.session, app);
    s.helper.video(frameBytes(false, 3));
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "key", "delta", "delta"]);
  });

  test("a relayed link: B sends the smaller video and A passes `relayed` and the frames through unchanged", async () => {
    const s = setup();
    s.net.setPath("A", "B", "relay");
    const { answer, app } = await watched(s);
    expect(answer).toEqual({ session: "sr_1", viewer: expect.any(String), computer: "Studio", display: 1, window: 4, relayed: true });
    expect(s.helper.ops("start")[0]).toMatchObject({ maxKbps: 600, fps: 20, maxWidth: 1280 });
    const jpegConfig = encodeStreamFrame({ kind: "config", codec: "jpeg", width: 1440, height: 900, codecString: "jpeg" });
    const picture = frameBytes(true, 5, [0xff, 0xd8, 0xff, 0xd9]);
    s.helper.video(jpegConfig);
    s.helper.video(picture);
    await flush();
    await flush();
    expect(app.frames()).toEqual([jpegConfig, picture]);
  });

  test("the view going away stops B; B's stream ending ends the view; an environment that goes away ends it as failed", async () => {
    const one = setup();
    const a1 = await watched(one);
    a1.app.cut();
    await flush();
    await flush();
    expect(one.b.host.sessions()).toEqual([]);
    expect(one.a.list()).toEqual([]);

    const two = setup();
    const a2 = await watched(two);
    two.net.partition("A", "B");
    await flush();
    await flush();
    expect(a2.app.kinds()).toEqual(["ended"]);
    expect(two.a.list()).toEqual([]);
  });

  test("B's own ended frame reaches the view and ends the session", async () => {
    const s = setup();
    const { app } = await watched(s);
    s.helper.video(configFrame());
    s.helper.video(encodeStreamFrame({ kind: "ended", reason: "failed", message: "the display went away" }));
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "ended"]);
    expect(app.ended).toBe(true);
    expect(s.a.list()).toEqual([]);
  });

  test("a view that doesn't attach in time loses its session, and B is stopped", async () => {
    const s = setup({ attachMs: 30 });
    await s.a.watch(1, { computer: "Studio", display: 1 });
    await until(() => s.a.list().length === 0, 500);
    await until(() => s.b.host.sessions().length === 0, 500);
  });

  test("a downlink that backs up has its deltas dropped, B is asked for a keyframe, and the view goes on from the next one", async () => {
    const s = setup({ backlogMax: 100 });
    const { app } = await watched(s);
    app.auto = false; // the view takes nothing
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1, Array(300).fill(7)));
    await flush();
    await flush();
    const asked = s.helper.ops("keyframe").length;
    s.helper.video(frameBytes(false, 2));
    s.helper.video(frameBytes(false, 3));
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "key"]);
    expect(s.helper.ops("keyframe").length).toBeGreaterThan(asked);
    app.drain();
    await flush();
    s.helper.video(frameBytes(true, 4));
    s.helper.video(frameBytes(false, 5));
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "key", "key", "delta"]);
  });
});

describe("one view of a display at a time", () => {
  test("a second watch of the same environment and display is refused cleanly, and the first view goes on", async () => {
    const s = setup();
    const { answer, app } = await watched(s);
    await expect(s.a.watch(2, { computer: "Studio", display: 1 })).rejects.toMatchObject({ code: "refused", message: expect.stringContaining("already being watched") });
    await expect(s.a.watch(1, { computer: "Studio", display: 1 })).rejects.toMatchObject({ code: "refused" });
    // The first view is untouched: B's frames still reach it, and B was not stopped.
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    await flush();
    expect(app.kinds()).toEqual(["config", "key"]);
    expect(s.helper.ops("stop")).toEqual([]);
    expect(s.a.list().map((x) => x.session)).toEqual([answer.session]);
  });

  test("two watches asked together: one runs, the other is refused", async () => {
    const s = setup();
    const results = await Promise.allSettled([s.a.watch(1, { computer: "Studio", display: 1 }), s.a.watch(2, { computer: "Studio", display: 1 })]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(s.a.list()).toHaveLength(1);
  });

  test("a stream that arrives under a name already waiting replaces the older one, which is aborted", async () => {
    const s = setup();
    const link = await s.bT.connect("A");
    const first = link.openStream("screen.stream", "screenshots", { stream: "dup" });
    let firstEnded: Error | undefined;
    first.onEnd((e) => { firstEnded = e ?? new Error("ended"); });
    await flush();
    const second = link.openStream("screen.stream", "screenshots", { stream: "dup" });
    await flush();
    await flush();
    expect(firstEnded).toBeDefined();
    second.abort("done");
  });
});

describe("who may do what", () => {
  test("another connection can't stop the session; an unknown session or a second view is refused; an environment that isn't there is not found", async () => {
    const s = setup();
    const answer = await s.a.watch(1, { computer: "Studio", display: 1 });
    expect(() => s.a.stop(2, answer.session)).toThrow(/no such screen session/);
    const stray = new AppDuplex();
    expect(() => s.a.attach("sr_99", stray)).toThrow(/no such screen session/);
    expect(stray.aborted).toBeDefined();
    const first = new AppDuplex();
    s.a.attach(answer.session, first);
    const second = new AppDuplex();
    expect(() => s.a.attach(answer.session, second)).toThrow(/already has its view/);
    expect(second.aborted).toBeDefined();
    await expect(s.a.watch(1, { computer: "Nowhere", display: 1 })).rejects.toMatchObject({ code: "not_found" });
    s.a.closeOwner(1);
    await flush();
    expect(first.ended).toBe(true);
    expect(s.a.list()).toEqual([]);
  });

  test("B refuses a watch of a display it doesn't have, and the refusal reaches the app as the engine's words", async () => {
    const s = setup();
    await expect(s.a.watch(1, { computer: "Studio", display: 9 })).rejects.toMatchObject({ message: expect.stringContaining("no display 9") });
    expect(s.a.list()).toEqual([]);
  });

  test("the app's calls are the person's own (role app, userOnly), parse their params, and run for the connection that made them", async () => {
    const s = setup();
    for (const spec of Object.values(SCREEN_REMOTE_METHODS)) expect([spec.name, [...spec.roles], spec.userOnly]).toEqual([spec.name, ["app"], true]);
    const h = screenRemoteHandlers(s.a);
    expect(await h["screen.remote.displays"]!(conn(7), { computer: "Studio" })).toMatchObject({ displays: [{ id: 1 }, { id: 2 }] });
    await expect(h["screen.remote.watch"]!(conn(7), { computer: "Studio" })).rejects.toMatchObject({ code: -32602 });
    const w = (await h["screen.remote.watch"]!(conn(7), { computer: "Studio", display: 1 })) as { session: string };
    await expect(h["screen.remote.stop"]!(conn(8), { session: w.session })).rejects.toMatchObject({ code: -32004 });
    expect(await h["screen.remote.stop"]!(conn(7), { session: w.session })).toEqual({ ok: true });
    await until(() => s.helper.ops("stop").length === 1);
  });
});

describe("the frame format's two ends", () => {
  test("frames are cut by their own length however the bytes come, and a length over the cap breaks the stream", () => {
    const frames = [configFrame(), frameBytes(true, 1, Array(500).fill(1)), encodeJsonFrame(5, { ev: "cursor", x: 1, y: 2, shapeId: "a" })];
    const bytes = new Uint8Array(frames.reduce((n, f) => n + f.byteLength, 0));
    let at = 0;
    for (const f of frames) {
      bytes.set(f, at);
      at += f.byteLength;
    }
    for (const size of [1, 7, 100, bytes.byteLength]) {
      const sp = new FrameSplitter();
      const out: Uint8Array[] = [];
      for (let i = 0; i < bytes.byteLength; i += size) out.push(...sp.push(bytes.subarray(i, i + size)));
      expect(out).toEqual(frames);
    }
    const big = new Uint8Array(16);
    new DataView(big.buffer).setUint32(12, 70_000);
    expect(() => new FrameSplitter(64 * 1024).push(big)).toThrow();
  });
});
