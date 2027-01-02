// The screen host on fakes: a helper that speaks the wire's bytes, an in-memory link, no screen. A phone watches a
// display and gets the helper's frames unchanged; two viewers share one capture and a slow one holds back nobody; input
// and the cursor go over `screen.control`; the helper going away ends sessions with a reason; the last viewer leaving
// stops the capture.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { encodeStreamFrame } from "../../src/browser/stream";
import { ScreenHost, ScreenError } from "../../src/screen";
import { encodeScreenAck } from "../../src/screen/ack";
import { FakeHelper, FakeTransport, MAIN, SIDE, configFrame, flush, frameBytes, soundFrame, until, type ViewerStream } from "./fakes";

const A = "a".repeat(32);
const B = "b".repeat(32);

let hosts: ScreenHost[] = [];
afterEach(() => {
  for (const h of hosts.splice(0)) h.close();
});

function setup(o: { os?: "windows" | "linux"; tuning?: ConstructorParameters<typeof ScreenHost>[0]["tuning"]; now?: () => number; log?: (line: string) => void } = {}) {
  const helper = new FakeHelper();
  const transport = new FakeTransport();
  const events: { device: string; event: Record<string, unknown> }[] = [];
  const host = new ScreenHost({
    helper: o.os === undefined ? { spawn: helper.spawn } : { spawn: helper.spawn, os: o.os, desktop: async () => ({ type: "x11", env: {} }) },
    transport,
    tuning: { idleMs: 25, ...o.tuning },
    ...(o.now !== undefined ? { now: o.now } : {}),
    ...(o.log !== undefined ? { log: o.log } : {}),
    helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200 },
    emit: (device, event) => events.push({ device, event }),
    newId: (() => { let n = 0; return () => `sc_${++n}`; })(),
  });
  hosts.push(host);
  transport.onStream("screen.control", (s, meta, from) => host.attachControl(s, meta, from));
  return { helper, transport, host, events };
}
type Setup = ReturnType<typeof setup>;

/** The helper starts a stream: its config and a keyframe go out, the way the real one's first frames do. */
async function begin(s: Setup, device = A, display = 1, opts: { window?: number; maxKbps?: number; preview?: boolean } = {}) {
  const out = await s.host.watch({ device, display, ...opts });
  return out;
}
const lastViewerStream = (s: Setup): ViewerStream => s.transport.streams[s.transport.streams.length - 1]!;

