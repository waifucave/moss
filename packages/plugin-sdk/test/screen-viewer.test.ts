// The shared screen viewer (`src/screen-viewer`): frames in and pictures out, acks and keyframe requests, the window, the relayed notice
// and stills, the key table, pointer points, release on hide, and stop on close. Fakes stand for the decoders, the draw and the uplink.
import { cursorTransform } from "../src/screen-viewer/point";
import { describe, expect, test } from "bun:test";
import { SCREEN_CLIP_MAX, SCREEN_CLIP_PART, SCREEN_CLIP_RELAY_MAX, SCREEN_CODECS, SCREEN_FRAME_EVENT, SCREEN_FRAME_INPUT, SCREEN_FRAME_SOUND, SCREEN_RELAY_NOTICE, SCREEN_SOUND_APPS_MAX, SCREEN_TEXT_MAX } from "@waifucave/moss-protocol";
import {
  CLIP_MAX, CLIP_PART, CLIP_RELAY_MAX, decodable, displayPoint, encodeAck, encodeInput, FRAME_KIND, FrameReader, limitLine, numbersLine, pastedOf, Playhead, RELAY_NOTICE, SOUND_APPS_MAX, SOUND_IN_HAND_S, SOUND_LAG_MAX_S, TEXT_MAX, keyCodeFor, macKeyCode, modifierFlags, OWN_CLIPBOARD, ScreenViewer, wheelPixels,
  type Decoders, type Picture, type SoundOut, type ViewerOptions, type ViewerNumbers, type ViewerState,
} from "../src/screen-viewer";

const utf8 = new TextEncoder();
const text = new TextDecoder();

function frame(kind: number, flags: number, ts: bigint, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(16 + payload.byteLength);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1); v.setUint8(1, kind); v.setUint8(2, flags); v.setBigInt64(4, ts); v.setUint32(12, payload.byteLength);
  out.set(payload, 16);
  return out;
}
const json = (o: unknown) => utf8.encode(JSON.stringify(o));
const config = (codec: "h264" | "jpeg", w = 1920, h = 1080) => frame(1, 0, 0n, json({ codec, width: w, height: h, codecString: codec === "h264" ? "avc1.42E028" : "jpeg" }));
const key = (ts: bigint, data = [1, 2, 3]) => frame(2, 1, ts, new Uint8Array(data));
const delta = (ts: bigint) => frame(2, 0, ts, new Uint8Array([9]));
const ended = (reason: string, message?: string) => frame(3, 0, 0n, json({ reason, ...(message !== undefined ? { message } : {}) }));

/** The frames of one send, cut by their own lengths (what gathers during a send goes together in the next). */
const framesOf = (b: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length;) { const end = at + 16 + new DataView(b.buffer, b.byteOffset + at, 16).getUint32(12); out.push(b.slice(at, end)); at = end; }
  return out;
};
/** An ack read back: its timestamp and whether it asked for a keyframe. */
function readAck(b: Uint8Array): { ts: bigint; key: boolean } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  expect(v.getUint8(1)).toBe(4);
  return { ts: v.getBigInt64(4), key: (v.getUint8(2) & 1) === 1 };
}

class FakeVideoDecoder {
  static made: FakeVideoDecoder[] = [];
  state: "configured" | "closed" = "configured";
  decodeQueueSize = 0;
  configured: unknown;
  chunks: { type: string; timestamp: number }[] = [];
  constructor(readonly init: { output(f: unknown): void; error(e: unknown): void }) { FakeVideoDecoder.made.push(this); }
  configure(c: unknown) { this.configured = c; }
  decode(c: { type: string; timestamp: number }) { this.chunks.push(c); this.decodeQueueSize++; }
  close() { this.state = "closed"; }
  /** The decoder gives back the oldest `n` chunks as pictures. */
  output(n = 1) { for (let i = 0; i < n; i++) { const c = this.chunks.shift()!; this.decodeQueueSize--; this.init.output({ timestamp: c.timestamp, displayWidth: 1920, displayHeight: 1080, close() {} }); } }
}
class FakeChunk { constructor(readonly init: { type: string; timestamp: number }) { Object.assign(this, init); } }

function rig(over: Partial<ViewerOptions> = {}, decodeImage?: Decoders["decodeImage"]) {
  FakeVideoDecoder.made = [];
  const sent: Uint8Array[] = [];
  const drawn: Picture[] = [];
  const states: ViewerState[] = [];
  let stops = 0;
  const decoders: Decoders = {
    decodeImage: decodeImage ?? (async () => ({ image: {} as CanvasImageSource, width: 960, height: 540, close() {} })),
    VideoDecoder: FakeVideoDecoder as unknown as typeof VideoDecoder,
    EncodedVideoChunk: FakeChunk as unknown as typeof EncodedVideoChunk,
  };
  const viewer = new ScreenViewer({
    display: { width: 1440, height: 900 }, window: 2, moveEveryMs: 0, decoders,
    send: (b) => { sent.push(...framesOf(b)); },
    stop: () => { stops++; },
    draw: (p) => { drawn.push(p); },
    onState: (s) => states.push(s),
    ...over,
  });
  const inputs = () => sent.filter((b) => b[1] === 6).map((b) => JSON.parse(text.decode(b.slice(16))));
  const acks = () => sent.filter((b) => b[1] === 4).map(readAck);
  const acks$ = async () => { await viewer.settled(); await new Promise((d) => setTimeout(d, 0)); await viewer.settled(); return acks(); };
  const inputs$ = async () => { await viewer.settled(); return inputs(); };
  return { acks$, inputs$, viewer, sent, drawn, states, inputs, acks, stops: () => stops, decoder: () => FakeVideoDecoder.made.at(-1)! };
}

