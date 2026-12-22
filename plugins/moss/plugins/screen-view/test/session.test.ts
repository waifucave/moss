// A screen session in the MOSS Code plugin, against fakes: the engine calls through the app's door, the session's two streams opened by name with
// the window's viewer token, the downlink's frames to the viewer and acks and input back on the uplink, a refused or half-opened session ended on
// the engine, and the stop when the view closes.
import { describe, expect, test } from "bun:test";
import { startSession } from "../client/session";
import type { Display } from "../client/types";

/** The frames of one send, cut by their own lengths (what gathers during a send goes together in the next). */
const framesOf = (b: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length;) { const end = at + 16 + new DataView(b.buffer, b.byteOffset + at, 16).getUint32(12); out.push(b.slice(at, end)); at = end; }
  return out;
};

const DISPLAY: Display = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };
const utf8 = new TextEncoder();
function frame(kind: number, flags: number, ts: bigint, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(16 + payload.byteLength);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1); v.setUint8(1, kind); v.setUint8(2, flags); v.setBigInt64(4, ts); v.setUint32(12, payload.byteLength);
  out.set(payload, 16);
  return out;
}
const stillsConfig = () => frame(1, 0, 0n, utf8.encode(JSON.stringify({ codec: "jpeg", width: 960, height: 540, codecString: "jpeg" })));
const still = (ts: bigint) => frame(2, 1, ts, new Uint8Array([0xff, 0xd8]));
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function rig(answers: Record<string, (p: any) => unknown> = {}, over: { fromEngine?: () => Promise<ReadableStream<Uint8Array>>; intoEngine?: () => Promise<WritableStream<Uint8Array>> } = {}) {
  const calls: { method: string; params: any }[] = [];
  const names: string[] = [];
  const written: Uint8Array[] = [];
  let writerClosed = false;
  let readerCancelled = false;
  // Plain stand-ins with the two methods the session uses (happy-dom's own Web streams are not the browser's).
  const queue: (Uint8Array | null)[] = [];
  let wake: (() => void) | undefined;
  const push = (v: Uint8Array | null) => { queue.push(v); wake?.(); };
  const readable = {
    getReader: () => ({
      read: async (): Promise<{ done: boolean; value?: Uint8Array }> => {
        while (queue.length === 0) await new Promise<void>((r) => { wake = r; });
        const v = queue.shift()!;
        return v === null ? { done: true } : { done: false, value: v };
      },
      cancel: async () => { readerCancelled = true; push(null); },
    }),
  } as unknown as ReadableStream<Uint8Array>;
  const writable = { getWriter: () => ({ write: async (c: Uint8Array) => { written.push(...framesOf(c)); }, close: async () => { writerClosed = true; } }) } as unknown as WritableStream<Uint8Array>;
  const down = () => ({ enqueue: (b: Uint8Array) => push(b), close: () => push(null) });
  const core = {
    call: async (method: string, params?: any) => {
      calls.push({ method, params });
      const own = answers[method];
      if (own !== undefined) return own(params);
      if (method === "screen.remote.displays") return { displays: [DISPLAY] };
      if (method === "screen.remote.watch") return { session: "sr_1", viewer: "tok", window: 2, computer: "Studio", display: 1 };
      return { ok: true };
    },
  };
  const streams = {
    fromEngine: over.fromEngine ?? (async (n: string) => { names.push(`from ${n}`); return readable; }),
    intoEngine: over.intoEngine ?? (async (n: string) => { names.push(`into ${n}`); return writable; }),
  } as never;
  const decoders = { decodeImage: async () => ({ image: {} as CanvasImageSource, width: 960, height: 540, close() {} }) };
  const hooks = { draw: () => {}, decoders, moveEveryMs: 0 };
  const stops = () => calls.filter((c) => c.method === "screen.remote.stop");
  return { core, streams, calls, names, written, hooks, down, stops, state: () => ({ writerClosed, readerCancelled }) };
}
const acks = (w: Uint8Array[]) => w.filter((b) => b[1] === 4).map((b) => new DataView(b.buffer, b.byteOffset).getBigInt64(4));
const inputs = (w: Uint8Array[]) => w.filter((b) => b[1] === 6).map((b) => JSON.parse(new TextDecoder().decode(b.slice(16))));

