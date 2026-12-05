// A list whose first read at connect failed, timed out or wasn't served yet is read again until it answers (an engine
// just started makes its bot side seconds after it listens): the window shows the bots without a reconnect, says it is
// loading until then, and a bot the events removed never comes back from a late answer.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial, type DaemonClient } from "../src/main/client";
import { MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import { mossHello } from "../src/main/connection";
import { startFakeEngine, type FakeEngine, type FakeEngineOptions } from "./fake-engine/engine";

const homes: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const until = async (what: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function start(o: Partial<FakeEngineOptions>): Promise<{ e: FakeEngine; client: DaemonClient; engine: MossEngine }> {
  const h = mkdtempSync(join(tmpdir(), "rr-"));
  homes.push(h);
  const e = await startFakeEngine({ home: h, ...o });
  closers.push(() => e.close());
  const client = (await dial(daemonEndpoint(h)))!;
  closers.push(() => client.close());
  await client.request("protocol.prove", { nonce: "n" });
  await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  const engine = new MossEngine(new SealedFrames("moss"), () => {}, [15, 30]);
  client.onNotification((m, p) => engine.notification(m, p));
  engine.setConnection("connected");
  return { e, client, engine };
}

describe("a list that failed at connect is read again", () => {
  test("bots, summaries and activity that failed once arrive without a reconnect; until then the window is loading, not empty", async () => {
    const { e, client, engine } = await start({ failFirst: { "bot.records": 2, "bot.summaries": 1, "activity.list": 1 } });
    await engine.attach(client);
    const first = engine.view();
    expect(first.bots).toEqual([]);
    expect(first.botsLoading).toBe(true);
    expect(first.pieces.bots).toBe("failed");
    await until(() => engine.view().bots.length === 8);
    const v = engine.view();
    expect(v.botsLoading).toBeUndefined();
    expect(v.pieces).toMatchObject({ bots: "ready", summaries: "ready", activity: "ready" });
    expect(v.bots.find((b) => b.id === "juniper")).toMatchObject({ mood: "working" });
    expect(v.bots.find((b) => b.id === "kite")).toMatchObject({ unread: true });
    // It stops once all three answered.
    const n = e.calls().filter((c) => c.method === "bot.records").length;
    await new Promise((r) => setTimeout(r, 120));
    expect(e.calls().filter((c) => c.method === "bot.records").length).toBe(n);
  });

  test("a piece the engine doesn't serve yet (waiting) is read again and arrives when the engine serves it", async () => {
    const { e, client, engine } = await start({ drop: ["bots", "activity"] });
    await engine.attach(client);
    expect(engine.view()).toMatchObject({ bots: [], pieces: { bots: "waiting" }, botsLoading: true });
    e.serve("bots");
    e.serve("activity");
    await until(() => engine.view().bots.length === 8);
    expect(engine.view().pieces).toMatchObject({ bots: "ready", activity: "ready" });
  });

  test("a bot removed by an event before the late list arrives stays removed, and a record an event set is kept", async () => {
    const { client, engine } = await start({ failFirst: { "bot.records": 1 } });
    await engine.attach(client);
    expect(engine.view().bots).toEqual([]);
    engine.notification("core.event", { type: "bot_record_removed", id: "juniper" });
    const mine = { id: "mine", name: { text: "Mine" }, mainSession: "s-mine", madeBy: { kind: "user" }, instructionsBytes: 0 };
    engine.notification("core.event", { type: "bot_record_changed", bot: mine });
    await until(() => engine.view().pieces.bots === "ready" && engine.view().botsLoading === undefined);
    const ids = engine.view().bots.map((b) => b.id);
    expect(ids).not.toContain("juniper");
    expect(ids).toContain("mine");
    expect(ids.length).toBe(8);
  });

  test("an answer taken before a removal, arriving after it, doesn't bring the bot back", async () => {
    const { client, engine } = await start({});
    let release: (() => void) | undefined;
    let held = 0;
    const gate = new Promise<void>((r) => { release = r; });
    const slow = {
      request: async <T,>(method: string, params?: unknown, ms?: number): Promise<T> => {
        if (method === "bot.records" && held++ === 0) { const r = await client.request<T>(method, params, ms); await gate; return r; }
        return client.request<T>(method, params, ms);
      },
    };
    const attaching = engine.attach(slow as never);
    await until(() => held === 1);
    engine.notification("core.event", { type: "bot_record_removed", id: "juniper" });
    release!();
    await attaching;
    expect(engine.view().bots.map((b) => b.id)).not.toContain("juniper");
    expect(engine.view().bots.length).toBe(7);
  });

  test("it stops when the connection closes, and never runs two reads of one list at a time", async () => {
    const { e, client, engine } = await start({ drop: ["bots"] });
    let open = 0;
    let most = 0;
    const counting = {
      request: async <T,>(method: string, params?: unknown, ms?: number): Promise<T> => {
        if (method === "bot.records") { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 10)); try { return await client.request<T>(method, params, ms); } finally { open--; } }
        return client.request<T>(method, params, ms);
      },
    };
    await engine.attach(counting as never);
    await until(() => e.calls().filter((c) => c.method === "bot.records").length >= 3);
    expect(most).toBe(1);
    engine.setConnection("connecting");
    await new Promise((r) => setTimeout(r, 40));
    const n = e.calls().filter((c) => c.method === "bot.records").length;
    await new Promise((r) => setTimeout(r, 150));
    expect(e.calls().filter((c) => c.method === "bot.records").length).toBe(n);
  });
});