describe("the frame format", () => {
  test("the constants written here are the protocol's", () => {
    expect([FRAME_KIND.event, FRAME_KIND.input, TEXT_MAX, RELAY_NOTICE]).toEqual([SCREEN_FRAME_EVENT, SCREEN_FRAME_INPUT, SCREEN_TEXT_MAX, SCREEN_RELAY_NOTICE]);
  });

  test("a reader cuts frames from bytes that arrive in any pieces, and keeps the timestamp exact", async () => {
    const all = new Uint8Array([...config("h264"), ...key(9007199254740993n), ...ended("stopped", "bye")]);
    const reader = new FrameReader();
    const out = [...reader.push(all.slice(0, 5)), ...reader.push(all.slice(5, 40)), ...reader.push(all.slice(40))];
    expect(out.map((f) => f.kind)).toEqual(["config", "frame", "ended"]);
    const f = out[1]!;
    expect(f.kind === "frame" && f.timestamp).toBe(9007199254740993n);
    expect(f.kind === "frame" && f.key).toBe(true);
    expect(out[2]).toEqual({ kind: "ended", ended: { reason: "stopped", message: "bye" } });
  });

  test("an ack carries the frame's timestamp and bit 0 when a keyframe is needed; an input is kind 6 with its JSON", async () => {
    expect(readAck(encodeAck(123456789012n))).toEqual({ ts: 123456789012n, key: false });
    expect(readAck(encodeAck(5n, true))).toEqual({ ts: 5n, key: true });
    const b = encodeInput({ kind: "keyDown", code: 36 });
    expect([b[0], b[1], b[2]]).toEqual([1, 6, 0]);
    expect(JSON.parse(text.decode(b.slice(16)))).toEqual({ kind: "keyDown", code: 36 });
  });

  test("a frame that is not the format is refused, a cursor event is read, an unknown kind is skipped", async () => {
    expect(() => new FrameReader().push(new Uint8Array(16).fill(7))).toThrow();
    const ev = frame(5, 0, 0n, json({ ev: "cursor", x: 10, y: 20, shapeId: "arrow" }));
    const out = new FrameReader().push(new Uint8Array([...frame(77, 0, 0n), ...ev]));
    expect(out).toEqual([{ kind: "event", event: { ev: "cursor", x: 10, y: 20, shapeId: "arrow" } }]);
  });
});

describe("better video", () => {
  const better = (codec: "hevc" | "h264", codecString: string) => frame(1, 0, 0n, json({ codec, width: 1920, height: 1080, codecString }));
  const HEVC = better("hevc", "hev1.1.6.L153.B0"), HIGH = better("h264", "avc1.640034"), PLAIN = better("h264", "avc1.420034");
  const broken = (): never => { throw Object.assign(new Error("no"), { name: "NotSupportedError" }); };

  test("what the window's own decoder says it can show is named, and nothing else", async () => {
    const asked: string[] = [];
    const V = (can: (codec: string) => boolean): Decoders => ({ decodeImage: async () => broken(), VideoDecoder: { isConfigSupported: async (c: { codec: string }) => { asked.push(c.codec); return { supported: can(c.codec) }; } } as unknown as typeof VideoDecoder });
    expect(await decodable(V(() => true))).toEqual([...SCREEN_CODECS]);
    expect(asked).toEqual(["hev1.1.6.L153.B0", "avc1.640034"]);
    expect(await decodable(V((c) => c.startsWith("avc1")))).toEqual(["h264-high"]);
    expect(await decodable(V(() => broken()))).toEqual([]);
    expect(await decodable({ decodeImage: async () => broken() })).toEqual([]);
  });

  test("HEVC is decoded by its own name", () => {
    const r = rig({ codecs: ["hevc"] });
    r.viewer.feed(HEVC);
    expect(r.decoder().configured).toMatchObject({ codec: "hev1.1.6.L153.B0" });
  });

  for (const how of ["it isn't supported after all", "its first keyframe can't be decoded"]) test(`${how}: the computer is asked once for another, the picture stays, and the new stream goes on`, async () => {
    const r = rig({ codecs: ["hevc", "h264-high"] });
    r.viewer.feed(PLAIN);
    r.viewer.feed(key(1n));
    r.decoder().output();
    r.viewer.feed(HEVC);
    r.viewer.feed(key(2n));
    r.decoder().init.error(Object.assign(new Error("no"), { name: how.startsWith("it isn't") ? "NotSupportedError" : "EncodingError" }));
    // What still comes of that stream is dropped and acknowledged, and nothing more is asked.
    r.viewer.feed(new Uint8Array([...key(3n), ...delta(4n)]));
    expect(await r.acks$()).toEqual([1n, 2n, 3n, 4n].map((ts) => ({ ts, key: false })));
    expect(await r.inputs$()).toEqual([{ kind: "codecs", codecs: ["h264-high"] }]);
    expect(r.viewer.state.phase).toBe("live");
    r.viewer.feed(HIGH);
    r.viewer.feed(key(5n));
    r.decoder().output();
    expect(r.drawn).toHaveLength(2);
  });

  test("each is given up once, and with none left the view ends with the reason", async () => {
    const r = rig({ codecs: ["hevc", "h264-high"] });
    for (const c of [HEVC, HIGH, PLAIN]) { r.viewer.feed(c); r.viewer.feed(key(1n)); r.decoder().init.error(Object.assign(new Error("no"), { name: "NotSupportedError" })); }
    expect(await r.inputs$()).toEqual([{ kind: "codecs", codecs: ["h264-high"] }, { kind: "codecs", codecs: [] }]);
    expect(r.viewer.state).toMatchObject({ phase: "ended", message: "this window can't decode h264 video (avc1.420034)" });
  });

  test("a later picture that fails is a keyframe asked for, as always", async () => {
    const r = rig({ codecs: ["hevc"] });
    r.viewer.feed(HEVC);
    r.viewer.feed(key(1n));
    r.decoder().output();
    r.viewer.feed(delta(2n));
    r.decoder().init.error(Object.assign(new Error("no"), { name: "EncodingError" }));
    expect(await r.acks$()).toEqual([{ ts: 1n, key: false }, { ts: 2n, key: true }]);
    expect(await r.inputs$()).toEqual([]);
  });
});

