// The panel, with a fake plugin API and fake decoders: the states (loading, needs the tool, can't stream yet, streaming), frames that arrive over the
// stream and are drawn, a tap and a swipe on the picture as points of the picture, typing, and the beat of release on close.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, beforeEach, jest, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fitScreen, picturePoint, seenPart } from "../client/screen";
import { PreviewPanel, screenDecoders } from "../client";
import { AVCC_TAG } from "../shared/avcc";
import { AGENT_EVENT, ENDED_EVENT, FRAMES_STREAM, type OpenAnswer, type StatusAnswer } from "../shared/protocol";
import { bytes, chunk, UDID } from "./fake-tool";

const en = JSON.parse(readFileSync(join(import.meta.dir, "../locales/en.json"), "utf8")) as { strings: Record<string, string> };
const text = (key: string) => en.strings[key] ?? `MISSING ${key}`;

afterEach(cleanup);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))));

const READY_STATUS: StatusAnswer = { tool: { kind: "ready" }, devices: [{ udid: UDID, name: "iPhone 17", state: "Booted", runtime: "iOS 26.2", scale: 3, scaleSource: "profile" }] };

interface Fakes { fail(err: Error): Promise<void>; replies: Record<string, unknown>; hold(name: string): void; release(): void; calls: { name: string; args: any }[]; push(bytes: Uint8Array): Promise<void>; accepted(): string[]; reattach(): Promise<void>; emit(event: string, data: unknown): Promise<void> }

function fakes(status: StatusAnswer, open: OpenAnswer): { api: any } & Fakes {
  const calls: { name: string; args: any }[] = [];
  const replies: Record<string, unknown> = {};
  const held = new Set<string>();
  let gates: (() => void)[] = [];
  const accepting = new Map<string, (s: ReadableStream<Uint8Array>, meta: Record<string, unknown>) => void>();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const listeners = new Map<string, (d: unknown) => void>();
  const attach = () => { const s = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } }); accepting.get(FRAMES_STREAM)?.(s, { udid: UDID }); };
  const api = {
    downloads: { fetch: async (name: string) => {
      calls.push({ name: "downloads.fetch", args: name });
      if (replies.error) throw replies.error;
      if (replies.ready) Object.assign(status, READY_STATUS);
      return { base: "/_x/preview/baguette/" };
    } },
    sessions: { get: async (id: string) => ({ id }) },
    host: {
      call: async (name: string, args: any) => {
        calls.push({ name, args });
        if (name === "status") return { ...status };
        if (name === "boot" && !args.poll && replies.crash) throw new Error("the plugin crashed: no answer to the heartbeat");
        if (name === "boot" && !args.poll && replies.cold) return { pending: true };
        if (name === "open") {
          if (open.kind === "streaming") {
            attach();
          }
          return open;
        }
        if (held.has(name)) return new Promise((resolve) => { gates.push(() => resolve({ ok: true })); });
        return replies[name] ?? { ok: true };
      },
      on: (event: string, l: (d: unknown) => void) => { listeners.set(event, l); return () => void listeners.delete(event); },
    },
    streams: { accept: (name: string, cb: any) => { accepting.set(name, cb); return Object.assign(() => accepting.delete(name), { opened: Promise.resolve() }); } },
  };
  return { api, calls, replies, fail: async (err: Error) => { controller?.error(err); await new Promise((r) => setTimeout(r, 10)); }, hold: (n: string) => void held.add(n), release: () => { const g = gates; gates = []; for (const r of g) r(); }, push: async (b) => { controller?.enqueue(b); await new Promise((r) => setTimeout(r, 10)); }, accepted: () => [...accepting.keys()], reattach: () => act(async () => { attach(); await new Promise((r) => setTimeout(r, 10)); }), emit: (event, data) => act(async () => void listeners.get(event)?.(data)) };
}

