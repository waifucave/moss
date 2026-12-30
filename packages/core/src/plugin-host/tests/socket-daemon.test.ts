// The daemon's end of a plugin's net.socket (socket-daemon.ts): the limits it holds itself, whatever the process sends.
import { describe, expect, test } from "bun:test";
import type { HostKeyedSocket } from "@waifucave/clover-provider-runtime";
import type { ApiRouter } from "../../contracts/plugin-host";
import { InvocationTable } from "../invocations";
import { socketChannel } from "../socket-daemon";
import { MODEL_SOCKET_LIMITS, SOCKET_LIMITS } from "../socket-wire";

const CORE = { caller: { kind: "core" } } as never;

/** A channel whose sockets are the test's own. */
function harness(limits?: Parameters<typeof socketChannel>[0]["limits"], more: Partial<Parameters<typeof socketChannel>[0]> = {}) {
  const told: { m: string; p: Record<string, unknown> }[] = [];
  const sockets: (HostKeyedSocket & { sent: unknown[]; closedWith?: unknown[]; paused: boolean; waiting: number })[] = [];
  const asked: unknown[][] = [];
  const router: ApiRouter = async (call) => {
    asked.push(call.args as unknown[]);
    const s = {
      protocol: "", sent: [] as unknown[], paused: false, waiting: 0,
      send(m: string) { s.sent.push(m); return true; }, sendBytes(m: Uint8Array) { s.sent.push(m); return true; },
      pause() { s.paused = true; }, resume() { s.paused = false; },
      close(...a: unknown[]) { (s as { closedWith?: unknown[] }).closedWith = a; },
    };
    sockets.push(s as never);
    return s;
  };
  const ch = socketChannel({ process: "moss", router, invocations: new InvocationTable(), send: (m, p) => void told.push({ m: m.replace("pluginHost.socket", ""), p: p as Record<string, unknown> }), ...(limits !== undefined ? { limits } : {}), ...more });
  const call = (m: string, p: Record<string, unknown>) => ch.methods[`pluginHost.socket${m}`]!(p, CORE);
  const open = async (pluginId: string, socketId: string, options = {}) => { await call("Open", { pluginId, socketId, url: "wss://voice.example.test/", headers: [], protocols: [], options }); return sockets.at(-1)!; };
  return { ch, told, asked, sockets, call, open };
}

