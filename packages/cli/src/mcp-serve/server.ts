// `moss mcp serve`: MOSS as an MCP server over stdio, so another app on this computer can hand work to a bot or a
// coding agent. Hand-rolled like the bridge (no MCP package): newline-delimited JSON-RPC in, the same out. The work
// itself is the task module (../task), reached by `call` (a v1 `cli` connection per request, the person's own token), so
// this file adds no access rule of its own.
//
// Handshakes: legacy `initialize` (2025-11-25 back to 2024-11-05) and the 2026-07-28 stateless era (`server/discover`;
// a request that names its version in `_meta` is served with no `initialize`). The MCP tasks extension is NOT served:
// its wire shapes (CreateTaskResult, tasks/update) are still moving and no client we can check uses them; the same use is
// covered by `ask_bot` / `task_result` waiting up to `wait_seconds` and answering with a task id to come back to.
import { homedir } from "node:os";
import { TERMINAL_STATES, TaskError, botTaskId, cancelTask, followTaskId, parseTaskId, startAgentTask, startBotTask, taskInfo, type ArrivalClock, type Call, type TaskInfo, type TaskDeps } from "../task/core";

export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const MODERN_VERSION = "2026-07-28";
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const MAX_WAIT_SECONDS = 50;
const DEFAULT_ASK_WAIT_SECONDS = 30;
const MAX_TEXT = 100_000;
const CACHE_MAX = 200;
const PROGRESS_EVERY_MS = 5_000;

export const ENGINE_DOWN = "MOSS isn't running on this environment: open MOSS, then try again";

const INSTRUCTIONS = "MOSS runs bots and coding agents on this person's environments. list_bots / list_agents show who is there. ask_bot sends a message to a bot and waits briefly for its reply. start_coding_task hands a job to a coding agent in a folder. A reply that is not ready yet comes back as a task id: call task_result with it (it can wait up to 50 seconds per call). Work that needs the person to answer a card waits for them in MOSS; you cannot answer it.";

interface Tool { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }

const str = (description: string) => ({ type: "string", description });
const waitProp = (d: string) => ({ type: "number", minimum: 0, maximum: MAX_WAIT_SECONDS, description: d });