/** Decoders of ours: a "decoded" picture is always 1206 x 2622; each decoded chunk and seed is recorded. */
const decoded: { kind: string; bytes: number[] }[] = [];
beforeEach(() => {
  decoded.length = 0;
  class FakeChunk { constructor(public init: { type: string; data: Uint8Array }) {} }
  class FakeDecoder {
    constructor(private init: { output: (f: unknown) => void }) {}
    configure(c: { codec: string }) { decoded.push({ kind: `configure ${c.codec}`, bytes: [] }); }
    decode(c: FakeChunk) { decoded.push({ kind: c.init.type, bytes: [...c.init.data] }); this.init.output({ displayWidth: 1206, displayHeight: 2622, codedWidth: 1206, codedHeight: 2622, close() {} }); }
    close() {}
  }
  screenDecoders.current = () => ({
    decodeImage: async (jpeg: Uint8Array) => { decoded.push({ kind: "seed", bytes: [...jpeg] }); return { image: {} as CanvasImageSource, width: 1206, height: 2622, close() {} }; },
    VideoDecoder: FakeDecoder as never,
    EncodedVideoChunk: FakeChunk as never,
  });
  (HTMLCanvasElement.prototype as any).getBoundingClientRect = () => ({ left: 10, top: 20, width: 402, height: 874, right: 412, bottom: 894, x: 10, y: 20 });
  (HTMLCanvasElement.prototype as any).getContext = () => ({ drawImage() {}, clearRect() {} });
});

function mount(f: { api: any }) {
  const runtime = runtimeWith({ api: () => f.api as never, t: (_id: string, key: string) => en.strings[key] ?? key });
  return render(<TestLayer runtime={runtime}><PreviewPanel props={{ session: "s1" }} /></TestLayer>);
}

const STREAMING: OpenAnswer = { kind: "streaming", udid: UDID };
const status = () => document.querySelector('[data-preview="status"]');

