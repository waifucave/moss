// What a bot and a coding session carry with every message, and what became of what they don't: the tools loaded, a call to a tool that is gone, a file named
// in a message, the plugins' texts. A whole engine, against a stand-in for Anthropic that keeps what it was asked and answers as each row says.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
  const until = async (what: string, yes: () => boolean | Promise<boolean>): Promise<void> => { for (let i = 0; i < 400; i++) { if (await yes()) return; await Bun.sleep(50); } throw new Error(`timed out waiting for ${what}`); };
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
  return { api, bot, ask, events, results, turn, until, home, work: join(root!, "Studio-user", "work") };
}

/** What a request carries loaded: its tools not held back, by name. */
const loaded = (a: Asked): string[] => (a.body.tools ?? []).filter((t) => t.defer_loading !== true).map((t) => t.name).sort();

test("a bot carries what an ordinary chat needs, and finds the rest", async () => {
  const w = await engine();
  await w.turn(w.bot, "hello-there");
  const first = w.api.asked.find((a) => a.text.includes("hello-there") && a.body.tools !== undefined)!;
  const mine = loaded(first);
  for (const name of ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput", "send_file"]) expect(first.text.includes(`"name":"${name}"`)).toBe(false);
  for (const name of ["PluginInstall", "PluginStatus", "PluginValidate", "AppScreenshot", "MakeBot", "Monitor", "Glob", "Grep"]) expect(mine).not.toContain(name);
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
  expect(said[2]).toContain("send files with MessagePerson");
  expect(said[3]).toContain("SendMessage");
  expect(said.join("\n")).not.toContain("No such tool");
});

const files = (...items: string[]) => `\n\n\`\`\`moss-bot\n${JSON.stringify({ type: "files", items, title: "The report" })}\n\`\`\``;

test("a file a bot sends with a message becomes the attachment, also when it still writes the block it knows from before", async () => {
  const w = await engine();
  const report = join(w.work, "report.pdf");
  writeFileSync(report, "%PDF-1.4 a report");
  await w.turn(w.bot, "show-me", { call: "MessagePerson", input: { text: `Here it is.${files(report)}` } }, { call: "MessagePerson", input: { text: "Once more.", files: [report], files_title: "The report", ends_turn: true } });
  const all = await w.events(w.bot);
  expect(all.filter((e) => e.type === "reply_files")).toHaveLength(2);
  const at = all.findIndex((e) => e.type === "reply_files");
  expect(all[at]).toMatchObject({ caption: "The report", files: [{ name: "report.pdf", kind: "file", state: "ok" }] });
  expect(all[at - 1]).toMatchObject({ type: "assistant_message", text: "Here it is." });
  expect(JSON.stringify(all.filter((e) => e.type === "assistant_message"))).not.toContain("moss-bot");
});

test("a file that isn't there: the bot is told in the same turn, the person sees nothing of it", async () => {
  const w = await engine();
  const gone = join(w.work, "gone.pdf");
  await w.turn(w.bot, "show-gone", { call: "MessagePerson", input: { text: "Here.", files: [gone] } }, { call: "MessagePerson", input: { text: "It is not there, sorry." } });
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
  // The bot can bring back what it sent, into its own folder. Nobody is asked.
  await w.turn(w.bot, `bring-back ${id}`, { call: "Glossary", input: { load: "get_file" } }, { call: "get_file", input: { id } }, (a) => ({ call: "Read", input: { file_path: /"(?:text|content)":"([^"]+?) \(report\.txt/.exec(last(a))?.[1] ?? "no path" } }));
  expect(w.results("bring-back").at(-1)).toContain("forty tomato plants");
});