export const TOOLS: readonly Tool[] = [
  {
    name: "list_bots",
    description: "Lists the person's MOSS bots: name, id, model, and whether each is idle, thinking, asleep or paused.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_agents",
    description: "Lists the coding agents MOSS can start (id, name), the environments each is installed on, and the models it offers when known. Use an id and an environment with start_coding_task.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "ask_bot",
    description: "Sends a message to a bot's main conversation and waits for its reply. If the bot is still working when wait_seconds ends, returns a task id: call task_result with it.",
    inputSchema: {
      type: "object",
      properties: { bot: str("The bot's name or id (see list_bots)."), message: str("What to say to the bot."), wait_seconds: waitProp(`Seconds to wait for the reply, 0 to ${MAX_WAIT_SECONDS} (default ${DEFAULT_ASK_WAIT_SECONDS}).`) },
      required: ["bot", "message"], additionalProperties: false,
    },
  },
  {
    name: "start_coding_task",
    description: "Starts a coding agent in a folder with a prompt and returns a task id right away. Read the outcome with task_result.",
    inputSchema: {
      type: "object",
      properties: {
        agent: str("The coding agent's id (see list_agents)."),
        folder: str("Where it works: an absolute folder on the environment, or a MOSS folder path like home/<Environment>/projects/app."),
        prompt: str("The job, in full: the agent has no other context."),
        computer: str("The environment to run on (see list_agents). Needed for an absolute folder path."),
        model: str("A model id the agent offers (optional)."),
        effort: str("Effort level the model offers (optional)."),
      },
      required: ["agent", "folder", "prompt"], additionalProperties: false,
    },
  },
  {
    name: "task_status",
    description: "Says what state a task is in: running, waiting for the person in MOSS, done, failed or cancelled. Does not wait.",
    inputSchema: { type: "object", properties: { task: str("A task id from ask_bot, start_coding_task or send_followup.") }, required: ["task"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "task_result",
    description: "Returns the reply of a finished task. If it is still going, waits up to wait_seconds, then says it is still working.",
    inputSchema: {
      type: "object",
      properties: { task: str("A task id."), wait_seconds: waitProp(`Seconds to wait, 0 to ${MAX_WAIT_SECONDS} (default 0).`) },
      required: ["task"], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "send_followup",
    description: "Sends another message into a task's conversation (the bot, or the coding agent's session) and returns a new task id for the reply.",
    inputSchema: { type: "object", properties: { task: str("The task id of the conversation."), message: str("What to say next.") }, required: ["task", "message"], additionalProperties: false },
  },
  {
    name: "cancel_task",
    description: "Stops what a task is doing now (interrupts its session's current step). A task that already ended is left as it is.",
    inputSchema: { type: "object", properties: { task: str("The task id to stop.") }, required: ["task"], additionalProperties: false },
  },
];

export interface McpServeDeps {
  call: Call;
  /** Diagnostics (stderr). */
  log?(line: string): void;
  version?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  /** Which computer a local absolute folder is on when the call names none (MOSS_COMPUTER). */
  computer?: string;
  home?: string;
}

export interface McpServer {
  /** Bytes or text from the client (stdin). */
  feed(chunk: Uint8Array | string): void;
  /** The client closed stdin: a last line without its newline is read; what is in flight still answers. */
  close(): void;
  /** Cancels every call that waits (the process is going). */
  abortAll(): void;
  /** Resolves when every request in flight has answered. */
  idle(): Promise<void>;
}

class Aborted extends Error {}
type Json = Record<string, unknown>;
type Toolresult = { content: { type: "text"; text: string }[]; isError: boolean };
const reply = (text: string, isError = false): Toolresult => ({ content: [{ type: "text", text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[cut: ${text.length - MAX_TEXT} more characters]` : text }], isError });

class RpcFail extends Error { constructor(readonly code: number, message: string, readonly data?: unknown) { super(message); } }

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const clampWait = (v: unknown, dflt: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(MAX_WAIT_SECONDS, Math.max(0, v)) : dflt);

function errorSentence(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  if (/MOSS isn't running on this environment/.test(m)) return ENGINE_DOWN;
  const first = m.trim().split("\n")[0] ?? "";
  return (first || "something went wrong").slice(0, 400);
}

function waitingLine(i: TaskInfo): string {
  const w = i.waitingFor;
  const what = w ? [w.cards > 0 ? `${w.cards} card${w.cards === 1 ? "" : "s"}` : "", w.questions > 0 ? `${w.questions} question${w.questions === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ") : "a card";
  return `waiting for you in MOSS: ${what} must be answered in MOSS (or on your phone) before it goes on; this server cannot answer it`;
}

export function createMcpServer(deps: McpServeDeps, write: (line: string) => void): McpServer {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const td: TaskDeps = { call: deps.call, ...(deps.now ? { now: deps.now } : {}) };
  const inflight = new Map<string, AbortController>();
  /** `1` and `"1"` are different request ids: the slot keeps the type. */
  const slot = (id: string | number): string => `${typeof id}:${id}`;
  const pending = new Set<Promise<void>>();
  /** A task's terminal verdict, kept for this process: a repeated task_result must not read the whole log again. */
  const verdicts = new Map<string, TaskInfo>();
  /** When each task's sent message was first missing from the local copy of its conversation (see ARRIVAL_WAIT_MS). */
  const arrivals = new Map<string, ArrivalClock>();
  let buffer = "";
  const decoder = new TextDecoder();

  const send = (m: Json): void => { try { write(JSON.stringify({ jsonrpc: "2.0", ...m })); } catch { /* stdout is gone */ } };

  async function readTask(task: string): Promise<TaskInfo> {
    const hit = verdicts.get(task);
    if (hit) return hit;
    let arrival = arrivals.get(task);
    if (!arrival) { arrival = {}; arrivals.set(task, arrival); if (arrivals.size > CACHE_MAX) arrivals.delete(arrivals.keys().next().value as string); }
    const i = await taskInfo(td, task, { withText: true, arrival });
    if (TERMINAL_STATES.includes(i.state)) {
      verdicts.set(task, i);
      if (verdicts.size > CACHE_MAX) verdicts.delete(verdicts.keys().next().value as string);
    }
    return i;
  }

  function sleeper(signal: AbortSignal): (ms: number) => Promise<void> {
    return (ms) => new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Aborted());
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => { if (timer) clearTimeout(timer); reject(new Aborted()); };
      signal.addEventListener("abort", onAbort, { once: true });
      const done = () => { signal.removeEventListener("abort", onAbort); resolve(); };
      if (deps.sleep) void deps.sleep(ms).then(done, reject);
      else timer = setTimeout(done, ms);
    });
  }

  interface Ctx { signal: AbortSignal; progress(message: string): void }

  /** Reads the task until it ends or `seconds` pass; a waiting card is reported and waited on. */
  async function waitFor(task: string, seconds: number, ctx: Ctx): Promise<TaskInfo & { timedOut?: true }> {
    const sleep = sleeper(ctx.signal);
    const deadline = now() + seconds * 1000;
    let seen: string | undefined;
    let lastProgress = now();
    for (;;) {
      if (ctx.signal.aborted) throw new Aborted();
      const i = await readTask(task);
      if (i.state !== seen) {
        seen = i.state;
        lastProgress = now();
        if (i.state === "running") ctx.progress("the bot is working");
        else if (i.state === "waiting_for_you") ctx.progress("waiting for you in MOSS");
      } else if (now() - lastProgress >= PROGRESS_EVERY_MS && !TERMINAL_STATES.includes(i.state)) {
        lastProgress = now();
        ctx.progress(i.state === "waiting_for_you" ? "still waiting for you in MOSS" : "still working");
      }
      if (TERMINAL_STATES.includes(i.state)) return i;
      const left = deadline - now();
      if (left <= 0) return { ...i, timedOut: true };
      await sleep(Math.min(deps.pollMs ?? 1500, left));
    }
  }

  function describeTask(i: TaskInfo & { timedOut?: true }, o: { waited: boolean }): Toolresult {
    switch (i.state) {
      case "done": return reply(i.text ? i.text : `Task ${i.task} finished without any text.`);
      case "failed": return reply(`Task ${i.task} failed${i.reason ? `: ${i.reason}` : ""}${i.text ? `\nIt had said: ${i.text}` : ""}`, true);
      case "cancelled": return reply(`Task ${i.task} was cancelled${i.reason ? `: ${i.reason}` : ""}${i.text ? `\nIt had said: ${i.text}` : ""}`, true);
      case "waiting_for_you": return reply(`Task ${i.task} is ${waitingLine(i)}. Call task_result with this task later.`);
      default: return reply(`Still working: task ${i.task}${o.waited ? " did not finish in the time given" : ""}. Call task_result with this task to get the reply.`);
    }
  }

  const need = (args: Json, name: string): string | undefined => (typeof args[name] === "string" && (args[name] as string).trim() !== "" ? (args[name] as string) : undefined);

  async function callTool(name: string, args: Json, ctx: Ctx): Promise<Toolresult> {
    switch (name) {
      case "list_bots": {
        const r = (await deps.call("bot.list", {})) as { bots?: { id: string; name: string; model?: string; state?: string }[] };
        const bots = r.bots ?? [];
        if (bots.length === 0) return reply("There are no bots yet.");
        return reply(bots.map((b) => `${b.name} (id: ${b.id}) - ${b.state === "asleep" ? "asleep" : b.state ?? "idle"}${b.model ? `, model ${b.model}` : ""}`).join("\n"));
      }
      case "list_agents": {
        const r = (await deps.call("agent.backends", {})) as { backends?: { id: string; name: string; userStartable?: boolean; computers?: { computer: string; installed: boolean; version?: string }[] }[] };
        const backends = (r.backends ?? []).filter((b) => b.userStartable !== false);
        if (backends.length === 0) return reply("No coding agents are available.");
        const computers = [...new Set(backends.flatMap((b) => (b.computers ?? []).map((c) => c.computer)))];
        const options = await Promise.allSettled(backends.map(async (b) => {
          const on = b.computers?.find((c) => c.installed)?.computer;
          return (await deps.call("agent.options", { backend: b.id, ...(on ? { computer: on } : {}) })) as { models?: { id: string }[] };
        }));
        const lines = backends.map((b, k) => {
          const here = (b.computers ?? []).filter((c) => c.installed).map((c) => c.computer);
          const o = options[k];
          const models = o?.status === "fulfilled" ? (o.value.models ?? []).slice(0, 8).map((m) => m.id) : [];
          return `${b.id} (${b.name}) - installed on: ${here.length > 0 ? here.join(", ") : "no environment"}${models.length > 0 ? `; models: ${models.join(", ")}` : ""}`;
        });
        return reply(`Environments: ${computers.length > 0 ? computers.join(", ") : "none"}\n${lines.join("\n")}`);
      }
      case "ask_bot": {
        const bot = need(args, "bot");
        const message = need(args, "message");
        if (!bot || !message) return reply("ask_bot needs a bot (name or id) and a message.", true);
        const started = await startBotTask(td, { bot, text: message });
        ctx.progress(`sent to ${started.bot.name}`);
        const i = await waitFor(started.task, clampWait(args["wait_seconds"], DEFAULT_ASK_WAIT_SECONDS), ctx);
        return describeTask(i, { waited: true });
      }
      case "start_coding_task": {
        const agent = need(args, "agent");
        const folder = need(args, "folder");
        const prompt = need(args, "prompt");
        if (!agent || !folder || !prompt) return reply("start_coding_task needs an agent, a folder and a prompt.", true);
        const computer = typeof args["computer"] === "string" && args["computer"] ? (args["computer"] as string) : deps.computer;
        // An absolute path of either OS or `~/x` is let through to `treeRootOf`, which says whether it is inside the home; a
        // relative one has no cwd to mean anything against.
        const tree = /^(home|bots)\//.test(folder);
        const tilde = /^~(?=[\\/]|$)/.test(folder);
        if (!tree && !tilde && !folder.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(folder)) return reply("folder must be an absolute path on the environment, or a MOSS folder path like home/<Environment>/projects/app.", true);
        if (!tree && !computer) return reply("Name the environment with the environment argument (list_agents shows them), or give the folder as home/<Environment>/...", true);
        const home = deps.home ?? homedir();
        const r = await startAgentTask(td, {
          backend: agent, folder: tilde ? `${home}${folder.slice(1)}` : folder, prompt, cwd: "/", ...(deps.home ? { home: deps.home } : {}),
          ...(computer ? { computer } : {}),
          ...(need(args, "model") ? { model: need(args, "model")! } : {}), ...(need(args, "effort") ? { effort: need(args, "effort")! } : {}),
        });
        return reply(`Started task ${r.task} (${r.backend}) in ${r.root}. Call task_result with this task (wait_seconds up to ${MAX_WAIT_SECONDS}) to get the outcome.`);
      }
      case "task_status": {
        const task = need(args, "task");
        if (!task) return reply("task_status needs a task id.", true);
        const i = await readTask(task);
        const s = i.state === "waiting_for_you" ? waitingLine(i) : i.state === "failed" || i.state === "cancelled" ? `${i.state}${i.reason ? `: ${i.reason}` : ""}` : i.state;
        return reply(`Task ${task}: ${s}.`);
      }
      case "task_result": {
        const task = need(args, "task");
        if (!task) return reply("task_result needs a task id.", true);
        const seconds = clampWait(args["wait_seconds"], 0);
        const i = await waitFor(task, seconds, ctx);
        return describeTask(i, { waited: seconds > 0 });
      }
      case "send_followup": {
        const task = need(args, "task");
        const message = need(args, "message");
        if (!task || !message) return reply("send_followup needs a task id and a message.", true);
        const p = parseTaskId(task);
        const sent = (await deps.call("session.send", { id: p.session, message: { text: message, clientMessageId: `task-${crypto.randomUUID()}` } })) as { seq: number };
        const next = p.kind === "bot" ? botTaskId(p.session, sent.seq) : followTaskId(p.session, sent.seq);
        return reply(`Sent. The reply is task ${next}: call task_result with it.`);
      }
      case "cancel_task": {
        const task = need(args, "task");
        if (!task) return reply("cancel_task needs a task id.", true);
        const c = await cancelTask(td, task);
        verdicts.delete(task);
        return reply(c.cancelled ? `Asked task ${task} to stop.` : `Task ${task} had already ended (${c.state}).`);
      }
      default:
        throw new RpcFail(-32602, `unknown tool ${name.slice(0, 60)}`);
    }
  }

  function serverInfo(): Json { return { name: "moss", version: deps.version ?? "0.0.0" }; }

  async function handle(method: string, params: Json, id: string | number): Promise<unknown> {
    const meta = isObj(params["_meta"]) ? (params["_meta"] as Json) : undefined;
    const modern = meta !== undefined && typeof meta[META_VERSION] === "string";
    if (modern && meta![META_VERSION] !== MODERN_VERSION) {
      throw new RpcFail(-32022, "Unsupported protocol version", { supported: [MODERN_VERSION, ...LEGACY_VERSIONS], requested: meta![META_VERSION] });
    }
    const done = (r: Json): Json => (modern ? { resultType: "complete", ...r } : r);
    switch (method) {
      case "initialize": {
        const asked = typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : undefined;
        const protocolVersion = asked && (LEGACY_VERSIONS as readonly string[]).includes(asked) ? asked : LEGACY_VERSIONS[0];
        return { protocolVersion, capabilities: { tools: {} }, serverInfo: serverInfo(), instructions: INSTRUCTIONS };
      }
      case "server/discover":
        return { resultType: "complete", supportedVersions: [MODERN_VERSION], capabilities: { tools: {} }, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo() }, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: "public" };
      case "ping": return done({});
      case "tools/list": return done({ tools: TOOLS });
      case "resources/list": return done({ resources: [] });
      case "resources/templates/list": return done({ resourceTemplates: [] });
      case "prompts/list": return done({ prompts: [] });
      case "tools/call": {
        const name = params["name"];
        if (typeof name !== "string") throw new RpcFail(-32602, "tools/call needs a tool name");
        if (!TOOLS.some((t) => t.name === name)) throw new RpcFail(-32602, `unknown tool ${name.slice(0, 60)}`);
        const args = params["arguments"] === undefined ? {} : params["arguments"];
        if (!isObj(args)) throw new RpcFail(-32602, "arguments must be an object");
        const token = meta?.["progressToken"];
        const ac = new AbortController();
        inflight.set(slot(id), ac);
        let counter = 0;
        const ctx: Ctx = {
          signal: ac.signal,
          progress: (message) => {
            if (typeof token === "string" || typeof token === "number") send({ method: "notifications/progress", params: { progressToken: token, progress: ++counter, message } });
          },
        };
        try {
          return done(await callTool(name, args, ctx) as unknown as Json);
        } catch (err) {
          if (err instanceof Aborted || ac.signal.aborted) throw new Aborted();
          if (err instanceof RpcFail) throw err;
          if (err instanceof TaskError) return done(reply(errorSentence(err), true) as unknown as Json);
          return done(reply(errorSentence(err), true) as unknown as Json);
        } finally {
          inflight.delete(slot(id));
        }
      }
      default:
        throw new RpcFail(-32601, `moss doesn't serve ${method.slice(0, 60)}`);
    }
  }

  async function onMessage(msg: unknown): Promise<Json | undefined> {
    if (!isObj(msg) || typeof msg["method"] !== "string") {
      if (isObj(msg) && ("result" in msg || "error" in msg)) return undefined; // a reply to nothing we asked
      return { id: isObj(msg) && (typeof msg["id"] === "string" || typeof msg["id"] === "number") ? msg["id"] : null, error: { code: -32600, message: "not a JSON-RPC request" } };
    }
    const method = msg["method"] as string;
    const id = msg["id"];
    const params = isObj(msg["params"]) ? (msg["params"] as Json) : {};
    if (id === undefined || id === null) {
      if (method === "notifications/cancelled") {
        const rid = params["requestId"];
        if (typeof rid === "string" || typeof rid === "number") inflight.get(slot(rid))?.abort();
      }
      return undefined;
    }
    if (typeof id !== "string" && typeof id !== "number") return { id: null, error: { code: -32600, message: "a request's id is a string or a number" } };
    try {
      return { id, result: await handle(method, params, id) };
    } catch (err) {
      if (err instanceof Aborted) return undefined; // the client cancelled it: no answer
      if (err instanceof RpcFail) return { id, error: { code: err.code, message: err.message, ...(err.data === undefined ? {} : { data: err.data }) } };
      log(`moss mcp serve: ${errorSentence(err)}`);
      return { id, error: { code: -32603, message: errorSentence(err) } };
    }
  }

  function line(text: string): void {
    if (text.trim() === "") return;
    let msg: unknown;
    try { msg = JSON.parse(text); } catch { send({ id: null, error: { code: -32700, message: "parse error" } }); return; }
    const p = (async () => {
      if (Array.isArray(msg)) {
        if (msg.length === 0) { send({ id: null, error: { code: -32600, message: "an empty batch" } }); return; }
        const out = (await Promise.all(msg.map(onMessage))).filter((r): r is Json => r !== undefined).map((r) => ({ jsonrpc: "2.0", ...r }));
        if (out.length > 0) write(JSON.stringify(out));
        return;
      }
      const r = await onMessage(msg);
      if (r) send(r);
    })().catch((err) => log(`moss mcp serve: ${errorSentence(err)}`));
    pending.add(p);
    void p.finally(() => pending.delete(p));
  }

  return {
    feed(chunk) {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const l = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        line(l);
      }
    },
    close() {
      if (buffer.trim() !== "") { const l = buffer; buffer = ""; line(l); }
    },
    abortAll() {
      for (const ac of inflight.values()) ac.abort();
    },
    async idle() { while (pending.size > 0) await Promise.allSettled([...pending]); },
  };
}
