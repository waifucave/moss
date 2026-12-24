// Whole engines for a row that needs one or two: each a `startDaemon` on a home of its own, over one in-memory network, with a stand-in for
// Anthropic that answers as the row says. Nothing leaves the process.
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

export interface Engine { daemon: RunningDaemon; /** The person's folder there; `work` is in it. */ userHome: string; app: Awaited<ReturnType<typeof appConn>>; stop(): Promise<void> }
const running = new Set<Engine>();
let root: string | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
/** Stops what a row started. */
export async function stopAll(): Promise<void> {
  for (const e of [...running]) await e.stop();
  await server?.stop(true); server = undefined;
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
}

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

export type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean };
export interface Asked { body: { system?: unknown; tools?: { name: string; defer_loading?: boolean }[]; messages: { role: string; content: string | Block[] }[] }; text: string }
/** What the stand-in answers next: words, or a call. */
export type Answer = { say: string } | { call: string; input: Record<string, unknown> };

/** Anthropic's address: each request that carries `mark` gets the next of its answers, in order; "ok" when they are used up. */
export function anthropic(): { url: string; asked: Asked[]; answer(mark: string, ...answers: Answer[]): void; /** What the safety reviewer's model says; none: "ok", which is no verdict. */ verdict?: "safe" | "unsafe" } {
  const asked: Asked[] = [];
  const scripts = new Map<string, Answer[]>();
  let n = 0;
  const api: ReturnType<typeof anthropic> = { url: "", asked, answer: (mark, ...answers) => void scripts.set(mark, answers) };
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const text = await req.text();
      const body = JSON.parse(text) as Asked["body"] & { model: string };
      asked.push({ body, text });
      const script = [...scripts].filter(([mark]) => text.includes(mark) && body.tools !== undefined).at(-1)?.[1];
      const judged = api.verdict !== undefined && body.tools === undefined && text.includes("You are a security reviewer");
      const a: Answer = script?.shift() ?? { say: judged ? JSON.stringify({ verdict: api.verdict, reason: "an ordinary file" }) : "ok" };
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
  api.url = `http://127.0.0.1:${server.port}`;
  return api;
}

/** An environment on a home of its own; the answer starts its engine, again after each stop. */
export async function environment(name: string, net: MemoryNetwork, api: { url: string }): Promise<() => Promise<Engine>> {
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
    const e: Engine = { daemon, userHome, app, stop: async () => { running.delete(e); app.close(); await daemon.stop(); } };
    running.add(e);
    return e;
  };
}

export const until = async (what: string, f: () => Promise<boolean> | boolean) => { for (let i = 0; i < 600; i++) { if (await f()) return; await Bun.sleep(50); } throw new Error(`timed out: ${what}`); };
export const ended = (e: Engine, id: string, turns: number) => until(`the end of turn ${turns}`, async () => ((await e.app.request("session.history", { id, limit: 500 })).events as { type: string }[]).filter((x) => x.type === "turn_completed").length >= turns);
export const say = (e: Engine, id: string, text: string) => e.app.request("session.send", { id, message: { text, clientMessageId: crypto.randomUUID() } });

export const fresh = () => { root = realpathSync(mkdtempSync(join(tmpdir(), "moss-resumed-tasks-"))); return { api: anthropic(), net: new MemoryNetwork() }; };

/** The person pairs the two without an account: `laptop` joins with the code `studio` shows, and says yes there. */
export async function pairUp(studio: Engine, laptop: Engine): Promise<void> {
  const { qr } = await studio.app.request("device.pair.begin", {});
  await laptop.app.request("device.pair.join", { code: qr });
  const broker = studio.daemon.mossParts.broker()!;
  await until("the card", () => broker.cards().length === 1);
  const card = broker.cards()[0]!;
  await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
  await until("both listed", async () => (await laptop.app.request("device.list", {})).devices.length === 2);
}
/** Waits for how a session's move stands on `e`; one that failed says why. */
export const stands = (e: Engine, id: string, state: string) => until(`the move ${state}`, async () => {
  const s = await e.app.request("session.moveStatus", { id }) as { state: string; why?: string } | null;
  if (s?.state === "failed") throw new Error(s.why);
  return s?.state === state;
});