describe("a viewer watches a display", () => {
  test("it lists the displays, watches one, gets the helper's config, keyframe and frames unchanged, acks them, and stops", async () => {
    const s = setup();
    const listed = await s.host.displays();
    expect(listed.displays.map((d) => d.id)).toEqual([1, 2]);
    expect(listed.reason).toBeUndefined();
    expect(s.helper.spawned).toBe(1);

    const watched = await begin(s, A, 1, { window: 3, maxKbps: 4000 });
    expect(watched).toEqual({ stream: "sc_1", display: 1, window: 3 });
    expect(s.helper.ops("start")).toEqual([{ op: "start", display: 1, maxKbps: 4000, fps: 60, window: 3 }]);
    const stream = lastViewerStream(s);
    expect([stream.label, stream.priority, stream.meta]).toEqual(["screen.stream", "screenshots", { v: 1, stream: "sc_1", display: 1, acks: true, window: 3 }]);

    const config = configFrame();
    const key = frameBytes(true, 1000);
    const delta = frameBytes(false, 2000);
    s.helper.pieces = 5; // the wire arrives in small pieces
    s.helper.video(config);
    s.helper.video(key);
    s.helper.video(delta);
    await flush();
    expect(stream.kinds()).toEqual(["config", "key", "delta"]);
    // The frames are the helper's own bytes.
    expect(stream.written).toEqual([config, key, delta]);

    stream.push(encodeScreenAck(1000));
    stream.push(encodeScreenAck(2000));
    expect(s.helper.ops("ack").map((o) => o.timestamp)).toEqual([1000, 2000]);
    expect(s.helper.ops("ack").every((o) => o.needKeyframe === false)).toBe(true);

    s.host.stop({ device: A, stream: "sc_1" });
    await flush();
    expect(stream.lastEnded()).toEqual({ kind: "ended", reason: "stopped" });
    expect(stream.ended).toBe(true);
    await until(() => s.helper.ops("stop").length === 1);
    // No one is watching: the helper goes after its idle time.
    await until(() => s.helper.ops("shutdown").length === 1);
    expect(s.host.sessions()).toEqual([]);
  });

  test("asking again for the same display from the same device answers the same session and opens no second stream", async () => {
    const s = setup();
    const one = await begin(s);
    const two = await begin(s);
    expect(two).toEqual(one);
    expect(s.transport.streams).toHaveLength(1);
    expect(s.helper.ops("start")).toHaveLength(1);
  });

  test("the displays list is empty with a reason when there is no helper, and a watch is refused as not on this environment yet", async () => {
    const transport = new FakeTransport();
    const host = new ScreenHost({ helper: { unavailable: "screen control isn't on Windows yet" }, transport });
    hosts.push(host);
    expect(await host.displays()).toEqual({ displays: [], reason: "screen control isn't on Windows yet" });
    const refused = await host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ScreenError);
    expect((refused as ScreenError).code).toBe("unavailable");
    expect((refused as ScreenError).message).toContain("not on this environment yet");
    expect(transport.connected).toEqual([]);
  });

  test("a helper that can't be started says so in the list's reason and in the watch's refusal", async () => {
    const s = setup();
    s.helper.throwOnSpawn = "ENOENT";
    const listed = await s.host.displays();
    expect(listed.displays).toEqual([]);
    expect(listed.reason).toContain("ENOENT");
    const refused = await s.host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("unavailable");
    // It starts again once the program is there.
    s.helper.throwOnSpawn = undefined;
    expect((await s.host.displays()).displays).toHaveLength(2);
  });

  test("a helper that never says ready is let go of with a reason", async () => {
    const s = setup();
    s.helper.silent = true;
    const listed = await s.host.displays();
    expect(listed.displays).toEqual([]);
    expect(listed.reason).toContain("didn't start");
  });

  test("a display this environment doesn't have is refused before anything is opened", async () => {
    const s = setup();
    const refused = await s.host.watch({ device: A, display: 9 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("no_display");
    expect(s.transport.streams).toEqual([]);
    expect(s.helper.ops("start")).toEqual([]);
  });

  test("a capture that can't start (no permission, no encoder) refuses the watch with the helper's words and leaves nothing behind", async () => {
    const s = setup();
    s.helper.failStart = "capture could not start: the user declined";
    const refused = await s.host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("failed");
    expect((refused as ScreenError).message).toContain("the user declined");
    expect(lastViewerStream(s).aborted).toBeDefined();
    expect(s.host.sessions()).toEqual([]);
    expect(s.events).toEqual([]);
    // A later watch, once it can start, works; the helper was never told to stop what never ran.
    s.helper.failStart = undefined;
    expect((await begin(s)).display).toBe(1);
    expect(s.helper.ops("stop")).toEqual([]);
  });

  test("a device that can't be reached refuses the watch as offline and starts no capture", async () => {
    const s = setup();
    s.transport.offline.add(A);
    const refused = await s.host.watch({ device: A, display: 1 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("offline");
    expect(s.helper.ops("start")).toEqual([]);
  });

  test("a watch for another display while one is being watched is refused, and works once its viewers have gone", async () => {
    const s = setup();
    await begin(s, A, 1);
    const refused = await s.host.watch({ device: B, display: 2 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("busy");
    expect(s.helper.ops("start")).toHaveLength(1);
    s.host.stop({ device: A, stream: "sc_1" });
    expect((await s.host.watch({ device: B, display: 2 })).display).toBe(2);
    expect(s.helper.ops("start").map((o) => o.display)).toEqual([1, 2]);
    expect(s.helper.ops("stop")).toHaveLength(1);
  });

  test("a device can stop only its own session", async () => {
    const s = setup();
    await begin(s, A);
    expect(() => s.host.stop({ device: B, stream: "sc_1" })).toThrow(/no such screen session/);
    expect(() => s.host.stop({ device: A, stream: "sc_nope" })).toThrow(/no such screen session/);
    expect(s.host.sessions()).toHaveLength(1);
  });
});

describe("two viewers share one capture", () => {
  test("the second joins the running capture: its config first, a keyframe asked of the helper, and one start only", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1000));
    await flush();
    a.push(encodeScreenAck(1000));
    await begin(s, B);
    const b = lastViewerStream(s);
    expect(s.helper.ops("start")).toHaveLength(1);
    expect(b.kinds()).toEqual(["config"]);
    expect(s.helper.ops("keyframe")).toHaveLength(1);
    // The keyframe the helper makes for the joiner reaches both; the joiner takes its first frames from it.
    s.helper.video(frameBytes(true, 2000));
    s.helper.video(frameBytes(false, 3000));
    await flush();
    expect(b.kinds()).toEqual(["config", "key", "delta"]);
    expect(a.kinds()).toEqual(["config", "key", "key", "delta"]);
  });

  test("a viewer that stops acking is dropped to keyframes and the other keeps every frame", async () => {
    const s = setup();
    await begin(s, A, 1, { window: 2 });
    const a = lastViewerStream(s);
    await begin(s, B, 1, { window: 2 });
    const b = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    a.push(encodeScreenAck(1));
    for (let ts = 2; ts <= 9; ts++) {
      s.helper.video(frameBytes(false, ts));
      await flush();
      a.push(encodeScreenAck(ts));
    }
    expect(a.kinds()).toEqual(["config", "key", ...Array(8).fill("delta")]);
    // B was sent two frames (its window) and then nothing but what a keyframe will start again.
    expect(b.kinds()).toEqual(["config", "key", "delta"]);
    // The helper heard of every frame: A acknowledged each one B was or wasn't sent.
    expect(s.helper.ops("ack").map((o) => o.timestamp)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const slow = s.host.sessions().find((x) => x.device === B)!;
    expect(slow.waitingForKey).toBe(true);
    expect(slow.dropped).toBeGreaterThan(0);
    expect(s.host.sessions().find((x) => x.device === A)!.waitingForKey).toBe(false);
  });

  test("when the slow viewer catches up it asks for a keyframe and starts again from it", async () => {
    let now = 10_000;
    const s = setup({ now: () => now });
    await begin(s, A, 1, { window: 2 });
    await begin(s, B, 1, { window: 2 });
    const b = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    s.helper.video(frameBytes(false, 2));
    s.helper.video(frameBytes(false, 3)); // B's window is full: dropped, B waits for a keyframe
    await flush();
    expect(b.kinds()).toEqual(["config", "key", "delta"]);
    const asked = s.helper.ops("keyframe").length;
    expect(asked).toBeGreaterThan(0);
    now += 1500; // a keyframe asked for and not come is asked for again after a second
    b.push(encodeScreenAck(1));
    b.push(encodeScreenAck(2));
    expect(s.helper.ops("keyframe").length).toBe(asked + 1);
    s.helper.video(frameBytes(false, 4)); // a delta still waits for the keyframe
    s.helper.video(frameBytes(true, 5));
    await flush();
    expect(b.kinds()).toEqual(["config", "key", "delta", "key"]);
  });

  test("a full window times out even when the helper waits for an ack before sending another frame", async () => {
    const clock = new FakeClock(), helper = new FakeHelper(), transport = new FakeTransport();
    const host = new ScreenHost({ helper: { spawn: helper.spawn }, transport, now: () => clock.monotonic(), keyframeClock: clock, tuning: { ackTimeoutMs: 5000 } });
    hosts.push(host);
    await host.watch({ device: A, display: 1, window: 1 });
    helper.video(configFrame());
    helper.video(frameBytes(true, 1));
    await flush();
    clock.advance(4999);
    expect(helper.ops("ack")).toHaveLength(0);
    const asked = helper.ops("keyframe").length;
    clock.advance(1);
    expect(helper.ops("ack").map((o) => o.timestamp)).toEqual([1]);
    expect(helper.ops("keyframe")).toHaveLength(asked + 1);
    helper.video(frameBytes(true, 2));
    await flush();
    expect(transport.streams[0]!.kinds()).toEqual(["config", "key", "key"]);
    host.close();
    const ended = helper.ops("keyframe").length;
    clock.advance(5000);
    expect(helper.ops("keyframe")).toHaveLength(ended);
  });

  test("a viewer whose acks stop for good has its window let go of after the timeout, and goes on from a keyframe", async () => {
    let now = 1_000;
    const helper = new FakeHelper();
    const transport = new FakeTransport();
    const host = new ScreenHost({ helper: { spawn: helper.spawn }, transport, now: () => now, tuning: { idleMs: 25, ackTimeoutMs: 5000 }, newId: () => "sc_1" });
    hosts.push(host);
    await host.watch({ device: A, display: 1, window: 1 });
    const v = transport.streams[0]!;
    helper.video(configFrame());
    helper.video(frameBytes(true, 1));
    await flush();
    now += 6000; // the keyframe was never acknowledged
    helper.video(frameBytes(false, 2)); // the window is let go of; this delta waits for a keyframe
    helper.video(frameBytes(true, 3));
    await flush();
    expect(v.kinds()).toEqual(["config", "key", "key"]);
  });

  /** A moving screen (a frame every 100 ms, the helper's keyframe one frame after it is asked for) and one viewer that answers no picture until `answers`. */
  async function silentViewer(ms: number, moving = true) {
    const clock = new FakeClock(), helper = new FakeHelper(), transport = new FakeTransport();
    const host = new ScreenHost({ helper: { spawn: helper.spawn }, transport, now: () => clock.monotonic(), keyframeClock: clock });
    hosts.push(host);
    await host.watch({ device: A, display: 1, window: 2 });
    const v = transport.streams[0]!;
    helper.video(configFrame());
    let at = 0, served = helper.ops("keyframe").length;
    const picture = (key: boolean) => helper.video(frameBytes(key, ++at));
    const step = async (moves: boolean) => {
      clock.advance(100);
      const asked = helper.ops("keyframe").length > served;
      served = helper.ops("keyframe").length;
      if (asked || moves) picture(asked);
      await flush();
    };
    picture(true);
    await flush();
    for (let t = 0; t < ms; t += 100) await step(moving || t < 1000);
    /** The pictures the viewer has been sent, by the helper's count. */
    const sent = () => v.chunks().flatMap((c) => (c.kind === "frame" ? [{ at: c.timestamp, key: c.key }] : []));
    return { helper, v, step, sent, asks: () => helper.ops("keyframe").length, newest: () => at, answer: () => v.push(encodeScreenAck(sent().at(-1)!.at)) };
  }

  test("a viewer that answers nothing on a moving screen has a keyframe asked for once each time its window is let go of, not at every picture", async () => {
    const s = await silentViewer(60_000);
    expect(s.asks()).toBeGreaterThan(0); // it is sent a new picture every 5 s all the same
    expect(s.asks()).toBeLessThanOrEqual(12);
    expect(s.sent().filter((f) => f.key)).toHaveLength(1 + s.asks());
  });

  test("a viewer whose every answer takes a second has a keyframe asked for around its answers only", async () => {
    const s = await silentViewer(0);
    const due: { at: number; answers: number }[] = [];
    let known = 0, answered = 0;
    for (let t = 0; t < 30_000; t += 100) {
      while (due[0] !== undefined && due[0].at <= t) { s.v.push(encodeScreenAck(due.shift()!.answers)); answered++; }
      for (const f of s.sent().slice(known)) due.push({ at: t + 1000, answers: f.at });
      known = s.sent().length;
      await s.step(true);
    }
    expect(answered).toBeGreaterThan(40);
    expect(s.asks()).toBeGreaterThan(20);
    expect(s.asks()).toBeLessThan(120); // at every picture it was 245
  });

  for (const moving of [true, false]) test(`a viewer that answers again after 3 s is sent the newest picture at the next one, as a keyframe, and each one after it: ${moving ? "a moving screen" : "a screen that stood still meanwhile"}`, async () => {
    const s = await silentViewer(3_000, moving);
    const before = s.sent().length;
    expect(s.sent().at(-1)!.at).toBeLessThan(s.newest()); // what it shows is old
    s.answer();
    await s.step(moving);
    expect(s.sent().slice(before)).toEqual([{ at: s.newest(), key: true }]);
    for (let i = 0; i < 20; i++) {
      s.answer();
      await s.step(true);
      expect(s.sent().at(-1)!.at).toBe(s.newest());
    }
    expect(s.sent()).toHaveLength(before + 21);
  });

  for (const end of ["stay", "leave", "end"]) test(`a still screen serves requests at 0 and 100 ms at 0 and 500 ms unless interrupted: ${end}`, async () => {
    const clock = new FakeClock(), helper = new FakeHelper(), transport = new FakeTransport();
    const host = new ScreenHost({ helper: { spawn: helper.spawn }, transport, now: () => clock.monotonic(), keyframeClock: clock });
    hosts.push(host);
    const { stream } = await host.watch({ device: A, display: 1 });
    helper.video(configFrame());
    helper.video(frameBytes(true, 1));
    await flush();
    const request = () => transport.streams[0]!.push(encodeScreenAck(1, { needKeyframe: true }));
    const asks = () => helper.ops("keyframe").length;
    request();
    clock.advance(100);
    request();
    request();
    clock.advance(100);
    expect(asks()).toBe(1);
    if (end === "leave") host.stop({ device: A, stream });
    if (end === "end") helper.video(encodeStreamFrame({ kind: "ended", reason: "stopped" }));
    expect(clock.pending()).toBe(end === "stay" ? 1 : 0);
    clock.advance(299);
    expect(asks()).toBe(1);
    clock.advance(1);
    expect(asks()).toBe(end === "stay" ? 2 : 1);
    clock.advance(1_000);
    expect(asks()).toBe(end === "stay" ? 2 : 1);
    expect(clock.pending()).toBe(0);
  });

  test("a picture answered late is said in the log with how long it took, once a second at most; one answered in time is not", async () => {
    let now = 1_000;
    const said: string[] = [];
    const s = setup({ now: () => now, log: (line) => said.push(line) });
    await begin(s);
    const v = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1_000));
    await flush();
    now += 499;
    v.push(encodeScreenAck(1_000));
    s.helper.video(frameBytes(false, 2_000));
    s.helper.video(frameBytes(false, 3_000));
    await flush();
    const late = () => said.filter((l) => l.includes("was answered"));
    expect(late()).toEqual([]);
    now += 1_266;
    v.push(encodeScreenAck(2_000));
    v.push(encodeScreenAck(3_000));
    expect(late()).toEqual(["watch sc_1: a picture was answered 1266 ms after it was sent (2 of 2 out, 0 bytes the link had not taken, stream time 2 ms)"]);
  });

  test("an ack with flags bit 0 asks for a keyframe: deltas wait, the helper is asked once per half second, the bitrate stays", async () => {
    let now = 1_000;
    const helper = new FakeHelper();
    const transport = new FakeTransport();
    const host = new ScreenHost({ helper: { spawn: helper.spawn }, transport, now: () => now, tuning: { idleMs: 25 }, newId: () => "sc_1" });
    hosts.push(host);
    await host.watch({ device: A, display: 1, window: 4, maxKbps: 3000 });
    const v = transport.streams[0]!;
    helper.video(configFrame());
    helper.video(frameBytes(true, 1));
    helper.video(frameBytes(false, 2));
    await flush();
    const before = helper.ops("keyframe").length;
    v.push(encodeScreenAck(2, { needKeyframe: true }));
    v.push(encodeScreenAck(2, { needKeyframe: true })); // again at once: answered once
    expect(helper.ops("keyframe").length).toBe(before + 1);
    helper.video(frameBytes(false, 3));
    await flush();
    expect(v.kinds()).toEqual(["config", "key", "delta"]);
    now += 600;
    v.push(encodeScreenAck(2, { needKeyframe: true }));
    expect(helper.ops("keyframe").length).toBe(before + 2);
    helper.video(frameBytes(true, 4));
    await flush();
    expect(v.kinds()).toEqual(["config", "key", "delta", "key"]);
    expect(helper.ops("bitrate")).toEqual([]);
  });

  test("the helper's bitrate ceiling is the lowest any viewer can take", async () => {
    const s = setup();
    await begin(s, A, 1, { maxKbps: 8000 });
    await begin(s, B, 1, { maxKbps: 2000 });
    expect(s.helper.ops("bitrate").at(-1)).toEqual({ op: "bitrate", kbps: 2000 });
  });

  test("a viewer's write backlog past the high water mark has its deltas dropped until it has drained", async () => {
    const s = setup();
    await begin(s, A, 1, { window: 8, maxKbps: 100 });
    const a = lastViewerStream(s);
    a.auto = false; // the link takes nothing
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1, Array(80_000).fill(9)));
    await flush();
    s.helper.video(frameBytes(false, 2));
    await flush();
    expect(a.kinds()).toEqual(["config", "key"]);
    a.drain();
    await flush();
    s.helper.video(frameBytes(true, 3));
    await flush();
    expect(a.kinds()).toEqual(["config", "key", "key"]);
  });
});

