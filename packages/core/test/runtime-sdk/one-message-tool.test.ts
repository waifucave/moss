// What a bot and a coding session are offered to message and to list others: MOSS's own tools, once each. The agent runtime carries a second pair of
// its own (`mcp__moss__send_message`, `mcp__moss__list_agents`), which would go past MOSS's rule about who may be written to. A whole engine, against a
// stand-in for Anthropic that keeps what it was asked.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { writeCredentialMaterial } from "../../src/auth/credential-material";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { ANTHROPIC_CREDENTIAL_SECRET_NAME } from "../../src/runtime-sdk/keychain";

setDefaultTimeout(60_000);
let daemon: RunningDaemon | undefined;
let app: Awaited<ReturnType<typeof appConn>> | undefined;
let root: string | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  app?.close(); app = undefined;
  await daemon?.stop(); daemon = undefined;
  await server?.stop(true); server = undefined;
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

async function appConn(path: string, token: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (typeof m.id === "number" && m.method === undefined) { pending.get(m.id)?.(m); pending.delete(m.id); } else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} })); } },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = async (method: string, params?: unknown): Promise<any> => {
    const id = next++;
    writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    const m = await new Promise<{ result?: any; error?: { message: string } }>((r) => pending.set(id, r));
    if (m.error !== undefined) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  };
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "one-tool-test", features: [] });
  return { request, close: () => socket.end() };
}


/** Anthropic's address: calls ListAgents once when asked to, answers "ok" else, and keeps each request. */
function anthropic(): { url: string; asked: { tools?: { name: string; defer_loading?: boolean }[]; text: string }[] } {
  const asked: { tools?: { name: string; defer_loading?: boolean }[]; text: string }[] = [];
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const text = await req.text();
      const body = JSON.parse(text) as { model: string; tools?: { name: string; defer_loading?: boolean }[] };
      asked.push({ ...(body.tools === undefined ? {} : { tools: body.tools }), text });
      const call = text.includes("list-them") && !text.includes("toolu_list");
      const events: [string, object][] = [
        ["message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["content_block_start", { index: 0, content_block: call ? { type: "tool_use", id: "toolu_list", name: "ListAgents", input: {} } : { type: "text", text: "" } }],
        ["content_block_delta", { index: 0, delta: call ? { type: "input_json_delta", partial_json: "{}" } : { type: "text_delta", text: "ok" } }],
        ["content_block_stop", { index: 0 }],
        ["message_delta", { delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

test("a bot and a coding session each have one tool to send a message, and a bot one to list agents: MOSS's own", async () => {
  const api = anthropic();
  root = realpathSync(mkdtempSync(join(tmpdir(), "moss-one-tool-")));
  const home = join(root, "Studio");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, "Studio-user", "work"), { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "anthropic/claude-opus-5-5", reasoningEffort: "medium" }, setup: { defaultMoved: true }, providers: { anthropic: { baseUrl: api.url } } }));
  const secrets = new FileSecretStore(join(root, "secrets.json"));
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy" });
  const net = new MemoryNetwork();
  daemon = await startDaemon({
    home, secrets, appPeer: "none",
    links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
    parts: { userHome: join(root, "Studio-user") },
  });
  await daemon.mossParts.ready;
  app = await appConn(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
  const until = async (what: string, yes: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (yes()) return; await Bun.sleep(50); } throw new Error(`timed out waiting for ${what}`); };
  const offered = (word: string) => {
    const r = api.asked.find((a) => a.text.includes(word))!;
    const names = new Set([...(r.tools ?? []).map((t) => t.name), ...(r.text.match(/mcp__[A-Za-z0-9_-]+/g) ?? [])]);
    return [...names].filter((n) => /send_?message$|list_?agents$/i.test(n)).sort();
  };

  const session = (await app.request("bot.list", {})).bots[0].mainSession as string;
  await app.request("session.send", { id: session, message: { text: "said-to-the-bot", clientMessageId: crypto.randomUUID() } });
  await until("the bot's turn", () => api.asked.some((a) => a.text.includes("said-to-the-bot")));
  expect(offered("said-to-the-bot")).toEqual(["ListAgents", "SendMessage"]);
  // Both are loaded, not only to be found.
  const loaded = api.asked.find((a) => a.text.includes("said-to-the-bot"))!.tools!.filter((t) => t.defer_loading !== true).map((t) => t.name);
  expect(loaded).toContain("SendMessage");
  expect(loaded).toContain("ListAgents");

  // It answers when called.
  await app.request("session.send", { id: session, message: { text: "list-them", clientMessageId: crypto.randomUUID() } });
  await until("the call's answer", () => api.asked.some((a) => a.text.includes('"tool_use_id":"toolu_list"')));
  const results = (JSON.parse(api.asked.find((a) => a.text.includes('"tool_use_id":"toolu_list"'))!.text) as { messages: { content: unknown }[] }).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])) as { type: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[];
  const answer = results.find((b) => b.type === "tool_result" && b.tool_use_id === "toolu_list")!;
  expect({ failed: answer.is_error === true, says: JSON.stringify(answer.content).length > 10 }).toEqual({ failed: false, says: true });

  await app.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "said-to-the-agent", clientMessageId: crypto.randomUUID() });
  await until("the agent's turn", () => api.asked.some((a) => a.text.includes("said-to-the-agent")));
  const mine = offered("said-to-the-agent");
  expect(mine.filter((n) => /send_?message$/i.test(n))).toHaveLength(1);
  expect(mine.some((n) => /send_message$|list_agents$/.test(n))).toBe(false);
});