describe("video", () => {
  test("a config and a keyframe configure the decoder and draw a picture; the ack waits for the decode and carries the exact timestamp", async () => {
    const r = rig();
    r.viewer.feed(config("h264"));
    expect(r.decoder().configured).toEqual({ codec: "avc1.42E028", codedWidth: 1920, codedHeight: 1080, optimizeForLatency: true });
    r.viewer.feed(key(1_000_000n));
    expect(await r.acks$()).toEqual([]);
    expect(r.decoder().chunks[0]).toMatchObject({ type: "key", timestamp: 1_000_000 });
    r.decoder().output();
    expect(r.drawn).toHaveLength(1);
    expect(await r.acks$()).toEqual([{ ts: 1_000_000n, key: false }]);
    expect(r.viewer.state.phase).toBe("live");
  });

  test("acks go out in the order the frames came, even when a later one is dropped first", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n), ...delta(2n)]));
    r.decoder().decodeQueueSize = 9; // the decoder is behind: the next delta is dropped at once
    r.viewer.feed(delta(3n));
    expect(await r.acks$()).toEqual([]);
    r.decoder().decodeQueueSize = 2;
    r.decoder().output(2);
    expect((await r.acks$()).map((a) => a.ts)).toEqual([1n, 2n, 3n]);
    expect((await r.acks$())[2]!.key).toBe(true);
  });

  test("a decoder error with nothing in the decoder asks for a keyframe with exactly one ack of the last timestamp", async () => {
    const r = rig();
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(4n)]));
    r.decoder().output(1);
    await r.acks$();
    const before = r.acks().length;
    r.decoder().init.error({ name: "EncodingError" });
    const after = (await r.acks$()).slice(before);
    expect(after).toEqual([{ ts: 4n, key: true }]);
  });

  test("a decoder that skips a frame's picture does not leave the frame unacknowledged: the later picture settles it", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n), ...delta(2n), ...delta(3n)]));
    const d = r.decoder();
    d.chunks.shift(); // frame 1 and 2 never come out
    d.chunks.shift();
    d.init.output({ timestamp: 3, displayWidth: 1920, displayHeight: 1080, close() {} });
    expect((await r.acks$()).map((a) => a.ts)).toEqual([1n, 2n, 3n]);
    expect(r.drawn).toHaveLength(1);
  });

  test("a delta before any keyframe is dropped and acknowledged; the keyframe that follows a config is not asked for", async () => {
    const r = rig();
    r.viewer.feed(new Uint8Array([...config("h264"), ...delta(1n)]));
    expect(await r.acks$()).toEqual([{ ts: 1n, key: false }]);
    expect(r.decoder().chunks).toHaveLength(0);
  });

  test("a decode error asks for a keyframe, drops the deltas until one comes, and opens a new decoder", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n), ...delta(2n)]));
    r.decoder().init.error({ name: "EncodingError" });
    expect(await r.acks$()).toEqual([{ ts: 1n, key: true }, { ts: 2n, key: false }]);
    r.viewer.feed(delta(3n));
    expect((await r.acks$()).at(-1)).toEqual({ ts: 3n, key: false });
    expect(FakeVideoDecoder.made).toHaveLength(1);
    r.viewer.feed(key(4n));
    expect(FakeVideoDecoder.made).toHaveLength(2);
    expect(r.decoder().chunks[0]!.type).toBe("key");
    r.decoder().output();
    expect((await r.acks$()).at(-1)).toEqual({ ts: 4n, key: false });
  });

  test("a dropped delta (the decoder behind) asks for a keyframe once", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    r.decoder().output();
    r.decoder().decodeQueueSize = 9;
    r.viewer.feed(new Uint8Array([...delta(2n), ...delta(3n)]));
    expect((await r.acks$()).slice(1)).toEqual([{ ts: 2n, key: true }, { ts: 3n, key: false }]);
  });

  test("a frame past the window is dropped, so no more than the window is ever unacknowledged", async () => {
    const r = rig({ window: 2 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n), ...delta(2n), ...delta(3n), ...delta(4n)]));
    // two in flight and one allowed of slack: the fourth frame is dropped and acknowledged after the earlier ones
    expect(r.decoder().chunks.map((c) => c.timestamp)).toEqual([1, 2, 3]);
    r.decoder().output(3);
    expect((await r.acks$()).map((a) => a.ts)).toEqual([1n, 2n, 3n, 4n]);
  });

  test("a new config (a resize, or video turned into stills) drops the decoder and waits for a keyframe", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    const first = r.decoder();
    r.viewer.feed(config("h264", 1280, 720));
    expect(first.state).toBe("closed");
    expect(await r.acks$()).toEqual([{ ts: 1n, key: false }]);
    r.viewer.feed(delta(2n));
    expect((await r.acks$()).at(-1)).toEqual({ ts: 2n, key: false });
    r.viewer.feed(key(3n));
    expect(r.decoder().configured).toMatchObject({ codedWidth: 1280, codedHeight: 720 });
  });

  test("a codec this window cannot decode ends the view with a reason", async () => {
    const r = rig({ decoders: { decodeImage: async () => { throw new Error("none"); } } });
    r.viewer.feed(config("h264"));
    expect(r.viewer.state.phase).toBe("ended");
    expect(r.viewer.state.message).toContain("can't decode h264");
  });

  test("an ended frame ends the view with the computer's message; a stream that stops with none says it failed", async () => {
    const a = rig();
    a.viewer.feed(ended("failed", "the screen helper stopped"));
    expect(a.viewer.state).toMatchObject({ phase: "ended", message: "the screen helper stopped" });
    const b = rig();
    b.viewer.lost();
    expect(b.viewer.state.phase).toBe("ended");
  });
});

describe("a relayed session", () => {
  test("it says it is relayed and shows stills: every picture is drawn and acknowledged, and nothing stalls the view", async () => {
    const r = rig({ relayed: true, stills: true, window: 1 });
    expect(r.viewer.state).toMatchObject({ relayed: true, stills: true, phase: "waiting" });
    r.viewer.feed(config("jpeg", 960, 540));
    r.viewer.feed(key(10n));
    await Promise.resolve(); await Promise.resolve(); await new Promise((d) => setTimeout(d, 0));
    expect(r.drawn).toHaveLength(1);
    expect(await r.acks$()).toEqual([{ ts: 10n, key: false }]);
    r.viewer.feed(key(20n));
    await new Promise((d) => setTimeout(d, 0));
    expect(r.drawn).toHaveLength(2);
    expect((await r.acks$()).map((a) => a.ts)).toEqual([10n, 20n]);
    expect(r.viewer.state).toMatchObject({ phase: "live", relayed: true });
  });

  test("while a picture decodes only the newest waits; the older one is acknowledged as dropped, in order", async () => {
    let release!: () => void;
    const gate = new Promise<void>((d) => { release = d; });
    const r = rig({ window: 8 }, async () => { await gate; return { image: {} as CanvasImageSource, width: 960, height: 540, close() {} }; });
    r.viewer.feed(new Uint8Array([...config("jpeg"), ...key(1n), ...key(2n), ...key(3n)]));
    expect(await r.acks$()).toEqual([]);
    release();
    await new Promise((d) => setTimeout(d, 0));
    expect((await r.acks$()).map((a) => a.ts)).toEqual([1n, 2n, 3n]);
    expect(r.drawn).toHaveLength(2); // the first and the newest
  });

  test("a picture that cannot be decoded is still acknowledged", async () => {
    const r = rig({}, async () => { throw new Error("bad jpeg"); });
    r.viewer.feed(new Uint8Array([...config("jpeg"), ...key(1n)]));
    await new Promise((d) => setTimeout(d, 0));
    expect(await r.acks$()).toEqual([{ ts: 1n, key: false }]);
    expect(r.drawn).toEqual([]);
  });

  test("stills that are not relayed (another device's relay) say so without the relay notice", async () => {
    const r = rig({ stills: true });
    expect(r.viewer.state).toMatchObject({ stills: true, relayed: false });
  });
});