describe("input and the cursor on screen.control", () => {
  test("input arrives in the display's own points and reaches the helper in global points, clamped to the display", async () => {
    const s = setup();
    await begin(s, A, 2); // the second display sits at (1440, 0)
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send(
      { kind: "move", x: 100, y: 50 },
      { kind: "down", button: "left", x: 100, y: 50 },
      { kind: "move", x: 99999, y: -40 },
      { kind: "wheel", dx: 0, dy: -120 },
      { kind: "keyDown", code: 56, flags: ["shift"] },
      { kind: "text", text: "héllo 🙂" },
    );
    const input = s.helper.ops("input");
    expect(input).toEqual([
      { op: "input", kind: "move", x: 1540, y: 50 },
      { op: "input", kind: "down", button: "left", x: 1540, y: 50, clicks: 1 },
      { op: "input", kind: "move", x: 1440 + SIDE.width - 1, y: 0 },
      { op: "input", kind: "wheel", dx: 0, dy: -120 },
      { op: "input", kind: "keyDown", code: 56, flags: ["shift"] },
      { op: "input", kind: "text", text: "héllo 🙂" },
    ]);
  });

  test("lines cut anywhere, and lines that aren't input, are read or ignored; a line over the cap ends the stream", async () => {
    const s = setup();
    await begin(s);
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    const whole = '{"kind":"move","x":3,"y":4}\n';
    c.push(new TextEncoder().encode(whole.slice(0, 9)));
    expect(s.helper.ops("input")).toEqual([]);
    c.push(new TextEncoder().encode(whole.slice(9)));
    c.send("not json", { kind: "teleport" }, { kind: "move", x: "1", y: 2 });
    expect(s.helper.ops("input")).toEqual([{ op: "input", kind: "move", x: 3, y: 4 }]);
    c.push(new TextEncoder().encode("x".repeat(70_000)));
    expect(c.aborted).toBeDefined();
  });

  test("what the viewer still holds down is released when its control stream ends, and when the session does", async () => {
    const s = setup();
    await begin(s);
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "down", button: "right", x: 10, y: 20 }, { kind: "keyDown", code: 55, flags: ["command"] }, { kind: "keyDown", code: 8 }, { kind: "keyUp", code: 8 });
    c.cut();
    const tail = s.helper.ops("input").slice(-2);
    expect(tail).toEqual([
      { op: "input", kind: "up", button: "right", x: 10, y: 20, clicks: 1 },
      { op: "input", kind: "keyUp", code: 55, flags: ["command"] },
    ]);
    // A second control stream for the same session is fine once the first is gone, and the end of the session releases too.
    const c2 = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    expect(c2.aborted).toBeUndefined();
    c2.send({ kind: "down", button: "left", x: 1, y: 2 });
    const n = s.helper.ops("input").length;
    s.host.stop({ device: A, stream: "sc_1" });
    expect(s.helper.ops("input")[n]).toEqual({ op: "input", kind: "up", button: "left", x: 1, y: 2, clicks: 1 });
    expect(c2.ended).toBe(true);
  });

  test("a pointer that comes with the helper's ready is kept for the viewer; a very large one goes without its sharp picture, or not at all", async () => {
    const s = setup();
    const at = { hotspot: { x: 1, y: 2 } };
    s.helper.first = [{ ev: "cursorShape", shapeId: "arrow", png: "AAAA", ...at }, { ev: "cursor", x: 30, y: 40, shapeId: "arrow" }];
    await begin(s, A);
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    await flush();
    expect(c.lines()).toEqual([{ ev: "cursorShape", shapeId: "arrow", png: "AAAA", ...at }, { ev: "cursor", x: 30, y: 40, shapeId: "arrow" }]);
    s.helper.event({ ev: "cursorShape", shapeId: "large", png: "BBBB", ...at, sharp: { png: "B".repeat(70_000), scale: 2 } });
    s.helper.event({ ev: "cursorShape", shapeId: "huge", png: "C".repeat(70_000), ...at });
    await flush();
    expect(c.lines().slice(2)).toEqual([{ ev: "cursorShape", shapeId: "large", png: "BBBB", ...at }]);
  });

  test("the cursor and its shapes go to the viewer in display points, shapes first, and a late control stream is sent the shapes known", async () => {
    const s = setup();
    await begin(s, A, 2);
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    s.helper.event({ ev: "cursorShape", shapeId: "arrow", png: "iVBORw0KGgo=", hotspot: { x: 1, y: 2 } });
    s.helper.event({ ev: "cursor", x: 1540, y: 60, shapeId: "arrow" });
    await flush();
    expect(c.lines()).toEqual([
      { ev: "cursorShape", shapeId: "arrow", png: "iVBORw0KGgo=", hotspot: { x: 1, y: 2 } },
      { ev: "cursor", x: 100, y: 60, shapeId: "arrow" },
    ]);
    c.cut();
    const late = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    await flush();
    expect(late.lines().map((l) => l.ev)).toEqual(["cursorShape", "cursor"]);
  });

  test("a button or a key still held when the capture ends on its own is released, by the helper's stop and by its ended frame", async () => {
    for (const end of ["stopped event", "ended frame"] as const) {
      const s = setup();
      await begin(s);
      const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
      c.send({ kind: "down", button: "left", x: 7, y: 8 }, { kind: "keyDown", code: 55, flags: ["command"] });
      s.helper.video(configFrame());
      const before = s.helper.ops("input").length;
      if (end === "stopped event") s.helper.event({ ev: "stopped", reason: "failed" });
      else s.helper.video(encodeStreamFrame({ kind: "ended", reason: "failed", message: "the display went away" }));
      await flush();
      expect([end, s.host.sessions()]).toEqual([end, []]);
      expect([end, s.helper.ops("input").slice(before)]).toEqual([end, [
        { op: "input", kind: "up", button: "left", x: 7, y: 8, clicks: 1 },
        { op: "input", kind: "keyUp", code: 55, flags: ["command"] },
      ]]);
      s.host.close();
    }
  });

  test("a helper that dies with a button held can inject no release: the session ends as failed, the viewer is told, and nothing throws", async () => {
    const s = setup();
    await begin(s);
    const c = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    c.send({ kind: "down", button: "left", x: 7, y: 8 });
    s.helper.exit(139);
    await flush();
    await flush();
    expect(s.host.sessions()).toEqual([]);
    expect(s.events.map((x) => x.event.type)).toEqual(["screen_ended"]);
    // No release was written to a dead helper (there is none to read it), and a new watch starts a new helper that holds nothing.
    expect(s.helper.ops("input").filter((o) => o.kind === "up")).toEqual([]);
    expect((await begin(s, A)).display).toBe(1);
  });

  test("a control stream for a session another device started is refused, as are an unknown session and a second stream for one session", async () => {
    const s = setup();
    await begin(s, A);
    const stranger = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, B);
    expect(stranger.aborted).toBeDefined();
    const unknown = s.transport.openFromViewer("screen.control", { stream: "sc_77" }, A);
    expect(unknown.aborted).toBeDefined();
    const meta = s.transport.openFromViewer("screen.control", { nope: 1 }, A);
    expect(meta.aborted).toBeDefined();
    expect(stranger.aborted).toBe(unknown.aborted); // an id says nothing about whose it is
    const own = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    expect(own.aborted).toBeUndefined();
    const second = s.transport.openFromViewer("screen.control", { stream: "sc_1" }, A);
    expect(second.aborted).toBeDefined();
    // Nothing the refused streams said reached the helper.
    stranger.send({ kind: "move", x: 1, y: 1 });
    expect(s.helper.ops("input")).toEqual([]);
  });
});

