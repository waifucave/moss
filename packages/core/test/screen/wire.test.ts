// The helper's wire and its small parts, on bytes: the framing, the ack reader, the line reader, the helper's client,
// the helper's place beside the engine, and the screen area's own schemas.
import { describe, expect, test } from "bun:test";
import { SCREEN_METHODS, ScreenControlEvent, ScreenDisplay, ScreenInput } from "@waifucave/moss-protocol";
import { encodeStreamFrame } from "../../src/browser/stream";
import { ACK_NEED_KEYFRAME, ScreenAckReader, encodeScreenAck } from "../../src/screen/ack";
import { bundledScreenBinary, screenBinaryName, screenHelperFor } from "../../src/screen/binary";
import { HelperClient, HelperError } from "../../src/screen/helper";
import { LineReader, windowOf } from "../../src/screen/host";
import { WIRE_CONTROL, WIRE_MAX_PAYLOAD, WIRE_VIDEO, WireBroken, WireReader, encodeControl, encodeWire, peekFrame } from "../../src/screen/wire";
import { spawnProcess } from "../../src/screen/process";
import { FakeHelper, MAIN, configFrame, flush, frameBytes, until } from "./fakes";

describe("the helper's wire", () => {
  test("messages come out whole however the bytes are cut, video included", () => {
    const frame = frameBytes(true, 123456789, Array(5000).fill(7));
    const bytes = new Uint8Array([...encodeControl({ ev: "ready", version: 1 }), ...encodeWire(WIRE_VIDEO, frame), ...encodeControl({ ev: "stats" })]);
    for (const size of [1, 3, 7, 4096, bytes.byteLength]) {
      const reader = new WireReader();
      const out = [];
      for (let at = 0; at < bytes.byteLength; at += size) out.push(...reader.push(bytes.subarray(at, at + size)));
      expect(out.map((m) => m.type)).toEqual([WIRE_CONTROL, WIRE_VIDEO, WIRE_CONTROL]);
      expect(out[1]!.payload).toEqual(frame);
      expect(JSON.parse(new TextDecoder().decode(out[0]!.payload))).toEqual({ ev: "ready", version: 1 });
    }
  });

  test("a length of 0 or over the cap breaks the stream, and nothing is read after", () => {
    for (const n of [0, WIRE_MAX_PAYLOAD + 2]) {
      const reader = new WireReader();
      const bad = new Uint8Array(5);
      new DataView(bad.buffer).setUint32(0, n);
      expect(() => reader.push(bad)).toThrow(WireBroken);
      expect(reader.push(encodeControl({ ev: "x" }))).toEqual([]);
    }
    // The largest frame the stream allows is still read.
    const reader = new WireReader();
    const header = new Uint8Array(5);
    new DataView(header.buffer).setUint32(0, WIRE_MAX_PAYLOAD + 1);
    expect(reader.push(header)).toEqual([]);
  });

  test("a frame's head is read without decoding it, and anything that isn't one frame is not a head", () => {
    expect(peekFrame(frameBytes(true, 42))).toEqual({ kind: 2, key: true, timestamp: 42 });
    expect(peekFrame(frameBytes(false, -5))).toEqual({ kind: 2, key: false, timestamp: -5 });
    expect(peekFrame(configFrame())?.kind).toBe(1);
    expect(peekFrame(encodeStreamFrame({ kind: "ended", reason: "closed" }))?.kind).toBe(3);
    expect(peekFrame(frameBytes(true, 1).subarray(0, 20))).toBeUndefined();
    expect(peekFrame(new Uint8Array(4))).toBeUndefined();
    const wrongVersion = frameBytes(true, 1).slice();
    wrongVersion[0] = 2;
    expect(peekFrame(wrongVersion)).toBeUndefined();
    const ack = encodeScreenAck(1);
    expect(peekFrame(ack)).toBeUndefined(); // kind 4 isn't the helper's
  });
});