test.skipIf(process.platform === "win32")("a coding session finds Terminal and reads what the person ran in the tab beside it", async () => {
  const w = await engine();
  const mark = "what-did-i-just-run";
  const said = (m: string) => (w.api.asked.some((a) => a.text.includes(m)) ? w.results(m) : []);
  w.api.answer("open-the-session", { say: "Here." });
  const { session: sessionId } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "open-the-session", clientMessageId: crypto.randomUUID() });
  await w.until("the first turn", async () => (await w.events(sessionId)).some((e) => e.type === "turn_completed" || e.type === "turn_ended"));
  const first = w.api.asked.find((a) => a.text.includes("open-the-session") && a.body.tools !== undefined)!;
  expect(loaded(first).some((n) => n.endsWith("Terminal"))).toBe(false);
  const { terminalId } = await app!.request("terminal.open", { computer: "Studio", cwd: "home/Studio/work", session: sessionId, cols: 80, rows: 24 });
  await app!.request("terminal.write", { terminalId, data: "echo sum=$((40+2)); cat no-such-file\r" });
  const name = `mcp__${/mcp__(moss_[0-9a-f]+)__ListSessions/.exec(first.text)![1]}__Terminal`;
  w.api.answer(mark, { call: "Glossary", input: { query: "terminal", load: "Terminal" } }, { call: name, input: { do: "list" } }, { call: name, input: { do: "read", wait_ms: 4_000 } });
  await w.ask(sessionId, mark);
  await w.until("the read", () => said(mark).length === 3);
  const [, listed, read] = w.results(mark);
  expect(listed).toContain(terminalId);
  expect(read).toContain("sum=42");
  expect(read).toContain("No such file or directory");
  expect(read).not.toContain("\u001b");
  // `Panel` beside it: a file of the folder goes on the session's view, which every window hears.
  writeFileSync(join(w.work, "plan.md"), "# Plan");
  w.api.answer("show-it-to-me", { call: "Glossary", input: { load: "Panel" } }, { call: name.replace("Terminal", "Panel"), input: { do: "show", what: "file", path: "plan.md" } });
  await w.ask(sessionId, "show-it-to-me");
  await w.until("the file on the view", async () => (await app!.request("session.get", { id: sessionId })).session?.shows !== undefined);
  expect((await app!.request("session.get", { id: sessionId })).session.shows).toMatchObject({ what: "file", path: "home/Studio/work/plan.md" });
  await w.until("its answer", () => said("show-it-to-me").length === 5);
  // `Sessions` beside them: its own name in the person's list, and the search that finds what was said here.
  const sessions = name.replace("Terminal", "Sessions");
  w.api.answer("tidy-up", { call: "Glossary", input: { load: "Sessions" } }, { call: sessions, input: { do: "rename", session: "this", title: "Two and forty" } }, { call: sessions, input: { do: "read", session: sessionId } }, { call: sessions, input: { do: "list" } });
  await w.ask(sessionId, "tidy-up");
  await w.until("the list", () => said("tidy-up").length === 9);
  expect((await app!.request("session.get", { id: sessionId })).session.title).toBe("Two and forty");
  expect(said("tidy-up")[7]).toContain("show-it-to-me");
  expect(said("tidy-up")[8]).toContain('title "Two and forty"');
  // `Workspace` and `Settings` beside those: each reaches the engine's own parts.
  const [around, own, timed] = ["Workspace", "Settings", "Routines"].map((n) => name.replace("Terminal", n)) as [string, string, string];
  w.api.answer("look-around", { call: "Glossary", input: { load: "Workspace" } }, { call: "Glossary", input: { load: ["Settings", "Routines"] } }, { call: around, input: { do: "pulls" } }, { call: around, input: { do: "worktrees" } }, { call: own, input: { do: "search", query: "level" } }, { call: own, input: { do: "set", id: "computer.level", value: "automatic" } }, { call: timed, input: { do: "list" } });
  await w.ask(sessionId, "look-around");
  await w.until("its answers", () => said("look-around").length === 16);
  expect(said("look-around").slice(11)).toEqual([expect.stringContaining("No pull request of this session is known"), expect.stringContaining("no worktree that is still here"), expect.stringContaining("computer.level"), expect.stringContaining("Only the person raises a level"), expect.stringContaining("There is no routine.")]);
  // Closed by the person: no longer there for the agent.
  await app!.request("terminal.close", { terminalId });
  w.api.answer("and-now", { call: name, input: { do: "list" } });
  await w.ask(sessionId, "and-now");
  await w.until("the second list", () => said("and-now").length === 17);
  expect(w.results("and-now")[16]).toContain("No terminal tab is open");
});

