// A whole engine whose Anthropic organisation allows no data retention: a home from before 2026-12-23 moves to Claude Opus 5.6, its bot's first message is
// refused, one card offers Opus 5.5, and one press makes it the default and answers the message (`src/model-retention.ts`, `src/default-model.ts`).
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "retention-test", features: [] });
  return { request, close: () => socket.end() };
}

/** Anthropic's address for that organisation: Opus 5.6 refused, anything else answered with the model's name, by a bot as the message it sends its person. */
function anthropic(): { url: string; asked: string[] } {
  const asked: string[] = [];
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { model, tools, messages } = (await req.json()) as { model: string; tools?: { name: string }[]; messages: { content: unknown }[] };
      // (Its message is sent: asked once more, it ends its turn.)
      const end = messages.at(-1)?.content, done = Array.isArray(end) && (end as { type: string }[]).some((b) => b.type === "tool_result");
      const text = done ? "Nothing to add." : `from ${model}`, sends = !done && tools?.some((t) => t.name === "MessagePerson") === true;
      if (!done) asked.push(model);
      if (model === "claude-opus-5-6") return Response.json({ type: "error", error: { type: "invalid_request_error", message: "In order to access this model, your organization or workspace must have data retention enabled." } }, { status: 400 });
      const events: [string, object][] = [
        ["message_start", { message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["content_block_start", { index: 0, content_block: sends ? { type: "tool_use", id: `toolu_${asked.length}`, name: "MessagePerson", input: {} } : { type: "text", text: "" } }],
        ["content_block_delta", { index: 0, delta: sends ? { type: "input_json_delta", partial_json: JSON.stringify({ body: text }) } : { type: "text_delta", text } }],
        ["content_block_stop", { index: 0 }],
        ["message_delta", { delta: { stop_reason: sends ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

test("the message waits behind one card, and one press answers it on Opus 5.5", async () => {
  const api = anthropic();
  root = realpathSync(mkdtempSync(join(tmpdir(), "moss-retention-")));
  const home = join(root, "Studio");
  mkdirSync(home, { recursive: true });
  // As the engine wrote it until then.
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "anthropic/claude-opus-5-5", reasoningEffort: "medium" }, providers: { anthropic: { baseUrl: api.url } } }));
  const secrets = new FileSecretStore(join(root, "secrets.json"));
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy" });
  const net = new MemoryNetwork();
  daemon = await startDaemon({
    home, secrets, appPeer: "none",
    links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {} } as never,
    parts: { userHome: join(root, "Studio-user"), agents: false },
  });
  await daemon.mossParts.ready;
  app = await appConn(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
  const until = async (what: string, yes: () => boolean | Promise<boolean>): Promise<void> => { for (let i = 0; i < 400; i++) { if (await yes()) return; await Bun.sleep(50); } throw new Error(`timed out waiting for ${what}`); };
  const stored = () => (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { provider: { model: string; reasoningEffort?: string } }).provider;
  await until("the new default", async () => (await app!.request("setup.state", {})).default?.model === "anthropic/claude-opus-5-6");
  expect(stored()).toEqual({ model: "anthropic/claude-opus-5-6", reasoningEffort: "medium" });

  const session = (await app.request("bot.list", {})).bots[0].mainSession as string;
  await app.request("session.send", { id: session, message: { text: "hello there", clientMessageId: crypto.randomUUID() } });
  const broker = daemon.mossParts.broker()!;
  const card = () => broker.cards().find((c) => c.kind === "change" && c.change === "default-model");
  await until("the card", () => card() !== undefined);
  const shown = async () => (await app!.request("session.history", { id: session, limit: 100 })).events as { type: string; text?: string; code?: string }[];
  expect((await shown()).some((e) => e.type === "agent_error")).toBe(false);
  const c = card()!;
  expect(c.options.map((x) => x.label)).toEqual(["Not now", "Use Opus 5.5"]);
  await broker.answer(c.id, { optionId: "use", hash: c.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(c.id)!, input: "click", at: Date.now() } }, { role: "app" });
  await until("the answer", async () => (await shown()).some((e) => e.type === "assistant_message" && e.text === "from claude-opus-5-5"));
  expect(stored()).toEqual({ model: "anthropic/claude-opus-5-5", reasoningEffort: "medium" });
  expect((await app.request("setup.state", {})).default).toEqual({ model: "anthropic/claude-opus-5-5", source: "chosen", effort: "medium" });
  expect((await shown()).some((e) => e.type === "agent_error")).toBe(false);
});
