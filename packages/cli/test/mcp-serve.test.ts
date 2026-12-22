// `moss mcp serve`: an in-memory stdio pair and a fake engine `call`; no engine, no socket, no process.
import { describe, expect, test } from "bun:test";
import { ENGINE_DOWN, LEGACY_VERSIONS, MODERN_VERSION, TOOLS, createMcpServer } from "../src/mcp-serve";
import { mcpServeUsage } from "../src/mcp-serve/usage";
import type { Call, Ev } from "../src/task";

const BOTS = [
  { id: "luna", name: "Luna", mainSession: "s_luna", state: "idle", model: "m1" },
  { id: "pack/kai", name: "Kai", mainSession: "s_kai", state: "asleep", model: "m2" },
];
const ev = (seq: number, type: string, extra: Record<string, unknown> = {}): Ev => ({ type, seq, sessionId: "s", ts: seq, ...extra });
const user = (seq: number) => ev(seq, "user_message", { text: "hi" });
const started = (seq: number) => ev(seq, "turn_started");
const said = (seq: number, text: string) => ev(seq, "assistant_message", { text });
const ended = (seq: number, stopReason = "end_turn") => ev(seq, "turn_completed", { stopReason });

function engine(o: { logs?: Record<string, Ev[]>; views?: Record<string, Record<string, unknown>>; sendError?: Error; down?: boolean } = {}) {
  const calls: [string, any][] = [];
  const logs = o.logs ?? {};
  const call: Call = async (method, params: any) => {
    calls.push([method, params]);
    if (o.down) throw new Error("MOSS isn't running on this environment: start it, then try again");
    switch (method) {
      case "bot.list": return { bots: BOTS };
      case "agent.backends": return { backends: [
        { id: "claude", name: "Claude Code", userStartable: true, computers: [{ computer: "Mac", installed: true }, { computer: "Box", installed: false }] },
        { id: "hidden", name: "Hidden", userStartable: false, computers: [] },
      ] };
      case "agent.options": return { models: [{ id: "opus" }, { id: "sonnet" }] };
      case "session.send": if (o.sendError) throw o.sendError; return { seq: 5 };
      case "agent.start": return { session: "agent_1" };
      case "session.get": {
        const v = o.views?.[params.id];
        if (!v) throw new Error(`no session ${params.id}`);
        return { session: { id: params.id, status: "idle", ...v } };
      }
      case "session.history": {
        const all = (logs[params.id] ?? []).filter((e) => params.before === undefined || e.seq < params.before);
        const page = all.slice(-params.limit);
        return { events: page, hasMore: all.length > page.length };
      }
      case "session.interrupt": return { ok: true };
      default: throw new Error(`unexpected ${method}`);
    }
  };
  return { call, calls, logs };
}

function rig(e: ReturnType<typeof engine>, extra: Record<string, unknown> = {}) {
  const out: any[] = [];
  let t = 0;
  const server = createMcpServer({
    call: e.call, version: "9.9.9", sleep: async (ms) => { t += ms; await Promise.resolve(); }, now: () => t, pollMs: 1000,
    ...extra,
  }, (l) => out.push(JSON.parse(l)));
  const send = (m: unknown) => server.feed(`${JSON.stringify({ jsonrpc: "2.0", ...(m as object) })}\n`);
  const text = (r: any) => r.result.content[0].text as string;
  return { server, out, send, text, byId: (id: number | string) => out.find((m) => m.id === id) };
}

const botDone: Ev[] = [user(5), started(6), said(7, "Hello there"), ended(8)];

