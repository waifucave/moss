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

async function start(o: Partial<FakeEngineOptions>): Promise<{ e: FakeEngine; client: DaemonClient; engine: MossEngine; sealed: SealedFrames; lines: string[] }> {
  const h = mkdtempSync(join(tmpdir(), "rr-"));
  homes.push(h);
  const e = await startFakeEngine({ home: h, ...o });
  closers.push(() => e.close());
  const client = (await dial(daemonEndpoint(h)))!;
  closers.push(() => client.close());
  await client.request("protocol.prove", { nonce: "n" });
  await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
  const sealed = new SealedFrames("moss");
  const lines: string[] = [];
  const engine = new MossEngine(sealed, (l) => lines.push(l), [15, 30]);
  client.onNotification((m, p) => engine.notification(m, p));
  engine.setConnection("connected");
  return { e, client, engine, sealed, lines };
}

describe("the person's order of the bots", () => {
  test("a moved bot stays where it was put for every window, and another's change arrives; a new bot stands at the end", async () => {
    const { e, client, engine } = await start({});
    await engine.attach(client);
    const ids = () => engine.view().bots.map((b) => b.id);
    const before = ids(), last = before.at(-1)!;
    engine.placeBot(last, { pinned: false, index: 0 });
    expect(ids()).toEqual([last, ...before.slice(0, -1)]);
    engine.pinBot(before[1]!, true);
    const now = [before[1]!, last, before[0]!, ...before.slice(2, -1)];
    expect(ids()).toEqual(now);
    expect(engine.view().bots.filter((b) => b.pinned).map((b) => b.id)).toEqual([before[1]!]);
    await until(() => e.calls().filter((c) => c.method === "bot.setOrder").length === 2);
    // A second window, or the app after a restart, reads the same.
    const other = new MossEngine(new SealedFrames("moss"));
    const line = (await dial(daemonEndpoint(homes.at(-1)!)))!;
    closers.push(() => line.close());
    await line.request("protocol.prove", { nonce: "n" });
    await line.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
    line.onNotification((m, p) => other.notification(m, p));
    other.setConnection("connected");
    await other.attach(line);
    expect(other.view().bots.map((b) => b.id)).toEqual(now);
    other.pinBot(before[1]!, false);
    await until(() => engine.view().bots.every((b) => b.pinned !== true));
    const made = await engine.createBot("Newcomer");
    expect(ids().at(-1)).toBe((made as { id: string }).id);
  });
});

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
    await until(() => engine.view().botsLoading === undefined && engine.view().pieces.activity === "ready" && engine.view().pieces.summaries === "ready");
    expect(engine.view().bots.length).toBe(8);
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

/** The client with some methods made up (the fake engine doesn't serve them), the first `fails` of each failing. */
function via(client: DaemonClient, made: Record<string, { fails: number; answer: unknown }>, hold?: { method: string; gate: Promise<void> }): { request: <T>(m: string, p?: unknown, ms?: number) => Promise<T> } {
  const seen: Record<string, number> = {};
  return {
    request: async <T,>(method: string, params?: unknown, ms?: number): Promise<T> => {
      const m = made[method];
      if (m !== undefined) {
        const n = seen[method] = (seen[method] ?? 0) + 1;
        if (n <= m.fails) throw new Error("timed out");
        return m.answer as T;
      }
      const r = await client.request<T>(method, params, ms);
      if (hold?.method === method) await hold.gate;
      return r;
    },
  };
}

describe("the other pieces read at connect are read again too", () => {
  test("cards: a card.list and a card.placement that failed at connect are read again, and the waiting card is known and placed", async () => {
    const { client, engine, sealed } = await start({ failFirst: { "card.list": 1, "card.placement": 1 } });
    await engine.attach(client);
    expect(sealed.isPending("card_juniper_book")).toBe(false);
    expect(engine.placementOf("card_juniper_book")).toBeUndefined();
    await until(() => sealed.isPending("card_juniper_book") && engine.placementOf("card_juniper_book") !== undefined);
  });

  test("cards: a card resolved by an event while the late list was on its way does not come back", async () => {
    const { client, engine, sealed } = await start({});
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const attaching = engine.attach(via(client, {}, { method: "card.list", gate }) as never);
    await new Promise((r) => setTimeout(r, 30));
    engine.notification("core.event", { type: "card_resolved", id: "card_juniper_book", outcome: "approved" });
    release!();
    await attaching;
    expect(sealed.isPending("card_juniper_book")).toBe(false);
  });

  test("talk: a talk command whose plugin lists failed at connect arrives without a reconnect", async () => {
    const { client, engine } = await start({ failFirst: { "command.list": 1 } });
    await engine.attach(client);
    expect("command" in engine.talkCommand()).toBe(false);
    await until(() => "command" in engine.talkCommand());
    expect(engine.view().talk).toEqual({ ready: true });
  });

  test("host: a host.status that failed at connect is read again; a host_changed heard first is not overwritten by it", async () => {
    const a = await start({ host: { state: "absent", crashes: 3, since: 1, gaveUp: true }, failFirst: { "host.status": 1 } });
    await a.engine.attach(a.client);
    expect(a.engine.view().notice).toBeUndefined();
    await until(() => a.engine.view().notice !== undefined);
    const b = await start({ host: { state: "absent", crashes: 3, since: 1, gaveUp: true }, failFirst: { "host.status": 1 } });
    await b.engine.attach(b.client);
    b.engine.notification("core.event", { type: "host_changed", state: "running", crashes: 0, since: 2 });
    await new Promise((r) => setTimeout(r, 120));
    expect(b.engine.view().notice).toBeUndefined();
  });

  test("setup: a setup.state that failed at connect is read again", async () => {
    const { client, engine } = await start({});
    const row = { ready: false, signedOut: undefined };
    await engine.attach(via(client, { "setup.state": { fails: 1, answer: row } }) as never);
    expect(engine.view().setup).toBeUndefined();
    await until(() => engine.view().setup !== undefined);
  });

  test("notices: a notices.list that failed at connect is read again, and a notice an event removed or changed is not overwritten by it", async () => {
    const { client, engine } = await start({});
    const note = (id: string, text: string) => ({ id, text, at: 100, count: 1, seen: false });
    await engine.attach(via(client, { "notices.list": { fails: 1, answer: { notices: [note("n-1", "old"), note("n-2", "two"), { ...note("n-3", "three"), at: 50 }] } } }) as never);
    expect(engine.view().notices).toBeUndefined();
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: false, notices: [note("n-1", "new")] });
    engine.notification("core.event", { type: "notice_changed", ts: 1, gone: true, notices: [note("n-2", "two")] });
    await until(() => engine.view().notices?.items.length === 2);
    await new Promise((r) => setTimeout(r, 60));
    expect(engine.view().notices!.items.map((n) => `${n.id}:${n.text}`)).toEqual(["n-1:new", "n-3:three"]);
  });

  test("a failing piece says so once, not on every try", async () => {
    const { engine, client, lines } = await start({ drop: ["bots"] });
    await engine.attach(client);
    await new Promise((r) => setTimeout(r, 150));
    expect(lines.filter((l) => l.includes("bot.records failed") || l.includes("engine: bots failed")).length).toBeLessThanOrEqual(1);
    const flaky = await start({ failFirst: { "notices.list": 3 } });
    await flaky.engine.attach(flaky.client);
    await new Promise((r) => setTimeout(r, 200));
    expect(flaky.lines.filter((l) => l.includes("engine: notices failed")).length).toBe(1);
  });
});