describe("the panel's states", () => {
  test("a failed first status can be refreshed without closing the preview", async () => {
    const f = fakes(READY_STATUS, STREAMING);
    const call = f.api.host.call;
    let first = true;
    f.api.host.call = async (name: string, args: unknown) => {
      if (first && name === "status") { first = false; throw new Error("Offline"); }
      return call(name, args);
    };
    mount(f);
    await flush();
    expect(status()?.textContent).toContain("Offline");
    fireEvent.click(screen.getByText(text("preview.retry")));
    await flush();
    expect(f.calls.some((c) => c.name === "open")).toBe(true);
  });

  test("it asks the host half for its status first, and says so while it waits", async () => {
    const f = fakes(READY_STATUS, STREAMING);
    mount(f);
    expect(status()?.textContent).toBe(text("preview.loading"));
    await flush();
    expect(f.calls[0]?.name).toBe("status");
  });

  test("until the download exists it shows a plain 'needs the tool' state, with its size and a button to get it", async () => {
    const f = fakes({ tool: { kind: "needs-tool", state: "absent", size: 45_994_033 }, devices: [] }, STREAMING);
    mount(f);
    await flush();
    expect(status()?.textContent).toContain(text("preview.needsTool").replace("{size}", "44 MB"));
    expect(document.querySelector("canvas")).toBeNull();
    fireEvent.click(screen.getByText(text("preview.getTool")));
    await flush();
    expect(f.calls.map((c) => c.name)).toContain("downloads.fetch");
  });

  test("a fetch already in progress becomes a list and a picture without reopening", async () => {
    const before: StatusAnswer = { tool: { kind: "needs-tool", state: "fetching", size: 9 }, devices: [] };
    const f = fakes(before, STREAMING);
    jest.useFakeTimers();
    try {
      await act(async () => { mount(f); });
      expect(status()?.textContent).toContain(text("preview.fetching"));
      Object.assign(before, READY_STATUS);
      await act(async () => { jest.advanceTimersByTime(800); });
      expect(document.querySelector("select")?.textContent).toContain("iPhone 17");
      expect(f.calls.filter((c) => c.name === "open")).toHaveLength(1);
    } finally { jest.useRealTimers(); }
  });

  test("a failed download is retryable and the retry opens the booted simulator", async () => {
    const f = fakes({ tool: { kind: "needs-tool", state: "absent", size: 9 }, devices: [] }, STREAMING);
    f.replies.error = new Error("Connection interrupted");
    mount(f);
    await flush();
    fireEvent.click(screen.getByText(text("preview.getTool")));
    await flush();
    expect(status()?.textContent).toContain("Connection interrupted");
    delete f.replies.error;
    f.replies.ready = true;
    fireEvent.click(screen.getByText(text("preview.retry")));
    await flush();
    expect(document.querySelector("canvas")).not.toBeNull();
    expect(f.calls.filter((c) => c.name === "downloads.fetch")).toHaveLength(2);
  });

  test("a slow first picture leaves the decoder mounted and a stream end reconnects after checking the device", async () => {
    jest.useFakeTimers();
    try {
      const current = structuredClone(READY_STATUS);
      const f = fakes(current, STREAMING);
      await act(async () => { mount(f); });
      await act(async () => { jest.advanceTimersByTime(10_001); });
      expect(screen.getByText(text("preview.waiting"))).toBeDefined();
      expect(document.querySelector("canvas")).not.toBeNull();
      await f.emit(ENDED_EVENT, { udid: UDID, code: 0 });
      await act(async () => { jest.advanceTimersByTime(2501); });
      expect(f.calls.filter((c) => c.name === "open")).toHaveLength(2);
      current.devices[0]!.state = "Shutdown";
      await f.emit(ENDED_EVENT, { udid: UDID, code: 0 });
      await act(async () => { jest.advanceTimersByTime(2501); });
      expect(screen.getByText(text("preview.boot"))).toBeDefined();
      expect(f.calls.filter((c) => c.name === "open")).toHaveLength(2);
    } finally { jest.useRealTimers(); }
  });

  test("a missed heartbeat while booting rechecks the device after restart without a second boot", async () => {
    jest.useFakeTimers();
    try {
      const current = structuredClone(READY_STATUS);
      current.devices[0]!.state = "Shutdown";
      const f = fakes(current, STREAMING);
      f.replies.crash = true;
      await act(async () => { mount(f); });
      await act(async () => { fireEvent.click(screen.getByText(text("preview.boot"))); });
      current.devices[0]!.state = "Booted";
      await act(async () => { jest.advanceTimersByTime(1501); });
      expect(f.calls.filter((c) => c.name === "boot").map((c) => !!c.args.poll)).toEqual([false, true]);
      expect(document.querySelector("canvas")).not.toBeNull();
    } finally { jest.useRealTimers(); }
  });

  test("missing Xcode or an empty device list gives installation steps", async () => {
    mount(fakes({ tool: { kind: "ready" }, devices: [], problem: "simctl unavailable" }, STREAMING));
    await flush();
    expect(status()?.textContent).toContain("Install Xcode");
    cleanup();
    mount(fakes({ tool: { kind: "ready" }, devices: [] }, STREAMING));
    await flush();
    expect(status()?.textContent).toContain("Install an iOS runtime");
  });

  test("boot shows the picture and manual shutdown returns to the list", async () => {
    const devices = structuredClone(READY_STATUS);
    devices.devices[0]!.state = "Shutdown";
    const f = fakes(devices, STREAMING);
    mount(f);
    await flush();
    f.replies.cold = true;
    devices.devices[0]!.state = "Booted";
    fireEvent.click(screen.getByText(text("preview.boot")));
    await flush();
    expect(document.querySelector("canvas")).not.toBeNull();
    expect(f.calls.filter((c) => c.name === "boot").at(-1)?.args.poll).toBe(true);
    expect(document.querySelector("option")?.textContent).toContain("Running");
    devices.devices[0]!.state = "Shutdown";
    fireEvent.click(screen.getByText(text("preview.shutdown")));
    await flush();
    expect(f.calls.some((c) => c.name === "shutdown")).toBe(true);
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("off a Mac it says in one plain sentence that it needs a Mac with Xcode's iOS Simulator, with no button and no RpcCallError text", async () => {
    const f = fakes({ tool: { kind: "mac-only" }, devices: [] }, STREAMING);
    mount(f);
    await flush();
    expect(status()?.textContent).toBe("Device preview works on a Mac with Xcode's iOS Simulator; it is not available on this environment.");
    expect(status()?.textContent).not.toMatch(/RpcCallError|not for this (?:computer|environment)|baguette/);
    expect(document.querySelector("button")).toBeNull();
  });

  test("a failed fetch shows its reason", async () => {
    const f = fakes({ tool: { kind: "needs-tool", state: "failed", size: 1, error: "checksum did not match" }, devices: [] }, STREAMING);
    mount(f);
    await flush();
    expect(status()?.textContent).toContain("checksum did not match");
  });

  test("with the tool and a booted device it opens the screen: the panel accepts the frames stream before it asks for it", async () => {
    const f = fakes(READY_STATUS, STREAMING);
    mount(f);
    await flush();
    expect(f.accepted()).toEqual([FRAMES_STREAM]);
    await flush();
    expect(f.calls.find((c) => c.name === "open")?.args).toMatchObject({ udid: UDID });
    expect(document.querySelector('.pv__stage canvas')).not.toBeNull();
  });

  test("when the stream can't be started it says what the host half said, as text, and draws no screen", async () => {
    const f = fakes(READY_STATUS, { kind: "cannot-stream", message: "download:baguette/Baguette isn't ready" });
    mount(f);
    await flush();
    await flush();
    expect(status()?.textContent).toContain("download:baguette/Baguette isn't ready");
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("a device that is off has a Boot button; there is no screen to show until it is on", async () => {
    const f = fakes({ tool: { kind: "ready" }, devices: [{ udid: UDID, name: "iPhone 17", state: "Shutdown", runtime: "iOS 26.2", scale: 3, scaleSource: "profile" }] }, STREAMING);
    mount(f);
    await flush();
    expect(screen.queryByText(text("preview.show"))).toBeNull();
    fireEvent.click(screen.getByText(text("preview.boot")));
    await flush();
    expect(f.calls.find((c) => c.name === "boot")?.args).toMatchObject({ udid: UDID });
  });
});

async function streaming() {
  const f = fakes(READY_STATUS, STREAMING);
  mount(f);
  await flush();
  await flush();
  return f;
}

describe("frames", () => {
  test("the stream's chunks are decoded as they arrive: the config (its codec from the avcC), a key frame, the seed picture and a delta", async () => {
    const f = await streaming();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.key, bytes(5, 5)));
      await f.push(chunk(AVCC_TAG.seed, bytes(0xff, 0xd8)));
      await f.push(chunk(AVCC_TAG.delta, bytes(6)));
    });
    expect(decoded.map((d) => d.kind)).toEqual(["configure avc1.64001e", "key", "seed", "delta"]);
    expect(decoded[1]!.bytes).toEqual([5, 5]);
  });

  test("nothing is decoded or drawn before a key frame: deltas and seeds that come first are dropped", async () => {
    const f = await streaming();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.delta, bytes(6)));
      await f.push(chunk(AVCC_TAG.seed, bytes(0xff, 0xd8)));
      await f.push(chunk(AVCC_TAG.key, bytes(5)));
      await f.push(chunk(AVCC_TAG.delta, bytes(7)));
    });
    expect(decoded.map((d) => d.kind)).toEqual(["configure avc1.64001e", "key", "delta"]);
  });

  test("after a restart (a new run's stream is accepted) nothing is drawn until its key frame", async () => {
    const f = await streaming();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.key, bytes(5)));
    });
    decoded.length = 0;
    await f.reattach();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.delta, bytes(8)));
      await f.push(chunk(AVCC_TAG.seed, bytes(0xff)));
    });
    expect(decoded).toEqual([]);
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.key, bytes(9)));
      await f.push(chunk(AVCC_TAG.delta, bytes(10)));
    });
    expect(decoded.map((d) => d.kind)).toEqual(["configure avc1.64001e", "key", "delta"]);
  });

  test("a stream that ends shows a plain stopped state, with the exit code once the host half tells it", async () => {
    const f = await streaming();
    await f.emit(ENDED_EVENT, { udid: UDID, code: 3, signal: null });
    expect(status()?.textContent).toBe(text("preview.endedCode").replace("{code}", "3"));
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("a run the engine cut short says why", async () => {
    const f = await streaming();
    await f.emit(ENDED_EVENT, { udid: UDID, code: null, signal: null, why: "attached again" });
    expect(status()?.textContent).toBe(text("preview.endedReason").replace("{reason}", "attached again"));
  });

  test("a run ended by a signal says which; one that gives neither says only that it stopped", async () => {
    const f = await streaming();
    await f.emit(ENDED_EVENT, { udid: UDID, code: null, signal: "SIGKILL" });
    expect(status()?.textContent).toBe(text("preview.endedSignal").replace("{signal}", "SIGKILL"));
    cleanup();
    const g = await streaming();
    await g.emit(ENDED_EVENT, { udid: UDID, code: null, signal: null });
    expect(status()?.textContent).toBe(text("preview.ended"));
  });
});

