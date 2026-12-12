// A tab's encoded video to the engine, for the person's other devices (`browser.stream.data`): every chunk in order, one
// request each, none replaced by a later one; the windows' own picture streams are not sent; a stalled engine bounds the
// queue and the engine is told to wait for a keyframe; a refusing engine is given up on. No Electron, no engine: the
// request is a function the test answers.
import { describe, expect, test } from "bun:test";
import { BROWSER_METHODS } from "@waifucave/moss-protocol";
import { streamCommandOf } from "../src/main/browser/stream-command";
import { TabFrameSender, TabVideoSender, VIDEO_FAILS_MAX, VIDEO_FRAME_MAX_BYTES, VIDEO_IN_FLIGHT_MAX, tabStreamData, type HostStreamDataParams, type HostTabFrameParams } from "../src/main/browser/frame-sender";

const config = { kind: "config" as const, codec: "h264" as const, width: 1280, height: 800, codecString: "avc1.42E028" };
const frame = (key: boolean, ts: number, bytes: number[] = [1, 2, 3]) => ({ kind: "frame" as const, key, timestamp: ts, data: new Uint8Array(bytes) });
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function rig(answer: (p: HostStreamDataParams) => Promise<unknown> = async () => ({ ok: true })) {
  const sent: HostStreamDataParams[] = [];
  const sender = new TabVideoSender((p) => { sent.push(p); return answer(p); });
  return { sender, sent };
}

describe("a tab's video to the engine", () => {
  test("a config, then every frame, then the end, in order, as the method's own schema takes them", async () => {
    const { sender, sent } = rig();
    sender.chunk("bs_1", config);
    sender.chunk("bs_1", frame(true, 0, [0, 0, 0, 1, 0x67]));
    sender.chunk("bs_1", frame(false, 33_333.4, [9, 9]));
    sender.chunk("bs_1", { kind: "ended", reason: "stopped" });
    await tick();
    expect(sent.map((p) => p.chunk.kind)).toEqual(["config", "frame", "frame", "ended"]);
    expect(sent[1]!.chunk).toEqual({ kind: "frame", key: true, timestamp: 0, data: Buffer.from([0, 0, 0, 1, 0x67]).toString("base64") });
    // Microseconds go as whole numbers: the schema takes no fraction.
    expect(sent[2]!.chunk).toMatchObject({ key: false, timestamp: 33_333 });
    for (const p of sent) expect(BROWSER_METHODS.browserStreamData.params.safeParse(p).success).toBe(true);
    // After its end the stream sends nothing more.
    sender.chunk("bs_1", frame(true, 1));
    await tick();
    expect(sent).toHaveLength(4);
  });

  test("the windows' own picture streams (the engine's `frames-` ids) are never sent, and a stream with no config is nothing", async () => {
    const { sender, sent } = rig();
    sender.chunk("frames-abc", { kind: "config", codec: "jpeg", width: 1280, height: 800, codecString: "jpeg" });
    sender.chunk("frames-abc", frame(true, 0));
    sender.chunk("bs_9", frame(true, 0));
    await tick();
    expect(sent).toEqual([]);
  });

  test("a jpeg stream for a viewer goes on like any other, and the windows' pictures still go as host.tab.frame as they always did", async () => {
    const pictures: HostTabFrameParams[] = [];
    const video: HostStreamDataParams[] = [];
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x32, 0x00, 0x64, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const data = tabStreamData(new TabFrameSender((p) => { pictures.push(p); return Promise.resolve(); }, () => 5), (p) => { video.push(p); return Promise.resolve(); });
    data("frames-w1", { kind: "config", codec: "jpeg", width: 1280, height: 800, codecString: "jpeg" });
    data("frames-w1", { kind: "frame", key: true, timestamp: 0, data: jpeg });
    data("bs_v1", { kind: "config", codec: "h264", width: 1280, height: 800, codecString: "avc1.42E028" });
    data("bs_v1", frame(true, 0));
    await tick();
    expect(pictures.map((p) => [p.stream, p.width, p.height])).toEqual([["frames-w1", 100, 50]]);
    expect(video.map((p) => [p.stream, p.chunk.kind])).toEqual([["bs_v1", "config"], ["bs_v1", "frame"]]);
  });

  test("with the engine behind, the queue stops at its bound; the next frame that goes is preceded by the config, so the engine waits for a keyframe", async () => {
    const answers: (() => void)[] = [];
    const { sender, sent } = rig(() => new Promise<void>((r) => answers.push(r)));
    sender.chunk("bs_1", config);
    for (let i = 0; i < VIDEO_IN_FLIGHT_MAX + 10; i++) sender.chunk("bs_1", frame(i === 0, i));
    // The config and 59 frames are out; the rest were dropped, none queued.
    expect(sent).toHaveLength(VIDEO_IN_FLIGHT_MAX);
    expect(sender.dropped).toBe(11);
    for (const a of answers.splice(0)) a();
    await tick();
    sender.chunk("bs_1", frame(false, 999));
    await tick();
    expect(sent.slice(-2).map((p) => p.chunk.kind)).toEqual(["config", "frame"]);
    // And once the engine has taken that, the next frame goes alone.
    sender.chunk("bs_1", frame(false, 1000));
    await tick();
    expect(sent.at(-1)!.chunk.kind).toBe("frame");
    expect(sent.at(-2)!.chunk.kind).toBe("frame");
  });

  test("a frame too large for the connection's line is dropped, and the engine is told to wait for a keyframe", async () => {
    const { sender, sent } = rig();
    sender.chunk("bs_1", config);
    sender.chunk("bs_1", { kind: "frame", key: true, timestamp: 0, data: new Uint8Array(VIDEO_FRAME_MAX_BYTES + 1) });
    expect(sender.dropped).toBe(1);
    sender.chunk("bs_1", frame(true, 1));
    await tick();
    expect(sent.map((p) => p.chunk.kind)).toEqual(["config", "config", "frame"]);
  });

  test("an engine that keeps refusing is given up on until the stream's next config", async () => {
    const { sender, sent } = rig(async () => { throw new Error("refused"); });
    sender.chunk("bs_1", config);
    await tick();
    for (let i = 0; i < VIDEO_FAILS_MAX + 4; i++) {
      sender.chunk("bs_1", frame(true, i));
      await tick();
    }
    const after = sent.length;
    sender.chunk("bs_1", frame(true, 99));
    await tick();
    expect(sent).toHaveLength(after);
    sender.chunk("bs_1", config);
    await tick();
    expect(sent).toHaveLength(after + 1);
  });
});

describe("the stream command's width for stills", () => {
  const on = (extra: Record<string, unknown>) => ({ id: "t1", command: { kind: "stream", stream: "bs_1", on: true, codecs: ["jpeg"], ...extra } });
  test("a width is taken as given and an old command is as it was; a width that is no size is no command", () => {
    expect(streamCommandOf(on({ maxKbps: 120, maxWidth: 960 }))).toEqual({ id: "t1", command: { kind: "stream", stream: "bs_1", on: true, maxKbps: 120, codecs: ["jpeg"], maxWidth: 960 } });
    expect(streamCommandOf(on({}))).toEqual({ id: "t1", command: { kind: "stream", stream: "bs_1", on: true, codecs: ["jpeg"] } });
    for (const bad of [0, 10, 960.5, "960", 99_999]) expect(streamCommandOf(on({ maxWidth: bad }))).toBeUndefined();
  });
});
