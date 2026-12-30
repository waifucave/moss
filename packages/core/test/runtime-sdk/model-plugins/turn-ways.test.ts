// The engine's log line for a conversation that changes between its WebSocket and ordinary requests, the switch that turns the mode off,
// and what a session's thread reads of a request for it.
import { describe, expect, test } from "bun:test";
import { loadCatalog, validateCatalog } from "@waifucave/clover-provider-catalog";
import { endsAnswer, SocketTrace } from "@waifucave/moss-plugin-sdk/model-socket";
import { slept } from "../../../src/clock/running-time";
import { generateModelPlugins } from "../../../src/runtime-sdk/model-plugins/generate";
import { TurnWays } from "../../../src/runtime-sdk/model-plugins/turn-ways";
import { providerOfTurn, withoutWebSocket } from "../../../src/runtime-sdk/model-plugins/websocket-switch";
import { conversationIn, tellTurnWays } from "../../../src/runtime-sdk/turn-way-thread";
import { ResponsesStandIn } from "../../helpers/responses-stand-in";

describe("the line in the log", () => {
  test("one for each change, by conversation and provider, with the reason in words", () => {
    const lines: string[] = [];
    const ways = new TurnWays((l) => lines.push(l));
    ways.note("openai", "s1", { over: "websocket" });
    ways.note("openai", "s1", { over: "websocket" });
    ways.note("openai", "s1", { over: "http", reason: "silent" });
    ways.note("openai", "s1", { over: "http", reason: "not-tried" });
    ways.note("openai", "s1:a1", { over: "websocket" });
    ways.note("openai", "s1", { over: "websocket" });
    expect(lines).toEqual([
      "[models] openai: conversation s1 goes over its WebSocket",
      "[models] openai: conversation s1 goes as ordinary requests: no answer began on the connection in time",
      "[models] openai: conversation s1:a1 goes over its WebSocket",
      "[models] openai: conversation s1 goes over its WebSocket",
    ]);
  });

  test("nothing but a word of the list, a status and a plain code gets into it", () => {
    const lines: string[] = [];
    const ways = new TurnWays((l) => lines.push(l));
    ways.note("azure-openai", "s1\nforged line", { over: "http", reason: "my own words", status: 7, code: "a secret, in words" });
    for (const bad of [undefined, null, "http", {}, { over: "carrier pigeon" }]) ways.note("azure-openai", "s2", bad);
    expect(lines).toEqual(["[models] azure-openai: conversation s1forgedline goes as ordinary requests: no connection was tried: earlier ones failed, or another turn is on it"]);
  });
});

test("why a conversation left its connection: the last thing that happened on it", () => {
  const t = new SocketTrace();
  expect(t.why()).toEqual({ reason: "not-tried" });
  t.sent(true); t.left();
  expect(t.why()).toEqual({ reason: "silent" });
  t.sent(true); t.message(JSON.stringify({ type: "error", error: { code: "model_not_found", message: "private" } }));
  expect(t.why()).toEqual({ reason: "error", code: "model_not_found" });
  t.sent(true); t.message(JSON.stringify({ type: "response.created", note: "an \"error\" in words" })); t.closed();
  expect(t.why()).toEqual({ reason: "not-tried" });
  t.sent(false);
  expect(t.why()).toEqual({ reason: "not-taken" });
});

test("a request's conversation is read from its key alone, never from words of the conversation", () => {
  const said = JSON.stringify({ input: [{ text: '"prompt_cache_key":"someone-else"' }], prompt_cache_key: "s1:a2" });
  expect(conversationIn(said)).toBe("s1:a2");
  expect(conversationIn(JSON.stringify({ input: ['"prompt_cache_key":"x"'] }))).toBeUndefined();
});