describe("the cursor", () => {
  test("a cursor event that is not the protocol's shape is left out", () => {
    const seen: unknown[] = [];
    const r = rig({ onCursor: (c) => seen.push(c) });
    r.viewer.feed(new Uint8Array([
      ...frame(5, 0, 0n, json({ ev: "cursor", x: "1", y: 2, shapeId: "a" })),
      ...frame(5, 0, 0n, json({ ev: "cursor", x: 1, y: 2 })),
      ...frame(5, 0, 0n, json({ ev: "other", shapeId: "a" })),
      ...frame(5, 0, 0n, utf8.encode("not json")),
    ]));
    expect(seen).toEqual([]);
    expect(r.viewer.state.phase).toBe("waiting");
  });

  test("a cursor event gives its place in display points and its shape once the shape is known", async () => {
    const seen: unknown[] = [];
    const r = rig({ onCursor: (c) => seen.push(c) });
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "cursor", x: 5, y: 6, shapeId: "ibeam" })));
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "cursorShape", shapeId: "ibeam", png: "AAAA", hotspot: { x: 3, y: 4 } })));
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "cursor", x: 7, y: 8, shapeId: "ibeam" })));
    expect(seen).toEqual([{ x: 5, y: 6 }, { x: 7, y: 8, shape: { png: "AAAA", scale: 1, hotspot: { x: 3, y: 4 } } }]);
  });
});

describe("the line of numbers", () => {
  test("a screen where nothing changes is still, and no fault; a slow link is said as one", () => {
    const n = { fps: 0, kbps: 0, width: 1920, height: 1080, delayMs: 81, path: "direct" } as const;
    expect([numbersLine(n), limitLine(n)]).toEqual(["Screen is still · 81 ms · 1920 × 1080 · Direct", undefined]);
    expect([numbersLine({ ...n, limit: "quiet" }), limitLine({ ...n, limit: "quiet" })]).toEqual(["Screen is still · 81 ms · 1920 × 1080 · Direct", undefined]);
    expect([numbersLine({ ...n, limit: "link" }), limitLine({ ...n, limit: "link" })]).toEqual(["0 pictures a second · 81 ms · 1920 × 1080 · Direct", "The connection is slow"]);
    expect(numbersLine({ ...n, fps: 3.2 })).toBe("3.2 pictures a second · 81 ms · 1920 × 1080 · Direct");
  });
});

describe("the computer's one plain line", () => {
  test("a notice is said in the state, once, as it was written; an empty one or one that isn't text is left out", () => {
    const r = rig();
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "notice", text: "Control needs Accessibility: allow it for MOSS Screen in MOSS's Settings." })));
    expect(r.viewer.state.lasting).toBe("Control needs Accessibility: allow it for MOSS Screen in MOSS's Settings.");
    expect(r.viewer.state.phase).toBe("waiting");
    const other = rig();
    other.viewer.feed(new Uint8Array([...frame(5, 0, 0n, json({ ev: "notice", text: "" })), ...frame(5, 0, 0n, json({ ev: "notice", text: 7 })), ...frame(5, 0, 0n, json({ ev: "notice" }))]));
    expect([other.viewer.state.notice, other.viewer.state.lasting]).toEqual([undefined, undefined]);
  });

  test("a line that lasts stays beside a brief one and after it, until one says it is over", () => {
    const r = rig();
    const say = (line: Record<string, unknown>) => { r.viewer.feed(frame(5, 0, 0n, json({ ev: "notice", ...line }))); return [r.viewer.state.lasting, r.viewer.state.notice]; };
    expect(say({ text: "locked" })).toEqual(["locked", undefined]);
    expect(say({ text: "that window takes no presses", brief: true })).toEqual(["locked", "that window takes no presses"]);
    expect(say({ text: "the view is back", brief: true, over: true })).toEqual([undefined, "the view is back"]);
    // What else holds there is no word against it; the same line again is.
    expect(say({ text: "no video encoder" })).toEqual(["no video encoder", "the view is back"]);
    expect(say({ text: "locked" })).toEqual(["locked", "the view is back"]);
    expect(say({ text: "the view is back", brief: true, over: true })).toEqual([undefined, "the view is back"]);
    expect(say({ text: "locked" })).toEqual(["locked", undefined]);
  });

  test("a notice is cut at the protocol's 256 and is not a cursor", () => {
    const seen: unknown[] = [];
    const r = rig({ onCursor: (c) => seen.push(c) });
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "notice", text: "x".repeat(400) })));
    expect(r.viewer.state.lasting).toHaveLength(256);
    expect(seen).toEqual([]);
  });
});