test("a coding session's agent starts another: it works under this one at no higher level, and its answer comes back", async () => {
  const w = await engine();
  const view = async (id: string) => (await app!.request("session.get", { id })).session;
  const list = async (): Promise<{ id: string; level?: string; startedBy?: { kind: string; session?: string } }[]> => (await app!.request("session.list", { kinds: ["coding"] })).sessions;
  w.api.answer("open-the-session", { call: "Glossary", input: { load: "Sessions" } }, { say: "Here." });
  const { session: id } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "open-the-session", clientMessageId: crypto.randomUUID() });
  await w.until("the turn's end", async () => (await view(id)).status === "idle");
  const env = (await view(id)).level;
  await app!.request("session.setLevel", { id, level: "automatic", confirmed: true });
  const first = w.api.asked.find((a) => a.text.includes("open-the-session") && a.body.tools !== undefined)!;
  const tool = `mcp__${/mcp__(moss_[0-9a-f]+)__ListSessions/.exec(first.text)![1]}__Sessions`;
  mkdirSync(join(w.work, "lamps"));
  w.api.answer("have-it-done", { call: tool, input: { do: "start", task: "count-the-lamps", title: "Lamps", folder: join(w.work, "lamps") } });
  // (Both conversations carry the task from here on.)
  w.api.answer("count-the-lamps", ...Array.from({ length: 4 }, () => ({ say: "Three lamps." })));
  await w.ask(id, "have-it-done");
  const begun = async () => (await list()).find((s) => s.startedBy?.session === id);
  await w.until("the session it started", async () => (await begun()) !== undefined);
  const child = (await begun())!;
  expect(await view(child.id)).toMatchObject({ title: "Lamps", level: env, root: "home/Studio/work/lamps", backend: "moss-code" });
  await w.until("its answer here", async () => (await w.events(id)).some((e) => e.type === "agent_finished" && e.agent === child.id && e.text === "Three lamps."));
  // The task is that session's message there, never the person's.
  const there = await w.events(child.id);
  expect(there.filter((e) => e.type === "user_message")).toEqual([]);
  expect(there.find((e) => e.type === "session_message")).toMatchObject({ fromSession: id, text: expect.stringMatching(/^count-the-lamps\n/) });
  // At a level that asks: one card with the whole task and the folder, and a no starts nothing.
  await app!.request("session.setLevel", { id, level: "ask" });
  const many = (await list()).length;
  w.api.answer("one-more-please", { call: tool, input: { do: "start", task: "count-the-chairs" } }, { say: "As you wish." });
  await w.ask(id, "one-more-please");
  const asked = async () => ((await app!.request("card.list", {})).cards as { id: string; session?: string; say?: { ask: string }; fields: Record<string, { code?: string }> }[]).find((c) => c.session === id);
  await w.until("the card", async () => (await asked()) !== undefined);
  const question = (await asked())!;
  expect([question.say?.ask, question.fields["detail"]?.code, question.fields["host"]?.code]).toEqual(["This coding session wants to start another session on Studio", "count-the-chairs", "home/Studio/work"]);
  await app!.request("session.interrupt", { id });
  await w.until("the turn's end", async () => (await view(id)).status === "idle");
  expect([await asked(), (await list()).length]).toEqual([undefined, many]);
  // One it proposes instead waits in the conversation for the person, and starts as their own.
  w.api.answer("propose-the-rest", { call: tool, input: { do: "propose", title: "Shelves", task: "count-the-shelves", folder: join(w.work, "lamps") } }, { say: "Your choice." });
  w.api.answer("count-the-shelves", ...Array.from({ length: 4 }, () => ({ say: "Two shelves." })));
  await w.ask(id, "propose-the-rest");
  const proposal = async () => (await w.events(id)).filter((e) => e.type === "session_proposal");
  await w.until("the proposal", async () => (await proposal()).length === 1);
  const [card] = await proposal();
  expect(card).toMatchObject({ state: "open", title: "Shelves", task: "count-the-shelves", root: "home/Studio/work/lamps", backend: "moss-code" });
  const answer = () => app!.request("session.answerProposal", { id, proposal: card!.proposal, start: true });
  const { session: shelves } = await answer();
  expect((await answer()).session).toBe(shelves);
  expect(await view(shelves)).toMatchObject({ title: "Shelves", startedBy: { kind: "user" } });
  expect((await proposal()).at(-1)).toMatchObject({ state: "started", session: shelves });
  await w.until("the task said there", async () => (await w.events(shelves)).some((e) => e.type === "user_message" && e.text === "count-the-shelves"));
  // The person's last choice on the start page is their own.
  expect(JSON.stringify(await app!.request("agent.recent", {}))).toContain("home/Studio/work");
  expect(JSON.stringify(await app!.request("agent.recent", {}))).not.toContain("lamps");
});

