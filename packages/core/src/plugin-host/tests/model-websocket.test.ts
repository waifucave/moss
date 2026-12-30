// The Codex and Azure OpenAI plugins' turns over their WebSocket, through the plugin host's own door: each plugin's real handler, its
// worker's end of `net.socket` and `net.fetch`, the core's channels, gate and keyed fetch and socket, and one stand-in server on loopback
// that speaks both ways of the Responses API. No provider is reached: the names go to that server, and the keys are the test's own.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import os from "node:os";
import { closeResponsesWebSockets, defaultWsConnect } from "@waifucave/clover-provider-runtime";
import type { ProviderEvent } from "@waifucave/clover-provider-runtime";
import { TURN_WAY_EVENT, type TurnWay } from "@waifucave/moss-plugin-sdk/model-socket";
import * as azure from "../../../../../plugins/moss/plugins/model-azure-openai/host/index";
import azureManifest from "../../../../../plugins/moss/plugins/model-azure-openai/moss.json" with { type: "json" };
import * as codex from "../../../../../plugins/moss/plugins/model-codex-oauth/host/index";
import codexManifest from "../../../../../plugins/moss/plugins/model-codex-oauth/moss.json" with { type: "json" };
import type { ApiRouter } from "../../contracts/plugin-host";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { modelPluginApiHandlers } from "../../runtime-sdk/model-plugins/plugin-api";
import { tenantProfile, tenantRoute } from "../../runtime-sdk/model-plugins/tenant";
import { TurnWays } from "../../runtime-sdk/model-plugins/turn-ways";
import { createApiRouter } from "../api/router";
import { pluginNetworkAllowed } from "../daemon-host";
import { fetchChannel } from "../fetch-daemon";
import { WorkerFetches } from "../fetch-worker";
import { InvocationTable } from "../invocations";
import { loopbackPeers } from "../link";
import { ResponsesStandIn } from "../../../test/helpers/responses-stand-in";
import { socketChannel } from "../socket-daemon";
import { bringsModels, type SocketLimits } from "../socket-wire";
import { WorkerSockets } from "../socket-worker";

const KEY = "sk-stand-in-0123456789";
const AZURE = "https://mine.openai.azure.com";

const PLUGINS = {
  codex: { id: "moss/model-codex-oauth", provider: "codex-oauth", manifest: codexManifest, module: codex, model: "gpt-5.6-sol", connection: { providerId: "codex-oauth", account: "acct-1" } },
  azure: { id: "moss/model-azure-openai", provider: "azure-openai", manifest: azureManifest, module: azure, model: "gpt-5.6-sol", connection: { providerId: "azure-openai", baseUrl: `${AZURE}/openai/v1` } },
} as const;

let at: ResponsesStandIn;
beforeEach(() => { at = new ResponsesStandIn((key) => key.includes(KEY)); });
afterEach(() => { closeResponsesWebSockets(); void at.server.stop(true); });

interface WorldOptions { limits?: Partial<SocketLimits>; slept?: () => boolean; userEndpoint?: string | false; connection?: object }