describe("the helper and the links going away", () => {
  test("a helper that stops ends every session with a reason, tells their devices, and the next watch starts a new helper", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    await begin(s, B);
    const b = lastViewerStream(s);
    s.helper.exit(139);
    await flush();
    for (const v of [a, b]) {
      expect(v.lastEnded()?.reason).toBe("failed");
      expect(v.lastEnded()?.message).toContain("stopped");
      expect(v.ended).toBe(true);
    }
    expect(s.events.map((e) => [e.device, e.event.type, e.event.reason]).sort()).toEqual([[A, "screen_ended", "failed"], [B, "screen_ended", "failed"]]);
    expect(s.host.sessions()).toEqual([]);
    expect((await begin(s, A)).display).toBe(1);
    expect(s.helper.spawned).toBe(2);
  });

  test("the helper ending its stream on its own ends the sessions with its own frame", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.event({ ev: "stopped", reason: "failed" });
    await flush();
    expect(a.lastEnded()?.reason).toBe("failed");
    expect(s.events.map((e) => e.event.type)).toEqual(["screen_ended"]);
    expect(s.host.sessions()).toEqual([]);
  });

  test("a device whose link goes down loses its session, quietly; the other viewer goes on", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    await begin(s, B);
    const b = lastViewerStream(s);
    s.transport.linkDown(A);
    expect(a.aborted).toBeDefined();
    expect(s.events).toEqual([]);
    expect(s.host.sessions().map((x) => x.device)).toEqual([B]);
    expect(s.helper.ops("stop")).toEqual([]);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    expect(b.kinds()).toEqual(["config", "key"]);
  });

  test("a viewer that ends its video stream leaves; a revoked device's sessions end", async () => {
    const helper = new FakeHelper();
    const transport = new FakeTransport();
    let revoke: (c: { type: "revoked"; id: string }) => void = () => {};
    const host = new ScreenHost({
      helper: { spawn: helper.spawn }, transport, tuning: { idleMs: 25 },
      devices: { watch: (fn: (c: never) => void) => { revoke = fn as never; return () => {}; } } as never,
      helperTimeouts: { readyMs: 200, displaysMs: 200, startMs: 200, stopMs: 200 },
    });
    hosts.push(host);
    await host.watch({ device: A, display: 1 });
    await host.watch({ device: B, display: 1 });
    transport.streams[0]!.cut();
    expect(host.sessions().map((x) => x.device)).toEqual([B]);
    revoke({ type: "revoked", id: B });
    expect(host.sessions()).toEqual([]);
    await until(() => helper.ops("stop").length === 1);
  });

  test("the last viewer leaving stops the capture; one that joins right after waits for the helper's word that it stopped", async () => {
    const s = setup();
    await begin(s, A);
    await begin(s, B);
    s.host.stop({ device: A, stream: "sc_1" });
    await flush();
    expect(s.helper.ops("stop")).toEqual([]);
    s.host.stop({ device: B, stream: "sc_2" });
    const again = s.host.watch({ device: A, display: 1 });
    expect((await again).display).toBe(1);
    expect(s.helper.ops("stop")).toHaveLength(1);
    expect(s.helper.ops("start")).toHaveLength(2);
    // The order the helper heard them in: start, stop, start.
    const order = s.helper.received.map((o) => o.op).filter((o) => o === "start" || o === "stop");
    expect(order).toEqual(["start", "stop", "start"]);
  });

  test("a watch whose viewer leaves before the helper has started stops the capture once it has", async () => {
    const s = setup();
    s.helper.holdStart = true;
    const pending = s.host.watch({ device: A, display: 1 });
    await until(() => s.helper.ops("start").length === 1);
    s.transport.linkDown(A);
    s.helper.event({ ev: "started", display: 1, width: 2880, height: 1800 });
    const result = await pending.catch((e: unknown) => e);
    expect((result as ScreenError).message).toMatch(/ended before it began/);
    await until(() => s.helper.ops("stop").length === 1);
    expect(s.events).toEqual([]);
  });

  test("the helper's own ended frame reaches the viewers as it is, and its device hears why", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    s.helper.video(configFrame());
    const ended = encodeStreamFrame({ kind: "ended", reason: "failed", message: "the display went away" });
    s.helper.video(ended);
    s.helper.event({ ev: "stopped", reason: "failed" });
    await flush();
    expect(a.written.at(-1)).toEqual(ended);
    expect(a.ended).toBe(true);
    expect(s.events).toEqual([{ device: A, event: { type: "screen_ended", stream: "sc_1", display: 1, reason: "failed", message: "the display went away" } }]);
    expect(s.host.sessions()).toEqual([]);
  });

  test("closing the host ends every session and shuts the helper down", async () => {
    const s = setup();
    await begin(s, A);
    const a = lastViewerStream(s);
    s.host.close();
    expect(a.lastEnded()?.reason).toBe("stopped");
    expect(s.events).toEqual([]);
    await until(() => s.helper.ops("shutdown").length === 1);
  });
});

