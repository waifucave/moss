// The plugins that hold a live spoken conversation over the Realtime protocol (`moss.voice.conversations`): each one's host half over the core's own keyed
// socket, with the key its models use, to the one host its manifest names. The maker's side answers in the shapes its own pages show; no account, no sound.
import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { CONVERSATION_MODELS } from "@waifucave/clover-provider-catalog";
import { defaultWsConnect } from "@waifucave/clover-provider-runtime";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import { BUNDLED_CHILDREN_DIR, modelPluginFolder, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { modelPluginApiHandlers } from "../../../src/runtime-sdk/model-plugins/plugin-api";
import { withSettingHosts } from "../../../src/runtime-sdk/model-plugins/setting-hosts";

const KEY = "dummy-key-for-the-talk";
type Message = Record<string, any>;
interface Maker {
  host: string;
  model: string;
  path: string;
  /** What the person entered in its settings for a talk; its capability has them in its host. */
  settings?: Record<string, string>;
  /** The header its key goes in, where it isn't `authorization`. */
  header?: "api-key";
  /** What its settings hold. */
  session: Message;
  /** How it asks for work, and the call's own name in its result, where it has one. */
  call: Message;
  callId?: string;
  /** What an hour costs in dollars; none where the maker states none that can be reckoned. */
  hourUsd?: number;
  /** It says nothing but the answer to what it asked for. */
  onlyAsked?: true;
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

MAKERS.alibaba = {
  host: "ws-1.ap-southeast-1.maas.aliyuncs.com", model: "qwen3.8-omni-flash-realtime", path: "/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime", callId: "c1", settings: { workspaceId: "WS-1" }, onlyAsked: true,
  session: { modalities: ["text", "audio"], turn_detection: { type: "semantic_vad" }, input_audio_transcription: { model: "qwen3-asr-flash-realtime" }, tools: [{ type: "function", function: { name: "ask_agent" } }] },
  call: { type: "response.function_call_arguments.done", call_id: "c1", name: "ask_agent", arguments: '{"request":"Run the tests."}' },
};

MAKERS["azure-openai"] = {
  host: "team-1.openai.azure.com", model: "gpt-realtime-2.1", path: "/openai/v1/realtime?model=my-voice", callId: "c1",
  settings: { resource: "Team-1", deployments: "gpt-4o=desk, gpt-realtime-2.1=my-voice", wordsDeployment: "my-words" }, header: "api-key",
  session: { type: "realtime", tools: [{ name: "ask_agent" }], audio: { input: { turn_detection: { type: "server_vad" }, transcription: { model: "my-words" } } } },
  call: { type: "response.function_call_arguments.done", call_id: "c1", name: "ask_agent", arguments: '{"request":"Run the tests."}' },
};

let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; });
const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 600; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };
const manifestOf = async (id: string): Promise<Message> => await Bun.file(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "moss.json")).json() as Message;