/** One plugin in its worker, on the core's own channels. */
function world(which: keyof typeof PLUGINS, o: WorldOptions = {}) {
  const p = PLUGINS[which];
  const settings: Record<string, unknown> = {};
  const token = { value: KEY, generation: 1, next: undefined as string | undefined };
  const record = { id: p.id, source: "bundled", enabled: true, state: "running", capabilities: p.manifest.capabilities, granted: p.manifest.capabilities, manifest: p.manifest } as unknown as PluginRecord;
  const registry = { get: () => record };
  const userEndpoint = () => o.userEndpoint === false ? undefined : o.userEndpoint ?? (which === "azure" ? AZURE : undefined);
  const toStandIn = (url: string, init: RequestInit) => { const u = new URL(url); return fetch(`http://127.0.0.1:${at.server.port}${u.pathname}${u.search}`, init); };
  const handlers = modelPluginApiHandlers({
    registry, secret: async () => undefined, userEndpoint,
    tokens: () => ({
      current: async () => ({ value: token.value, generation: token.generation }),
      newer: async () => (token.next === undefined ? null : (token.value = token.next, token.next = undefined, { value: token.value, generation: ++token.generation })),
    }),
    fetch: toStandIn, userFetch: () => toStandIn,
    socketConnect: (_host, _port, c) => defaultWsConnect("127.0.0.1", at.server.port!, { ...c, tls: false }),
  });
  const router: ApiRouter = createApiRouter({ registry, handlers: [handlers], userEndpoint, allowNetwork: pluginNetworkAllowed } as never);
  const [daemon, worker] = loopbackPeers();
  const base = { process: "moss" as const, router, invocations: new InvocationTable(), send: (m: string, x: unknown) => daemon.notify(m, x) };
  const sockets = socketChannel({ ...base, models: () => bringsModels(record), ...(o.limits !== undefined ? { limits: o.limits } : {}), slept: o.slept ?? (() => false) });
  for (const [m, fn] of Object.entries({ ...fetchChannel(base).methods, ...sockets.methods })) daemon.handle(m, (x: unknown) => fn(x, { caller: { kind: "core" } } as never));
  const workerSockets = new WorkerSockets(worker), workerFetches = new WorkerFetches(worker);
  const lines: string[] = [];
  const ways = new TurnWays((l) => lines.push(l));
  const api = {
    net: { fetch: (...a: unknown[]) => workerFetches.fetch(p.id, undefined, a as never), socket: (...a: unknown[]) => workerSockets.socket(p.id, undefined, a) },
    settings: { get: async (k: string) => settings[k] },
  };
  /** One request of a conversation: its events, and the messages with the answer after them. */
  const ask = async (conversation: string, messages: unknown[], more: { signal?: AbortSignal; seen?: (e: ProviderEvent) => void } = {}) => {
    const stream = p.module.adapter.streamTurn({ req: { model: p.model, messages, cacheKey: conversation, tools: [{ name: "Look", description: "Looks", inputSchema: { type: "object", properties: { at: { type: "number" } } } }] } as never, connection: { ...p.connection, ...o.connection } as never, stallTimeoutMs: 5_000 }, { signal: more.signal ?? new AbortController().signal, api } as never);
    const events: ProviderEvent[] = [];
    const calls = new Map<string, { name: string; args: string }>();
    let text = "", way: TurnWay | undefined, native: unknown;
    for await (const e of stream) {
      if (e.type === TURN_WAY_EVENT) { way = e.way; ways.note(p.provider, conversation, way); continue; }
      events.push(e);
      more.seen?.(e);
      if (e.type === "text_delta") text += e.text;
      if (e.type === "tool_call_start") calls.set(e.id, { name: e.name, args: "" });
      if (e.type === "tool_call_delta") calls.get(e.id)!.args += e.argumentsJsonDelta;
      if (e.type === "native_state") native = e;
    }
    const content = [...(text === "" ? [] : [{ type: "text", text }]), ...[...calls].map(([id, c]) => ({ type: "tool_use", id, name: c.name, input: JSON.parse(c.args || "{}") }))];
    const answer = { role: "assistant", content, ...(native !== undefined ? { nativeState: { family: "", continuationDomain: "", items: (native as { items: unknown[] }).items } } : {}) };
    return { events, text, way, calls: [...calls.keys()], error: events.find((e) => e.type === "error") as { error: { code: string; message: string } } | undefined, messages: [...messages, answer] };
  };
  return { ask, lines, settings, token, sockets, workerSockets, close: () => sockets.closeAll() };
}

const says = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const result = (id: string, text: string) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] });
const over = () => at.asked.map((a) => a.over);
const until = async (fn: () => boolean) => { for (let i = 0; i < 300 && !fn(); i++) await Bun.sleep(10); return fn(); };