describe("a screen session", () => {
  test("with no display named the only one is watched, with its own size and kind; several are the answer, and nothing is watched", async () => {
    const one = rig({ "screen.remote.watch": () => ({ session: "sr_1", viewer: "tok", window: 2, only: DISPLAY, os: "linux", away: ["Sign in there first."] }) });
    const s = await startSession({ core: one.core, streams: one.streams }, "Studio", undefined, one.hooks);
    expect(one.calls[0]!.params).not.toHaveProperty("display");
    expect(s).toMatchObject({ ok: true, display: { ...DISPLAY, os: "linux" }, away: ["Sign in there first."] });
    const two = rig({ "screen.remote.watch": () => ({ displays: [DISPLAY, { ...DISPLAY, id: 2 }], os: "windows" }) });
    expect(await startSession({ core: two.core, streams: two.streams }, "Studio", undefined, two.hooks)).toEqual({ ok: true, displays: [{ ...DISPLAY, os: "windows" }, { ...DISPLAY, id: 2, os: "windows" }] });
    expect(two.names).toEqual([]);
  });

  test("it names this plugin as the viewer, opens the downlink and the uplink by the session and the window's token, and says what the environment answered", async () => {
    const r = rig({ "screen.remote.watch": () => ({ session: "sr_1", viewer: "tok", window: 1, relayed: true, mode: "stills" }) });
    const s = await startSession({ core: r.core, streams: r.streams }, "Studio", DISPLAY, r.hooks);
    expect(s.ok).toBe(true);
    expect(r.calls[0]).toEqual({ method: "screen.remote.watch", params: { computer: "Studio", display: 1, window: 8, viewerPlugin: "moss/screen-view" } });
    expect(r.names).toEqual(["from screen.remote/sr_1/tok", "into screen.remote/sr_1/tok"]);
    if (s.ok) expect(s.view.viewer.state).toMatchObject({ relayed: true, stills: true });
  });

  test("the downlink's frames reach the viewer, which acknowledges each on the uplink, and the person's input follows", async () => {
    const r = rig();
    const s = await startSession({ core: r.core, streams: r.streams }, "Studio", DISPLAY, r.hooks);
    if (!s.ok) throw new Error(s.why);
    r.down().enqueue(new Uint8Array([...stillsConfig(), ...still(7n)]));
    await sleep(20);
    expect(acks(r.written)).toEqual([7n]);
    expect(s.view.viewer.state.phase).toBe("live");
    s.view.viewer.down(0, 10, 20);
    s.view.viewer.keyDown("KeyA", { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
    await sleep();
    expect(inputs(r.written)).toEqual([{ kind: "down", button: "left", x: 10, y: 20, clicks: 1 }, { kind: "keyDown", code: 0 }]);
  });

  test("closing releases what is held, ends both streams and stops the session on the engine, once", async () => {
    const r = rig();
    const s = await startSession({ core: r.core, streams: r.streams }, "Studio", DISPLAY, r.hooks);
    if (!s.ok) throw new Error(s.why);
    s.view.viewer.down(0, 5, 6);
    await Promise.all([s.view.close(), s.view.close()]);
    expect(r.stops()).toEqual([{ method: "screen.remote.stop", params: { session: "sr_1" } }]);
    expect(inputs(r.written).at(-1)).toEqual({ kind: "up", button: "left", x: 5, y: 6, clicks: 1 });
    expect(r.state()).toEqual({ writerClosed: true, readerCancelled: true });
  });

  test("a stream that ends with no ended frame says the screen stopped; an ended frame says why", async () => {
    const a = rig();
    const sa = await startSession({ core: a.core, streams: a.streams }, "Studio", DISPLAY, a.hooks);
    if (!sa.ok) throw new Error(sa.why);
    a.down().close();
    await sleep(20);
    expect(sa.view.viewer.state.phase).toBe("ended");
    const b = rig();
    const sb = await startSession({ core: b.core, streams: b.streams }, "Studio", DISPLAY, b.hooks);
    if (!sb.ok) throw new Error(sb.why);
    b.down().enqueue(frame(3, 0, 0n, utf8.encode(JSON.stringify({ reason: "failed", message: "the screen helper stopped" }))));
    await sleep(20);
    expect(sb.view.viewer.state).toMatchObject({ phase: "ended", message: "the screen helper stopped" });
  });

  test("a refused watch says why and opens nothing; a session whose streams don't open is stopped on the engine at once", async () => {
    const refused = rig({ "screen.remote.watch": () => { throw new Error("Studio is offline"); } });
    expect(await startSession({ core: refused.core, streams: refused.streams }, "Studio", DISPLAY, refused.hooks)).toEqual({ ok: false, why: "Studio's screen couldn't be watched. Studio is offline" });
    expect(refused.names).toEqual([]);
    const half = rig({}, { intoEngine: async () => { throw new Error("no stream named"); } });
    const s = await startSession({ core: half.core, streams: half.streams }, "Studio", DISPLAY, half.hooks);
    expect(s).toEqual({ ok: false, why: "Studio's screen couldn't be opened. no stream named" });
    expect(half.stops()).toHaveLength(1);
  });
});