describe("a viewer's acks", () => {
  test("are read cut anywhere, with the keyframe request taken once", () => {
    const bytes = new Uint8Array([...encodeScreenAck(10), ...encodeScreenAck(20, { needKeyframe: true }), ...encodeScreenAck(30)]);
    const r = new ScreenAckReader();
    const stamps: number[] = [];
    for (let at = 0; at < bytes.byteLength; at += 5) stamps.push(...r.push(bytes.subarray(at, at + 5)));
    expect(stamps).toEqual([10, 20, 30]);
    expect(r.takeKeyRequest()).toBe(true);
    expect(r.takeKeyRequest()).toBe(false);
    expect(encodeScreenAck(1, { needKeyframe: true })[2]).toBe(ACK_NEED_KEYFRAME);
    expect(encodeScreenAck(1)[2]).toBe(0);
  });

  test("a newer receiver's longer ack is read past, and a frame with too much after its header is a bad stream", () => {
    const long = new Uint8Array(16 + 100);
    long.set(encodeScreenAck(7), 0);
    new DataView(long.buffer).setUint32(12, 100);
    expect(new ScreenAckReader().push(new Uint8Array([...long, ...encodeScreenAck(8)]))).toEqual([7, 8]);
    const bad = new Uint8Array(16);
    new DataView(bad.buffer).setUint32(12, 5000);
    bad[0] = 1;
    bad[1] = 4;
    expect(() => new ScreenAckReader().push(bad)).toThrow();
  });
});

describe("the control stream's lines", () => {
  test("are cut at newlines however the bytes arrive, multi-byte letters included", () => {
    const r = new LineReader(1024);
    const bytes = new TextEncoder().encode('{"a":"é🙂"}\n\n{"b":2}\r\n{"c"');
    const out: string[] = [];
    for (let at = 0; at < bytes.byteLength; at += 3) out.push(...r.push(bytes.subarray(at, at + 3)));
    expect(out).toEqual(['{"a":"é🙂"}', '{"b":2}']);
    expect(r.push(new TextEncoder().encode(":3}\n"))).toEqual(['{"c":3}']);
  });

  test("a line over the cap throws, whether it is whole or still coming", () => {
    expect(() => new LineReader(10).push(new TextEncoder().encode("x".repeat(11) + "\n"))).toThrow();
    expect(() => new LineReader(10).push(new TextEncoder().encode("x".repeat(11)))).toThrow();
    expect(new LineReader(10).push(new TextEncoder().encode("x".repeat(9) + "\n"))).toEqual(["x".repeat(9)]);
  });
});

