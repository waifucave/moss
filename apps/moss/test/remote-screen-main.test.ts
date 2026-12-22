// Another computer's screen in MOSS's side panel, main's half (`src/main/remote-screen.ts`), against a fake engine: the displays, a session's two
// streams opened by name through the window door, the downlink's bytes to the window and acknowledged as consumed, the window's frames written a
// piece at a time, and a session that ends on its own or is stopped.
import { describe, expect, test } from "bun:test";
import { STREAM_EVENT_NOTIFICATION } from "@waifucave/moss-protocol";
import { RemoteScreens, UPLINK_MAX } from "../src/main/remote-screen";

const DISPLAY = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };

function rig(over: Partial<Record<string, (params: any) => unknown>> = {}) {
  const calls: { method: string; params: any }[] = [];
  let next = 0;
  const request = async (method: string, params: any): Promise<any> => {
    calls.push({ method, params });
    const own = over[method];
    if (own !== undefined) return own(params);
    if (method === "screen.remote.displays") return { displays: [DISPLAY, { nonsense: true }] };
    if (method === "screen.remote.watch") return { viewer: "v", session: "sr_1", computer: params.computer, display: params.display, window: 2 };
    if (method === "stream.open") return { stream: params.dir === "from" ? "d1" : `u${++next}` };
    return { ok: true };
  };
  const screens = new RemoteScreens({ request });
  const data: [string, number[]][] = [];
  const ends: [string, string][] = [];
  screens.onData((s, b) => data.push([s, [...b]]));
  screens.onEnd((s, why) => ends.push([s, why]));
  const event = (e: Record<string, unknown>) => screens.notification(STREAM_EVENT_NOTIFICATION, e);
  const names = () => calls.map((c) => c.method);
  return { screens, calls, data, ends, event, names };
}
const b64 = (b: number[]) => Buffer.from(b).toString("base64");

describe("another environment's displays", () => {
  test("the environment's kind (os) goes with each display, and an answer without one is a Mac's", async () => {
    const r = rig({ "screen.remote.displays": () => ({ displays: [DISPLAY], os: "windows" }) });
    expect(await r.screens.displays("Studio")).toEqual({ ok: true, displays: [{ ...DISPLAY, os: "windows" }] });
    const bad = rig({ "screen.remote.displays": () => ({ displays: [DISPLAY], os: "beos" }) });
    expect(await bad.screens.displays("Studio")).toEqual({ ok: true, displays: [DISPLAY] });
  });

  test("the displays come through, and one that is not a display is left out", async () => {
    const r = rig();
    expect(await r.screens.displays("Studio")).toEqual({ ok: true, displays: [DISPLAY] });
    expect(r.calls[0]).toEqual({ method: "screen.remote.displays", params: { computer: "Studio" } });
  });

  test("the environments are the engine's list, this one marked; an engine that can't list them gives none", async () => {
    const r = rig({ "computer.list": () => ({ computers: [{ name: "Laptop", self: true, level: "ask" }, { name: "Studio", state: "offline", link: "direct" }, { name: "Mini", hasDisplay: false }, { name: 7 }] }) });
    expect(await r.screens.environments()).toEqual([{ name: "Laptop", state: "online", hasDisplay: true, link: "self" }, { name: "Studio", state: "offline", hasDisplay: true, link: "direct" }, { name: "Mini", state: "online", hasDisplay: false }]);
    expect(await rig({ "computer.list": () => { throw new Error("busy"); } }).screens.environments()).toEqual([]);
  });

  test("a refusal is the engine's own words", async () => {
    const r = rig({ "screen.remote.displays": () => { throw new Error("Studio is offline"); } });
    expect(await r.screens.displays("Studio")).toEqual({ ok: false, why: "Studio's displays couldn't be read. Studio is offline" });
  });
});