async function world(id: string, o: { key?: null; own?: string; settings?: Record<string, string> } = {}) {
  const typed = o.settings ?? MAKERS[id]!.settings ?? {};
  const manifest = await manifestOf(id);
  const record = { id: modelPluginId(id), source: "bundled", enabled: true, capabilities: manifest.capabilities, granted: manifest.capabilities, manifest } as unknown as PluginRecord;
  const seen = { asked: [] as string[], shaken: [] as { host: string; path: string; key: string | null }[], got: [] as Message[], say: (_: Message): void => {} };
  let host = "";
  const maker = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      seen.shaken.push({ host, path: u.pathname + u.search, key: req.headers.get(MAKERS[id]?.header ?? "authorization") });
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
    registry: { get: () => record } as never, settingHosts: (r) => withSettingHosts(r, () => typed), secret: async () => undefined, userEndpoint: () => o.own,
    tokens: () => ({ current: async () => (o.key === null ? null : { value: KEY, generation: 1 }), newer: async () => null }),
    fetch: async (url) => { seen.asked.push(url); return new Response("", { status: 404 }); },
    socketConnect: (to, _port, c) => { host = to; return defaultWsConnect("127.0.0.1", maker.port!, { ...c, tls: false }); },
  });
  const call = (path: "net.fetch" | "net.socket") => async (...args: unknown[]) => await api[path]!({ pluginId: record.id, process: "moss", record: withSettingHosts(record, () => typed).record, path } as never, args);
  const ctx = { signal: new AbortController().signal, api: { net: { fetch: call("net.fetch"), socket: call("net.socket") }, settings: { get: async (key: string) => typed[key] } } };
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
    if (m.settings === undefined) expect(w.manifest.capabilities).toContain(`network:${m.host}`);
    const events = heard(await w.half.talk.open!({ talk: "t1", model: m.model, instructions: "Be brief.", sampleRate: 24_000 }, w.ctx));
    await until(() => events.some((e) => e.type === "ready"));
    expect(events.find((e) => e.type === "ready")).toMatchObject({ words: "itself" });
    expect(w.seen.shaken).toEqual([{ host: m.host, path: m.path, key: m.header === undefined ? `Bearer ${KEY}` : KEY }]);
    expect(w.seen.got.find((x) => x.type === "session.update")!.session).toMatchObject({ ...m.session, instructions: "Be brief." });
    w.seen.say(m.call);
    await until(() => events.some((e) => e.type === "ask"));
    const ask = events.find((e) => e.type === "ask")!;
    expect(ask.text).toBe("Run the tests.");
    await w.half.talk.answer!({ talk: "t1", answer: "a1", ask: ask.id, text: "They pass.", end: true });
    await until(() => w.seen.got.some((x) => x.item?.type === "function_call_output"));
    expect(w.seen.got.find((x) => x.item?.type === "function_call_output")!.item).toMatchObject({ output: "They pass.", ...(m.callId !== undefined ? { call_id: m.callId } : {}) });
    // What the agent says by itself: one that takes only what it asked for refuses it, and its manifest says so, so that it is never given.
    const alone = w.half.talk.answer!({ talk: "t1", answer: "a2", text: "The build is done.", end: true });
    if (m.onlyAsked === true) await expect(alone).rejects.toThrow("asked for");
    else await alone;
    await w.half.talk.tell!({ talk: "t1", stop: true });
    await until(() => events.some((e) => e.type === "end"));
    const end = events.find((e) => e.type === "end")!;
    if (m.hourUsd === undefined) expect(end.costUsd ?? 0).toBe(0);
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
    const [entry] = (await manifestOf(id)).contributes["moss.voice.conversations"] as { models: { id: string; words: string; detail?: string; help?: string; onlyAsked?: boolean }[] }[];
    const known = CONVERSATION_MODELS.filter((x) => x.provider === id && x.built);
    expect(entry!.models.map((x) => x.id).sort()).toEqual(known.map((x) => x.upstreamId).sort());
    for (const x of entry!.models) {
      const k = known.find((y) => y.upstreamId === x.id)!;
      expect(x.words).toBe(k.words);
      expect(x.detail).toBeTruthy();
      expect(x.help).toBeTruthy();
      expect(x.onlyAsked === true).toBe(k.onlyAsked === true);
      if (k.onlyAsked === true) expect(x.help).toContain("speaks only when it is spoken to");
      if (k.tokens !== undefined && id !== "stepfun-intl") for (const usd of [k.tokens.audioIn, k.tokens.audioOut]) expect(x.detail).toContain(`$${Number.isInteger(usd) ? usd : usd!.toFixed(2)}`);
      for (const p of k.price) expect([x.detail, x.help]).toEqual([`$${p.usd.toFixed(2)} an hour`, expect.stringContaining(`$${p.usd.toFixed(2)} an hour`)]);
    }
  });
});

test("alibaba: without a workspace, or with one that can't stand in an address, it says what to enter and asks nobody", async () => {
  for (const workspaceId of ["", "a.example.test/x"]) {
    const w = await world("alibaba", { settings: { workspaceId } });
    expect(await w.half.ready({}, w.ctx)).toEqual({ ready: false, why: "it needs your workspace ID, in this provider's settings" });
    await expect(w.half.talk.open!({ talk: "t1", model: "qwen3.8-omni-flash-realtime", sampleRate: 24_000 }, w.ctx)).rejects.toThrow("it needs your workspace ID");
    expect([w.seen.asked, w.seen.shaken]).toEqual([[], []]);
    stop?.();
  }
});

