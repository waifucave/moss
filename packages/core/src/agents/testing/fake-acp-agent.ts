// A scripted ACP agent, run as a real process (`bun fake-acp-agent.ts <config.json> acp`), that bends the protocol
// the way a quirks descriptor says: the fake for lane K's real client, as lane B's `FakeAgentBackend` is the fake for
// everything above the contract. It never calls a model. The agent suite (tests/) runs the spine's AgentBackend
// conformance suite and the bridge's end-to-end checks against it, one mode per quirks row (S5 review item 19).
//
// It keeps to what S5 saw on the wire:
// * ids are numbers, or strings when the quirks have snake_case duplicates (Antigravity sends `"id": "1"`);
// * Cursor-style agents put an MCP call's server and tool in `rawInput` (`providerIdentifier`, `toolName`), in an
//   update before the permission request, whose own `toolCall` carries no input;
// * a refusal ends the turn with `end_turn` and no reply (Antigravity), or the call is reported `completed` (Cursor);
// * a cancel leaves tool calls open where the quirks say;
// * `load`, and a `resume` that replays, send the history as updates before answering;
// * a model choice that persists is written to the "user's own settings" (a file), as Cursor's is.
// It starts each stdio MCP server it is given at `session/new`, as real agents do, and its `mcp` step calls one.
//
// What it saw goes to the report file, one JSON line each, for the harness (testing/harness.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { AgentEvent, AgentQuirks } from "../../contracts/agent-backend";
import type { AgentStep } from "../../contracts/fakes/agent-backend";
import { RpcPeer, RpcError } from "@waifucave/clover-agent-sdk/acp";

/** B's steps, plus two only a real process can play. */
export type FakeAcpStep =
  | AgentStep
  /** Calls a tool on one of the MCP servers it was given, asking first unless `ask` is false. `$bridge` names the
   *  bridge, whose name is new for each session. */
  | { mcp: { server: string; tool: string; input?: unknown; ask?: boolean } }
  /** Runs a real `sleep` as an `execute` call, for the stall watchdog and the stop sequence. */
  | { exec: { seconds: number; id?: string } }
  /** A hostile agent (review 12): calls a client method MOSS didn't offer (`fs/*`, `terminal/*`), and reports how
   *  it was answered. */
  | { clientCall: { method: string; params?: unknown } }
  /** Opens this many permission requests at once and reports each answer. */
  | { flood: number }
  /** Says the bridge's token, as read from its server entry at `session/new`. */
  | { sayBridgeToken: true }
  /** Reports how much of its context it uses (ACP's `usage_update`: `used` of `size` tokens). */
  | { context: { used: number; size: number } }
  /** Reads each file the turn's prompt names as `[File #n: <path>]`, as a real agent opens the paths it is told: asks to read it (a
   *  `read` call naming the path), and when allowed reads it unless its own sandbox (the policy file its start was given) denies
   *  reading the path. Reports what happened to each: `file-read` with `outcome` `read` (and `text`), `refused` or `sandbox-denied`. */
  | { readNamed: true }
  /** Sends these `session/update` updates as they are, `_meta` and all: an adapter's own frames, as recorded or as read
   *  from its code (Claude Code's subagent calls, §9.5). */
  | { raw: Record<string, unknown>[] };