describe("handshakes", () => {
  test("legacy initialize negotiates the version and states the instructions", async () => {
    const r = rig(engine());
    r.send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    r.send({ id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    await r.server.idle();
    expect(r.byId(1).result.protocolVersion).toBe("2025-06-18");
    expect(r.byId(1).result.capabilities).toEqual({ tools: {} });
    expect(r.byId(1).result.serverInfo).toEqual({ name: "moss", version: "9.9.9" });
    expect(r.byId(2).result.protocolVersion).toBe(LEGACY_VERSIONS[0]);
  });
  test("server/discover names the modern version; a request in another modern version is refused with the supported list", async () => {
    const r = rig(engine());
    r.send({ id: 1, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION } } });
    r.send({ id: 2, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION } } });
    r.send({ id: 3, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2030-01-01" } } });
    await r.server.idle();
    expect(r.byId(1).result.supportedVersions).toEqual([MODERN_VERSION]);
    expect(r.byId(1).result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("moss");
    expect(r.byId(2).result.resultType).toBe("complete");
    expect(r.byId(2).result.tools).toHaveLength(TOOLS.length);
    expect(r.byId(3).error.code).toBe(-32022);
    expect(r.byId(3).error.data.supported).toContain(MODERN_VERSION);
  });
  test("ping, empty lists, unknown methods, parse errors", async () => {
    const r = rig(engine());
    r.send({ id: 1, method: "ping" });
    r.send({ id: 2, method: "resources/list" });
    r.send({ id: 3, method: "bogus/method" });
    r.server.feed("not json\n");
    r.send({ method: "notifications/initialized" });
    await r.server.idle();
    expect(r.byId(1).result).toEqual({});
    expect(r.byId(2).result).toEqual({ resources: [] });
    expect(r.byId(3).error.code).toBe(-32601);
    expect(r.out.find((m) => m.error?.code === -32700)).toBeDefined();
    expect(r.out).toHaveLength(4);
  });
  test("a chunk split mid-line is joined; the last line without a newline is read on close", async () => {
    const r = rig(engine());
    const line = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" });
    r.server.feed(line.slice(0, 10));
    r.server.feed(`${line.slice(10)}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}`);
    r.server.close();
    await r.server.idle();
    expect(r.out.map((m) => m.id).sort()).toEqual([1, 2]);
  });
});

describe("tools/list", () => {
  test("eight tools with plain snake_case names and object schemas", async () => {
    const r = rig(engine());
    r.send({ id: 1, method: "tools/list" });
    await r.server.idle();
    const tools = r.byId(1).result.tools as any[];
    expect(tools.map((t) => t.name)).toEqual(["list_bots", "list_agents", "ask_bot", "start_coding_task", "task_status", "task_result", "send_followup", "cancel_task"]);
    for (const t of tools) { expect(t.name).toMatch(/^[a-z_]+$/); expect(t.inputSchema.type).toBe("object"); expect(t.description.length).toBeGreaterThan(20); }
    expect(tools.find((t) => t.name === "ask_bot").inputSchema.required).toEqual(["bot", "message"]);
  });
});

const call = (r: ReturnType<typeof rig>, id: number, name: string, args: unknown, meta?: unknown) =>
  r.send({ id, method: "tools/call", params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });

describe("tools", () => {
  test("list_bots and list_agents", async () => {
    const r = rig(engine());
    call(r, 1, "list_bots", {}); call(r, 2, "list_agents", {});
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("Kai (id: pack/kai) - asleep");
    expect(r.text(r.byId(1))).toContain("Luna (id: luna) - idle, model m1");
    const agents = r.text(r.byId(2));
    expect(agents).toContain("Environments: Mac, Box");
    expect(agents).toContain("claude (Claude Code) - installed on: Mac; models: opus, sonnet");
    expect(agents).not.toContain("hidden");
  });
  test("ask_bot returns the reply when it is ready, and sends the message once", async () => {
    const e = engine({ logs: { s_luna: botDone }, views: { s_luna: {} } });
    const r = rig(e);
    call(r, 1, "ask_bot", { bot: "luna", message: "hi" });
    await r.server.idle();
    expect(r.byId(1).result.isError).toBe(false);
    expect(r.text(r.byId(1))).toBe("Hello there");
    expect(e.calls.filter(([m]) => m === "session.send")).toHaveLength(1);
  });
  test("ask_bot still working at the end of the wait: a task id and the way to read it; wait 0 does one read", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const r = rig(e);
    call(r, 1, "ask_bot", { bot: "Luna", message: "hi", wait_seconds: 0 });
    call(r, 2, "ask_bot", { bot: "Luna", message: "hi", wait_seconds: 3 });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("Still working: task bot:5:s_luna");
    expect(r.text(r.byId(1))).toContain("task_result");
    expect(r.byId(1).result.isError).toBe(false);
    expect(r.text(r.byId(2))).toContain("did not finish in the time given");
  });
  test("wait_seconds is held to 0..50", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const r = rig(e);
    let slept = 0;
    const r2 = createMcpServer({ call: e.call, sleep: async (ms) => { slept += ms; }, now: () => slept, pollMs: 1000 }, () => {});
    r2.feed(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "task_result", arguments: { task: "bot:5:s_luna", wait_seconds: 9999 } } })}\n`);
    await r2.idle();
    expect(slept).toBe(50_000);
    void r;
  });
  test("ask_bot refusals: unknown bot, a bot the engine refuses (asleep), empty arguments", async () => {
    const e = engine({ sendError: new Error("Kai is asleep: wake it first") });
    const r = rig(e);
    call(r, 1, "ask_bot", { bot: "nobody", message: "hi" });
    call(r, 2, "ask_bot", { bot: "kai", message: "hi" });
    call(r, 3, "ask_bot", { bot: "luna" });
    await r.server.idle();
    expect(r.byId(1).result.isError).toBe(true);
    expect(r.text(r.byId(1))).toContain("no bot nobody");
    expect(r.byId(2).result.isError).toBe(true);
    expect(r.text(r.byId(2))).toContain("Kai is asleep");
    expect(r.byId(3).result.isError).toBe(true);
  });
  test("a bad task id or an unknown task is a tool error; an unknown tool is a protocol error", async () => {
    const r = rig(engine());
    call(r, 1, "task_status", { task: "nonsense" });
    call(r, 2, "task_result", { task: "agent:ghost" });
    call(r, 3, "no_such_tool", {});
    call(r, 4, "task_status", {});
    await r.server.idle();
    expect(r.byId(1).result.isError).toBe(true);
    expect(r.text(r.byId(1))).toContain("isn't a task id");
    expect(r.byId(2).result.isError).toBe(true);
    expect(r.byId(3).error.code).toBe(-32602);
    expect(r.byId(4).result.isError).toBe(true);
  });
  test("a task waiting on a card says so, is not an error, and keeps waiting", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting", needsYou: { cards: 1, questions: 0 } } } });
    const r = rig(e);
    call(r, 1, "task_status", { task: "bot:5:s_luna" });
    call(r, 2, "task_result", { task: "bot:5:s_luna", wait_seconds: 2 });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("waiting for you in MOSS");
    expect(r.byId(2).result.isError).toBe(false);
    expect(r.text(r.byId(2))).toContain("waiting for you in MOSS: 1 card");
    expect(e.calls.filter(([m]) => m === "session.get").length).toBeGreaterThan(2);
  });
  test("send_followup during a running turn: task_result waits for the turn that took it, not the earlier turn's text", async () => {
    const logs = { agent_1: [started(1), said(2, "first turn text"), user(5)] as Ev[] };
    const e = engine({ logs, views: { agent_1: { status: "idle" } } });
    const r = rig(e, { sleep: async () => { if (logs.agent_1.length === 3) logs.agent_1.push(ended(6), started(7), said(8, "tests added"), ended(9)); } });
    call(r, 1, "task_result", { task: "follow:5:agent_1", wait_seconds: 30 });
    await r.server.idle();
    expect(r.text(r.byId(1))).toBe("tests added");
  });
  test("a task whose message never reaches this environment's copy ends in a clear error", async () => {
    const e = engine({ logs: { s_luna: [user(1), started(2), said(3, "old"), ended(4)] }, views: { s_luna: {} } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "bot:5:s_luna", wait_seconds: 50 });
    await r.server.idle();
    expect(r.byId(1).result.isError).toBe(true);
    expect(r.text(r.byId(1))).toContain("30 seconds");
  });
  test("start_coding_task lets a Windows path and ~/x through to the folder tree", async () => {
    const e = engine();
    const r = rig(e, { home: "/Users/p" });
    call(r, 1, "start_coding_task", { agent: "claude", folder: "~/code/app", prompt: "do it", computer: "Mac" });
    call(r, 2, "start_coding_task", { agent: "claude", folder: "C:\\Users\\me\\app", prompt: "do it", computer: "Mac" });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("Started task");
    expect(e.calls.filter(([m]) => m === "agent.start")[0]![1]).toMatchObject({ root: "home/Mac/code/app" });
    // On a Mac's path rules a drive path is not inside the home: treeRootOf says so, rather than the server refusing it first.
    expect(r.text(r.byId(2))).toContain("isn't inside your home folder");
  });
  test.skipIf(process.platform !== "win32")("start_coding_task takes a Windows path inside the home", async () => {
    const e = engine();
    const r = rig(e, { home: "C:\\Users\\me" });
    call(r, 1, "start_coding_task", { agent: "claude", folder: "C:\\Users\\me\\app", prompt: "do it", computer: "Pc" });
    await r.server.idle();
    expect(e.calls.filter(([m]) => m === "agent.start")[0]![1]).toMatchObject({ root: "home/Pc/app" });
  });
  test("an empty batch is an Invalid Request", async () => {
    const r = rig(engine());
    r.server.feed("[]\n");
    await r.server.idle();
    expect(r.out[0]).toMatchObject({ id: null, error: { code: -32600 } });
  });
  test("a failed or cancelled turn is an error with its reason", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6), ended(7, "aborted")] }, views: { s_luna: {} } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "bot:5:s_luna" });
    await r.server.idle();
    expect(r.byId(1).result.isError).toBe(true);
    expect(r.text(r.byId(1))).toContain("cancelled");
  });
  test("start_coding_task: a tree path or an absolute folder with an environment; refusals", async () => {
    const e = engine();
    const r = rig(e, { home: "/Users/p" });
    call(r, 1, "start_coding_task", { agent: "claude", folder: "home/Mac/proj", prompt: "do it", model: "opus" });
    call(r, 2, "start_coding_task", { agent: "claude", folder: "/Users/p/code/app", prompt: "do it", computer: "Mac" });
    call(r, 3, "start_coding_task", { agent: "claude", folder: "/Users/p/code/app", prompt: "do it" });
    call(r, 4, "start_coding_task", { agent: "claude", folder: "relative/dir", prompt: "do it", computer: "Mac" });
    call(r, 5, "start_coding_task", { agent: "claude", folder: "/etc", prompt: "do it", computer: "Mac" });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("Started task agent:agent_1");
    const starts = e.calls.filter(([m]) => m === "agent.start").map(([, p]) => p);
    expect(starts[0]).toMatchObject({ backend: "claude", computer: "Mac", root: "home/Mac/proj", prompt: "do it", model: "opus" });
    expect(starts[1]).toMatchObject({ computer: "Mac", root: "home/Mac/code/app" });
    expect(r.byId(3).result.isError).toBe(true);
    expect(r.text(r.byId(3))).toContain("Name the environment");
    expect(r.byId(4).result.isError).toBe(true);
    expect(r.byId(5).result.isError).toBe(true);
    expect(starts).toHaveLength(2);
  });
  test("an agent task reads its first turn; a followup returns a new task read from that message on", async () => {
    const log: Ev[] = [started(1), said(2, "part one "), said(3, "part two"), ended(4), user(5), started(6), said(7, "more "), said(8, "text"), ended(9)];
    const e = engine({ logs: { agent_1: log }, views: { agent_1: {} } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "agent:agent_1" });
    call(r, 2, "send_followup", { task: "agent:agent_1", message: "and then?" });
    call(r, 3, "task_result", { task: "follow:5:agent_1" });
    call(r, 4, "send_followup", { task: "bot:5:s_luna", message: "again" });
    await r.server.idle();
    expect(r.text(r.byId(1))).toBe("part one part two");
    expect(r.text(r.byId(2))).toContain("follow:5:agent_1");
    expect(r.text(r.byId(3))).toBe("more text");
    expect(r.text(r.byId(4))).toContain("bot:5:s_luna");
  });
  test("cancel_task interrupts a running task and leaves an ended one", async () => {
    const e = engine({
      logs: { s_luna: [user(5), started(6)], s_kai: botDone }, views: { s_luna: { status: "prompting" }, s_kai: {} },
    });
    const r = rig(e);
    call(r, 1, "cancel_task", { task: "bot:5:s_luna" });
    call(r, 2, "cancel_task", { task: "bot:5:s_kai" });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("Asked task");
    expect(r.text(r.byId(2))).toContain("already ended");
    expect(e.calls.filter(([m]) => m === "session.interrupt")).toEqual([["session.interrupt", { id: "s_luna" }]]);
  });
});

describe("the verdict cache", () => {
  test("a finished task is read from the log once", async () => {
    const e = engine({ logs: { s_luna: botDone }, views: { s_luna: {} } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "bot:5:s_luna" });
    await r.server.idle();
    const reads = e.calls.length;
    call(r, 2, "task_result", { task: "bot:5:s_luna" });
    call(r, 3, "task_status", { task: "bot:5:s_luna" });
    await r.server.idle();
    expect(e.calls.length).toBe(reads);
    expect(r.text(r.byId(2))).toBe("Hello there");
  });
  test("a running task is not cached", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const r = rig(e);
    call(r, 1, "task_status", { task: "bot:5:s_luna" });
    await r.server.idle();
    e.logs["s_luna"] = botDone;
    call(r, 2, "task_status", { task: "bot:5:s_luna" });
    await r.server.idle();
    expect(r.text(r.byId(1))).toContain("running");
    expect(r.text(r.byId(2))).toContain("done");
  });
});

describe("progress and cancellation", () => {
  test("progress notifications go to the request's token, increasing", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const r = rig(e);
    call(r, 1, "ask_bot", { bot: "luna", message: "hi", wait_seconds: 12 }, { progressToken: "tok" });
    await r.server.idle();
    const prog = r.out.filter((m) => m.method === "notifications/progress");
    expect(prog.length).toBeGreaterThanOrEqual(3);
    expect(prog.every((m) => m.params.progressToken === "tok")).toBe(true);
    expect(prog.map((m) => m.params.progress)).toEqual(prog.map((_, i) => i + 1));
    expect(prog.map((m) => m.params.message)).toContain("the bot is working");
    expect(prog.map((m) => m.params.message)).toContain("still working");
  });
  test("a waiting card is announced in progress", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting", needsYou: { cards: 0, questions: 1 } } } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "bot:5:s_luna", wait_seconds: 1 }, { progressToken: 7 });
    await r.server.idle();
    expect(r.out.some((m) => m.method === "notifications/progress" && m.params.message === "waiting for you in MOSS")).toBe(true);
  });
  test("no progress without a token", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const r = rig(e);
    call(r, 1, "task_result", { task: "bot:5:s_luna", wait_seconds: 3 });
    await r.server.idle();
    expect(r.out.filter((m) => m.method === "notifications/progress")).toHaveLength(0);
  });
  test("notifications/cancelled ends a waiting call with no answer, and never interrupts the MOSS task", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    const out: any[] = [];
    const server = createMcpServer({ call: e.call, sleep: () => gate, pollMs: 1000 }, (l) => out.push(JSON.parse(l)));
    const feed = (m: unknown) => server.feed(`${JSON.stringify({ jsonrpc: "2.0", ...(m as object) })}\n`);
    feed({ id: 41, method: "tools/call", params: { name: "task_result", arguments: { task: "bot:5:s_luna", wait_seconds: 50 } } });
    await new Promise((r) => setTimeout(r, 20));
    feed({ method: "notifications/cancelled", params: { requestId: 41 } });
    await server.idle();
    release();
    expect(out.find((m) => m.id === 41)).toBeUndefined();
    expect(e.calls.some(([m]) => m === "session.interrupt")).toBe(false);
  });
});

describe("the engine is down", () => {
  test("the handshake and the tool list still answer; a tool says to open MOSS", async () => {
    const e = engine({ down: true });
    const r = rig(e);
    r.send({ id: 1, method: "initialize", params: { protocolVersion: LEGACY_VERSIONS[0] } });
    r.send({ id: 2, method: "tools/list" });
    call(r, 3, "list_bots", {});
    call(r, 4, "ask_bot", { bot: "luna", message: "hi" });
    call(r, 5, "task_status", { task: "agent:x" });
    await r.server.idle();
    expect(r.byId(1).result.serverInfo.name).toBe("moss");
    expect(r.byId(2).result.tools).toHaveLength(8);
    for (const id of [3, 4, 5]) {
      expect(r.byId(id).result.isError).toBe(true);
      expect(r.text(r.byId(id))).toBe(ENGINE_DOWN);
    }
    expect(ENGINE_DOWN).toBe("MOSS isn't running on this environment: open MOSS, then try again");
  });
});

describe("usage", () => {
  test("names each app's place and the command", () => {
    const u = mcpServeUsage("/Apps/moss-core");
    for (const s of ["claude_desktop_config.json", "claude mcp add --transport stdio moss -- /Apps/moss-core mcp serve", ".cursor/mcp.json", "[mcp_servers.moss]", "mcp.json"]) expect(u).toContain(s);
  });
});
