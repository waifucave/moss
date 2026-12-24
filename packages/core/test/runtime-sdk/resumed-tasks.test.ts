// A coding session with open tasks, after the engine was stopped and started, and after it moved to another environment: its task list is the one it
// had (agent SDK 0.0.127). Whole engines, against a stand-in for Anthropic that answers as the row says.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { writeCredentialMaterial } from "../../src/auth/credential-material";
import { FileSecretStore } from "../../src/auth/secret-store";
import { KeychainValues, memoryVault, MossSecretStore } from "../../src/secrets/moss-secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { ANTHROPIC_CREDENTIAL_SECRET_NAME } from "../../src/runtime-sdk/keychain";

setDefaultTimeout(60_000);
interface Engine { daemon: RunningDaemon; app: Awaited<ReturnType<typeof appConn>>; stop(): Promise<void> }
const running = new Set<Engine>();
let root: string | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => {
  for (const e of [...running]) await e.stop();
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "resumed-tasks-test", features: [] });
  return { request, close: () => socket.end() };
}

type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean };
interface Asked { body: { system?: unknown; tools?: { name: string; defer_loading?: boolean }[]; messages: { role: string; content: string | Block[] }[] }; text: string }
/** What the stand-in answers next: words, or a call. */
type Answer = { say: string } | { call: string; input: Record<string, unknown> };

/** Anthropic's address: each request that carries `mark` gets the next of its answers, in order; "ok" when they are used up. */
function anthropic(): { url: string; asked: Asked[]; answer(mark: string, ...answers: Answer[]): void } {
  const asked: Asked[] = [];
  const scripts = new Map<string, Answer[]>();
  let n = 0;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const text = await req.text();
      const body = JSON.parse(text) as Asked["body"] & { model: string };
      asked.push({ body, text });
      const script = [...scripts].filter(([mark]) => text.includes(mark) && body.tools !== undefined).at(-1)?.[1];
      const a: Answer = script?.shift() ?? { say: "ok" };
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ["content_block_start", { index: 0, content_block: "call" in a ? { type: "tool_use", id: `toolu_${n}`, name: a.call, input: {} } : { type: "text", text: "" } }],
        ...("call" in a ? [["content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(a.input) } }] as [string, object]]
          : (a.say.match(/[\s\S]{1,7}/g) ?? []).map((t) => ["content_block_delta", { index: 0, delta: { type: "text_delta", text: t } }] as [string, object])),
        ["content_block_stop", { index: 0 }],
        ["message_delta", { delta: { stop_reason: "call" in a ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked, answer: (mark, ...answers) => void scripts.set(mark, answers) };
}

/** An environment on a home of its own; the answer starts its engine, again after each stop. */
async function environment(name: string, net: MemoryNetwork, api: { url: string }): Promise<() => Promise<Engine>> {
  const home = join(root!, name), userHome = join(root!, `${name}-user`);
  mkdirSync(home, { recursive: true });
  mkdirSync(join(userHome, "work"), { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "anthropic/claude-opus-5-5", reasoningEffort: "medium" }, setup: { defaultMoved: true }, providers: { anthropic: { baseUrl: api.url } } }));
  const secrets = new FileSecretStore(join(home, "secrets.json"));
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy" });
  // The engine's own secrets (its device key), kept over the restart as a keychain keeps them.
  const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  return async () => {
    const daemon = await startDaemon({
      home, secrets, contractSecrets, appPeer: "none",
      links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name } } as never,
      parts: { userHome },
    });
    await daemon.mossParts.ready;
    const app = await appConn(daemon.socketPath!, readFileSync(join(home, "run", "app.token"), "utf8"));
    const e: Engine = { daemon, app, stop: async () => { running.delete(e); app.close(); await daemon.stop(); } };
    running.add(e);
    return e;
  };
}

const until = async (what: string, f: () => Promise<boolean> | boolean) => { for (let i = 0; i < 600; i++) { if (await f()) return; await Bun.sleep(50); } throw new Error(`timed out: ${what}`); };
const ended = (e: Engine, id: string, turns: number) => until(`the end of turn ${turns}`, async () => ((await e.app.request("session.history", { id, limit: 500 })).events as { type: string }[]).filter((x) => x.type === "turn_completed").length >= turns);
const say = (e: Engine, id: string, text: string) => e.app.request("session.send", { id, message: { text, clientMessageId: crypto.randomUUID() } });

/** A session on `e` that made two tasks, and its list as its agent was told it. */
async function withTasks(e: Engine, api: ReturnType<typeof anthropic>): Promise<{ session: string; before: string }> {
  api.answer("make-the-tasks", { call: "TaskCreate", input: { subject: "Build", description: "Build it" } }, { call: "TaskCreate", input: { subject: "Ship", description: "Ship it" } }, { call: "TaskList", input: {} });
  const session = (await e.app.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "make-the-tasks", clientMessageId: crypto.randomUUID() })).session as string;
  await ended(e, session, 1);
  const before = lastResult(api);
  expect(before).toContain("Build");
  expect(before).toContain("Ship");
  return { session, before };
}
/** What the session's last call was answered. */
function lastResult(api: { asked: Asked[] }): string {
  const blocks = api.asked.filter((a) => a.text.includes("tool_result")).at(-1)!.body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
  const c = blocks.at(-1)!.content;
  return typeof c === "string" ? c : (c as Block[]).map((b) => b.text ?? "").join("");
}
const fresh = () => { root = realpathSync(mkdtempSync(join(tmpdir(), "moss-resumed-tasks-"))); return { api: anthropic(), net: new MemoryNetwork() }; };

test("a coding session with open tasks has its list again after the engine was stopped and started", async () => {
  const { api, net } = fresh();
  const boot = await environment("Studio", net, api);
  const first = await boot();
  const { session, before } = await withTasks(first, api);
  await first.stop();
  const again = await boot();
  api.answer("what-is-open", { call: "TaskList", input: {} });
  await say(again, session, "what-is-open");
  await ended(again, session, 2);
  expect(lastResult(api)).toBe(before);
});

test("moved to another environment it has its list there, with the engine it came from stopped", async () => {
  const { api, net } = fresh();
  const studio = await (await environment("Studio", net, api))(), laptop = await (await environment("Laptop", net, api))();
  const { qr } = await studio.app.request("device.pair.begin", {});
  await laptop.app.request("device.pair.join", { code: qr });
  const broker = studio.daemon.mossParts.broker()!;
  await until("the card", () => broker.cards().length === 1);
  const card = broker.cards()[0]!;
  await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
  await until("both listed", async () => (await laptop.app.request("device.list", {})).devices.length === 2);
  const { session, before } = await withTasks(studio, api);
  const stands = async (state: string) => { let s: { state: string; why?: string } | null = null; await until(`the move ${state}`, async () => { s = (await studio.app.request("session.moveStatus", { id: session })) as never; if (s?.state === "failed") throw new Error(s.why); return s?.state === state; }); };
  await studio.app.request("session.move", { id: session, computer: "Laptop", ask: false });
  await stands("ready");
  await studio.app.request("session.moveGo", { id: session, take: [] });
  await stands("done");
  await studio.stop();
  // (Its agent looks around there first.)
  await ended(laptop, session, 2);
  api.answer("what-is-open", { call: "TaskList", input: {} });
  await say(laptop, session, "what-is-open");
  await ended(laptop, session, 3);
  expect(lastResult(api)).toBe(before);
});