test.skipIf(process.platform === "win32")("a command an agent writes in a block of its own runs at the person's press alone: in the session's folder, exactly as it stands", async () => {
  const w = await engine();
  const line = "pwd > where.txt; echo done-by-the-person; exit 4";
  const reply = `Run this:\n\n\`\`\`sh\n${line}\n\`\`\`\n\nand not this:\n\n\`\`\`sh\necho one\necho two\n\`\`\`\n`;
  w.api.answer("how-do-i-run-it", { say: reply });
  const { session: id } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "how-do-i-run-it", clientMessageId: crypto.randomUUID() });
  await w.until("the reply", async () => (await app!.request("session.get", { id })).session.status === "idle");
  const said = (await w.events(id)).find((e) => e.type === "assistant_message" && e.text.includes("Run this"))!;
  const view = async () => (await app!.request("session.get", { id })).session.terminals as { id: string; title: string; running: boolean; code?: number; line?: unknown }[] | undefined;
  const at = said.text.indexOf("```sh");
  const run = (o: object) => app!.request("terminal.runLine", { session: id, seq: said.seq, at, line, ...o }).then((r: { terminalId: string }) => r.terminalId, (e: Error) => e.message);
  // Written, read and drawn, it hasn't run.
  expect([await view(), existsSync(join(w.work, "where.txt"))]).toEqual([undefined, false]);
  for (const other of [{ line: `${line} ` }, { line: "echo other" }, { at: at + 1 }, { seq: 0 }, { at: said.text.lastIndexOf("```sh"), line: "echo one" }]) expect(await run(other)).toContain("doesn't stand in the reply as one line");
  const tab = await run({});
  await w.until("its end", async () => (await view())?.[0]?.running === false);
  expect(await view()).toEqual([{ id: tab, title: line, running: false, line: { seq: said.seq, at }, code: 4 }]);
  expect((await app!.request("terminal.join", { session: id, terminalId: tab })).data).toContain("done-by-the-person");
  expect(realpathSync(readFileSync(join(w.work, "where.txt"), "utf8").trim())).toBe(realpathSync(w.work));
  expect((await app!.request("card.list", {})).cards).toEqual([]);
  await app!.request("terminal.close", { terminalId: tab });
  expect(await view()).toBeUndefined();
});