describe("input, a pointer taken away", () => {
  test("releaseButtons lets go of the buttons held and leaves the keys", async () => {
    const r = rig();
    r.viewer.down(0, 5, 6);
    r.viewer.keyDown("KeyA", { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
    r.viewer.releaseButtons();
    r.viewer.releaseButtons();
    expect((await r.inputs$()).map((i) => i.kind)).toEqual(["down", "keyDown", "up"]);
  });
});

describe("the cursor picture's place", () => {
  test("the pointer is as large as on the computer, scaled like the view, whatever number of pixels its picture has to a point", () => {
    const at = (view: number | undefined, scale: number) => cursorTransform(view, 1440, { hotspot: { x: 4, y: 8 }, scale });
    expect(at(720, 1)).toBe("translate(-2px, -4px) scale(0.5)");
    expect(at(1440, 1)).toBe("translate(-4px, -8px) scale(1)");
    expect(at(1440, 2)).toBe("translate(-4px, -8px) scale(0.5)");
    expect(at(2880, 2)).toBe("translate(-8px, -16px) scale(1)");
    expect(at(0, 1)).toBe("translate(-4px, -8px) scale(1)");
    expect(at(undefined, 2)).toBe("translate(-4px, -8px) scale(0.5)");
  });

  test("a sharp picture is taken where there is one; an older computer's is one pixel a point; a broken one is left out", () => {
    const shapes: unknown[] = [];
    const r = rig({ onCursor: (c) => { if (c.shape) shapes.push(c.shape); } });
    const say = (o: Record<string, unknown>) => { r.viewer.feed(frame(5, 0, 0n, json({ ev: "cursorShape", png: "AAAA", hotspot: { x: 1, y: 2 }, ...o }))); r.viewer.feed(frame(5, 0, 0n, json({ ev: "cursor", x: 1, y: 1, shapeId: o.shapeId }))); };
    say({ shapeId: "a" });
    say({ shapeId: "b", sharp: { png: "BBBB", scale: 2 } });
    say({ shapeId: "c", sharp: { png: 7, scale: 2 } });
    say({ shapeId: "d", sharp: { png: "DDDD", scale: 900 } });
    expect(shapes).toEqual([{ png: "AAAA", scale: 1, hotspot: { x: 1, y: 2 } }, { png: "BBBB", scale: 2, hotspot: { x: 1, y: 2 } }, { png: "AAAA", scale: 1, hotspot: { x: 1, y: 2 } }, { png: "AAAA", scale: 1, hotspot: { x: 1, y: 2 } }]);
  });
});

describe("input", () => {
  test("a point of the page is a point of the display in points, brought to the edge", async () => {
    const box = { left: 100, top: 50, width: 720, height: 450 };
    const display = { width: 1440, height: 900 };
    expect(displayPoint(box, display, 460, 275)).toEqual({ x: 720, y: 450 });
    expect(displayPoint(box, display, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(displayPoint(box, display, 9999, 9999)).toEqual({ x: 1440, y: 900 });
    expect(displayPoint({ ...box, width: 0 }, display, 1, 1)).toBeUndefined();
  });

  test("the wheel is negated and lines are pixels", async () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 10, deltaMode: 0 })).toEqual({ dx: 0, dy: -10 });
    expect(wheelPixels({ deltaX: 2, deltaY: -1, deltaMode: 1 })).toEqual({ dx: -80, dy: 40 });
  });

  test("the key table has the computer's codes, the non-alphabetical ones included", async () => {
    const want: Record<string, number> = { KeyA: 0, KeyZ: 6, KeyB: 11, Digit6: 22, Digit5: 23, Digit9: 25, Digit7: 26, Digit8: 28, Digit0: 29, Enter: 36, Space: 49, Backspace: 51, Escape: 53, Tab: 48, MetaLeft: 55, ShiftLeft: 56, AltLeft: 58, ControlLeft: 59, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126, Delete: 117, F1: 122, F12: 111, Backquote: 50, Minus: 27, Equal: 24 };
    for (const [code, vk] of Object.entries(want)) expect([code, macKeyCode(code)]).toEqual([code, vk]);
    expect(macKeyCode("MediaPlayPause")).toBeUndefined();
    expect(modifierFlags({ shiftKey: true, ctrlKey: false, altKey: true, metaKey: true })).toEqual(["shift", "option", "command"]);
    expect(modifierFlags({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })).toBeUndefined();
  });

  test("a press, a release, keys with their held modifiers, and typed text go as the computer's inputs", async () => {
    const r = rig();
    r.viewer.move(10, 20);
    r.viewer.down(0, 10, 20, 2);
    r.viewer.up(0, 11, 21, 2);
    r.viewer.down(2, 5, 5);
    r.viewer.up(2, 5, 5);
    expect(r.viewer.keyDown("KeyC", { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true })).toBe(true);
    expect(r.viewer.keyUp("KeyC", { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true })).toBe(true);
    expect(r.viewer.keyDown("MediaTrackNext", { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false })).toBe(false);
    r.viewer.wheel(0, -30);
    r.viewer.text("héllo 😀");
    await r.viewer.settled();
    expect(await r.inputs$()).toEqual([
      { kind: "move", x: 10, y: 20 },
      { kind: "down", button: "left", x: 10, y: 20, clicks: 2 },
      { kind: "up", button: "left", x: 11, y: 21, clicks: 2 },
      { kind: "down", button: "right", x: 5, y: 5, clicks: 1 },
      { kind: "up", button: "right", x: 5, y: 5, clicks: 1 },
      { kind: "keyDown", code: 8, flags: ["command"] },
      { kind: "keyUp", code: 8, flags: ["command"] },
      { kind: "wheel", dx: 0, dy: -30 },
      { kind: "text", text: "héllo 😀" },
    ]);
  });

  test("a key pressed with Command held is let go at once (the page sends no key-up for it), and its own key-up sends nothing more", async () => {
    const r = rig();
    const cmd = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true };
    r.viewer.keyDown("MetaLeft", { ...cmd });
    r.viewer.keyDown("KeyV", cmd);
    r.viewer.keyUp("KeyV", cmd);
    r.viewer.keyUp("MetaLeft", { ...cmd, metaKey: false });
    await r.viewer.settled();
    expect(await r.inputs$()).toEqual([
      { kind: "keyDown", code: 55, flags: ["command"] },
      { kind: "keyDown", code: 9, flags: ["command"] },
      { kind: "keyUp", code: 9, flags: ["command"] },
      { kind: "keyUp", code: 55 },
    ]);
  });

  test("for a Windows or Linux computer a held ⌘ goes as Control and the ⌘ key as the Control key, so ⌘C copies there; a Mac gets what it always did", async () => {
    expect(modifierFlags({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: true }, "windows")).toEqual(["control"]);
    expect(modifierFlags({ shiftKey: true, ctrlKey: true, altKey: true, metaKey: true }, "linux")).toEqual(["shift", "control", "option"]);
    expect(modifierFlags({ shiftKey: false, ctrlKey: false, altKey: false, metaKey: true }, "macos")).toEqual(["command"]);
    expect([keyCodeFor("MetaLeft", "linux"), keyCodeFor("MetaRight", "windows"), keyCodeFor("MetaLeft", "macos"), keyCodeFor("MetaLeft")]).toEqual([59, 62, 55, 55]);
    expect(keyCodeFor("KeyC", "windows")).toBe(8);
    const r = rig({ os: "windows" });
    const cmd = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true };
    r.viewer.keyDown("MetaLeft", { ...cmd });
    r.viewer.keyDown("KeyC", cmd);
    r.viewer.keyUp("KeyC", cmd);
    r.viewer.keyUp("MetaLeft", { ...cmd, metaKey: false });
    await r.viewer.settled();
    expect(await r.inputs$()).toEqual([
      { kind: "keyDown", code: 59, flags: ["control"] },
      { kind: "keyDown", code: 8, flags: ["control"] },
      { kind: "keyUp", code: 8, flags: ["control"] },
      { kind: "keyUp", code: 59 },
    ]);
  });

  test("text longer than one input is cut, never inside a surrogate pair", async () => {
    const r = rig();
    r.viewer.text("a".repeat(SCREEN_TEXT_MAX - 1) + "😀" + "b");
    await r.viewer.settled();
    const parts = (await r.inputs$()).map((i) => i.text as string);
    expect(parts.join("")).toBe("a".repeat(SCREEN_TEXT_MAX - 1) + "😀" + "b");
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(SCREEN_TEXT_MAX);
    expect(parts).toHaveLength(2);
  });

  test("pointer moves are spaced, and the last one is sent when the time is up", async () => {
    let t = 1000;
    const r = rig({ moveEveryMs: 16, now: () => t });
    r.viewer.move(1, 1);
    t += 5;
    r.viewer.move(2, 2);
    r.viewer.move(3, 3);
    expect(await r.inputs$()).toEqual([{ kind: "move", x: 1, y: 1 }]);
    await new Promise((d) => setTimeout(d, 30));
    await r.viewer.settled();
    expect(await r.inputs$()).toEqual([{ kind: "move", x: 1, y: 1 }, { kind: "move", x: 3, y: 3 }]);
  });

  test("a press sends the move that waited before it", async () => {
    let t = 1000;
    const r = rig({ moveEveryMs: 16, now: () => t });
    r.viewer.move(1, 1);
    r.viewer.move(4, 4);
    r.viewer.down(0, 4, 4);
    await r.viewer.settled();
    expect((await r.inputs$()).map((i) => i.kind)).toEqual(["move", "move", "down"]);
  });

  test("everything held is released on a blur or when the panel is hidden, and nothing is sent while it is hidden", async () => {
    const r = rig();
    const none = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
    r.viewer.down(0, 30, 40);
    r.viewer.keyDown("ShiftLeft", { ...none, shiftKey: true });
    r.viewer.keyDown("KeyA", { ...none, shiftKey: true });
    r.viewer.releaseAll();
    await r.viewer.settled();
    expect((await r.inputs$()).slice(-3)).toEqual([
      { kind: "up", button: "left", x: 30, y: 40, clicks: 1 },
      { kind: "keyUp", code: 56 },
      { kind: "keyUp", code: 0 },
    ]);
    r.viewer.releaseAll();
    const n = (await r.inputs$()).length;
    r.viewer.down(2, 1, 1);
    r.viewer.hide();
    await r.viewer.settled();
    expect((await r.inputs$()).slice(n)).toEqual([{ kind: "down", button: "right", x: 1, y: 1, clicks: 1 }, { kind: "up", button: "right", x: 1, y: 1, clicks: 1 }]);
    r.viewer.move(5, 5);
    r.viewer.keyDown("KeyB", none);
    await r.viewer.settled();
    expect(await r.inputs$()).toHaveLength(n + 2);
  });

  test("a hidden view decodes nothing and acknowledges what comes; when it is shown a keyframe is wanted", async () => {
    const r = rig({ window: 8 });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    r.decoder().output();
    r.viewer.hide();
    r.viewer.feed(delta(2n));
    expect(r.decoder().chunks).toHaveLength(0);
    expect((await r.acks$()).at(-1)).toEqual({ ts: 2n, key: true });
    r.viewer.show();
    r.viewer.feed(delta(3n));
    expect((await r.acks$()).at(-1)).toEqual({ ts: 3n, key: true });
    r.viewer.feed(key(4n));
    expect(r.decoder().chunks).toHaveLength(1);
  });
});

