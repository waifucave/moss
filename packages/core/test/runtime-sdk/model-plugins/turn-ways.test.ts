// The engine's log line for a conversation that changes between its WebSocket and ordinary requests, the switch that turns the mode off,
// and what a session's thread reads of a request for it.
import { describe, expect, test } from "bun:test";
import { loadCatalog, validateCatalog } from "@waifucave/clover-provider-catalog";
import { SocketTrace } from "@waifucave/moss-plugin-sdk/model-socket";
import { slept } from "../../../src/clock/running-time";
import { generateModelPlugins } from "../../../src/runtime-sdk/model-plugins/generate";
import { TurnWays } from "../../../src/runtime-sdk/model-plugins/turn-ways";
import { providerOfTurn, withoutWebSocket } from "../../../src/runtime-sdk/model-plugins/websocket-switch";
import { conversationIn } from "../../../src/runtime-sdk/turn-way-thread";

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
