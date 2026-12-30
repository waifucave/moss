// A session on an OpenAI or xAI key keeps one WebSocket for its conversation, in its real thread: the plugin's own files, the catalog MOSS
// builds of them, the embedded runtime, and a turn with a tool step. The maker's address is the real one; the thread's own `WebSocket` and
// `fetch` lead it to a stand-in on loopback and nothing anywhere else (`fixtures/stand-in-thread.ts`). It fails when the mode stops for them without a word: a conversation's key no longer sent, the address no longer counted as the maker's own, or a
// `WebSocket` that carries no headers.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@waifucave/clover-agent-sdk";
import type { ModelEntry, WinterCatalog } from "@waifucave/clover-provider-catalog";
import { buildCoreBrand } from "../../../src/runtime-sdk/brand";
import { createEmbeddedSessionHost, type EmbeddedSessionHost } from "../../../src/runtime-sdk/embedded";
import { BUNDLED_CHILDREN_DIR } from "../../../src/runtime-sdk/model-plugins/bundled";
import { setActiveCatalogSource } from "../../../src/runtime-sdk/model-plugins/catalog-source";
import { buildModelPluginSet } from "../../../src/runtime-sdk/model-plugins/load";
import { withoutWebSocket } from "../../../src/runtime-sdk/model-plugins/websocket-switch";
import { ResponsesStandIn } from "../../helpers/responses-stand-in";