describe("closing", () => {
  test("a write that never settles does not hold the stop: it goes out at once", async () => {
    const r = rig({ send: () => new Promise<void>(() => {}) });
    r.viewer.down(0, 1, 1);
    await r.viewer.close();
    expect(r.stops()).toBe(1);
  });

  test("close releases what is held, drops the decoder and stops the session once, however often it is asked", async () => {
    const r = rig();
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    r.viewer.down(0, 7, 8);
    const decoder = r.decoder();
    await Promise.all([r.viewer.close(), r.viewer.close()]);
    await r.viewer.close();
    expect(r.stops()).toBe(1);
    expect(decoder.state).toBe("closed");
    expect((await r.inputs$()).at(-1)).toEqual({ kind: "up", button: "left", x: 7, y: 8, clicks: 1 });
    r.viewer.feed(delta(2n));
    r.viewer.down(0, 1, 1);
    await r.viewer.settled();
    expect(await r.inputs$()).toHaveLength(2);
  });

  test("a session that fails to stop is not an error for the view", async () => {
    const r = rig({ stop: () => { throw new Error("no such session"); } });
    await r.viewer.close();
    expect(r.viewer.closed).toBe(true);
  });
});

describe("how the session runs", () => {
  const stats = (o: object = {}) => frame(5, 0, 0n, json({ ev: "stats", path: "direct", fps: 30, kbps: 4000, maxKbps: 6000, ...o }));
  const marked = (id: number, at: number) => frame(5, 0, 0n, json({ ev: "mark", id, at }));

  test("the numbers are the pictures drawn, their bytes and size, which way the link runs and what holds it back", async () => {
    let now = 0;
    const said: ViewerNumbers[] = [];
    const r = rig({ window: 8, now: () => now, onNumbers: (n) => said.push(n) });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n, new Array(500).fill(1)), ...delta(2n), ...stats({ limit: "link" })]));
    r.decoder().output(2);
    now = 500;
    r.viewer.count();
    expect(said).toEqual([{ fps: 4, kbps: 8, width: 1920, height: 1080, path: "direct", limit: "link" }]);
    expect(numbersLine(said[0]!)).toBe("4 pictures a second · 1920 × 1080 · Direct");
    expect(limitLine(said[0]!)).toBe("The connection is slow");
    now = 1500;
    r.viewer.count();
    expect(said[1]!.fps).toBe(0);
    await r.viewer.close();
  });

  test("the delay is from a press to the first picture taken after it; a picture from before it does not end the measure", async () => {
    let now = 0;
    const said: ViewerNumbers[] = [];
    const r = rig({ window: 8, now: () => now, onNumbers: (n) => said.push(n) });
    r.viewer.feed(new Uint8Array([...config("h264"), ...stats(), ...key(1_000n)]));
    r.decoder().output();
    now = 1000;
    r.viewer.down(0, 5, 5);
    const mark = (await r.inputs$()).find((i) => i.kind === "mark");
    expect(mark).toEqual({ kind: "mark", id: 1 });
    r.viewer.feed(new Uint8Array([...delta(1_000_000n), ...marked(1, 1_010_000)]));
    now = 1030;
    r.decoder().output();
    r.viewer.count();
    expect(said.at(-1)!.delayMs).toBeUndefined();
    r.viewer.feed(delta(1_020_000n));
    now = 1048;
    r.decoder().output();
    r.viewer.count();
    expect(said.at(-1)!.delayMs).toBe(48);
    await r.viewer.close();
    expect((await r.inputs$()).at(-1)).toEqual({ kind: "report", fps: 55.6, delayMs: 48, decodeMs: 18, width: 1920, height: 1080 });
  });

  test("a computer that says nothing of its own numbers is sent no mark and no report", async () => {
    const r = rig();
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    r.decoder().output();
    r.viewer.down(0, 5, 5);
    r.viewer.count();
    await r.viewer.close();
    expect((await r.inputs$()).map((i) => i.kind)).toEqual(["down", "up"]);
  });
});

