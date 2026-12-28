// A whole engine for a test, against a stand-in for Anthropic that keeps what it was asked and answers as each row says. A file that uses it stops it after
// each row (`afterEach(stopEngine)`).
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";
import { writeCredentialMaterial } from "../../src/auth/credential-material";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import type { BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { ANTHROPIC_CREDENTIAL_SECRET_NAME } from "../../src/runtime-sdk/keychain";
import { KeychainValues, memoryVault, MossSecretStore } from "../../src/secrets/moss-secret-store";

export let daemon: RunningDaemon | undefined;
export let app: Awaited<ReturnType<typeof appConn>> | undefined;
let root: string | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
export const stopEngine = async (): Promise<void> => {
  app?.close(); app = undefined;
  await daemon?.stop(); daemon = undefined;
  await server?.stop(true); server = undefined;
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
};

async function appConn(path: string, token: string, /** The app's own window, for what only that may call. */ surface?: "moss") {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: await engineEndpoint(path), socket: {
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "bot-tools-test", features: [], ...(surface === undefined ? {} : { surface }) });
  return { request, close: () => socket.end() };
}


type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean };
export interface Asked { body: { system?: unknown; tools?: { name: string; defer_loading?: boolean }[]; messages: { role: string; content: string | Block[] }[] }; text: string }
/** What the stand-in answers next: words, a call, or several calls in one step. */
type Call = { call: string; input: Record<string, unknown> };
type Said = { say: string } | Call | { calls: Call[] } | { /** It answers with this error. */ fails: number } | { /** It refuses, with nothing said. */ refuses: true };
/** Or what follows from what it was asked. */
type Answer = Said | ((asked: Asked) => Said);

/** Anthropic's address: each request that carries `mark` gets the next of its answers, in order; "ok" when they are used up. */
function anthropic(): { url: string; asked: Asked[]; /** What the safety reviewer is answered, when it asks. */ verdict?: "safe" | "unsafe"; answer(mark: string, ...answers: Answer[]): void; /** How many of its answers nothing has asked for yet. */ left(mark: string): number } {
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
      const judging = body.tools === undefined || body.tools.length === 0 ? text.includes('\\"verdict\\"') && stand.verdict !== undefined : false;
      const next = judging ? { say: JSON.stringify({ verdict: stand.verdict, reason: "a row" }) } : script?.shift() ?? { say: "ok" }, a = typeof next === "function" ? next({ body, text }) : next;
      if ("fails" in a) return Response.json({ type: "error", error: { type: "permission_error", message: "Not now" } }, { status: a.fails });
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ...(("say" in a ? [a] : "calls" in a ? a.calls : "refuses" in a ? [] : [a]) as (Call | { say: string })[]).flatMap((b, index): [string, object][] => [
          ["content_block_start", { index, content_block: "call" in b ? { type: "tool_use", id: `toolu_${n}${index === 0 ? "" : `_${index}`}`, name: b.call, input: {} } : { type: "text", text: "" } }],
          ...("call" in b ? [["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }] as [string, object]]
            : (b.say.match(/[\s\S]{1,7}/g) ?? []).map((t) => ["content_block_delta", { index, delta: { type: "text_delta", text: t } }] as [string, object])),
          ["content_block_stop", { index }],
        ]),
        ["message_delta", { delta: { stop_reason: "say" in a ? "end_turn" : "refuses" in a ? "refusal" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }],
        ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  const stand: ReturnType<typeof anthropic> = { url: `http://127.0.0.1:${server.port}`, asked, answer: (mark, ...answers) => void scripts.set(mark, answers), left: (mark) => scripts.get(mark)?.length ?? 0 };
  return stand;
}

/** `web`: what plugins fetch, answered here; `before`: what the home has when the engine starts; `life`: told each runtime that starts and ends. */
export async function engine(o: { web?: (url: URL) => Response; before?: (home: string) => void | Promise<void>; life?: (e: { backendSessionId: string; event: string }) => void; rest?: BotDriverDeps["rest"] } = {}) {
  const api = anthropic();
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-bot-tools-"))); // (Its long name: Windows may give the temp folder by its short one.)
  const home = join(root, "Studio");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, "Studio-user", "work"), { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "anthropic/claude-opus-5-5", reasoningEffort: "medium" }, setup: { defaultMoved: true }, providers: { anthropic: { baseUrl: api.url } } }));
  await o.before?.(home);
  const secrets = new FileSecretStore(join(root, "secrets.json"));
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy" });
  const net = new MemoryNetwork();
  const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  const up = async (): Promise<void> => {
  daemon = await startDaemon({
    home, secrets, contractSecrets, appPeer: "none",
    ...(o.web === undefined ? {} : { pluginFetch: { resolve: async () => ["93.184.216.34"], fetch: async (url: string, init: { headers?: HeadersInit }) => { const at = new URL(url); at.host = new Headers(init.headers).get("host") ?? at.host; return o.web!(at); } } as never }),
    ...(o.life === undefined ? {} : { embeddedHost: { onLifecycle: o.life } as never }),
    links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
    parts: { userHome: join(root!, "Studio-user"), botRest: o.rest },
  });
  await daemon.mossParts.ready;
  app = await appConn(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
  };
  await up();
  /** A window of MOSS's beside that connection; the caller closes it. */
  const windowConn = () => appConn(daemon!.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"), "moss");
  /** The engine stops and starts again on the same home. */
  const again = async (): Promise<void> => { app?.close(); await daemon!.stop(); await up(); };
  const until = async (what: string, yes: () => boolean | Promise<boolean>): Promise<void> => { for (let i = 0; i < 400; i++) { if (await yes()) return; await Bun.sleep(50); } throw new Error(`timed out waiting for ${what}`); };
  const bot = (await app!.request("bot.list", {})).bots[0].mainSession as string;
  const ask = (id: string, text: string) => app!.request("session.send", { id, message: { text, clientMessageId: crypto.randomUUID() } });
  const events = async (id: string): Promise<Record<string, any>[]> => (await app!.request("session.history", { id, limit: 500 })).events;
  /** The answers the calls of the turn with `mark` got, in order. */
  const results = (mark: string) => {
    const last = api.asked.filter((a) => a.text.includes(mark)).at(-1)!;
    return last.body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result").map((b) => (typeof b.content === "string" ? b.content : (b.content as Block[]).map((c) => c.text ?? "").join("\n")));
  };
  const turnEnds = async (id: string) => (await events(id)).filter((e) => e.type === "turn_completed").length;
  /** One message and its whole turn. */
  const turn = async (id: string, text: string, ...answers: Answer[]) => {
    api.answer(text, ...answers);
    const before = await turnEnds(id);
    await ask(id, text);
    // (Its own turn's end: one that the end of an earlier job began may come first, and took none of the answers.)
    const over = async () => await turnEnds(id) > before && api.left(text) === 0 && (await app!.request("session.get", { id })).session.status === "idle";
    for (let i = 0; i < 400; i++) { if (await over()) return; await Bun.sleep(50); }
    throw new Error(`the turn of ${text} did not end`);
  };
  return { again, windowConn, api, bot, ask, events, results, turn, until, home, secrets: contractSecrets, work: join(root!, "Studio-user", "work") };
}