describe("the helper's client", () => {
  test("starts, lists displays, starts and stops a stream, and says when the helper ends", async () => {
    const helper = new FakeHelper();
    const events: string[] = [];
    const closed: string[] = [];
    const client = new HelperClient(helper.spawn, { video: () => events.push("video"), event: (e) => events.push(e.ev), closed: (w) => closed.push(w) }, { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 });
    await client.ready();
    expect((await client.displays()).map((d) => d.id)).toEqual([1, 2]);
    expect(await client.start({ display: 1, maxKbps: 5000, fps: 30, window: 4 })).toEqual({ display: 1, width: 2880, height: 1800 });
    helper.video(configFrame());
    await client.stop();
    expect(events).toContain("video");
    helper.exit(3);
    expect(closed).toEqual(["the screen helper stopped (exit 3)"]);
    expect(client.closed).toBe(true);
    // Messages to a helper that has ended are dropped, and a request fails at once.
    client.send({ op: "keyframe" });
    await expect(client.displays()).rejects.toBeInstanceOf(HelperError);
  });

  test("the stills options go to the helper only when asked for", async () => {
    const helper = new FakeHelper();
    const client = new HelperClient(helper.spawn, { video: () => {}, event: () => {}, closed: () => {} }, { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 });
    await client.ready();
    await client.start({ display: 1, maxKbps: 450, fps: 1, window: 8, codec: "jpeg", scale: 0.5, quality: 0.6 });
    await client.stop();
    await client.start({ display: 1, maxKbps: 6000, fps: 60, window: 8 });
    expect(helper.ops("start")).toEqual([
      { op: "start", display: 1, maxKbps: 450, fps: 1, window: 8, codec: "jpeg", scale: 0.5, quality: 0.6 },
      { op: "start", display: 1, maxKbps: 6000, fps: 60, window: 8 },
    ]);
  });

  test("a display the helper lists badly is left out, and an error event refuses the start with the helper's words", async () => {
    const helper = new FakeHelper();
    helper.displays = [MAIN, { id: "x" }, { ...MAIN, id: 5, width: -1 }];
    const client = new HelperClient(helper.spawn, { video: () => {}, event: () => {}, closed: () => {} }, { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 });
    await client.ready();
    expect((await client.displays()).map((d) => d.id)).toEqual([1]);
    helper.failStart = "no display 5";
    await expect(client.start({ display: 5, maxKbps: 1000, fps: 60, window: 2 })).rejects.toThrow("no display 5");
  });

  test("a wire the helper breaks ends it", async () => {
    const helper = new FakeHelper();
    const closed: string[] = [];
    let feed: ((b: Uint8Array) => void) | undefined;
    const client = new HelperClient((io) => { feed = io.data; return helper.spawn(io); }, { video: () => {}, event: () => {}, closed: (w) => closed.push(w) }, { readyMs: 100, displaysMs: 30, startMs: 30, stopMs: 30 });
    await client.ready();
    feed!(new Uint8Array(4)); // a length of 0
    await flush();
    expect(closed).toEqual(["the screen helper's wire broke"]);
    expect(client.closed).toBe(true);
  });

  test("a handler that throws on a message loses that message and not the wire", async () => {
    const helper = new FakeHelper();
    const faults: string[] = [];
    const seen: string[] = [];
    let first = true;
    const client = new HelperClient(
      helper.spawn,
      {
        video: () => { seen.push("video"); },
        event: (e) => { if (e.ev === "cursor" && first) { first = false; throw new Error("boom"); } seen.push(e.ev); },
        closed: () => {},
        fault: (e) => faults.push((e as Error).message),
      },
      { readyMs: 100, displaysMs: 100, startMs: 100, stopMs: 100 },
    );
    await client.ready();
    helper.event({ ev: "cursor", x: 1, y: 2, shapeId: "arrow" });
    helper.event({ ev: "cursor", x: 3, y: 4, shapeId: "arrow" });
    helper.video(configFrame());
    expect(faults).toEqual(["boom"]);
    expect(seen).toEqual(["ready", "cursor", "video"]);
    expect(client.closed).toBe(false);
  });

  test("a helper that doesn't answer in time fails the wait with a reason", async () => {
    const helper = new FakeHelper();
    helper.deaf.add("displays");
    const client = new HelperClient(helper.spawn, { video: () => {}, event: () => {}, closed: () => {} }, { readyMs: 100, displaysMs: 30, startMs: 30, stopMs: 30 });
    await client.ready();
    await expect(client.displays()).rejects.toThrow(/didn't list the displays/);
    helper.deaf.add("start");
    await expect(client.start({ display: 1, maxKbps: 1000, fps: 60, window: 2 })).rejects.toThrow(/didn't start the capture/);
  });
});

describe("where the helper is", () => {
  test("it is the executable of its app beside the engine's own executable, its links resolved first, and nowhere else", () => {
    // The same folder in both profiles: the dev and dist homes already differ.
    expect(bundledScreenBinary({ execPath: "/app/moss-core", platform: "darwin", realpath: (p) => p })).toBe("/app/MOSS Screen.app/Contents/MacOS/moss-screen");
    expect(bundledScreenBinary({ execPath: "/home/.moss-dev/bin/daemon/moss-core", platform: "darwin", realpath: (p) => p })).toBe("/home/.moss-dev/bin/daemon/MOSS Screen.app/Contents/MacOS/moss-screen");
    expect(bundledScreenBinary({ execPath: "/usr/local/bin/moss", platform: "darwin", realpath: () => "/Users/u/.moss/bin/daemon/moss-core" })).toBe("/Users/u/.moss/bin/daemon/MOSS Screen.app/Contents/MacOS/moss-screen");
    expect(screenBinaryName("win32")).toBe("moss-screen.exe");
  });

  test("a Mac with the helper beside the engine has it; without it, Windows and Linux say why they have none", () => {
    expect("spawn" in screenHelperFor({ platform: "darwin", execPath: "/app/moss-core", realpath: (p) => p, exists: () => true })).toBe(true);
    const missing = screenHelperFor({ platform: "darwin", execPath: "/app/bun", realpath: (p) => p, exists: () => false });
    expect(missing).toEqual({ unavailable: "the screen helper isn't installed with this program" });
    expect(screenHelperFor({ platform: "win32", execPath: "/app/bun", realpath: (p) => p, exists: () => false })).toEqual({ unavailable: "the screen helper isn't installed with this program" });
    expect(screenHelperFor({ platform: "linux", execPath: "/app/bun", realpath: (p) => p, exists: () => false })).toEqual({ unavailable: "the screen helper isn't installed with this program" });
  });
});

describe("the screen area's schemas", () => {
  test("the displays the helper lists parse, and a window is 1 to 8", () => {
    expect(ScreenDisplay.safeParse(MAIN).success).toBe(true);
    expect(SCREEN_METHODS.screenWatch.params.safeParse({ display: 1, window: 8 }).success).toBe(true);
    expect(SCREEN_METHODS.screenWatch.params.safeParse({ display: 1, window: 9 }).success).toBe(false);
    expect(SCREEN_METHODS.screenWatch.params.safeParse({ display: -1 }).success).toBe(false);
    expect(windowOf(undefined)).toBe(2);
    expect(windowOf(100)).toBe(8);
    expect(windowOf(0)).toBe(1);
    expect(windowOf(3.9)).toBe(3);
  });

  test("every input kind parses, with a click defaulting to the left button and one click; nonsense doesn't", () => {
    expect(ScreenInput.parse({ kind: "down", x: 1, y: 2 })).toEqual({ kind: "down", button: "left", x: 1, y: 2, clicks: 1 });
    for (const ok of [{ kind: "move", x: 1, y: 2 }, { kind: "up", button: "middle", x: 0, y: 0, clicks: 2 }, { kind: "wheel", dx: 1, dy: -2 }, { kind: "keyDown", code: 36 }, { kind: "keyUp", code: 36, flags: ["shift", "command"] }, { kind: "text", text: "a" }]) {
      expect(ScreenInput.safeParse(ok).success).toBe(true);
    }
    for (const bad of [{ kind: "move", x: Number.NaN, y: 0 }, { kind: "move", x: 1 }, { kind: "down", x: 1, y: 2, button: "side" }, { kind: "text", text: "" }, { kind: "keyDown", code: -1 }, { kind: "keyDown", code: 1, flags: ["alt"] }]) {
      expect(ScreenInput.safeParse(bad).success).toBe(false);
    }
  });

  test("the environment's lines to the viewer parse", () => {
    expect(ScreenControlEvent.safeParse({ ev: "cursor", x: 1, y: 2, shapeId: "arrow" }).success).toBe(true);
    expect(ScreenControlEvent.safeParse({ ev: "cursorShape", shapeId: "arrow", png: "AA==", hotspot: { x: 0, y: 0 } }).success).toBe(true);
    expect(ScreenControlEvent.safeParse({ ev: "other" }).success).toBe(false);
  });
});

describe("a helper process that is told to stop", () => {
  test("one that exits at SIGTERM is not killed again; one that ignores it is killed after the wait", async () => {
    // A stand-in child (a shell, no screen, no helper): the first exits at SIGTERM, the second ignores it and waits on its input.
    const exits: { code: number | null; signal?: string }[] = [];
    const polite = spawnProcess(["/bin/sh", "-c", "read x"], { data: () => {}, exit: (e) => exits.push(e) }, 150);
    polite.kill();
    await until(() => exits.length === 1, 3000);
    expect(exits[0]!.signal).toBe("SIGTERM"); // by the TERM itself
    await new Promise((r) => setTimeout(r, 300)); // past its kill time: no SIGKILL follows an exit
    expect(exits).toHaveLength(1);

    const stubborn: { code: number | null; signal?: string }[] = [];
    const proc = spawnProcess(["/bin/sh", "-c", "trap '' TERM; read x"], { data: () => {}, exit: (e) => stubborn.push(e) }, 200);
    await new Promise((r) => setTimeout(r, 150)); // the trap is set
    proc.kill();
    await new Promise((r) => setTimeout(r, 100));
    expect(stubborn).toEqual([]); // SIGTERM alone didn't end it
    await until(() => stubborn.length === 1, 3000);
    expect(stubborn[0]!.signal).toBe("SIGKILL"); // a helper that does not exit after the stop is killed
  });
});