describe("vertex: a talk on Google Cloud", () => {
  /** A key made for this test alone, in the form the core hands the plugin's own process. */
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } }).privateKey;
  const HOST = "us-central1-aiplatform.googleapis.com", TOKENS = "https://oauth2.googleapis.com/token";
  let account = 0;

  async function google(o: { settings?: Record<string, string>; key?: null; refused?: number } = {}) {
    const typed: Record<string, string> = o.settings ?? { projectId: "my-project" };
    const manifest = await manifestOf("vertex");
    const record = { id: modelPluginId("vertex"), source: "bundled", enabled: true, capabilities: manifest.capabilities, granted: manifest.capabilities, manifest } as unknown as PluginRecord;
    const seen = { asked: [] as string[], shaken: [] as { host: string; path: string; key: string | null }[], got: [] as Message[], say: (_: Message): void => {} };
    let host = "";
    const maker = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(req, srv) { seen.shaken.push({ host, path: new URL(req.url).pathname, key: req.headers.get("authorization") }); return srv.upgrade(req) ? undefined : new Response("?", { status: 400 }); },
      websocket: {
        open(ws) { seen.say = (m) => void ws.send(JSON.stringify(m)); },
        message(_ws, raw) { const m = JSON.parse(String(raw)) as Message; if (m.realtimeInput?.audio !== undefined) return; seen.got.push(m); if (m.setup !== undefined) seen.say({ setupComplete: {} }); },
      },
    });
    stop = () => maker.stop(true);
    const api = modelPluginApiHandlers({
      registry: { get: () => record } as never, secret: async () => undefined, tokens: () => ({ current: async () => null, newer: async () => null }),
      fetch: async (url) => { seen.asked.push(String(url)); return o.refused !== undefined ? Response.json({ error: "invalid_grant" }, { status: o.refused }) : Response.json({ access_token: "a-short-token", expires_in: 3600 }); },
      socketConnect: (to, _port, c) => { host = to; return defaultWsConnect("127.0.0.1", maker.port!, { ...c, tls: false }); },
    });
    const call = (path: "net.fetch" | "net.socket") => async (...args: unknown[]) => await api[path]!({ pluginId: record.id, process: "own", record, path } as never, args);
    // Each with an account of its own: a token is kept for as long as it holds.
    const saved = JSON.stringify({ kind: "gcp-service-account", clientEmail: `talk-${++account}@my-project.example.test`, privateKeyPem: pem, tokenUri: TOKENS });
    const ctx = { signal: new AbortController().signal, api: { net: { fetch: call("net.fetch"), socket: call("net.socket") }, settings: { get: async (k: string) => typed[k] }, secrets: { get: async () => (o.key === null ? undefined : saved) } } };
    const half = await import(join(BUNDLED_CHILDREN_DIR, modelPluginFolder("vertex"), "host", "index.ts")) as { ready(args: unknown, ctx: unknown): Promise<unknown>; talk: Record<string, (args: unknown, ctx?: unknown) => Promise<any>> };
    return { seen, ctx, half };
  }

  test("the key signs for a token, the token alone goes to the place and project of the settings, and work is handed over and answered", async () => {
    const w = await google();
    const events = heard(await w.half.talk.open!({ talk: "g1", model: "gemini-3.8-live", instructions: "Be brief.", sampleRate: 24_000 }, w.ctx));
    await until(() => events.some((e) => e.type === "ready"));
    expect(w.seen.asked).toEqual([TOKENS]);
    expect(w.seen.shaken).toEqual([{ host: HOST, path: "/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent", key: "Bearer a-short-token" }]);
    expect(w.seen.got[0]!.setup.model).toBe("projects/my-project/locations/us-central1/publishers/google/models/gemini-3.8-live");
    w.seen.say({ toolCall: { functionCalls: [{ id: "f1", name: "ask_agent", args: { request: "Run the tests." } }] } });
    await until(() => events.some((e) => e.type === "ask"));
    await w.half.talk.answer!({ talk: "g1", answer: "a1", ask: "f1", text: "They pass.", end: true });
    await until(() => JSON.stringify(w.seen.got).includes("They pass."));
    await w.half.talk.tell!({ talk: "g1", stop: true });
    await until(() => events.some((e) => e.type === "end"));
    expect(events.find((e) => e.type === "end")).not.toHaveProperty("costUsd");
  });

  test("the other place of the settings is the one it goes to; one that isn't offered isn't", async () => {
    for (const [talkLocation, host] of [["asia-south1", "asia-south1-aiplatform.googleapis.com"], ["elsewhere", HOST]] as const) {
      const w = await google({ settings: { projectId: "my-project", talkLocation } });
      const events = heard(await w.half.talk.open!({ talk: talkLocation, model: "gemini-3.8-live", sampleRate: 24_000 }, w.ctx));
      await until(() => events.some((e) => e.type === "ready"));
      expect(w.seen.shaken.map((s) => s.host)).toEqual([host]);
      await w.half.talk.tell!({ talk: talkLocation, stop: true });
      stop?.();
    }
  });

  test("it says what is missing: the key, a key Google no longer takes, the project; and is ready with both", async () => {
    const cases: [Parameters<typeof google>[0], unknown][] = [
      [{ key: null }, { ready: false, why: "add your Google Cloud key in Settings first", needs: "key" }],
      [{ refused: 400 }, { ready: false, why: "Google Cloud didn't take your key", needs: "new-key" }],
      [{ settings: {} }, { ready: false, why: "it needs your project ID, in this provider's settings" }],
      [{}, { ready: true }],
    ];
    for (const [o, said] of cases) {
      const w = await google(o);
      expect(await w.half.ready({}, w.ctx)).toEqual(said);
      expect(w.seen.shaken).toEqual([]);
      stop?.();
    }
  });
});