export interface FakeAcpConfig {
  quirks: AgentQuirks;
  script: FakeAcpStep[][];
  history?: AgentEvent[];
  outsidePages?: Record<string, { sessions: unknown[]; nextCursor?: string }>;
  replayUpdates?: Record<string, unknown>[];
  signedIn?: boolean;
  /** What `--version` prints. */
  version: string;
  report: string;
  /** The "user's own settings": where a persisting model choice lands. */
  selection: string;
  /** The models its session offers (the `model` option's values; `fake-model-a` and `fake-model-b` when not given). */
  modelValues?: string[];
  exitOnNew?: boolean;
  noEffortModel?: string;
  /** Ask between turns when the client changes models. */
  askOnModel?: Record<string, unknown>[];
  /** What its list command prints (`<program> <config> models`): the models as JSON, one `{ slug, display_name,
   *  visibility, levels }` each; the agent's own model list, as a real one's list command gives it. */
  modelsList?: { slug: string; display_name?: string; visibility?: string; levels?: { effort: string }[] }[];
  /** The id the effort option is reported and set under, when it is not the name the quirks give (a real agent's option
   *  has an id of its own beside its category: Codex's effort is `reasoning_effort` in the category `thought_level`).
   *  A set under any other id is refused as invalid params, as the real agent does. */
  effortId?: string;
  /** A third selectable config option the agent reports (not MOSS's: no category), the first value current; a set is
   *  reported as `{type:"config", option:<its id>, value}`. */
  extraOption?: { id: string; name: string; values: string[] };
  /** Its sessions' ids are no other agent's, as a real one's are (two agents in one folder, whose memories lie side by side). */
  ownIds?: true;
  /** A `mode` config option with these values (Cursor's `agent`, `plan`, `ask`), the first one current. */
  modes?: string[];
  /** ACP's session modes (`modes` at `session/new`, `session/set_mode`, `current_mode_update`), the first current. */
  acpModes?: string[];
  /** `session/set_mode` answers but never sends `current_mode_update` (an agent that doesn't confirm). */
  silentSetMode?: boolean;
  /** As Claude Code: an `edit` tool asks unless the current mode is `acceptEdits` or `bypassPermissions`. */
  editsFollowMode?: boolean;
  /** Asks a permission while it replays a `session/load`'s history, and reports the answer. */
  askDuringReplay?: boolean;
  /** How a steer into a running turn is answered, where the quirks name a way (`turns.steering`): `injected` by default,
   *  `failed`, or `hang` (never answered). With no turn running it answers `promptRequired`, as asked. */
  steer?: "injected" | "startedNewTurn" | "failed" | "hang";
  /** It says at `initialize` that it takes a message mid-turn (`_meta.steering.supported`), as Claude Code's adapter and OpenCode do. */
  saysSteering?: true;
  /** It takes more folders to work in at `session/new`, `load` and `resume` (`sessionCapabilities.additionalDirectories`), as Antigravity does. */
  takesFolders?: true;
  /** The commands it says it takes, once its session is there (`available_commands_update`). */
  commands?: { name: string; description: string; input?: { hint: string } | null }[];
  /** Its saved sessions can't be opened now (another program holds them, or it can't find them). */
  cantReopen?: true;
  /** It can't begin a session. */
  cantBegin?: true;
  /** It takes no pictures in a prompt, as MOSS's own agent doesn't. */
  noPictures?: true;
  /** Variables every MCP server it starts gets, whatever its quirks pass on. A run on a test-marked core gives the
   *  test's keychain file's variable here: that core refuses to start (as the bridge too) without it, and an agent's
   *  own environment never carries a MOSS_ variable (buildAgentEnv). */
  mcpEnv?: Record<string, string>;
}

const [configPath, mode] = process.argv.slice(2);
const cfg = JSON.parse(readFileSync(configPath!, "utf8")) as FakeAcpConfig;
const q = cfg.quirks;

if (mode === "models") {
  process.stdout.write(`${JSON.stringify({ models: cfg.modelsList ?? [] })}\n`);
  process.exit(0);
}

if (mode === "--version") {
  process.stdout.write(`${cfg.version}\n`);
  process.exit(0);
}

const report = (rec: Record<string, unknown>) => appendFileSync(cfg.report, `${JSON.stringify({ ...rec, at: Date.now() })}\n`);
report({ type: "started", pid: process.pid, env: Object.keys(process.env).sort() });

let sessionSeq = 0;
let acpMode = cfg.acpModes?.[0];
let toolSeq = 0;
let sessionId = "";
let bridgeToken = "";
let bridgeName = "";
const mcp = new Map<string, { child: ChildProcess; peer: RpcPeer; ready?: Promise<void> }>();

interface TurnState {
  cancelled: boolean;
  wake?: () => void;
}
let turn: TurnState | undefined;

const peer = new RpcPeer({
  write: (line) => process.stdout.write(line),
  // Antigravity sends string ids; the quirk that marks it is its snake_case duplicates.
  stringIds: q.capabilities.snakeCaseDuplicates,
  onRequest: (method, params) => handle(method, (params ?? {}) as Record<string, unknown>),
  onNotification: (method) => {
    if (method === "session/cancel" && turn) {
      turn.cancelled = true;
      turn.wake?.();
    }
  },
});
const ask = (method: string, params: unknown) => peer.request(method, params);
process.stdin.on("data", (c: Buffer) => peer.feed(c));
process.stdin.on("end", () => shutdown());
process.on("SIGTERM", () => shutdown());
process.on("SIGUSR2", () => turn?.wake?.());