test.skipIf(process.platform === "win32")("a coding session's agent opens a terminal: the person answers its program there, and it reads what came out; outside the sandbox by the session's level", async () => {
  const w = await engine();
  const said = (m: string) => (w.api.asked.some((a) => a.text.includes(m)) ? w.results(m) : []);
  const view = async (id: string) => (await app!.request("session.get", { id })).session;
  const turnOver = (id: string) => w.until("the turn's end", async () => (await view(id)).status === "idle");
  w.api.answer("open-the-session", { call: "Glossary", input: { load: "Terminal" } });
  const { session: id } = await app!.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", prompt: "open-the-session", clientMessageId: crypto.randomUUID() });
  await turnOver(id);
  const first = w.api.asked.find((a) => a.text.includes("open-the-session") && a.body.tools !== undefined)!;
  const tool = `mcp__${/mcp__(moss_[0-9a-f]+)__ListSessions/.exec(first.text)![1]}__Terminal`;

  // Its Bash first, in the same folder: the tab runs where it runs.
  // (MOSS's own folder is no place of either's: the write there is refused.)
  const inHome = (name: string) => `(echo x > '${join(w.home, name)}') 2>/dev/null || echo not-in-there`;
  w.api.answer("where-are-you", { call: "Bash", input: { command: `echo kept > from-its-bash.txt; ls; ${inHome("from-its-bash.txt")}` } });
  await w.ask(id, "where-are-you");
  await w.until("its Bash's answer", () => said("where-are-you").length === 2);
  expect(said("where-are-you")[1]!.split("\n").slice(0, 2)).toEqual(["from-its-bash.txt", "not-in-there"]);
  await turnOver(id);

  // Inside: no card, as its Bash. It goes on after the turn.
  const line = `printf 'Which colour? '; read c; echo "painted it $c"; echo kept > from-the-tab.txt; ${inHome("from-the-tab.txt")}`;
  w.api.answer("make-it-ask", { call: tool, input: { do: "open", title: "Colour", command: line } });
  await w.ask(id, "make-it-ask");
  await w.until("the answer to open", () => said("make-it-ask").length === 3);
  // Below the line that runs: what the program itself said, and that it waits.
  const below = (text: string) => text.slice(text.indexOf("$ ")).split("\n").slice(1).join("\n").trim();
  const opened = said("make-it-ask")[2]!;
  expect([opened.split("\n")[0]!.split(", ").at(-1), below(opened)]).toEqual(["running.", "Which colour?"]);
  await turnOver(id);
  const [tab] = (await view(id)).terminals;
  const kept = (await app!.request("terminal.join", { session: id, terminalId: tab.id })).data as string;
  expect([tab.title, tab.running, below(kept)]).toEqual(["Colour", true, "Which colour?"]);
  expect((await view(id)).shows).toMatchObject({ what: "terminal", tab: tab.id });
  // The person's window joins it and types; the agent's own words never reach it.
  await app!.request("terminal.write", { terminalId: tab.id, data: "green\r" });
  w.api.answer("what-did-i-say", { call: tool, input: { do: "read", tab: tab.id, wait_ms: 3_000 } });
  await w.until("its end", async () => (await view(id)).terminals[0].running === false);
  await w.ask(id, "what-did-i-say");
  await w.until("the read", () => said("what-did-i-say").length === 4);
  // All it said: what was typed stands on the tab, and it reaches what its Bash reaches (a file it couldn't write is read here in its own words).
  expect(below(said("what-did-i-say")[3]!).split("\n").map((l) => l.trim())).toEqual(["Which colour? green", "painted it green", "not-in-there"]);
  expect(readFileSync(join(w.work, "from-the-tab.txt"), "utf8")).toBe("kept\n");
  await turnOver(id);
  // The row the conversation draws.
  expect(JSON.stringify(await w.events(id))).toContain('"label":"Opened a terminal","value":"Colour"');

  // Outside, where a card is asked: the exact line, and nothing runs before the yes.
  await app!.request("session.setLevel", { id, level: "ask" });
  const out = "echo from-your-shell; [ -t 0 ] && echo a-real-terminal";
  w.api.answer("outside-please", { call: tool, input: { do: "open", title: "Outside", command: out, outside: true } });
  await w.ask(id, "outside-please");
  let card: Record<string, any> | undefined;
  await w.until("its card", async () => (card = (await app!.request("card.list", {})).cards[0]) !== undefined);
  expect(card!.fields.command.code).toBe(out);
  expect((await view(id)).terminals).toHaveLength(1);
  await app!.request("session.interrupt", { id });
  await turnOver(id);
  expect((await view(id)).terminals).toHaveLength(1);
  // Fully automatic: it runs, with no card.
  await app!.request("session.setLevel", { id, level: "automatic", confirmed: true });
  w.api.answer("outside-again", { call: tool, input: { do: "open", title: "Outside", command: out, outside: true } });
  await w.ask(id, "outside-again");
  await w.until("it ran", () => JSON.stringify(said("outside-again").at(-1) ?? "").includes("a-real-terminal"));
  // Not asked to be outside, it runs all the same: the session has no sandbox at this level.
  await turnOver(id);
  w.api.answer("a-plain-tab", { call: tool, input: { do: "open", title: "Plain", command: "echo from-a-plain-tab" } });
  await w.ask(id, "a-plain-tab");
  await w.until("it ran too", () => JSON.stringify(said("a-plain-tab").at(-1) ?? "").includes("from-a-plain-tab\\n") || JSON.stringify(said("a-plain-tab").at(-1) ?? "").includes("ended with code 0"));
  expect((await app!.request("card.list", {})).cards).toHaveLength(0);
});
