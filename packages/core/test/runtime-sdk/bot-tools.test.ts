// What a bot and a coding session carry with every message, and what became of what they don't: the tools loaded, a call to a tool that is gone, a file named
// in a message, the plugins' texts. A whole engine, against a stand-in for Anthropic that keeps what it was asked and answers as each row says.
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "bot-tools-test", features: [] });
  return { request, close: () => socket.end() };
}


type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean };
interface Asked { body: { system?: unknown; tools?: { name: string; defer_loading?: boolean }[]; messages: { role: string; content: string | Block[] }[] }; text: string }
/** What the stand-in answers next: words, or a call. */
type Said = { say: string } | { call: string; input: Record<string, unknown> };
/** Or what follows from what it was asked. */
type Answer = Said | ((asked: Asked) => Said);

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
      const next = script?.shift() ?? { say: "ok" }, a = typeof next === "function" ? next({ body, text }) : next;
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

async function engine() {
  const api = anthropic();
  root = realpathSync(mkdtempSync(join(tmpdir(), "moss-bot-tools-")));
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
  const bot = (await app.request("bot.list", {})).bots[0].mainSession as string;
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
    for (let i = 0; i < 400; i++) { if (await turnEnds(id) > before) return; await Bun.sleep(50); }
    throw new Error(`the turn of ${text} did not end`);
  };
  /** The person's yes on the card a call of this session waits for. */
  const yes = async (id: string): Promise<void> => {
    const broker = daemon!.mossParts.broker()!, waiting = () => broker.cards().find((c) => c.kind === "tool" && c.session === id);
    await until(`a card of ${id}`, () => waiting() !== undefined);
    const card = waiting()!;
    expect(await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" } as never)).toBe("accepted");
  };
  return { api, bot, ask, events, results, turn, until, yes, home, work: join(root!, "Studio-user", "work") };
}

/** What a request carries loaded: its tools not held back, by name. */
const loaded = (a: Asked): string[] => (a.body.tools ?? []).filter((t) => t.defer_loading !== true).map((t) => t.name).sort();

test("a bot carries what an ordinary chat needs, and finds the rest", async () => {
  const w = await engine();
  await w.turn(w.bot, "hello-there");
  const first = w.api.asked.find((a) => a.text.includes("hello-there") && a.body.tools !== undefined)!;
  const mine = loaded(first);
  for (const name of ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput", "send_file"]) expect(first.text.includes(`"name":"${name}"`)).toBe(false);
  for (const name of ["ListMcpResourcesTool", "ReadMcpResourceTool", "PluginInstall", "PluginStatus", "PluginValidate", "AppScreenshot", "MakeBot", "Monitor", "Glob", "Grep"]) expect(mine).not.toContain(name);
  for (const name of ["Agent", "AskUserQuestion", "Bash", "Edit", "Glossary", "ListAgents", "Read", "SendMessage", "Write"]) expect(mine).toContain(name);

  // One of them is found and then there.
  await w.turn(w.bot, "find-monitor", { call: "Glossary", input: { query: "watch a log", load: "Monitor" } }, { call: "Monitor", input: { command: "echo seen", description: "one line", timeout_ms: 5_000, persistent: false } });
  expect(w.api.asked.at(-1)!.text).toContain("Loaded, callable now: Monitor");
  expect(w.results("find-monitor")[1]).not.toMatch(/No such tool|not been loaded/);
});

test("a tool that is gone is answered with what to use instead", async () => {
  const w = await engine();
  await w.turn(w.bot, "old-ways",
    { call: "TaskCreate", input: { subject: "a", description: "b" } }, { call: "TaskOutput", input: { task_id: "x" } },
    { call: "send_file", input: { files: ["/x.pdf"] } }, { call: "Glossary", input: { load: "mcp__moss__send_message" } });
  const said = w.results("old-ways");
  expect(said).toHaveLength(4);
  expect(said[0]).toContain("no task list here any more");
  expect(said[1]).toContain("read the output file with Read");
  expect(said[2]).toContain('"type":"files"');
  expect(said[3]).toContain("SendMessage");
  expect(said.join("\n")).not.toContain("No such tool");
});

const files = (...items: string[]) => `\n\n\`\`\`moss-bot\n${JSON.stringify({ type: "files", items, title: "The report" })}\n\`\`\``;

test("a file a bot names in its message becomes the attachment, in the middle of a task too", async () => {
  const w = await engine();
  const report = join(w.work, "report.pdf");
  writeFileSync(report, "%PDF-1.4 a report");
  await w.turn(w.bot, "show-me", { say: `Here it is.${files(report)}` });
  const all = await w.events(w.bot);
  const at = all.findIndex((e) => e.type === "reply_files");
  expect(all[at]).toMatchObject({ caption: "The report", files: [{ name: "report.pdf", kind: "file", state: "ok" }] });
  expect(all[at - 1]).toMatchObject({ type: "assistant_message", text: "Here it is." });
  expect(JSON.stringify(all.filter((e) => e.type === "assistant_message"))).not.toContain("moss-bot");
});

test("a file that isn't there: the bot is told in the same turn, the person sees nothing of it", async () => {
  const w = await engine();
  const gone = join(w.work, "gone.pdf");
  await w.turn(w.bot, "show-gone", { say: `Here.${files(gone)}` }, { say: "It is not there, sorry." });
  const all = await w.events(w.bot);
  expect(all.some((e) => e.type === "reply_files")).toBe(false);
  expect(w.api.asked.at(-1)!.text).toContain("gone.pdf: The file isn't there.");
  expect(all.filter((e) => e.type === "assistant_message").map((e) => e.text)).toEqual([expect.any(String), "Here.", "It is not there, sorry."]);
});

test("a coding session keeps its task list and send_file", async () => {
  const w = await engine();
  const started = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "said-to-the-agent", clientMessageId: crypto.randomUUID() });
  expect(started).toBeDefined();
  await w.until("the agent's turn", () => w.api.asked.some((a) => a.text.includes("said-to-the-agent") && a.body.tools !== undefined));
  const first = w.api.asked.find((a) => a.text.includes("said-to-the-agent") && a.body.tools !== undefined)!;
  for (const name of ["TaskCreate", "TaskUpdate", "TaskList", "send_file", "get_file"]) expect(loaded(first)).toContain(name);
});