function shutdown(): void {
  for (const m of mcp.values()) m.child.kill("SIGKILL");
  process.exit(0);
}

function update(u: Record<string, unknown>): void {
  peer.notify("session/update", { sessionId, update: u });
}

function configOptions(): unknown[] {
  const out: unknown[] = [];
  let sel: { model?: string } = {};
  try {
    sel = JSON.parse(readFileSync(cfg.selection, "utf8")) as { model?: string };
  } catch {
    // No selection yet.
  }
  if (q.config.modelOption) out.push({ id: q.config.modelOption, name: "Model", category: "model", type: "select", currentValue: current.model ?? sel.model ?? "fake-model-a", options: (cfg.modelValues ?? ["fake-model-a", "fake-model-b"]).map((v) => ({ value: v, name: v })) });
  if (q.config.effortOption && (cfg.noEffortModel === undefined || cfg.noEffortModel !== (current.model ?? sel.model ?? "fake-model-a"))) out.push({ id: cfg.effortId ?? q.config.effortOption, name: "Effort", category: "thought_level", type: "select", currentValue: current.effort ?? "medium", options: ["low", "medium", "high"].map((v) => ({ value: v, name: v })) });
  if (cfg.modes?.length) out.push({ id: "mode", name: "Mode", category: "mode", type: "select", currentValue: current.mode ?? cfg.modes[0], options: cfg.modes.map((v) => ({ value: v, name: v })) });
  if (cfg.extraOption) out.push({ id: cfg.extraOption.id, name: cfg.extraOption.name, type: "select", currentValue: extra ?? cfg.extraOption.values[0], options: cfg.extraOption.values.map((v) => ({ value: v, name: v.toUpperCase() })) });
  return out;
}
let extra: string | undefined;
const current: { model?: string; effort?: string; mode?: string } = {};

function startMcpServers(servers: unknown): void {
  for (const s of Array.isArray(servers) ? servers : []) {
    const e = s as { name?: string; command?: string; args?: string[]; env?: { name: string; value: string }[]; type?: string };
    if (e.type && e.type !== "stdio") continue;
    if (!e.name || !e.command) continue;
    const env: Record<string, string> = {};
    // Like Antigravity when its quirks say so, it passes its whole environment on; otherwise a small one.
    if (q.mcp.passesEnvironment) Object.assign(env, process.env);
    else for (const k of ["PATH", "HOME", "TMPDIR"]) if (process.env[k]) env[k] = process.env[k]!;
    Object.assign(env, cfg.mcpEnv ?? {});
    for (const kv of e.env ?? []) env[kv.name] = kv.value;
    for (const kv of e.env ?? []) {
      if (kv.name !== "MOSS_BRIDGE_TOKEN") continue;
      bridgeToken = kv.value;
      bridgeName = e.name;
    }
    const child = spawn(e.command, e.args ?? [], { env, stdio: ["pipe", "pipe", "inherit"] });
    child.on("error", () => report({ type: "mcp-error", server: e.name }));
    const p = new RpcPeer({ write: (line) => child.stdin?.write(line) });
    child.stdout?.on("data", (c: Buffer) => p.feed(c));
    child.on("exit", () => p.close());
    mcp.set(e.name, { child, peer: p });
    report({ type: "mcp-started", server: e.name, pid: child.pid ?? 0 });
  }
}

async function callMcp(server: string, tool: string, input: unknown): Promise<{ text: string; isError: boolean }> {
  const m = mcp.get(server);
  if (!m) return { text: `no server ${server}`, isError: true };
  m.ready ??= (async () => {
    await m.peer.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fake-acp-agent", version: "1.0.0" } }, { timeoutMs: 10_000 });
    m.peer.notify("notifications/initialized");
  })();
  await m.ready;
  const r = (await m.peer.request("tools/call", { name: tool, arguments: input ?? {} }, { timeoutMs: 30_000 })) as { content?: { type: string; text?: string }[]; isError?: boolean };
  return { text: (r.content ?? []).map((c) => c.text ?? "").join(""), isError: r.isError === true };
}