describe("the pointer", () => {
  test("it is where the person put it at once, in the computer's shape, and the computer's word counts again a moment after", async () => {
    let now = 0;
    const seen: { x: number; y: number; shape?: unknown }[] = [];
    const r = rig({ now: () => now, onCursor: (c) => seen.push(c) });
    const cursor = (x: number, y: number) => frame(5, 0, 0n, json({ ev: "cursor", x, y, shapeId: "arrow" }));
    r.viewer.feed(new Uint8Array([...frame(5, 0, 0n, json({ ev: "cursorShape", shapeId: "arrow", png: "AA==", hotspot: { x: 0, y: 0 } })), ...cursor(1, 1)]));
    r.viewer.move(50, 60);
    expect(seen.at(-1)).toMatchObject({ x: 50, y: 60, shape: { png: "AA==" } });
    now = 100;
    r.viewer.feed(cursor(40, 40)); // where it was on the way
    expect(seen.at(-1)).toMatchObject({ x: 50, y: 60 });
    now = 400;
    r.viewer.feed(cursor(55, 60));
    expect(seen.at(-1)).toMatchObject({ x: 55, y: 60 });
    await r.viewer.close();
  });
});

describe("the uplink", () => {
  test("what gathers while a send is under way goes together in the next one, in order", async () => {
    const sends: number[][] = [];
    let go: () => void = () => {};
    const r = rig({ send: (b) => { sends.push(framesOf(b).map((f) => f[1]!)); return new Promise<void>((d) => { go = d; }); } });
    r.viewer.feed(new Uint8Array([...config("h264"), ...key(1n)]));
    r.decoder().output();
    await new Promise((d) => setTimeout(d, 0));
    r.viewer.feed(delta(2n)); r.decoder().output();
    r.viewer.feed(delta(3n)); r.decoder().output();
    r.viewer.down(0, 5, 5);
    await new Promise((d) => setTimeout(d, 0));
    expect(sends).toEqual([[4]]);
    go();
    await new Promise((d) => setTimeout(d, 0));
    expect(sends).toEqual([[4], [4, 4, 6]]);
    go();
  });
});

describe("the computer's sound", () => {
  const can = frame(5, 0, 0n, json({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1, sound: true }));
  function player() {
    const m = { made: 0, closed: 0, packets: [] as number[] };
    return { m, player: (): SoundOut => { m.made++; return { packet: (_o, t) => { m.packets.push(t); }, close: () => { m.closed++; } }; } };
  }

  test("is off until the person's press, plays while it is on, and is over with the session", async () => {
    expect(FRAME_KIND.sound).toBe(SCREEN_FRAME_SOUND);
    const { m, player: p } = player();
    const r = rig({ player: p });
    r.viewer.setSound(true);
    r.viewer.setSound(false);
    expect([r.viewer.state.sound, m.made]).toEqual([undefined, 0]);
    r.viewer.feed(can);
    expect(r.viewer.state.sound).toBe("off");
    r.viewer.feed(frame(7, 0, 1n, new Uint8Array([1])));
    r.viewer.setSound(true);
    r.viewer.feed(frame(7, 0, 20_000n, new Uint8Array([1, 2])));
    expect([r.viewer.state.sound, m.packets]).toEqual(["on", [20_000]]);
    r.viewer.setSound(false);
    r.viewer.feed(frame(7, 0, 40_000n, new Uint8Array([1])));
    expect([r.viewer.state.sound, m.packets.length, m.closed]).toEqual(["off", 1, 1]);
    r.viewer.setSound(true);
    await r.viewer.close();
    expect([m.made, m.closed]).toEqual([2, 2]);
    expect((await r.inputs$()).filter((i: { kind: string }) => i.kind === "sound")).toEqual([{ kind: "sound", on: true }, { kind: "sound", on: false }, { kind: "sound", on: true }]);
  });

  test("wanted before the computer said that it can, it comes on by itself then; a page without a player says nothing to the computer", async () => {
    const { m, player: p } = player();
    const r = rig({ player: p });
    r.viewer.setSound(true);
    r.viewer.feed(can);
    expect([r.viewer.state.sound, m.made]).toEqual(["on", 1]);
    const none = rig({ player: () => undefined });
    none.viewer.feed(can);
    none.viewer.setSound(true);
    expect(none.viewer.state.sound).toBe("off");
    expect((await none.inputs$()).some((i: { kind: string }) => i.kind === "sound")).toBe(false);
  });

  const offers = (soundFrom: unknown) => frame(5, 0, 0n, json({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1, sound: true, soundFrom }));
  const MUSIC = { app: "com.example.music", name: "Music" };

  test("one app, or the one in front, is asked for by a note of its own, and never along with everything", async () => {
    const { m, player: p } = player();
    const r = rig({ player: p });
    r.viewer.setSound(true);
    r.viewer.feed(offers({ apps: [MUSIC, { app: "", name: "x" }, null, { app: "a" }] }));
    expect(r.viewer.state).toMatchObject({ sound: "on", soundFrom: { of: "all", apps: [MUSIC] } });
    r.viewer.hear(MUSIC);
    r.viewer.hear(MUSIC);
    r.viewer.feed(offers({ apps: [], gone: true }));
    expect(r.viewer.state.soundFrom).toEqual({ of: MUSIC, apps: [], gone: true });
    r.viewer.hear("front");
    expect(r.viewer.state.soundFrom).toEqual({ of: "front", apps: [] });
    // Off and on again, the choice is the same; the player goes on through a change of it.
    r.viewer.setSound(false);
    r.viewer.setSound(true);
    r.viewer.hear("all");
    expect([m.made, m.closed]).toEqual([2, 1]);
    expect((await r.inputs$()).filter((i: { kind: string }) => i.kind === "sound" || i.kind === "hear")).toEqual([
      { kind: "sound", on: true }, { kind: "hear", app: MUSIC.app }, { kind: "hear" }, { kind: "sound", on: false }, { kind: "hear" }, { kind: "sound", on: true },
    ]);
  });

  test("a computer that can only send everything offers no choice, and none is asked of it", async () => {
    const { player: p } = player();
    const r = rig({ player: p });
    r.viewer.feed(can);
    r.viewer.setSound(true);
    r.viewer.hear(MUSIC);
    expect([r.viewer.state.soundFrom, r.viewer.state.sound]).toEqual([undefined, "on"]);
    expect((await r.inputs$()).some((i: { kind: string }) => i.kind === "hear")).toBe(false);
    expect(SOUND_APPS_MAX).toBe(SCREEN_SOUND_APPS_MAX);
  });

  test("pieces follow one another; after a gap a little is kept in hand, and what would lag too far is left out", () => {
    const head = new Playhead();
    expect(head.place(1, 0.02)).toBeCloseTo(1 + SOUND_IN_HAND_S);
    expect(head.place(1.01, 0.02)).toBeCloseTo(1.02 + SOUND_IN_HAND_S);
    expect(head.place(3, 0.02)).toBeCloseTo(3 + SOUND_IN_HAND_S);
    let last: number | undefined = 0, n = 0;
    while ((last = head.place(3, 0.02)) !== undefined) n++;
    expect(n * 0.02).toBeLessThan(SOUND_LAG_MAX_S);
    expect(head.place(3.1, 0.02)).toBeDefined();
  });
});