const KEY = "sk-session-stand-in-0123456789";
const LEADS = join(import.meta.dir, "../fixtures/stand-in-thread.ts");
const Thread = globalThis.Worker;
let at: ResponsesStandIn, home: string, host: EmbeddedSessionHost, lines: string[];
beforeEach(() => {
  at = new ResponsesStandIn((key) => key === `Bearer ${KEY}`);
  home = realpathSync(mkdtempSync(join(tmpdir(), "moss-ws-session-")));
  writeFileSync(join(home, "note.txt"), "the note\n");
  lines = [];
  globalThis.Worker = class extends Thread {
    constructor(entry: string | URL, o?: WorkerOptions) { super(entry, { ...o, preload: [LEADS] } as WorkerOptions); }
  };
  host = createEmbeddedSessionHost({ log: (l) => lines.push(l) });
});
afterEach(async () => {
  setActiveCatalogSource(undefined);
  await host.shutdown();
  globalThis.Worker = Thread;
  void at.server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

/** The catalog of a bundled plugin as it is committed. */
function catalogOf(provider: string): WinterCatalog {
  const read = (file: string) => JSON.parse(readFileSync(join(BUNDLED_CHILDREN_DIR, `model-${provider}`, file), "utf8"));
  const entry = read("moss.json").contributes.models[0] as ModelEntry;
  const id = `moss/model-${provider}`;
  const set = buildModelPluginSet({ unreadable: [], entries: [{ record: { id, source: "bundled" } as never, input: { pluginId: id, entry, catalog: read("catalog.json"), trusted: true } }] });
  expect(set.refused).toEqual([]);
  return set.catalog;
}

/** One session of one message, which the model answers after it read the note. */
async function session(provider: string, model: string, catalog: WinterCatalog, env: Record<string, string> = {}): Promise<string> {
  setActiveCatalogSource(() => catalog);
  const bytes = JSON.stringify(catalog), path = join(home, "catalog.json");
  writeFileSync(path, bytes);
  at.calls = 1;
  at.call = { name: "Read", arguments: JSON.stringify({ file_path: join(home, "note.txt") }) };
  const q = query({ prompt: "What does the note say?", options: {
    brand: buildCoreBrand(undefined, home), model: `${provider}/${model}`, cwd: home, settingSources: [], persistSession: false, allowedTools: ["Read"],
    env: { PATH: process.env.PATH ?? "", MOSS_HOME: home, STAND_IN_KEY: KEY, STAND_IN_PORT: String(at.server.port), ...env },
    provider: { providerId: provider, authRef: { kind: "env", name: "STAND_IN_KEY" } },
    modelProviders: { catalog: { path, sha256: createHash("sha256").update(bytes).digest("hex") } },
    spawnClaudeCodeProcess: (o: never) => host.spawn(o),
  } as never });
  let answer = "";
  for await (const m of q) if (m.type === "result") answer = (m as { result?: string }).result ?? JSON.stringify(m);
  return answer;
}

test("the engine's stop closes a session's connection, a turn on it or not", async () => {
  at.fates = ["hold"];
  const turn = session("openai", "gpt-5.6-sol", catalogOf("openai")).catch(() => "ended");
  for (let i = 0; i < 500 && at.asked.length === 0; i++) await Bun.sleep(10);
  expect(at.open).toBe(1);
  await host.shutdown();
  for (let i = 0; i < 200 && at.open > 0; i++) await Bun.sleep(10);
  expect(at.open).toBe(0);
  expect(at.asked.length).toBe(1);
  await turn;
}, 60_000);

test("a provider's key replaced: a live session's thread closes its idle connection, keeps the one an answer is coming on, and the turn ends whole", async () => {
  at.fates = ["hold"];
  const turn = session("openai", "gpt-5.6-sol", catalogOf("openai"), { STAND_IN_IDLE: "1" });
  for (let i = 0; i < 1000 && (at.asked.length === 0 || at.open < 2); i++) await Bun.sleep(10);
  expect(at.open).toBe(2);
  host.keyReplaced("xai");
  host.keyReplaced("anthropic");
  await Bun.sleep(200);
  expect(at.open).toBe(2);
  host.keyReplaced("openai");
  for (let i = 0; i < 300 && at.open > 1; i++) await Bun.sleep(10);
  expect(at.open).toBe(1);
  at.goOn();
  expect(await turn).toBe("answer 2");
  expect(at.asked.map((a) => a.over)).toEqual(["ws", "ws"]);
}, 60_000);

test("switched off in the middle of a turn: the answer under way ends on its connection, and the next step is an ordinary request", async () => {
  at.fates = ["hold"];
  const turn = session("openai", "gpt-5.6-sol", catalogOf("openai"));
  for (let i = 0; i < 1000 && at.asked.length === 0; i++) await Bun.sleep(10);
  host.connectionSwitched("xai", true);
  host.connectionSwitched("openai", true);
  await Bun.sleep(100);
  at.goOn();
  expect(await turn).toBe("answer 2");
  expect(at.asked.map((a) => a.over)).toEqual(["ws", "http"]);
  expect(lines.filter((l) => l.startsWith("[models]")).at(-1)).toEndWith("goes as ordinary requests: the WebSocket is turned off in this provider's settings");
  // A session that opens before its catalog says so is told too; switched on again, the next has its connection.
  expect(await session("openai", "gpt-5.6-sol", catalogOf("openai"))).toBe("answer 4");
  host.connectionSwitched("openai", false);
  expect(await session("openai", "gpt-5.6-sol", catalogOf("openai"))).toBe("answer 6");
  expect(at.asked.map((a) => a.over).slice(2)).toEqual(["http", "http", "ws", "ws"]);
}, 60_000);

for (const [provider, model] of [["openai", "gpt-5.6-sol"], ["xai", "grok-4.5"]] as const) {
  test(`${provider}: every step of a turn goes over the WebSocket, with the key on its handshake, and the log says so once`, async () => {
    expect(await session(provider, model, catalogOf(provider))).toBe("answer 2");
    expect(at.asked.map((a) => a.over)).toEqual(["ws", "ws"]);
    expect(at.shakes.length).toBeGreaterThan(0);
    for (const s of at.shakes) expect(s).toEqual({ path: "/v1/responses", key: `Bearer ${KEY}` });
    expect(lines.filter((l) => l.startsWith("[models]")).map((l) => l.replace(/conversation \S+/, "conversation"))).toEqual([`[models] ${provider}: conversation goes over its WebSocket`]);
    // Its connection ends with the session.
    for (let i = 0; i < 200 && at.open > 0; i++) await Bun.sleep(10);
    expect(at.open).toBe(0);
  }, 60_000);

  // The runtimes 0.0.165 to 0.0.167 closed the connection after every answer.
  test(`${provider}: the steps of a turn share one connection, and the second sends only what is new`, async () => {
    await session(provider, model, catalogOf(provider));
    expect(at.conns).toBe(1);
    expect(at.asked[1]!.body.previous_response_id).toBe("resp_1");
    expect(at.asked[1]!.body.input).toEqual([expect.objectContaining({ type: "function_call_output" })]);
  }, 60_000);

  test(`${provider}: refused, or turned off, its turns are ordinary requests and the log says why`, async () => {
    at.fates = ["refuse"];
    expect(await session(provider, model, catalogOf(provider))).toBe("answer 2");
    expect(at.asked.map((a) => a.over)).toEqual(["http", "http"]);
    expect(lines.filter((l) => l.startsWith("[models]")).map((l) => l.replace(/.*goes/, "goes"))).toEqual(["goes as ordinary requests: the connection didn't open"]);
    lines.length = at.shakes.length = 0;
    expect(await session(provider, model, withoutWebSocket(catalogOf(provider), [provider]))).toBe("answer 4");
    expect(at.shakes).toEqual([]);
    expect(lines.filter((l) => l.startsWith("[models]")).map((l) => l.replace(/.*goes/, "goes"))).toEqual(["goes as ordinary requests: the WebSocket is turned off in this provider's settings"]);
  }, 60_000);
}