describe("touch and typing", () => {
  async function ready() {
    const f = await streaming();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.key, bytes(5)));
    });
    return f;
  }

  test("a press and release on the same point is a tap, sent as a point of the picture's own pixels with the picture's size", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    fireEvent.mouseDown(canvas, { clientX: 211, clientY: 457 });
    fireEvent.mouseUp(canvas, { clientX: 211, clientY: 457 });
    await flush();
    const tap = f.calls.find((c) => c.name === "tap")!;
    // (211 - 10) / 402 of 1206 = 603; (457 - 20) / 874 of 2622 = 1311.
    expect(tap.args).toEqual({ udid: UDID, x: 603, y: 1311, frameWidth: 1206, frameHeight: 2622 });
  });

  test("native point size caps both axes, and a narrow or short panel keeps the centre", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    expect(canvas.style.width).toBe("402px");
    expect(canvas.style.height).toBe("874px");
    expect(document.querySelector(".pv__bezel")).toBeNull();
    for (const [w, h, scale] of [[1000, 1000, 1], [201, 990, 0.5], [900, 437, 0.5]] as const) {
      const fit = fitScreen(402, 874, w, h);
      expect(fit).toEqual({ width: 402 * scale, height: 874 * scale, scale });
      canvas.getBoundingClientRect = () => new DOMRect(10, 20, fit.width, fit.height);
      const event = { clientX: 10 + fit.width / 2, clientY: 20 + fit.height / 2 };
      fireEvent.mouseDown(canvas, event);
      fireEvent.mouseUp(canvas, event);
      await flush();
      expect(f.calls.at(-1)?.args).toMatchObject({ x: 603, y: 1311 });
    }
  });

  test("live input sends down, move and up through the scaled screen", async () => {
    const f = fakes(READY_STATUS, { ...STREAMING, liveInput: true });
    mount(f);
    await flush();
    await act(async () => {
      await f.push(chunk(AVCC_TAG.config, bytes(1, 100, 0, 30)));
      await f.push(chunk(AVCC_TAG.key, bytes(5)));
    });
    const canvas = document.querySelector("canvas")!;
    const event = { pointerId: 1, button: 0, clientX: 211, clientY: 457 };
    fireEvent.pointerDown(canvas, event);
    fireEvent.pointerMove(canvas, { ...event, clientY: 357 });
    fireEvent.pointerUp(canvas, { ...event, clientY: 257 });
    await flush();
    expect(f.calls.filter((c) => c.name === "touch").map((c) => [c.args.phase, c.args.x, c.args.y])).toEqual([["down", 603, 1311], ["move", 603, 1011], ["up", 603, 711]]);
  });

  test("an agent's touch is marked where it is on the shown simulator, and goes after it is up", async () => {
    const f = await ready();
    const marks = () => [...document.querySelectorAll<HTMLElement>('[data-preview="agent-touch"]')].map((e) => [e.style.left, e.style.top, e.dataset.up]);
    await f.emit(AGENT_EVENT, { udid: "another", touch: { points: [{ x: 0.5, y: 0.5 }], up: false } });
    expect(marks()).toEqual([]);
    await f.emit(AGENT_EVENT, { udid: UDID, turn: "portrait", touch: { points: [{ x: 0.5, y: 0.25 }, { x: 0.75, y: 0.25 }], up: false } });
    expect(marks()).toEqual([["50%", "25%", "false"], ["75%", "25%", "false"]]);
    await f.emit(AGENT_EVENT, { udid: UDID, turn: "portrait", touch: { points: [{ x: 0.5, y: 0.25 }], up: true } });
    expect(marks()).toEqual([["50%", "25%", "true"]]);
    await act(async () => void (await Bun.sleep(700)));
    expect(marks()).toEqual([]);
  });

  test("the picture turns with the simulator's screen: its size, a mark and a person's tap go with it", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    const glass = document.querySelector<HTMLElement>(".pv__glass")!;
    expect([glass.style.width, glass.style.height, canvas.style.transform]).toEqual(["402px", "874px", ""]);
    await f.emit(AGENT_EVENT, { udid: UDID, turn: "landscape-left", touch: { points: [{ x: 0.25, y: 0.1 }], up: false } });
    expect([glass.style.width, glass.style.height]).toEqual(["874px", "402px"]);
    expect(canvas.style.transform).toContain("rotate(90deg)");
    const mark = document.querySelector<HTMLElement>('[data-preview="agent-touch"]')!;
    expect([mark.style.left, mark.style.top]).toEqual(["90%", "25%"]);
    // Where the mark is seen is the same part of the picture for a click.
    canvas.getBoundingClientRect = () => new DOMRect(10, 20, 874, 402);
    const event = { clientX: 10 + 874 * 0.9, clientY: 20 + 402 * 0.25 };
    fireEvent.mouseDown(canvas, event);
    fireEvent.mouseUp(canvas, event);
    await flush();
    const tap = f.calls.find((c) => c.name === "tap")!.args;
    expect(tap.x / 1206).toBeCloseTo(0.25, 2);
    expect(tap.y / 2622).toBeCloseTo(0.1, 2);
    await f.emit(AGENT_EVENT, { udid: UDID, turn: "portrait" });
    expect([glass.style.width, canvas.style.transform]).toEqual(["402px", ""]);
  });

  test("a click on a turned picture and a mark on it are each other's way back", () => {
    const size = { width: 1206, height: 2622 };
    for (const [degrees, width, height] of [[0, 402, 874], [90, 874, 402], [180, 402, 874], [270, 874, 402]] as const) {
      const seen = seenPart({ x: 0.2, y: 0.7 }, degrees);
      const p = picturePoint({ left: 5, top: 7, width, height }, size, degrees, 5 + seen.x * width, 7 + seen.y * height)!;
      expect(p.x / size.width).toBeCloseTo(0.2, 2);
      expect(p.y / size.height).toBeCloseTo(0.7, 2);
    }
  });

  test("a drag is a swipe from where it began to where it ended", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    fireEvent.mouseDown(canvas, { clientX: 211, clientY: 720 });
    fireEvent.mouseUp(canvas, { clientX: 211, clientY: 320 });
    await flush();
    expect(f.calls.find((c) => c.name === "swipe")!.args).toEqual({ udid: UDID, fromX: 603, fromY: 2100, toX: 603, toY: 900, frameWidth: 1206, frameHeight: 2622 });
    expect(f.calls.some((c) => c.name === "tap")).toBe(false);
  });

  test("a printable key on the screen is typed; a key with Control or Command is not", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    fireEvent.keyDown(canvas, { key: "h" });
    fireEvent.keyDown(canvas, { key: "c", metaKey: true });
    await flush();
    expect(f.calls.filter((c) => c.name === "type").map((c) => c.args)).toEqual([{ udid: UDID, text: "h" }]);
  });

  test("Enter, Backspace, Tab, Escape and the arrows go as keys by their code; any other special key is dropped quietly", async () => {
    const f = await ready();
    const canvas = document.querySelector("canvas")!;
    for (const key of ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowLeft", "F5", "Shift", "Delete"]) fireEvent.keyDown(canvas, { key });
    await flush();
    expect(f.calls.filter((c) => c.name === "key").map((c) => c.args.code)).toEqual(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowLeft"]);
    expect(f.calls.filter((c) => c.name === "type")).toEqual([]);
    expect(status()).toBeNull();
  });

  test("typing fast: keys that come while one is on its way are joined into the next, in order, and the keys after text come after it", async () => {
    const f = await ready();
    f.hold("type");
    const canvas = document.querySelector("canvas")!;
    for (const key of ["h", "e", "l", "l", "o"]) fireEvent.keyDown(canvas, { key });
    expect(f.calls.filter((c) => c.name === "type").map((c) => c.args.text)).toEqual(["h"]);
    await act(async () => f.release());
    await flush();
    expect(f.calls.filter((c) => c.name === "type").map((c) => c.args.text)).toEqual(["h", "ello"]);
    fireEvent.keyDown(canvas, { key: "x" });
    fireEvent.keyDown(canvas, { key: "Enter" });
    await flush();
    const order = f.calls.filter((c) => c.name === "type" || c.name === "key").map((c) => `${c.name}:${c.args.text ?? c.args.code}`);
    expect(order.slice(-2)).toEqual(["type:x", "key:Enter"]);
  });

  test("a command the tool refuses is said beside the live screen: the screen stays; the next command that works takes the line away", async () => {
    const f = await ready();
    f.replies.type = { ok: false, message: "the tool types at most 1024 characters at a time" };
    fireEvent.keyDown(document.querySelector("canvas")!, { key: "a" });
    await flush();
    expect(document.querySelector('[data-preview="notice"]')?.textContent).toBe("the tool types at most 1024 characters at a time");
    expect(document.querySelector("canvas")).not.toBeNull();
    expect(status()).toBeNull();
    f.replies.type = { ok: true };
    fireEvent.keyDown(document.querySelector("canvas")!, { key: "b" });
    await flush();
    expect(document.querySelector('[data-preview="notice"]')).toBeNull();
  });

  test("typing 'café' fast types 'caf' and '!' and refuses only the é, said beside the screen", async () => {
    const f = await ready();
    f.hold("type");
    const canvas = document.querySelector("canvas")!;
    for (const key of ["c", "a", "f", "\u00e9", "!"]) fireEvent.keyDown(canvas, { key });
    await act(async () => f.release());
    await flush();
    await act(async () => f.release());
    await flush();
    expect(f.calls.filter((c) => c.name === "type").map((c) => c.args.text)).toEqual(["c", "af", "!"]);
    expect(document.querySelector('[data-preview="notice"]')?.textContent).toBe(text("preview.cantType").replace("{chars}", "\u00e9"));
    expect(document.querySelector("canvas")).not.toBeNull();
  });

  test("a character the tool can't type, typed alone, is refused beside the screen with no call to the host half", async () => {
    const f = await ready();
    fireEvent.keyDown(document.querySelector("canvas")!, { key: "\u00e9" });
    await flush();
    expect(f.calls.filter((c) => c.name === "type")).toEqual([]);
    expect(document.querySelector('[data-preview="notice"]')?.textContent).toBe(text("preview.cantType").replace("{chars}", "\u00e9"));
  });

  test("a refused tap is said the same way, and the screen stays", async () => {
    const f = await ready();
    f.replies.tap = { ok: false, message: "the picture has no size" };
    const canvas = document.querySelector("canvas")!;
    fireEvent.mouseDown(canvas, { clientX: 211, clientY: 457 });
    fireEvent.mouseUp(canvas, { clientX: 211, clientY: 457 });
    await flush();
    expect(document.querySelector('[data-preview="notice"]')?.textContent).toBe("the picture has no size");
    expect(document.querySelector("canvas")).not.toBeNull();
  });

  test("a garbled stream stops the screen and says why", async () => {
    const f = await ready();
    await act(async () => { await f.push(new Uint8Array([0, 0, 0, 0, 9])); });
    expect(status()?.textContent).toBe(text("preview.garbled"));
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("a stream that fails for another reason than its framing stops the screen with the plain stopped text and the reason, not 'garbled'", async () => {
    const f = await ready();
    await f.fail(new Error("the link closed"));
    // The panel hears of it through the stream's reader: how soon is the machine's matter (a busy Mac runner took more than the 10 ms the fake waits).
    await waitFor(() => expect(status()).not.toBeNull(), { timeout: 3_000 });
    expect(status()?.textContent).toBe(text("preview.endedReason").replace("{reason}", "the link closed"));
    expect(status()?.textContent).not.toContain(text("preview.garbled"));
    expect(document.querySelector("canvas")).toBeNull();
  });

  test("changing the device closes the old screen on the host half", async () => {
    const f = fakes({ tool: { kind: "ready" }, devices: [
      { udid: UDID, name: "iPhone 17", state: "Booted", runtime: "iOS 26.2", scale: 3, scaleSource: "profile" },
      { udid: "11111111-2222-3333-4444-555555555555", name: "iPhone 17 Pro", state: "Booted", runtime: "iOS 26.2", scale: 3, scaleSource: "profile" },
    ] }, STREAMING);
    mount(f);
    await flush();
    await flush();
    const before = f.calls.filter((c) => c.name === "close").length;
    fireEvent.change(document.querySelector("select")!, { target: { value: "11111111-2222-3333-4444-555555555555" } });
    await flush();
    expect(f.calls.filter((c) => c.name === "close").length).toBe(before + 1);
    expect(f.calls.filter((c) => c.name === "open").at(-1)?.args.udid).toBe("11111111-2222-3333-4444-555555555555");
    expect(document.querySelector("canvas")).not.toBeNull();
  });

  test("closing the panel tells the host half to close the screen", async () => {
    const f = await streaming();
    cleanup();
    await flush();
    expect(f.calls.some((c) => c.name === "close")).toBe(true);
  });
});