describe("a session", () => {
  test("it opens the downlink and the uplink by the session's name and says its window and whether it is relayed", async () => {
    const r = rig({ "screen.remote.watch": () => ({ viewer: "v", session: "sr_1", window: 1, relayed: true, mode: "stills" }) });
    const w = await r.screens.watch("Studio", 1);
    expect(w).toEqual({ ok: true, session: "sr_1", window: 1, relayed: true, stills: true });
    expect(r.names()).toEqual(["screen.remote.watch", "stream.open", "stream.open"]);
    expect(r.calls[1]!.params).toEqual({ name: "screen.remote/sr_1", dir: "from" });
    expect(r.calls[2]!.params).toEqual({ name: "screen.remote/sr_1", dir: "into" });
  });

  test("a direct link says it is not relayed; stills from another device's relay are stills without the relay", async () => {
    const r = rig({ "screen.remote.watch": () => ({ session: "sr_1", window: 2, mode: "stills" }) });
    expect(await r.screens.watch("Studio", 1)).toMatchObject({ relayed: false, stills: true });
    const d = rig();
    expect(await d.screens.watch("Studio", 1)).toMatchObject({ window: 2, relayed: false, stills: false });
  });

  test("the downlink's bytes go to the window, and what the window consumed is acknowledged to the engine", async () => {
    const r = rig();
    await r.screens.watch("Studio", 1);
    r.event({ stream: "d1", type: "chunk", data: b64([1, 2, 3]) });
    expect(r.data).toEqual([["sr_1", [1, 2, 3]]]);
    r.screens.consumed("sr_1", 3);
    await new Promise((d) => setTimeout(d, 0));
    expect(r.calls.at(-1)).toEqual({ method: "stream.ack", params: { stream: "d1", bytes: 3 } });
    r.screens.consumed("sr_1", 0);
    r.screens.consumed("nobody", 5);
    expect(r.names().filter((n) => n === "stream.ack")).toHaveLength(1);
  });

  test("bytes the engine sent before the open's reply was read are not lost", async () => {
    const r = rig({
      "stream.open": (p: any) => {
        if (p.dir === "from") queueMicrotask(() => r.event({ stream: "d1", type: "chunk", data: b64([7]) }));
        return { stream: p.dir === "from" ? "d1" : "u1" };
      },
    });
    r.event({ stream: "d1", type: "chunk", data: b64([6]) });
    await r.screens.watch("Studio", 1);
    await new Promise((d) => setTimeout(d, 0));
    expect(r.data.map(([, b]) => b[0])).toEqual([6, 7]);
  });

  test("the window's frames are written in order, each piece at most 32 KiB, and a frame that is too long is not sent", async () => {
    const r = rig();
    await r.screens.watch("Studio", 1);
    const wrote = () => r.calls.filter((c) => c.method === "stream.write").map((c) => Buffer.from(c.params.data, "base64"));
    await Promise.all([r.screens.write("sr_1", new Uint8Array([1, 2])), r.screens.write("sr_1", new Uint8Array(40_000).fill(9)), r.screens.write("sr_1", new Uint8Array([3]))]);
    const pieces = wrote();
    expect(pieces.map((p) => p.length)).toEqual([2, 32768, 7232, 1]);
    expect(r.calls.filter((c) => c.method === "stream.write").every((c) => c.params.stream === "u1")).toBe(true);
    await r.screens.write("sr_1", new Uint8Array(UPLINK_MAX + 1));
    await r.screens.write("sr_1", new Uint8Array(0));
    await r.screens.write("other", new Uint8Array([1]));
    expect(wrote()).toHaveLength(4);
  });

  test("a stream that ends tells the window once and writes after it are dropped", async () => {
    const r = rig();
    await r.screens.watch("Studio", 1);
    r.event({ stream: "d1", type: "aborted", reason: "the screen session ended" });
    r.event({ stream: "d1", type: "end" });
    expect(r.ends).toEqual([["sr_1", "the screen session ended"]]);
    await r.screens.write("sr_1", new Uint8Array([1]));
    expect(r.names()).not.toContain("stream.write");
  });

  test("stopping ends the session on the engine once; stopping again, or a session that is not here, calls nothing", async () => {
    const r = rig();
    await r.screens.watch("Studio", 1);
    await r.screens.stop("sr_1");
    await r.screens.stop("sr_1");
    await r.screens.stop("never");
    expect(r.calls.filter((c) => c.method === "screen.remote.stop")).toEqual([{ method: "screen.remote.stop", params: { session: "sr_1" } }]);
    expect(r.ends).toEqual([]);
  });

  test("a session that cannot open its streams is stopped on the engine, and the window is told why", async () => {
    const r = rig({ "stream.open": (p: any) => { if (p.dir === "into") throw new Error("no such stream"); return { stream: "d1" }; } });
    const w = await r.screens.watch("Studio", 1);
    expect(w).toEqual({ ok: false, why: "Studio's screen couldn't be opened. no such stream" });
    expect(r.calls.at(-1)).toEqual({ method: "screen.remote.stop", params: { session: "sr_1" } });
    r.event({ stream: "d1", type: "chunk", data: b64([1]) });
    expect(r.data).toEqual([]);
  });

  test("a refused watch says so and opens nothing", async () => {
    const r = rig({ "screen.remote.watch": () => { throw new Error("Studio is offline"); } });
    expect(await r.screens.watch("Studio", 1)).toEqual({ ok: false, why: "Studio's screen couldn't be watched. Studio is offline" });
    expect(r.names()).toEqual(["screen.remote.watch"]);
  });

  test("the connection to the engine going tells the window its sessions are over; the window closing stops them all", async () => {
    const r = rig();
    await r.screens.watch("Studio", 1);
    r.screens.connectionLost();
    r.screens.connectionLost();
    expect(r.ends).toEqual([["sr_1", "MOSS lost its connection to the engine."]]);
    const q = rig();
    await q.screens.watch("Studio", 1);
    await q.screens.stopAll();
    expect(q.names().filter((n) => n === "screen.remote.stop")).toHaveLength(1);
  });
});