test("azure-openai: without a resource it says what to enter; without a deployment for the person's words it asks for none", async () => {
  const none = await world("azure-openai", { settings: {} });
  expect(await none.half.ready({}, none.ctx)).toEqual({ ready: false, why: "it needs your Azure resource name, in this provider's settings" });
  stop?.();
  const w = await world("azure-openai", { settings: { resource: "team-1" } });
  const events = heard(await w.half.talk.open!({ talk: "z1", model: "gpt-realtime-2.1-mini", sampleRate: 24_000 }, w.ctx));
  await until(() => events.some((e) => e.type === "ready"));
  expect(w.seen.shaken[0]!.path).toBe("/openai/v1/realtime?model=gpt-realtime-2.1-mini");
  expect(w.seen.got[0]!.session.audio.input).not.toHaveProperty("transcription");
  await w.half.talk.tell!({ talk: "z1", stop: true });
});

test("alibaba: Qwen Audio takes what the agent says by itself, so it isn't marked as one that can't", async () => {
  const w = await world("alibaba");
  const events = heard(await w.half.talk.open!({ talk: "q1", model: "qwen-audio-3.1-realtime-flash", sampleRate: 24_000 }, w.ctx));
  await until(() => events.some((e) => e.type === "ready"));
  await w.half.talk.answer!({ talk: "q1", answer: "a1", text: "The build is done.", end: true });
  await until(() => JSON.stringify(w.seen.got).includes("The build is done."));
  await w.half.talk.tell!({ talk: "q1", stop: true });
});

test("vertex and azure-openai: what they offer to talk with is what the runtime has, at its price", async () => {
  for (const id of ["vertex", "azure-openai"]) {
    const [entry] = (await manifestOf(id)).contributes["moss.voice.conversations"] as { models: { id: string; onlyAsked?: boolean; help: string }[] }[];
    expect(entry!.models.map((x) => x.id).sort()).toEqual(CONVERSATION_MODELS.filter((x) => x.provider === id && x.built).map((x) => x.upstreamId).sort());
    expect(entry!.models.every((x) => x.onlyAsked !== true && x.help !== "")).toBe(true);
  }
});
