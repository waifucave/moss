// The plugins that hold a live spoken conversation over the Realtime protocol (`moss.voice.conversations`): each one's host half over the core's own keyed
// socket, with the key its models use, to the one host its manifest names. The maker's side answers in the shapes its own pages show; no account, no sound.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CONVERSATION_MODELS } from "@waifucave/clover-provider-catalog";
import { defaultWsConnect } from "@waifucave/clover-provider-runtime";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import { BUNDLED_CHILDREN_DIR, modelPluginFolder, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { modelPluginApiHandlers } from "../../../src/runtime-sdk/model-plugins/plugin-api";

const KEY = "dummy-key-for-the-talk";
type Message = Record<string, any>;
interface Maker {
  host: string;
  model: string;
  path: string;
  /** What its settings hold. */
  session: Message;
  /** How it asks for work, and the call's own name in its result, where it has one. */
  call: Message;
  callId?: string;
  /** What an hour costs in dollars; none where the maker states none that can be reckoned. */
  hourUsd?: number;
}
const MAKERS: Record<string, Maker> = {
  "stepfun-intl": {
    host: "api.stepfun.ai", model: "stepaudio-3-realtime", path: "/v1/realtime?model=stepaudio-3-realtime", hourUsd: 7.5, callId: "c1",
    session: { modalities: ["text", "audio"], input_audio_format: "pcm16", output_audio_format: "pcm16", turn_detection: { type: "server_vad" }, tools: [{ type: "function", function: { name: "ask_agent" } }] },
    call: { type: "response.function_call_arguments.done", call_id: "c1", name: "ask_agent", arguments: '{"request":"Run the tests."}' },
  },
  zhipu: {
    host: "open.bigmodel.cn", model: "glm-realtime-flash", path: "/api/paas/v4/realtime",
    session: { model: "glm-realtime-flash", input_audio_format: "pcm24", output_audio_format: "pcm", turn_detection: { type: "server_vad" }, tools: [{ type: "function", name: "ask_agent" }], beta_fields: { chat_mode: "audio" } },
    call: { type: "response.function_call_arguments.done", event_id: "c1", response_id: "r1", name: "ask_agent", arguments: '{"request":"Run the tests."}' },
  },
};

let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; });
const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 600; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };
const manifestOf = async (id: string): Promise<Message> => await Bun.file(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "moss.json")).json() as Message;

async function world(id: string, o: { key?: null; own?: string } = {}) {
  const manifest = await manifestOf(id);
  const record = { id: modelPluginId(id), source: "bundled", enabled: true, capabilities: manifest.capabilities, granted: manifest.capabilities, manifest } as unknown as PluginRecord;
  const seen = { asked: [] as string[], shaken: [] as { host: string; path: string; key: string | null }[], got: [] as Message[], say: (_: Message): void => {} };
  let host = "";
  const maker = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      seen.shaken.push({ host, path: u.pathname + u.search, key: req.headers.get("authorization") });
      return srv.upgrade(req) ? undefined : new Response("?", { status: 400 });
    },
    websocket: {
      open(ws) { seen.say = (m) => void ws.send(JSON.stringify(m)); seen.say({ type: "session.created", session: {} }); },
      message(_ws, raw) {
        const m = JSON.parse(String(raw)) as Message;
        if (m.type === "input_audio_buffer.append") return;
        seen.got.push(m);
        if (m.type === "session.update") seen.say({ type: "session.updated", session: {} });
      },
    },
  });
  stop = () => maker.stop(true);
  const api = modelPluginApiHandlers({
    registry: { get: () => record } as never, secret: async () => undefined, userEndpoint: () => o.own,
    tokens: () => ({ current: async () => (o.key === null ? null : { value: KEY, generation: 1 }), newer: async () => null }),
    fetch: async (url) => { seen.asked.push(url); return new Response("", { status: 404 }); },
    socketConnect: (to, _port, c) => { host = to; return defaultWsConnect("127.0.0.1", maker.port!, { ...c, tls: false }); },
  });
  const call = (path: "net.fetch" | "net.socket") => async (...args: unknown[]) => await api[path]!({ pluginId: record.id, process: "moss", record, path } as never, args);
  const ctx = { signal: new AbortController().signal, api: { net: { fetch: call("net.fetch"), socket: call("net.socket") } } };
  const half = await import(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "host", "index.ts")) as Record<"ready", (args: unknown, ctx: unknown) => Promise<unknown>> & { talk: Record<string, (args: unknown, ctx?: unknown) => Promise<any>> };
  return { manifest, seen, ctx, half };
}