for (const which of ["codex", "azure"] as const) describe(`${which}: a conversation over one connection`, () => {
  test("a turn with several tool steps stays on one connection and sends only what is new; its key is added by the core", async () => {
    const w = world(which);
    at.calls = 3;
    let turn = await w.ask("s1", [says("look around")]);
    for (let i = 0; i < 3; i++) turn = await w.ask("s1", [...turn.messages, result(turn.calls[0]!, `seen ${i}`)]);
    expect(turn.text).toBe("answer 4");
    expect(over()).toEqual(["ws", "ws", "ws", "ws"]);
    expect([at.conns, new Set(at.asked.map((a) => a.conn)).size]).toEqual([1, 1]);
    expect(at.asked.map((a) => a.body.previous_response_id)).toEqual([undefined, "resp_1", "resp_2", "resp_3"]);
    expect(at.asked.slice(1).map((a) => a.body.input)).toEqual([0, 1, 2].map((i) => [expect.objectContaining({ type: "function_call_output", output: `seen ${i}` })]));
    expect(at.shakes).toEqual([{ path: which === "codex" ? "/backend-api/codex/responses" : "/openai/v1/responses", key: which === "codex" ? `Bearer ${KEY}` : KEY }]);
    expect(w.lines).toEqual([`[models] ${PLUGINS[which].provider}: conversation s1 goes over its WebSocket`]);
  });

  test("two conversations at once each have their own", async () => {
    const w = world(which);
    const [a, b] = await Promise.all([w.ask("s1", [says("one")]), w.ask("s2", [says("two")])]);
    await Promise.all([w.ask("s1", [...a.messages, says("more")]), w.ask("s2", [...b.messages, says("more")])]);
    expect(over()).toEqual(["ws", "ws", "ws", "ws"]);
    expect(at.conns).toBe(2);
    expect(at.asked.slice(2).every((x) => x.body.input.length === 1)).toBe(true);
  });

  test("a long first request goes over it whole; one past the limit goes as an ordinary request", async () => {
    const w = world(which);
    const long = `"quoted" \\ and 日本語 `.repeat(200_000);
    await w.ask("s1", [says(long)]);
    expect(over()).toEqual(["ws"]);
    expect(at.asked[0]!.bytes).toBeGreaterThan(5 * 1024 * 1024);
    expect(JSON.stringify(at.asked[0]!.body.input)).toContain(JSON.stringify(long).slice(1, -1));
    const small = world(which, { limits: { messageBytes: 2_000 } });
    const turn = await small.ask("s2", [says("x".repeat(3_000))]);
    expect(turn.error).toBeUndefined();
    expect(over()).toEqual(["ws", "http"]);
    expect(small.lines[0]).toEndWith("goes as ordinary requests: the request was too long for the connection, or found no room");
  });

  test("refused: the turn is an ordinary request, answered once, and the next one works", async () => {
    const w = world(which);
    at.fates = ["refuse"];
    const turn = await w.ask("s1", [says("hi")]);
    expect([turn.text, turn.error, over()]).toEqual(["answer 1", undefined, ["http"]]);
    expect(w.lines).toEqual([`[models] ${PLUGINS[which].provider}: conversation s1 goes as ordinary requests: the connection didn't open (HTTP 426)`]);
    expect((await w.ask("s1", [...turn.messages, says("more")])).text).toBe("answer 2");
    // Another conversation tries for itself.
    expect((await w.ask("s2", [says("hi")])).way).toEqual({ over: "websocket" });
  });

  test("closed before the answer began: asked again whole on a new connection, and answered once", async () => {
    const w = world(which);
    const first = await w.ask("s1", [says("hi")]);
    at.fates = ["close-first"];
    const turn = await w.ask("s1", [...first.messages, says("more")]);
    expect([turn.text, turn.error, at.conns]).toEqual(["answer 2", undefined, 2]);
    expect(at.asked.map((a) => [a.over, a.body.input.length])).toEqual([["ws", 1], ["ws", 1], ["ws", 3]]);
    expect(turn.events.filter((e) => e.type === "text_delta").length).toBe(1);
  });

  test("closed twice before the answer began: an ordinary request, with the reason in the log", async () => {
    const w = world(which);
    const first = await w.ask("s1", [says("hi")]);
    at.fates = ["close-first", "close-first"];
    const turn = await w.ask("s1", [...first.messages, says("more")]);
    expect([turn.text, turn.error, over()]).toEqual(["answer 2", undefined, ["ws", "ws", "ws", "http"]]);
    expect(w.lines.at(-1)).toEndWith("goes as ordinary requests: the connection closed before the answer began");
    // Its line was lost: this conversation leaves the connection alone for a minute, and another one doesn't.
    expect((await w.ask("s1", [...turn.messages, says("again")])).way).toEqual({ over: "http", reason: "not-tried" });
    expect((await w.ask("s2", [says("hi")])).way).toEqual({ over: "websocket" });
  });

  test("closed in the middle: the turn ends as a dropped request does, nothing is asked twice, and the next turn works", async () => {
    const w = world(which);
    at.fates = ["close-middle"];
    const turn = await w.ask("s1", [says("hi")]);
    expect([turn.text, over()]).toEqual(["answer 1", ["ws"]]);
    expect(turn.error).toBeDefined();
    const next = await w.ask("s1", [says("hi again")]);
    expect([next.text, next.error, over()]).toEqual(["answer 2", undefined, ["ws", "ws"]]);
    expect(at.asked[1]!.body.previous_response_id).toBeUndefined();
  });

  test("an error in place of an answer: an ordinary request, and none of the server's words in the log", async () => {
    const w = world(which);
    at.fates = ["error"];
    expect((await w.ask("s1", [says("hi")])).text).toBe("answer 1");
    expect(w.lines).toEqual([`[models] ${PLUGINS[which].provider}: conversation s1 goes as ordinary requests: the provider answered with an error on the connection (server_error)`]);
  });

  test("the network changed: the next turn opens another connection and sends the whole conversation", async () => {
    const card = (address: string) => ({ en0: [{ address, internal: false, family: "IPv4" }] }) as never;
    const cards = spyOn(os, "networkInterfaces").mockReturnValue(card("192.0.2.1"));
    try {
      const w = world(which);
      const first = await w.ask("s1", [says("hi")]);
      cards.mockReturnValue(card("198.51.100.7"));
      expect((await w.ask("s1", [...first.messages, says("more")])).text).toBe("answer 2");
      expect([at.conns, over(), at.asked[1]!.body.input.length]).toEqual([2, ["ws", "ws"], 3]);
      expect(await until(() => at.open === 1)).toBe(true);
    } finally { cards.mockRestore(); }
  });

  test("the computer slept: nothing goes on the old connection, and the turn is answered at once on a new one", async () => {
    let asleep = false;
    const w = world(which, { slept: () => asleep && !(asleep = false) });
    const first = await w.ask("s1", [says("hi")]);
    asleep = true;
    expect((await w.ask("s1", [...first.messages, says("more")])).text).toBe("answer 2");
    expect(at.asked.map((a) => [a.conn, a.body.input.length])).toEqual([[1, 1], [2, 3]]);
  });

  test("a key or sign-in renewed while the connection is open: it goes on, and the next connection has the new one", async () => {
    const w = world(which);
    const first = await w.ask("s1", [says("hi")]);
    w.token.value = `${KEY}-renewed`;
    w.token.generation++;
    const second = await w.ask("s1", [...first.messages, says("more")]);
    expect([at.conns, over()]).toEqual([1, ["ws", "ws"]]);
    at.accepts = (key) => key.endsWith("-renewed-twice");
    w.token.next = `${KEY}-renewed-twice`;
    at.fates = ["close-first"];
    expect((await w.ask("s1", [...second.messages, says("again")])).text).toBe("answer 3");
    expect(at.shakes.map((s) => s.key.replace(/^Bearer /, "").slice(KEY.length))).toEqual(["", "-renewed", "-renewed-twice"]);
    expect(over()).not.toContain("http");
  });

  test("the key replaced or removed: an idle connection closes at once, and the next turn opens one with the new key", async () => {
    const w = world(which);
    const first = await w.ask("s1", [says("hi")]);
    w.token.value = `${KEY}-new`;
    w.token.generation++;
    expect(w.sockets.keyReplaced("moss/another")).toEqual({ closed: 0, after: 0 });
    expect(w.sockets.keyReplaced(PLUGINS[which].id)).toEqual({ closed: 1, after: 0 });
    expect(await until(() => at.open === 0)).toBe(true);
    expect((await w.ask("s1", [...first.messages, says("more")])).text).toBe("answer 2");
    expect(over()).toEqual(["ws", "ws"]);
    expect(at.asked[1]!.body.input.length).toBe(3);
    expect(at.shakes.map((s) => s.key.replace(/^Bearer /, "").slice(KEY.length))).toEqual(["", "-new"]);
  });

  test("the key replaced during an answer: the answer comes whole, then its connection closes, and the next turn has the new key", async () => {
    const w = world(which);
    at.fates = ["hold"];
    const turn = w.ask("s1", [says("hi")]);
    expect(await until(() => at.asked.length === 1)).toBe(true);
    w.token.value = `${KEY}-new`;
    w.token.generation++;
    expect(w.sockets.keyReplaced(PLUGINS[which].id)).toEqual({ closed: 0, after: 1 });
    await Bun.sleep(50);
    expect(at.open).toBe(1);
    at.goOn();
    const first = await turn;
    expect([first.text, first.error]).toEqual(["answer 1", undefined]);
    expect(await until(() => at.open === 0)).toBe(true);
    expect((await w.ask("s1", [...first.messages, says("more")])).text).toBe("answer 2");
    expect(over()).toEqual(["ws", "ws"]);
    expect(at.shakes.map((s) => s.key.replace(/^Bearer /, "").slice(KEY.length))).toEqual(["", "-new"]);
  });

  test("stopping a turn closes its connection, asks nothing more, and the next turn works", async () => {
    const w = world(which);
    at.fates = ["hold"];
    const stop = new AbortController();
    const turn = await w.ask("s1", [says("hi")], { signal: stop.signal, seen: (e) => { if (e.type === "text_delta") stop.abort(); } }).catch((err: unknown) => err);
    expect(turn).toBeDefined();
    expect(await until(() => at.open === 0)).toBe(true);
    expect(over()).toEqual(["ws"]);
    expect((await w.ask("s1", [says("hi again")])).text).toBe("answer 2");
    expect(over()).toEqual(["ws", "ws"]);
  });

  test("more connections than the plugin may have: that turn is an ordinary request, and the mode stays on for the rest", async () => {
    const w = world(which, { limits: { perPlugin: 2 } });
    const [a] = await Promise.all([w.ask("s1", [says("1")]), w.ask("s2", [says("2")])]);
    for (const s of ["s3", "s4", "s5"]) expect((await w.ask(s, [says("3")])).way).toEqual({ over: "http", reason: "refused", status: 403 });
    expect((await w.ask("s1", [...a.messages, says("more")])).way).toEqual({ over: "websocket" });
    expect(at.asked.length).toBe(6);
  });

  test("turned off in its settings: every turn is an ordinary request from the next one on, and turned on again it is back", async () => {
    const w = world(which);
    const first = await w.ask("s1", [says("hi")]);
    w.settings.websocket = false;
    const second = await w.ask("s1", [...first.messages, says("more")]);
    expect(second.way).toEqual({ over: "http", reason: "off" });
    w.settings.websocket = true;
    await w.ask("s1", [...second.messages, says("again")]);
    expect(over()).toEqual(["ws", "http", "ws"]);
    expect(w.lines.map((l) => l.replace(/.*conversation s1 /, ""))).toEqual(["goes over its WebSocket", "goes as ordinary requests: the WebSocket is turned off in this provider's settings", "goes over its WebSocket"]);
  });

  test("the plugin's stop closes its connections, and so does the end of its process", async () => {
    const w = world(which);
    await w.ask("s1", [says("hi")]);
    await w.ask("s2", [says("hi")]);
    expect(at.open).toBe(2);
    PLUGINS[which].module.stop();
    expect(await until(() => at.open === 0)).toBe(true);
    await w.ask("s1", [says("hi")]);
    expect(at.open).toBe(1);
    w.close();
    expect(await until(() => at.open === 0)).toBe(true);
  });
});