describe("the limits of a plugin's socket", () => {
  test("what the plugin sends past its window, or over a message's size, ends the socket; within them it goes on", async () => {
    const h = harness({ window: 1000, messageBytes: 5000 });
    const s = await h.open("acme-talk", "s1");
    s.waiting = 1000; // The server takes nothing for now.
    await h.call("Send", { pluginId: "acme-talk", socketId: "s1", text: "a".repeat(600) });
    await h.call("Send", { pluginId: "acme-talk", socketId: "s1", text: "a".repeat(400) });
    expect([s.sent.length, h.told]).toEqual([2, []]);
    await h.call("Send", { pluginId: "acme-talk", socketId: "s1", text: "a" });
    expect(h.told).toMatchObject([{ m: "Closed", p: { code: 1008, error: { code: "refused" } } }]);
    expect([s.sent.length, h.ch.open, s.closedWith?.[0]]).toEqual([2, 0, 1008]);
    // One bigger than the window goes alone; it is told once it is on its way.
    const t = await h.open("acme-talk", "s2");
    await h.call("Send", { pluginId: "acme-talk", socketId: "s2", bytes: new Uint8Array(4000) });
    expect(h.told.at(-1)).toEqual({ m: "Sent", p: { socketId: "s2", bytes: 4000 } });
    await h.call("Send", { pluginId: "acme-talk", socketId: "s2", bytes: new Uint8Array(5001) });
    expect([t.sent.length, h.ch.open]).toEqual([1, 0]);
  });

  test("what the plugin doesn't take waits with the server, and its end comes after it", async () => {
    const h = harness({ window: 1000 });
    const s = await h.open("acme-talk", "s1");
    for (let i = 0; i < 3; i++) s.onmessage!(`${i}`.repeat(600));
    expect([h.told.length, s.paused]).toEqual([1, true]);
    s.onclose!({ code: 1001, reason: "time", time: true });
    await h.call("Read", { pluginId: "acme-talk", socketId: "s1", bytes: 600 });
    await h.call("Read", { pluginId: "acme-talk", socketId: "s1", bytes: 600 });
    expect(h.told.map((t) => t.m)).toEqual(["Message", "Message", "Message", "Closed"]);
    expect(h.told.at(-1)!.p).toEqual({ socketId: "s1", code: 1001, reason: "time", time: true });
    expect(h.ch.open).toBe(0);
  });

  test("messages nobody takes are kept a while after the end, no longer", async () => {
    const h = harness({ window: 100, leftoverMs: 20 });
    const s = await h.open("acme-talk", "s1");
    s.onmessage!("a".repeat(100));
    s.onmessage!("b".repeat(100));
    s.onclose!({ code: 1000, reason: "" });
    expect(h.ch.open).toBe(1);
    await Bun.sleep(60);
    expect(h.ch.open).toBe(0);
    expect(h.told.at(-1)).toMatchObject({ m: "Closed", p: { error: { detail: { fetch: "idle_timeout" } } } });
  });

  test("sixteen a process; five silent minutes at most; another plugin's socket isn't its own", async () => {
    const h = harness();
    for (let i = 0; i < 16; i++) await h.open(`acme-p${i % 4}`, `s${i}`, { idleTimeoutMs: i === 0 ? 1_800_000 : 60_000 });
    await expect(h.open("acme-p9", "s16")).rejects.toMatchObject({ code: "refused" });
    expect(h.asked.slice(0, 2).map((a) => (a[2] as { idleTimeoutMs: number }).idleTimeoutMs)).toEqual([300_000, 60_000]);
    await h.call("Close", { pluginId: "acme-p1", socketId: "s0" });
    expect(h.ch.open).toBe(16);
    h.ch.closeAll();
    expect(h.ch.open).toBe(0);
  });

  test("a plugin that brings models has more and longer ones, counted apart from the others'", async () => {
    expect([SOCKET_LIMITS.perPlugin, SOCKET_LIMITS.perProcess, SOCKET_LIMITS.messageBytes]).toEqual([4, 16, 1024 * 1024]);
    expect([MODEL_SOCKET_LIMITS.perPlugin, MODEL_SOCKET_LIMITS.perProcess, MODEL_SOCKET_LIMITS.messageBytes, MODEL_SOCKET_LIMITS.heldBytes]).toEqual([48, 128, 16 * 1024 * 1024, 64 * 1024 * 1024]);
    const h = harness(undefined, { models: (id) => id.startsWith("acme-model") });
    for (let i = 0; i < 48; i++) await h.open("acme-model", `m${i}`);
    await expect(h.open("acme-model", "m48")).rejects.toMatchObject({ code: "refused", detail: { status: 403 } });
    for (let i = 0; i < 4; i++) await h.open("acme-talk", `t${i}`);
    await expect(h.open("acme-talk", "t4")).rejects.toMatchObject({ code: "refused", detail: undefined });
    // What isn't with the server yet ends where one plugin's share does.
    const long = new Uint8Array(16 * 1024 * 1024 - 1);
    for (const s of h.sockets) s.waiting = 256 * 1024;
    for (let i = 0; i < 5; i++) await h.call("Send", { pluginId: "acme-model", socketId: `m${i}`, utf8: long });
    expect(h.told.filter((t) => t.m === "Closed").map((t) => t.p.socketId)).toEqual(["m4"]);
    h.ch.closeAll();
  });

  test("a model's socket from before the computer slept ends at its next message, which isn't sent; another plugin's goes on", async () => {
    let asleep = false;
    const h = harness(undefined, { models: (id) => id === "acme-model", slept: () => asleep });
    const m = await h.open("acme-model", "m"), t = await h.open("acme-talk", "t");
    asleep = true;
    await h.call("Send", { pluginId: "acme-model", socketId: "m", text: "hi" });
    await h.call("Send", { pluginId: "acme-talk", socketId: "t", text: "hi" });
    expect([m.sent, t.sent, m.closedWith?.[0]]).toEqual([[], ["hi"], 1001]);
    expect(h.told.filter((x) => x.m === "Closed").map((x) => x.p)).toEqual([{ socketId: "m", code: 1001, reason: "the computer slept" }]);
  });
});