describe("the helper's idle shutdown", () => {
  test("never comes under a list of the displays that is still waiting for its answer", async () => {
    const s = setup();
    await s.host.displays(); // arms the idle timer (25 ms here)
    s.helper.deaf.add("displays");
    const waiting = s.host.displays();
    await new Promise((r) => setTimeout(r, 70));
    expect(s.helper.ops("shutdown")).toEqual([]);
    s.helper.event({ ev: "displays", displays: [MAIN] });
    expect((await waiting).displays.map((d) => d.id)).toEqual([1]);
    // Once nothing is waiting, the helper goes after its idle time.
    await until(() => s.helper.ops("shutdown").length === 1);
  });
});

const STILLS_START = { op: "start", display: 1, maxKbps: 450, fps: 1, window: 8, codec: "jpeg", scale: 0.5, quality: 0.6 };

/** A still: the stream's `jpeg` config, then each picture a whole JPEG and a keyframe. */
const jpegConfig = (): Uint8Array => encodeStreamFrame({ kind: "config", codec: "jpeg", width: 1440, height: 900, codecString: "jpeg" });

const NARROW = { fps: 20, maxWidth: 1280 };

describe("the computer's sound", () => {
  const says = (s: Setup, stream: string, device: string, note: unknown) => {
    const c = s.transport.openFromViewer("screen.control", { stream }, device);
    c.push(new TextEncoder().encode(`${JSON.stringify(note)}\n`));
    return c;
  };
  const kindsOf = (v: ViewerStream) => v.written.map((b) => b[1]);

  test("goes to the viewer that asks and to no other, and the helper sends none once nobody listens", async () => {
    const s = setup();
    s.helper.sound = true;
    await begin(s);
    const first = lastViewerStream(s);
    await begin(s, B);
    const second = lastViewerStream(s);
    await until(() => s.helper.ops("start").length === 1);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    expect(s.helper.ops("sound")).toEqual([]);
    const c = says(s, "sc_1", A, { kind: "sound", on: true });
    expect(s.helper.ops("sound")).toEqual([{ op: "sound", on: true, kbps: 96 }]);
    s.helper.video(soundFrame(2));
    await flush();
    expect([kindsOf(first).includes(7), kindsOf(second).includes(7)]).toEqual([true, false]);
    // It is no picture: nothing waits for an ack of it.
    expect(first.written.at(-1)).toEqual(soundFrame(2));
    c.push(new TextEncoder().encode(`${JSON.stringify({ kind: "sound", on: false })}\n`));
    expect(s.helper.ops("sound").at(-1)).toEqual({ op: "sound", on: false });
    // A listener whose control goes stops it too.
    const again = says(s, "sc_2", B, { kind: "sound", on: true });
    again.cut();
    await until(() => s.helper.ops("sound").at(-1)!.on === false);
    expect(s.helper.ops("sound")).toHaveLength(4);
  });

  test("through a relay it is smaller and comes out of the pictures' share, not on top of it", async () => {
    const s = setup();
    s.helper.sound = true;
    s.transport.paths.set(A, "relay");
    await begin(s);
    await until(() => s.helper.ops("start").length === 1);
    says(s, "sc_1", A, { kind: "sound", on: true });
    expect(s.helper.ops("sound")).toEqual([{ op: "sound", on: true, kbps: 48 }]);
    expect(s.helper.ops("bitrate").at(-1)).toEqual({ op: "bitrate", kbps: 552 });
  });

  /** Two viewers of one screen whose helper can send one app's sound. */
  const two = async () => {
    const s = setup();
    s.helper.sound = s.helper.appSounds = true;
    await begin(s);
    const first = lastViewerStream(s);
    await begin(s, B);
    const second = lastViewerStream(s);
    await until(() => s.helper.ops("start").length === 1);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    return { s, first, second };
  };
  const heardBy = (v: ViewerStream) => v.written.filter((b) => b[1] === 7);
  const lines = (c: { written: Uint8Array[] }) => c.written.flatMap((b) => new TextDecoder().decode(b).trim().split("\n")).map((l) => JSON.parse(l) as Record<string, unknown>);

  test("each viewer hears what it chose, one app or the one in front, and nothing of the other's", async () => {
    const { s, first, second } = await two();
    says(s, "sc_1", A, { kind: "hear", app: "com.example.music" });
    expect(s.helper.ops("sounds")).toEqual([{ op: "sounds", list: [{ n: 1, kbps: 96, from: "app", app: "com.example.music" }] }]);
    const c = says(s, "sc_2", B, { kind: "sound", on: true });
    expect(s.helper.ops("sounds").at(-1)!.list).toEqual([{ n: 1, kbps: 96, from: "app", app: "com.example.music" }, { n: 2, kbps: 96, from: "all" }]);
    s.helper.video(soundFrame(2, [1], 1));
    s.helper.video(soundFrame(3, [2], 2));
    s.helper.video(soundFrame(4, [3], 77));
    await flush();
    // As a viewer knows a packet: which one it is stays between the helper and the engine.
    expect([heardBy(first), heardBy(second)]).toEqual([[soundFrame(2, [1])], [soundFrame(3, [2])]]);
    c.push(new TextEncoder().encode(`${JSON.stringify({ kind: "hear" })}\n`));
    expect(s.helper.ops("sounds").at(-1)!.list).toEqual([{ n: 1, kbps: 96, from: "app", app: "com.example.music" }, { n: 3, kbps: 96, from: "front" }]);
    // What was on its way of everything is not for it any more.
    s.helper.video(soundFrame(5, [2], 2));
    s.helper.video(soundFrame(6, [4], 3));
    await flush();
    expect(heardBy(second)).toEqual([soundFrame(3, [2]), soundFrame(6, [4])]);
    c.push(new TextEncoder().encode(`${JSON.stringify({ kind: "sound", on: false })}\n`));
    expect(s.helper.ops("sounds").at(-1)!.list).toHaveLength(1);
    expect(s.helper.ops("sound")).toEqual([]);
  });

  test("a stream that begins anew has the same choice, and never everything", async () => {
    const { s } = await two();
    says(s, "sc_1", A, { kind: "hear", app: "com.example.music" });
    s.helper.event({ ev: "started", display: 1, width: 2880, height: 1800 });
    expect(s.helper.ops("sounds").map((o) => o.list)).toEqual(Array(2).fill([{ n: 1, kbps: 96, from: "app", app: "com.example.music" }]));
  });

  test("the viewer is told who plays, and when its own app isn't open", async () => {
    const { s } = await two();
    const c = says(s, "sc_1", A, { kind: "hear", app: "com.example.music" }), d = says(s, "sc_2", B, { kind: "hear" });
    const apps = [{ app: "com.example.music", name: "Music" }];
    s.helper.event({ ev: "stats", soundApps: [...apps, { app: "", name: "x" }, { app: "a", name: "n".repeat(90) }, 7], soundGone: [] });
    expect(lines(c).at(-1)!.soundFrom).toEqual({ apps: [...apps, { app: "a", name: "n".repeat(80) }] });
    s.helper.event({ ev: "stats", soundApps: [], soundGone: [1] });
    expect([lines(c).at(-1)!.soundFrom, lines(d).at(-1)!.soundFrom]).toEqual([{ apps: [], gone: true }, { apps: [] }]);
  });

  test("a helper that sends only everything is never asked for it in an app's place, and no app is offered", async () => {
    const s = setup();
    s.helper.sound = true;
    await begin(s);
    await until(() => s.helper.ops("start").length === 1);
    const c = says(s, "sc_1", A, { kind: "hear", app: "com.example.music" });
    s.helper.event({ ev: "stats" });
    expect([s.helper.ops("sound"), s.helper.ops("sounds")]).toEqual([[], []]);
    expect(lines(c).at(-1)).toMatchObject({ ev: "stats", sound: true });
    expect("soundFrom" in lines(c).at(-1)!).toBe(false);
    // It had everything before: that ends too.
    c.push(new TextEncoder().encode(`${JSON.stringify({ kind: "sound", on: true })}\n${JSON.stringify({ kind: "hear" })}\n`));
    expect(s.helper.ops("sound").map((o) => o.on)).toEqual([true, false]);
  });

  test("a helper that knows no sound is asked for none", async () => {
    const s = setup();
    await begin(s);
    says(s, "sc_1", A, { kind: "sound", on: true });
    expect(s.helper.ops("sound")).toEqual([]);
  });
});