describe("the person's own address", () => {
  test("Azure at an address of the person's own, off the plugin's list of hosts, keeps its connection there with the key", async () => {
    const own = "https://models.desk.example.test";
    const w = world("azure", { userEndpoint: own, connection: { baseUrl: `${own}/openai/v1` } });
    const first = await w.ask("s1", [says("hi")]);
    expect([first.error, first.way]).toEqual([undefined, { over: "websocket" }]);
    await w.ask("s1", [...first.messages, says("more")]);
    expect([at.conns, over(), at.shakes.map((s) => s.key)]).toEqual([1, ["ws", "ws"], [KEY]]);
  });

  test("Azure by its resource's name, a deployment of another name among them, keeps its connection; a classic API version stays on ordinary requests", async () => {
    const of = (fields: Record<string, string>) => world("azure", { userEndpoint: false, connection: tenantRoute("azure-openai", "gpt-5.6-sol", tenantProfile("azure-openai", { resource: "mine", deployments: "gpt-5.6-sol=desk", ...fields }))!.connection });
    const w = of({});
    const first = await w.ask("s1", [says("hi")]);
    expect([first.error, first.way]).toEqual([undefined, { over: "websocket" }]);
    await w.ask("s1", [...first.messages, says("more")]);
    expect([at.conns, at.asked.map((a) => a.body.model), at.asked[1]!.body.input.length]).toEqual([1, ["desk", "desk"], 1]);
    const classic = await of({ apiVersion: "2025-03-01-preview" }).ask("s2", [says("hi")]);
    // It speaks Chat Completions, which this server has no answer in: only the way it was asked counts here.
    expect([classic.way?.over, at.shakes.length, at.asked.at(-1)!.over]).toEqual(["http", 1, "http"]);
  });

  test("Codex pointed at one of theirs stays on ordinary requests, as before", async () => {
    const w = world("codex", { userEndpoint: "https://proxy.example.test" });
    const turn = await w.ask("s1", [says("hi")]);
    expect(at.shakes).toEqual([]);
    expect(turn.way?.over).not.toBe("websocket");
  });
});