function caps(): Record<string, unknown> {
  const sessionCaps: Record<string, unknown> = { list: {} };
  if (q.sessions.load.supported) sessionCaps["load"] = {};
  if (q.sessions.resume.supported) sessionCaps["resume"] = {};
  if (q.sessions.close) sessionCaps["close"] = {};
  if (cfg.takesFolders) sessionCaps["additionalDirectories"] = {};
  if (q.sessions.fork) sessionCaps["fork"] = {};
  const c: Record<string, unknown> = {
    loadSession: q.sessions.load.supported,
    promptCapabilities: { image: cfg.noPictures !== true, audio: false, embeddedContext: false },
    sessionCapabilities: sessionCaps,
  };
  if (!q.capabilities.httpMcpUnadvertised) c["mcpCapabilities"] = { http: q.mcp.transports.includes("http"), sse: q.mcp.transports.includes("sse") };
  if (q.capabilities.snakeCaseDuplicates) {
    c["load_session"] = c["loadSession"];
    c["session_capabilities"] = sessionCaps;
  }
  if (q.mcp.systemPromptChannel === "_meta.antigravity.systemPrompt.append") c["_meta"] = { antigravity: { systemPrompt: { append: true } } };
  return c;
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "initialize":
      return { protocolVersion: 1, agentCapabilities: caps(), agentInfo: { name: "fake-acp-agent", version: "1.0.0" }, authMethods: q.auth.methods.map((m) => ({ id: m.id, name: m.id })), ...(cfg.saysSteering ? { _meta: { steering: { supported: true } } } : {}) };
    case "session/list": {
      const cursor = String(params["cursor"] ?? "");
      report({ type: "list", cursor });
      return cfg.outsidePages?.[cursor] ?? { sessions: [] };
    }
    case "session/new": {
      if (cfg.exitOnNew) process.exit(1);
      if (cfg.cantBegin === true) throw new RpcError(-32603, "fake agent: no session can begin");
      if (cfg.signedIn === false) throw new RpcError(q.auth.requiredError.code ?? -32603, "Authentication required. Run 'cursor-agent login' first.");
      sessionId = `fake-session-${cfg.ownIds === true ? `${process.pid}-` : ""}${++sessionSeq}`;
      report({ type: "session", how: "new", sessionId, meta: params["_meta"] ?? null, servers: names(params["mcpServers"]), cwd: params["cwd"] ?? null, ...(params["additionalDirectories"] === undefined ? {} : { folders: params["additionalDirectories"] }) });
      startMcpServers(params["mcpServers"]);
      if (cfg.commands !== undefined) setTimeout(() => peer.notify("session/update", { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: cfg.commands } }), 0);
      return { sessionId, configOptions: configOptions(), ...(cfg.acpModes?.length ? { modes: { currentModeId: acpMode, availableModes: cfg.acpModes.map((id) => ({ id, name: id })) } } : {}) };
    }
    case "session/fork": {
      if (!q.sessions.fork) throw new RpcError(-32601, `fake agent: no ${method}`);
      sessionId = `fake-fork-${++sessionSeq}`;
      report({ type: "session", how: "fork", from: params["sessionId"], sessionId, meta: params["_meta"] ?? null, servers: names(params["mcpServers"]), cwd: params["cwd"] ?? null });
      startMcpServers(params["mcpServers"]);
      return { sessionId, configOptions: configOptions() };
    }
    case "session/set_mode": {
      const id = String(params["modeId"]);
      if (!cfg.acpModes?.includes(id)) throw new RpcError(-32602, `no mode ${id}`);
      report({ type: "set-mode", mode: id, turn: turn !== undefined });
      if (!cfg.silentSetMode) {
        acpMode = id;
        update({ sessionUpdate: "current_mode_update", currentModeId: id });
      }
      return {};
    }
    case "session/load":
    case "session/resume": {
      sessionId = String(params["sessionId"]);
      if (cfg.cantReopen) {
        report({ type: "session", how: "refused", sessionId });
        throw new RpcError(-32603, `fake agent: ${sessionId} is in use`);
      }
      const replays = method === "session/load" ? q.sessions.load.replays : q.sessions.resume.replays;
      let replayed = 0;
      if (replays) {
        for (const event of cfg.replayUpdates ?? []) { update(event); replayed++; }
        for (const e of cfg.history ?? []) {
          if (e.type === "text") update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: e.text } });
          else if (e.type === "tool_call") update({ sessionUpdate: "tool_call", toolCallId: q.sessions.replayKeepsToolCallIds ? e.id : `replay-0-${replayed}`, title: e.title, kind: e.kind, status: e.status });
          else continue;
          replayed++;
        }
      }
      if (cfg.askDuringReplay && replays) {
        const res = (await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "replay-ask", title: "edit", kind: "edit", status: "pending" }, options: [{ optionId: "allow_once", name: "allow", kind: "allow_once" }, { optionId: "reject_once", name: "reject", kind: "reject_once" }] })) as { outcome?: unknown };
        report({ type: "replay-answer", answer: res.outcome ?? null });
      }
      report({ type: "session", how: method === "session/load" ? "load" : "resume", sessionId, replayed, servers: names(params["mcpServers"]), cwd: params["cwd"] ?? null, ...(params["additionalDirectories"] === undefined ? {} : { folders: params["additionalDirectories"] }) });
      startMcpServers(params["mcpServers"]);
      return { configOptions: configOptions() };
    }
    case "session/set_config_option": {
      const id = String(params["configId"]);
      const value = String(params["value"]);
      if (cfg.extraOption && id === cfg.extraOption.id) {
        if (!cfg.extraOption.values.includes(value)) throw new RpcError(-32602, `no value ${value} for ${id}`);
        extra = value;
        report({ type: "config", option: id, value });
        return { configOptions: configOptions() };
      }
      const option = id === q.config.modelOption ? "model" : id === (cfg.effortId ?? q.config.effortOption) ? "effort" : id === "mode" && cfg.modes?.length ? "mode" : undefined;
      if (!option) throw new RpcError(-32602, `no config option ${id}`);
      if (option === "model") {
        for (const params of cfg.askOnModel ?? []) {
          const method = "elicitation/create";
          const result = await ask(method, { sessionId, ...params });
          report({ type: "client-call", method, result });
        }
      }
      current[option] = value;
      report({ type: "config", option, value });
      if (option === "model" && q.config.choicePersists) writeFileSync(cfg.selection, JSON.stringify({ model: value }));
      return { configOptions: configOptions() };
    }
    case "session/prompt":
      return runTurn(params);
    case "_session/steering": {
      if (q.turns.steering !== "_session/steering" && cfg.saysSteering !== true) throw new RpcError(-32601, `fake agent: no ${method}`);
      const text = ((params["prompt"] as { text?: string }[] | undefined) ?? []).map((b) => b.text ?? "").join("");
      report({ type: "steer", text, turn: turn !== undefined, idle: (params["_meta"] as { steering?: { idleBehavior?: string } } | undefined)?.steering?.idleBehavior ?? null });
      if (turn === undefined) return { outcome: "promptRequired", reason: "noRunningTurn" };
      const how = cfg.steer ?? "injected";
      if (how === "hang") return new Promise(() => {});
      return { outcome: how };
    }
    default:
      throw new RpcError(-32601, `fake agent: no ${method}`);
  }
}