describe("a relayed link gets a smaller video, held to a ceiling", () => {
  test("a relayed viewer gets H.264 at the relay's size, rate and ceiling, and the answer and the meta say relayed", async () => {
    const s = setup();
    s.transport.paths.set(A, "relay");
    const out = await begin(s, A, 1);
    expect(out).toEqual({ stream: "sc_1", display: 1, window: 4, relayed: true });
    expect(lastViewerStream(s).meta).toEqual({ v: 1, stream: "sc_1", display: 1, acks: true, window: 4, relayed: true });
    expect(s.helper.ops("start")).toEqual([{ op: "start", display: 1, maxKbps: 600, window: 4, ...NARROW }]);
    expect(s.host.sessions()[0]).toMatchObject({ relayed: true, mode: "video", window: 4, maxKbps: 600 });
  });

  test("a viewer's own window is kept on a relay, and what it asks for is held to the relay's ceiling", async () => {
    const s = setup();
    s.transport.paths.set(A, "relay");
    s.transport.paths.set(B, "relay");
    expect((await begin(s, A, 1, { window: 3, maxKbps: 5000 })).window).toBe(3);
    expect(s.host.sessions().find((x) => x.device === A)!.maxKbps).toBe(600);
    await begin(s, B, 1, { maxKbps: 20 });
    expect(s.host.sessions().find((x) => x.device === B)!.maxKbps).toBe(100);
  });

  test("a preview is stills on any link, and no bitrate is steered in them", async () => {
    const s = setup();
    s.transport.paths.set(A, "relay");
    const out = await begin(s, A, 1, { preview: true });
    expect(out).toMatchObject({ relayed: true, mode: "stills" });
    expect(s.helper.ops("start")).toEqual([STILLS_START]);
    await begin(s, B, 1, { maxKbps: 200 });
    expect(s.helper.ops("bitrate")).toEqual([]);
  });

  test("a direct or a LAN link, and one whose path isn't known, get the full video as they always did and say nothing of a relay", async () => {
    for (const path of ["direct", "lan", undefined] as const) {
      const s = setup();
      if (path !== undefined) s.transport.paths.set(A, path);
      const out = await begin(s, A, 1, { maxKbps: 5000 });
      expect(Object.keys(out).sort()).toEqual(["display", "stream", "window"]);
      expect(Object.keys(lastViewerStream(s).meta as object).sort()).toEqual(["acks", "display", "stream", "v", "window"]);
      expect(s.helper.ops("start")).toEqual([{ op: "start", display: 1, maxKbps: 5000, fps: 60, window: 2 }]);
      expect(s.host.sessions()[0]).toMatchObject({ relayed: false, mode: "video" });
      s.host.close();
    }
  });

  test("a live session whose link falls back to a relay goes on smaller from a new config, with no ended frame; direct again for a while, it has the full video back", async () => {
    const s = setup({ tuning: { directAgainMs: 20 } });
    await begin(s, A, 1, { maxKbps: 6000 });
    const a = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    s.helper.holdStart = true;
    s.transport.linkPath(A, "relay");
    await flush();
    expect(s.helper.ops("start").at(-1)).toEqual({ op: "start", display: 1, maxKbps: 600, window: 8, ...NARROW });
    expect(s.host.sessions()[0]).toMatchObject({ relayed: true, mode: "video", maxKbps: 600 });
    // What is still in the pipe of the stream that is replaced is not sent, its config included.
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 2));
    await flush();
    expect(a.kinds()).toEqual(["config", "key"]);
    s.helper.event({ ev: "stopped", reason: "restarted" });
    s.helper.event({ ev: "started", display: 1, width: 1280, height: 800 });
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 3));
    await flush();
    expect(a.kinds()).toEqual(["config", "key", "config", "key"]);
    expect([a.ended, a.lastEnded()]).toEqual([false, undefined]);
    s.helper.holdStart = false;
    // A path that is direct for a moment only changes nothing.
    s.transport.linkPath(A, "direct");
    s.transport.linkPath(A, "relay");
    await Bun.sleep(40);
    expect(s.helper.ops("start")).toHaveLength(2);
    s.transport.linkPath(A, "direct");
    await until(() => s.helper.ops("start").length === 3);
    expect(s.helper.ops("start").at(-1)).toEqual({ op: "start", display: 1, maxKbps: 6000, fps: 60, window: 8 });
    expect(s.host.sessions()[0]).toMatchObject({ relayed: false, maxKbps: 6000 });
  });

  test("a restart that the helper can't make ends the session with a reason", async () => {
    const s = setup();
    await begin(s, A, 1);
    const a = lastViewerStream(s);
    s.helper.failStart = "the encoder couldn't start";
    s.transport.linkPath(A, "relay");
    await until(() => a.lastEnded() !== undefined);
    expect(a.lastEnded()?.reason).toBe("failed");
    expect(s.events.map((e) => e.event.type)).toEqual(["screen_ended"]);
    expect(s.host.sessions()).toEqual([]);
  });

  test("a relayed viewer joining a running full video whose restart fails: every viewer is told (screen_ended), the join is refused", async () => {
    const s = setup();
    await begin(s, A, 1, { maxKbps: 6000 });
    const a = lastViewerStream(s);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 1));
    await flush();
    s.transport.paths.set(B, "relay");
    s.helper.failStart = "the encoder couldn't start";
    const refused = await s.host.watch({ device: B, display: 1 }).catch((e: unknown) => e);
    expect((refused as ScreenError).code).toBe("failed");
    expect(a.lastEnded()?.reason).toBe("failed");
    expect(s.events.filter((x) => x.device === A).map((x) => x.event.type)).toEqual(["screen_ended"]);
    expect(s.host.sessions()).toEqual([]);
  });

  test("a relayed viewer joining a running full video makes it smaller for both; when it leaves, the direct one has the full video back", async () => {
    const s = setup();
    await begin(s, A, 1, { maxKbps: 6000 });
    s.transport.paths.set(B, "relay");
    const out = await begin(s, B, 1);
    expect(out).toEqual({ stream: "sc_2", display: 1, window: 4, relayed: true });
    expect(s.helper.ops("start").at(-1)).toMatchObject({ maxKbps: 600, ...NARROW });
    expect(s.host.sessions().map((x) => [x.device, x.mode, x.relayed])).toEqual([[A, "video", false], [B, "video", true]]);
    s.helper.video(configFrame());
    s.helper.video(frameBytes(true, 9));
    await flush();
    expect(lastViewerStream(s).kinds()).toEqual(["config", "key"]);
    s.host.stop({ device: B, stream: "sc_2" });
    expect(s.helper.ops("start").at(-1)).toEqual({ op: "start", display: 1, maxKbps: 6000, fps: 60, window: 8 });
  });
});