/** The events of a talk's stream. */
function heard(stream: ReadableStream<Uint8Array>): Message[] {
  const events: Message[] = [];
  void (async () => {
    let held = Buffer.alloc(0);
    for await (const piece of stream as unknown as AsyncIterable<Uint8Array>) {
      held = Buffer.concat([held, piece]);
      while (held.length >= 5 && held.length >= 5 + held.readUInt32LE(1)) {
        const size = held.readUInt32LE(1);
        if (held[0] === 0) events.push(JSON.parse(held.toString("utf8", 5, 5 + size)) as Message);
        held = held.subarray(5 + size);
      }
    }
  })();
  return events;
}

for (const [id, m] of Object.entries(MAKERS)) describe(`${id}: a talk`, () => {
  test("goes to its own host with its models' key, is set up as its pages say, hands work over and takes the answer", async () => {
    const w = await world(id);
    expect(w.manifest.capabilities).toContain(`network:${m.host}`);
    const events = heard(await w.half.talk.open!({ talk: "t1", model: m.model, instructions: "Be brief.", sampleRate: 24_000 }, w.ctx));
    await until(() => events.some((e) => e.type === "ready"));
    expect(events.find((e) => e.type === "ready")).toMatchObject({ words: "itself" });
    expect(w.seen.shaken).toEqual([{ host: m.host, path: m.path, key: `Bearer ${KEY}` }]);
    expect(w.seen.got.find((x) => x.type === "session.update")!.session).toMatchObject({ ...m.session, instructions: "Be brief." });
    w.seen.say(m.call);
    await until(() => events.some((e) => e.type === "ask"));
    const ask = events.find((e) => e.type === "ask")!;
    expect(ask.text).toBe("Run the tests.");
    await w.half.talk.answer!({ talk: "t1", answer: "a1", ask: ask.id, text: "They pass.", end: true });
    await until(() => w.seen.got.some((x) => x.item?.type === "function_call_output"));
    expect(w.seen.got.find((x) => x.item?.type === "function_call_output")!.item).toMatchObject({ output: "They pass.", ...(m.callId !== undefined ? { call_id: m.callId } : {}) });
    await w.half.talk.tell!({ talk: "t1", stop: true });
    await until(() => events.some((e) => e.type === "end"));
    const end = events.find((e) => e.type === "end")!;
    if (m.hourUsd === undefined) expect(end).not.toHaveProperty("costUsd");
    else expect(end.costUsd).toBeCloseTo((end.seconds * m.hourUsd) / 3_600, 9);
  });

  test("without a key it waits for one; at an address of the person's own it says so, and sends nothing", async () => {
    const none = await world(id, { key: null });
    expect(await none.half.ready({}, none.ctx)).toMatchObject({ ready: false, needs: "key" });
    stop?.();
    const own = await world(id, { own: "http://127.0.0.1:8080" });
    expect(await own.half.ready({}, own.ctx)).toEqual({ ready: false, why: "set to an address of your own, which MOSS doesn't use for speech" });
    expect([...none.seen.asked, ...own.seen.asked]).toEqual([]);
    const there = await world(id);
    expect(await there.half.ready({}, there.ctx)).toMatchObject({ ready: true });
    expect(there.seen.asked.map((u) => new URL(u).host)).toEqual([m.host]);
  });

  test("each model it offers is one the runtime can talk with, and says its price", async () => {
    const [entry] = (await manifestOf(id)).contributes["moss.voice.conversations"] as { models: { id: string; words: string; detail?: string; help?: string }[] }[];
    const known = CONVERSATION_MODELS.filter((x) => x.provider === id && x.built);
    expect(entry!.models.map((x) => x.id).sort()).toEqual(known.map((x) => x.upstreamId).sort());
    for (const x of entry!.models) {
      const k = known.find((y) => y.upstreamId === x.id)!;
      expect(x.words).toBe(k.words);
      expect(x.detail).toBeTruthy();
      expect(x.help).toBeTruthy();
      for (const p of k.price) expect([x.detail, x.help]).toEqual([`$${p.usd.toFixed(2)} an hour`, expect.stringContaining(`$${p.usd.toFixed(2)} an hour`)]);
    }
  });
});