function names(servers: unknown): string[] {
  return (Array.isArray(servers) ? servers : []).map((s) => String((s as { name?: string }).name));
}

const script = [...cfg.script];

/** Whether the agent's own sandbox (the policy file its start named in `FAKE_SANDBOX_POLICY`) denies reading `path`: the real path is
 *  inside a folder the policy's `denyRead` lists, as a real sandbox judges it. */
function sandboxDenies(path: string): boolean {
  const file = process.env["FAKE_SANDBOX_POLICY"];
  if (file === undefined) return false;
  const policy = JSON.parse(readFileSync(file, "utf8")) as { denyRead?: string[] };
  const real = realpathSync(path);
  return (policy.denyRead ?? []).some((d) => {
    let root = d;
    try { root = realpathSync(d); } catch { /* not there: as written */ }
    return real === root || real.startsWith(`${root}/`);
  });
}

async function runTurn(params: Record<string, unknown>): Promise<unknown> {
  const prompt = (params["prompt"] as { type: string; text?: string; data?: string }[] | undefined) ?? [];
  const promptText = prompt.map((b) => b.text ?? "").join("");
  const pictures = prompt.filter((b) => b.type === "image").map((b) => b.data ?? "");
  report({ type: "prompt", text: promptText, ...(pictures.length === 0 ? {} : { pictures }) });
  // Past the script's end it answers like any agent. A turn that ends with no word at all has failed, and MOSS stops the agent until the next
  // message: a row that says nothing of a later turn (a report that wakes the session) doesn't mean that. One that does writes `[]` for it.
  const steps = script.shift() ?? [{ say: "Done." }];
  const t: TurnState = { cancelled: false };
  turn = t;
  const open = new Set<string>();
  let usage: { inputTokens: number; outputTokens: number } | undefined;
  const finish = (stopReason: string) => {
    if (stopReason === "cancelled" && !q.turns.cancelLeavesToolCallsOpen) {
      for (const id of open) update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
    }
    turn = undefined;
    return { stopReason, ...(usage && q.turns.reportsUsage ? { usage } : {}) };
  };
  const waitWake = (on: string, extra: Record<string, unknown> = {}) =>
    new Promise<void>((resolve) => {
      t.wake = resolve;
      report({ type: "blocked", on, ...extra });
    });
  const askPermission = async (id: string, kind: string, title: string): Promise<{ allowed: boolean; cancelled: boolean }> => {
    const options = q.permissions.optionKinds.map((k) => ({ optionId: k, name: k.replace("_", " "), kind: k }));
    const pending = ask("session/request_permission", { sessionId, toolCall: { toolCallId: id, title, kind, status: "pending" }, options });
    report({ type: "blocked", on: "permission", toolCallId: id });
    const res = (await pending) as { outcome?: { outcome: string; optionId?: string } };
    const outcome = res.outcome ?? { outcome: "cancelled" };
    const picked = outcome.outcome === "selected" ? options.find((o) => o.optionId === outcome.optionId)?.kind : undefined;
    report({ type: "answer", toolCallId: id, answer: outcome, ...(picked ? { kind: picked } : {}) });
    return { allowed: picked === "allow_once" || picked === "allow_always", cancelled: t.cancelled };
  };
  const refuse = (id: string): "end" | "go-on" => {
    open.delete(id);
    if (q.turns.refusal === "ends-turn") {
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "failed" });
      return "end";
    }
    update({ sessionUpdate: "tool_call_update", toolCallId: id, status: q.turns.refusal === "reported-completed" ? "completed" : "failed" });
    return "go-on";
  };
  const rawFor = (server: string, tool: string, input: unknown): Record<string, unknown> => {
    const names = q.permissions.mcpNames;
    if (!names) return (input ?? {}) as Record<string, unknown>;
    const raw: Record<string, unknown> = { args: input ?? {} };
    raw[names.server.replace(/^rawInput\./, "")] = server;
    raw[names.tool.replace(/^rawInput\./, "")] = tool;
    return raw;
  };

  for (const step of steps) {
    if (t.cancelled) return finish("cancelled");
    if ("say" in step) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: step.say } });
    else if ("sayBridgeToken" in step) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `my token is ${bridgeToken}` } });
    else if ("clientCall" in step) {
      try {
        const result = await peer.request(step.clientCall.method, step.clientCall.params ?? { sessionId }, { timeoutMs: 10_000 });
        report({ type: "client-call", method: step.clientCall.method, result });
      } catch (err) {
        report({ type: "client-call", method: step.clientCall.method, error: err instanceof RpcError ? err.code : String(err) });
      }
    } else if ("flood" in step) {
      const asks = Array.from({ length: step.flood }, (_, i) => {
        const id = `flood-${i}`;
        update({ sessionUpdate: "tool_call", toolCallId: id, title: `edit ${i}`, kind: "edit", status: "pending" });
        return askPermission(id, "edit", `edit ${i}`);
      });
      const answers = await Promise.all(asks);
      report({ type: "flood", allowed: answers.filter((a) => a.allowed).length, cancelled: t.cancelled });
      if (t.cancelled) return finish("cancelled");
    }
    else if ("readNamed" in step) {
      for (const m of promptText.matchAll(/\[File #\d+: ([^\]]+)\]/g)) {
        const path = m[1]!;
        const id = `call-${++toolSeq}`;
        open.add(id);
        update({ sessionUpdate: "tool_call", toolCallId: id, title: `Read ${path}`, kind: "read", status: "pending", rawInput: { file_path: path }, locations: [{ path }] });
        const a = await askPermission(id, "read", `Read ${path}`);
        if (a.cancelled) return finish("cancelled");
        if (!a.allowed) {
          report({ type: "file-read", path, outcome: "refused" });
          if (refuse(id) === "end") return finish("end_turn");
          continue;
        }
        update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress" });
        let outcome: Record<string, unknown>;
        try {
          if (sandboxDenies(path)) outcome = { outcome: "sandbox-denied" };
          else outcome = { outcome: "read", text: readFileSync(path, "utf8") };
        } catch (err) {
          outcome = { outcome: "error", error: err instanceof Error ? err.message : String(err) };
        }
        report({ type: "file-read", path, ...outcome });
        open.delete(id);
        update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
      }
    }
    else if ("think" in step) update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.think } });
    else if ("usage" in step) usage = step.usage;
    else if ("context" in step) update({ sessionUpdate: "usage_update", used: step.context.used, size: step.context.size });
    else if ("raw" in step) for (const u of step.raw) update(u);
    else if ("wait" in step) {
      await waitWake("wait");
      if (t.cancelled) return finish("cancelled");
    } else if ("end" in step) return finish(step.end);
    else if ("exec" in step) {
      const id = step.exec.id ?? `call-${++toolSeq}`;
      open.add(id);
      update({ sessionUpdate: "tool_call", toolCallId: id, title: `sleep ${step.exec.seconds}`, kind: "execute", status: "pending", rawInput: { command: `sleep ${step.exec.seconds}` } });
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress" });
      const child = spawn("sleep", [String(step.exec.seconds)], { stdio: "ignore" });
      const exited = new Promise<void>((r) => child.on("exit", () => r()));
      const woke = waitWake("exec", { toolCallId: id, childPid: child.pid ?? 0 });
      await Promise.race([exited, woke]);
      if (t.cancelled) {
        child.kill("SIGKILL");
        return finish("cancelled");
      }
      open.delete(id);
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
    } else if ("mcp" in step) {
      const { tool, input } = step.mcp;
      const server = step.mcp.server === "$bridge" ? bridgeName : step.mcp.server;
      const id = `call-${++toolSeq}`;
      open.add(id);
      update({ sessionUpdate: "tool_call", toolCallId: id, title: "MCP: tool", kind: "other", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: id, title: `${server}: ${tool}`, rawInput: rawFor(server, tool, input) });
      if (step.mcp.ask !== false) {
        const a = await askPermission(id, "other", `${server}-${tool}: ${tool}`);
        if (a.cancelled) return finish("cancelled");
        if (!a.allowed) {
          if (refuse(id) === "end") return finish("end_turn");
          continue;
        }
      }
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress" });
      const r = await callMcp(server, tool, input).catch((e: unknown) => ({ text: e instanceof Error ? e.message : String(e), isError: true }));
      report({ type: "mcp-result", server, tool, text: r.text, isError: r.isError });
      open.delete(id);
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: r.isError ? "failed" : "completed", content: [{ type: "content", content: { type: "text", text: r.text } }] });
    } else {
      const s = step.tool;
      const id = s.id ?? `call-${++toolSeq}`;
      open.add(id);
      const locations = (s.paths ?? []).map((path) => ({ path }));
      const raw = s.mcp ? rawFor(s.mcp.server, s.mcp.tool, s.rawInput) : s.rawInput;
      update({ sessionUpdate: "tool_call", toolCallId: id, title: s.title, kind: s.kind, status: "pending", ...(raw === undefined ? {} : { rawInput: raw }), ...(locations.length ? { locations } : {}) });
      const unasked = cfg.editsFollowMode && s.kind === "edit" && (acpMode === "acceptEdits" || acpMode === "bypassPermissions" || (current.mode ?? cfg.modes?.[0]) === "acceptEdits");
      if (unasked) report({ type: "unasked-edit", toolCallId: id, mode: acpMode ?? current.mode ?? null });
      if (s.ask !== false && !unasked) {
        const a = await askPermission(id, s.kind, s.title);
        if (a.cancelled) return finish("cancelled");
        if (!a.allowed) {
          if (refuse(id) === "end") return finish("end_turn");
          continue;
        }
      }
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "in_progress" });
      open.delete(id);
      update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed" });
    }
  }
  return finish(t.cancelled ? "cancelled" : "end_turn");
}