describe("better video: what every viewer can decode, and nothing else", () => {
  const hevc = (): Uint8Array => { const json = new TextEncoder().encode('{"codec":"hevc","width":2880,"height":1800,"codecString":"hev1.1.6.L153.B0"}'), f = new Uint8Array(16 + json.length); f.set([1, 1]); new DataView(f.buffer).setUint32(12, json.length); f.set(json, 16); return f; };
  const high = (): Uint8Array => encodeStreamFrame({ kind: "config", codec: "h264", width: 2880, height: 1800, codecString: "avc1.640034" });
  const plain = (): Uint8Array => encodeStreamFrame({ kind: "config", codec: "h264", width: 2880, height: 1800, codecString: "avc1.420034" });
  const ALL = ["hevc", "h264-high"];
  const said = (v: ViewerStream): string[] => v.written.filter((b) => b[1] === 1).map((b) => (JSON.parse(new TextDecoder().decode(b.subarray(16))) as { codecString: string }).codecString);
  const asked = (s: Setup): unknown[] => s.helper.ops("start").map((o) => o.codecs);
  const named = (s: Setup, device: string, codecs?: string[]) => s.host.watch({ device, display: 1, ...(codecs !== undefined ? { codecs } : {}) });

  test("a viewer that names nothing gets what it always got, to the byte", async () => {
    const s = setup();
    expect(await named(s, A)).toEqual({ stream: "sc_1", display: 1, window: 2 });
    expect(JSON.stringify(s.helper.ops("start"))).toBe('[{"op":"start","display":1,"maxKbps":20000,"fps":60,"window":2}]');
    expect(JSON.stringify(lastViewerStream(s).meta)).toBe('{"v":1,"stream":"sc_1","display":1,"acks":true,"window":2}');
    s.helper.video(plain());
    s.helper.video(frameBytes(true, 1));
    await flush();
    expect(lastViewerStream(s).written).toEqual([plain(), frameBytes(true, 1)]);
  });

  test("the helper is asked for what the viewer named, the best first; a name it doesn't know is left out", async () => {
    const s = setup();
    await named(s, A, ["h264-high", "av2", "hevc"]);
    expect(asked(s)).toEqual([ALL]);
    s.helper.video(hevc());
    s.helper.video(frameBytes(true, 1));
    await flush();
    expect(said(lastViewerStream(s))).toEqual(["hev1.1.6.L153.B0"]);
    expect(s.helper.ops("start")).toHaveLength(1);
  });

  test("one joins that named nothing: everyone goes on in H.264, never told an end, and the one that joined sees no HEVC; when it leaves the better one is back", async () => {
    const s = setup();
    await named(s, A, ALL);
    const a = lastViewerStream(s);
    s.helper.video(hevc());
    s.helper.video(frameBytes(true, 1));
    await flush();
    await named(s, B);
    const b = lastViewerStream(s);
    expect(asked(s)).toEqual([ALL, undefined]);
    s.helper.video(plain());
    s.helper.video(frameBytes(true, 2));
    await flush();
    expect(said(a)).toEqual(["hev1.1.6.L153.B0", "avc1.420034"]);
    expect(a.written.filter((f) => f[1] === 3)).toEqual([]);
    expect(said(b)).toEqual(["avc1.420034"]);
    s.host.stop({ device: B, stream: "sc_2" });
    expect(asked(s)).toEqual([ALL, undefined, ALL]);
    expect(s.events).toEqual([]);
  });

  for (const os of ["windows", "linux"] as const) test(`a ${os} computer is asked as before, and its video goes on whoever joins and leaves`, async () => {
    const s = setup({ os });
    await named(s, A, ALL);
    await named(s, B);
    s.helper.video(plain());
    s.helper.video(frameBytes(true, 1));
    await flush();
    s.host.stop({ device: B, stream: "sc_2" });
    expect(s.helper.ops("start").map((o) => Object.keys(o))).toEqual([["op", "display", "maxKbps", "fps", "window"]]);
    expect(said(s.transport.streams[0]!)).toEqual(["avc1.420034"]);
  });

  test("a preview asked for beside the running watch leaves its video as it is", async () => {
    const s = setup();
    const first = await named(s, A, ALL);
    s.helper.video(hevc());
    await flush();
    expect(await s.host.watch({ device: A, display: 1, preview: true })).toEqual(first);
    expect(asked(s)).toEqual([ALL]);
  });

  test("one joins that can show what runs: nothing is begun anew", async () => {
    const s = setup();
    await named(s, A, ALL);
    s.helper.video(high());
    s.helper.video(frameBytes(true, 1));
    await flush();
    await named(s, B, ["h264-high"]);
    expect(s.helper.ops("start")).toHaveLength(1);
    expect(said(lastViewerStream(s))).toEqual(["avc1.640034"]);
  });

  test("a viewer whose decoder failed asks again without HEVC: the same session, really in another video, once", async () => {
    const s = setup();
    const first = await named(s, A, ALL);
    s.helper.video(hevc());
    await flush();
    expect(await named(s, A, ["h264-high"])).toEqual(first);
    expect(asked(s)).toEqual([ALL, ["h264-high"]]);
    expect(s.transport.streams).toHaveLength(1);
    s.helper.video(high());
    s.helper.video(frameBytes(true, 2));
    await flush();
    expect(said(lastViewerStream(s))).toEqual(["hev1.1.6.L153.B0", "avc1.640034"]);
    await named(s, A, ["h264-high"]);
    expect(s.helper.ops("start")).toHaveLength(2);
  });

  test("a helper that can't make the better ones sends Baseline, and isn't asked over and over", async () => {
    const s = setup();
    await named(s, A, ALL);
    s.helper.video(plain());
    s.helper.video(frameBytes(true, 1));
    await flush();
    await named(s, B, ALL);
    expect(s.helper.ops("start")).toHaveLength(1);
    expect(said(lastViewerStream(s))).toEqual(["avc1.420034"]);
  });

  test("the helper's encoder for it fails: the capture begins anew, nobody is told an end", async () => {
    const s = setup();
    await named(s, A, ALL);
    s.helper.video(hevc());
    await flush();
    s.helper.event({ ev: "codecFailed", codec: "hevc" });
    expect(s.helper.ops("start")).toHaveLength(2);
    await flush();
    s.helper.video(high());
    s.helper.video(frameBytes(true, 2));
    await flush();
    expect(lastViewerStream(s).written.map((f) => f[1])).toEqual([1, 1, 2]);
  });

  test("two join in the same moment, one without HEVC: a config of the stream between never reaches it", async () => {
    const s = setup();
    await named(s, A, ALL);
    s.helper.video(high());
    await flush();
    await Promise.all([named(s, "c".repeat(32), ALL), named(s, B)]);
    s.helper.video(hevc());
    await flush();
    expect(said(s.transport.streams.at(-1)!)).toEqual([]);
  });

  test("through a relay the limits are the relay's, whatever the video; a preview names none", async () => {
    const s = setup();
    s.transport.paths.set(A, "relay");
    await named(s, A, ALL);
    expect(s.helper.ops("start")).toEqual([{ op: "start", display: 1, maxKbps: 600, window: 4, codecs: ALL, ...NARROW }]);
    const p = setup();
    await p.host.watch({ device: A, display: 1, preview: true, codecs: ALL });
    expect(p.helper.ops("start")).toEqual([STILLS_START]);
  });
});

// Keeps the two displays' geometry honest for the rows above.
test("the fake displays are the geometry the rows assume", () => {
  expect([MAIN.x, MAIN.y, SIDE.x, SIDE.y, SIDE.width]).toEqual([0, 0, 1440, 0, 1920]);
});

describe("a helper that doesn't answer", () => {
  test("a start it never answers ends the watch, and the next watch gets a new helper", async () => {
    const s = setup({ tuning: { idleMs: 60_000 } });
    s.helper.deaf.add("start");
    expect(begin(s)).rejects.toThrow("didn't start the capture");
    await until(() => s.helper.ops("shutdown").length === 1);
    s.helper.deaf.delete("start");
    await flush();
    await begin(s);
    expect(s.helper.spawned).toBe(2);
  });
});