describe("pasting what the person has into the computer he controls", () => {
  const mac = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: true }, pc = { ...mac, metaKey: false, ctrlKey: true };
  const knows = frame(5, 0, 0n, json({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1, clip: true }));
  const flush = () => new Promise((r) => setTimeout(r, 5));
  const data = (o: { text?: string; files?: Blob[] }) => ({ getData: () => o.text ?? "", files: (o.files ?? []) as unknown as FileList });

  test("the limits are the protocol's", () => {
    expect([CLIP_PART, CLIP_MAX, CLIP_RELAY_MAX]).toEqual([SCREEN_CLIP_PART, SCREEN_CLIP_MAX, SCREEN_CLIP_RELAY_MAX]);
  });

  test("the page sees the paste keys; the text goes first, then the keys, as each computer's own", async () => {
    for (const [os, code, flags] of [["macos", 9, ["command"]], ["windows", 9, ["control"]]] as const) {
      const r = rig({ os, onMac: true });
      r.viewer.feed(knows);
      expect(r.viewer.keyDown("KeyV", mac)).toBe(false);
      await r.viewer.paste(pastedOf(data({ text: "žlutý 🐎" })));
      const sent = ((await r.inputs$()) as unknown as Record<string, unknown>[]).filter((i) => i.kind !== "mark");
      expect(sent).toEqual([{ kind: "clips" }, { kind: "clip", id: 1, type: "text", data: Buffer.from("žlutý 🐎").toString("base64"), last: true }, { kind: "keyDown", code, flags: [...flags] }, { kind: "keyUp", code, flags: [...flags] }]);
      await r.viewer.close();
    }
  });

  test("an environment that offers no clipboard gets the keys as they are, and that nothing passes is said once", async () => {
    const r = rig({ os: "linux", onMac: true });
    r.viewer.feed(frame(5, 0, 0n, json({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1 })));
    r.viewer.keyDown("KeyA", mac);
    expect(r.viewer.state.notice).toBeUndefined();
    expect(r.viewer.keyDown("KeyC", mac)).toBe(true);
    expect(r.viewer.state.notice).toBe(OWN_CLIPBOARD);
    expect(r.viewer.keyDown("KeyV", mac)).toBe(true);
    const sent = (await r.inputs$()) as unknown as { kind: string; code?: number }[];
    expect(sent.filter((i) => i.kind === "keyDown").map((i) => i.code)).toEqual([0, 8, 9]);
    expect(sent.some((i) => i.kind === "clips" || i.kind === "clip")).toBe(false);
    await r.viewer.close();
  });

  test("from a Windows or Linux environment Ctrl+V pastes into a Mac too", async () => {
    const r = rig({ os: "macos", onMac: false });
    r.viewer.feed(knows);
    expect(r.viewer.keyDown("KeyV", pc)).toBe(false);
    await r.viewer.paste({ text: "x" });
    expect((await r.inputs$()).at(-1)).toEqual({ kind: "keyUp", code: 9, flags: ["command"] });
    await r.viewer.close();
  });

  test("a computer that knows no paste gets the keys as before, and other keys with ⌘ go at once", async () => {
    const r = rig({ onMac: true });
    expect(r.viewer.keyDown("KeyV", mac)).toBe(true);
    r.viewer.feed(knows);
    expect(r.viewer.keyDown("KeyC", mac)).toBe(true);
    expect(r.viewer.keyDown("KeyV", { ...mac, shiftKey: true })).toBe(true);
    await r.viewer.close();
  });

  test("a picture goes as PNG, with nothing to paste only the keys go, and files are said", async () => {
    const r = rig({ onMac: true });
    r.viewer.feed(knows);
    const png = new Blob([new Uint8Array(30_000).fill(3)], { type: "image/png" });
    await r.viewer.paste(pastedOf(data({ files: [png] })));
    const parts = ((await r.inputs$()) as unknown as { kind: string; type?: string; data?: string; last?: true }[]).filter((i) => i.kind === "clip");
    expect([parts.length, parts[0]!.type, parts.at(-1)!.last]).toEqual([2, "png", true]);
    expect(Buffer.from(parts.map((p) => p.data).join(""), "base64").byteLength).toBe(30_000);
    const before = (await r.inputs$()).length;
    await r.viewer.paste(pastedOf(data({})));
    expect((await r.inputs$()).length).toBe(before + 2);
    await r.viewer.paste(pastedOf(data({ files: [new Blob(["a"], { type: "text/plain" })], text: "a.txt" })));
    expect((await r.inputs$()).length).toBe(before + 2);
    expect(r.viewer.state.notice).toContain("Files");
    await flush();
    await r.viewer.close();
  });

  test("through a relay a picture and a long text are not sent, and the old content isn't pasted in their place", async () => {
    const r = rig({ onMac: true, relayed: true });
    r.viewer.feed(knows);
    const before = (await r.inputs$()).length;
    await r.viewer.paste({ picture: new Blob([new Uint8Array(10)], { type: "image/png" }) });
    expect(r.viewer.state.notice).toContain("through a relay");
    await r.viewer.paste({ text: "x".repeat(256 * 1024 + 1) });
    expect(r.viewer.state.notice).toContain("256 KB");
    expect((await r.inputs$()).length).toBe(before);
    await r.viewer.close();
  });
});