test("a session's own connections when the provider's key is replaced: an idle one closes, a busy one after its whole answer, and neither is asked again", async () => {
  const at = new ResponsesStandIn();
  try {
    const scope = { WebSocket, fetch };
    const turns = tellTurnWays(() => {}, scope);
    const url = `127.0.0.1:${at.server.port}/v1/responses`;
    const open = async () => {
      const ws = new scope.WebSocket(`ws://${url}`), got: string[] = [];
      let closed = 0;
      ws.addEventListener("close", () => { closed++; });
      ws.onmessage = (e) => void got.push((JSON.parse(String(e.data)) as { type: string }).type);
      await new Promise((r) => { ws.onopen = r; });
      return { ws, got, closed: () => closed };
    };
    const until = async (fn: () => boolean) => { for (let i = 0; i < 300 && !fn(); i++) await Bun.sleep(10); return fn(); };
    const idle = await open(), busy = await open();
    at.fates = ["hold"];
    const ask = JSON.stringify({ type: "response.create", input: [], prompt_cache_key: "s1" });
    busy.ws.send(ask);
    expect(await until(() => busy.got.length === 3)).toBe(true);
    turns.keyReplaced("http://127.0.0.1:1/v1/responses");
    await Bun.sleep(30);
    expect(at.open).toBe(2);
    turns.keyReplaced(`http://${url}`);
    // Told at once, before the server's own word on it; a request on it goes nowhere.
    expect(idle.closed()).toBe(1);
    idle.ws.send(ask);
    expect(await until(() => at.open === 1)).toBe(true);
    expect(busy.ws.readyState).toBe(WebSocket.OPEN);
    at.goOn();
    expect(await until(() => at.open === 0)).toBe(true);
    expect(busy.got.at(-1)).toBe("response.completed");
    expect(at.asked.length).toBe(1);
  } finally { void at.server.stop(true); }
});

test("the last message of an answer is told from one that only speaks of it", () => {
  for (const type of ["response.completed", "response.failed", "response.incomplete", "error"]) expect(endsAnswer(JSON.stringify({ type }))).toBe(true);
  expect(endsAnswer('{"sequence_number":4,"type":"response.completed"}')).toBe(true);
  expect(endsAnswer(JSON.stringify({ type: "response.output_text.delta", delta: '"type":"response.completed"' }))).toBe(false);
  expect(endsAnswer(JSON.stringify({ delta: "response.completed", type: "response.output_text.delta" }))).toBe(false);
  expect(endsAnswer('"response.completed" cut')).toBe(false);
});

test("whether the computer slept: the time of day went on without the running clock, or longer than a connection stays quiet", () => {
  const clock = (wall: number, mono: number) => ({ now: () => wall, monotonic: () => mono }) as never;
  expect(slept({ wall: 0, mono: 0 }, clock(120_000, 120_000))).toBe(false);
  expect(slept({ wall: 0, mono: 0 }, clock(120_000, 3_000))).toBe(true);
  expect(slept({ wall: 0, mono: 0 }, clock(3_600_000, 3_600_000))).toBe(true);
});

describe("the switch", () => {
  const takes = loadCatalog().providers.filter((p) => p.websocket === "responses").map((p) => p.id).sort();

  test("every provider that takes the mode has it, on by default, and no other", () => {
    expect(takes).toEqual(["azure-openai", "codex-oauth", "openai", "xai"]);
    const having = [...generateModelPlugins()].filter(([, f]) => JSON.parse(f["moss.json"]).settings?.websocket !== undefined);
    expect(having.map(([folder]) => folder.slice("model-".length)).sort()).toEqual(takes);
    for (const [, f] of having) expect(JSON.parse(f["moss.json"]).settings.websocket).toMatchObject({ type: "boolean", default: true, scope: "account" });
  });

  test("a catalog without the mode for a provider is still a catalog, and the others keep it", () => {
    const off = withoutWebSocket(loadCatalog(), ["openai"]);
    expect(validateCatalog(off).ok).toBe(true);
    expect(off.providers.filter((p) => p.websocket === "responses").map((p) => p.id).sort()).toEqual(["azure-openai", "codex-oauth", "xai"]);
    expect(withoutWebSocket(off, [])).toBe(off);
  });

  test("a turn's address is a provider's only at the maker's own", () => {
    expect(providerOfTurn("https://api.openai.com/v1/responses")).toEqual({ id: "openai", off: false });
    expect(providerOfTurn("https://api.openai.com.example.test/v1/responses")).toBeUndefined();
    expect(providerOfTurn("https://gateway.example.test/v1/responses")).toBeUndefined();
  });
});