test("a bot sends a coding session a file: the message names its id, get_file brings it into that session's own folder, and its Read reads it, the original gone", async () => {
  const w = await engine();
  const report = join(w.work, "report.txt"), last = (a: Asked): string => JSON.stringify(a.body.messages.at(-1)!.content);
  writeFileSync(report, "forty tomato plants");
  const started = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "said-to-the-agent", clientMessageId: crypto.randomUUID() });
  await w.until("the agent's first turn", () => w.api.asked.some((a) => a.text.includes("said-to-the-agent") && a.body.tools !== undefined));
  let id = "", path = "";
  w.api.answer("please-read-it",
    (a) => { id = /file_[0-9a-f]{32}/.exec(last(a))?.[0] ?? "no id"; rmSync(report); return { call: "get_file", input: { id } }; },
    (a) => { path = /"(?:text|content)":"([^"]+?) \(report\.txt/.exec(last(a))?.[1] ?? "no path"; return { call: "Read", input: { file_path: path } }; },
    { say: "read" });
  await w.turn(w.bot, "send-it-on", { call: "SendMessage", input: { to: started.session, message: `please-read-it${files(report)}` } });
  const agents = () => w.api.asked.filter((a) => a.text.includes("said-to-the-agent") && a.body.tools !== undefined);
  await w.until("the agent reading it", () => agents().some((a) => a.text.includes("forty tomato plants")))
    .catch((err: Error) => { throw new Error(`${err.message}; the bot was told ${JSON.stringify(w.results("send-it-on"))}; the agent was asked ${agents().map((a) => last(a).slice(-600)).join("\n---\n")}`); });
  expect(agents().find((a) => a.text.includes("please-read-it"))!.text).toContain(`${report} (${id})`);
  expect(path).toContain(started.session);
  // The bot can bring back what it sent, into its own folder. (Its call is judged as any tool's: the stand-in can't review it, so the person is asked.)
  const back = w.turn(w.bot, `bring-back ${id}`, { call: "Glossary", input: { load: "get_file" } }, { call: "get_file", input: { id } }, (a) => ({ call: "Read", input: { file_path: /"(?:text|content)":"([^"]+?) \(report\.txt/.exec(last(a))?.[1] ?? "no path" } }));
  await Promise.all([back, w.yes(w.bot)]);
  expect(w.results("bring-back").at(-1)).toContain("forty tomato plants");
});
