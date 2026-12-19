// THE BRIDGE PROOF (CI only: `only=bridge-proof`; every row skips unless MOSS_BRIDGE_PROOF=1, so no ordinary shard runs it).
//
// The same short task goes through the REAL adapters, Codex (codex-acp driving `codex app-server`) and Claude Code
// (claude-agent-acp driving `claude`), each against a stand-in model on loopback (a scripted Responses server for Codex, a
// scripted Messages server for Claude Code). Nothing else is faked of MOSS: the manager is the real one (the real stdio bridge process
// serving the group, the real broker rule, the real driver that records each call), over the same cluster of computers the tree
// tests use (a real door, real tree tools, real files on each computer's own disk).
//
// THE TASK: attach to Beta; (E1d) write a file there with apply_patch; (E1d) run a command there that reads it back; transfer a file
// to Beta; view one picture on Beta; then ONE call of the harness's own built-in shell, which must stay on this computer.
//
// WHAT IT SHOWS (the controller's three things):
//   (a) the file changes only on Beta's disk, and this computer's copy is untouched;
//   (b) every call is shown with the right computer: our group's calls name Beta (the chip beside each call), the harness's own
//       built-in call shows "ran on this computer";
//   (c) the harness's own tools stay in its request, and the one built-in call works (its file is on this computer).
// And the instruction MOSS gives the harness reaches the model.
//
// E1d: `exec_command`, `write_stdin` and `apply_patch` are MOSS's own `MossExecTools` (`exec-tools/`), the real ones: the script's patch writes a
// file on Beta, the read-back runs on Beta and returns it, and a command that waits for a line gets its answer through write_stdin, on Beta.
//
// Run by hand on CI only (never on a person's Mac: it starts real agent processes). Env: MOSS_BRIDGE_PROOF=1, CODEX_PATH and
// CODEX_ACP_ENTRY (codex-acp's dist/index.js), CLAUDE_PATH and CLAUDE_ACP_ENTRY, BRIDGE_PROOF_OUT (a folder for what each row saw).
import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropicFake, startFake } from "@waifucave/clover-provider-conformance";
import type { AgentBackend, AgentQuirks } from "../../contracts/agent-backend";
import type { MossExecTools } from "../../contracts/exec-tools";
import { createMossExecTools } from "../../exec-tools";
import { stdinExecutor } from "../../../test/exec-tools/stdin-executor";
import { hostOs } from "../../tree/names";
import { Cluster, until, type TestComputer } from "../../../test/tree/cluster-support";
import { AcpAgentBackend } from "../backend";
import { agentRouting } from "../moss-code/routing";
import { quirksWithCommand, readQuirksFile } from "../plugin-backends";
import type { SandboxAdmission } from "../sandbox/admission";
import { waitFor, World } from "./world";

const ON = process.env["MOSS_BRIDGE_PROOF"] === "1";
const proof = ON ? describe : describe.skip;
const PLUGINS = join(import.meta.dir, "../../../../../plugins/moss/plugins");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const INSTRUCTION_MARK = "Work meant for the attached environment goes through the MOSS tools";
const OUT = process.env["BRIDGE_PROOF_OUT"];
const tmp = realpathSync(tmpdir());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** G4's exec tools (E1d), the real ones: a command and a patch for the attached computer (Beta) go through the door; nothing in this proof
 *  runs on this computer through them (the harness's own built-in call is the one that stays here), so a run here is refused. */
function makeExec(): MossExecTools {
  return createMossExecTools({
    local: () => async () => { throw new Error("the proof runs nothing through MOSS's exec tools on this environment"); },
    patch: { tempDir: () => tmp, home: tmp },
  });
}

// ---------------------------------------------------------------- the computers

let cluster: Cluster | undefined;
let world: World | undefined;
afterEach(async () => { cluster?.close(); cluster = undefined; await world?.close(); world = undefined; });

async function computers() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  // Beta's holder keeps a command's input for `tool.input` (the test shell ignores it: a command that waits for a line would read the end of its input).
  const beta = await cluster.add("Beta", { executor: () => stdinExecutor() });
  await cluster.join();
  for (const c of [studio, beta]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => studio.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Studio");
  for (const c of [studio, beta]) mkdirSync(join(c.home, "proj"), { recursive: true });
  writeFileSync(join(studio.home, "proj", "note.txt"), "a note from Studio\n");
  writeFileSync(join(beta.home, "proj", "pic.png"), PNG);
  writeFileSync(join(beta.home, "proj", "who"), "Beta\n");
  return { studio, beta };
}

function treeOf(a: TestComputer) {
  const n = a.node;
  return {
    directory: n.peers.directory(), resolve: (p: string, as: Parameters<typeof n.tree.resolve>[1]) => n.tree.resolve(p, as), names: () => n.registry.list().map((c) => c.name),
    tools: {
      run: (tool: string, input: unknown, rc: Parameters<typeof n.tools.run>[2]) => n.tools.run(tool, input, rc),
      transferFiles: (i: Parameters<typeof n.tools.transferFiles>[0], c: Parameters<typeof n.tools.transferFiles>[1]) => n.tools.transferFiles(i, c),
      checkFolder: (f: string, c: Parameters<typeof n.tools.checkFolder>[1]) => n.tools.checkFolder(f, c),
      input: (session: string, callId: string, data: Uint8Array | string, eof?: boolean) => n.tools.input(session, callId, data, eof),
      files: (c: Parameters<typeof n.tools.files>[0]) => n.tools.files(c),
      fetchShownLocally: (i: unknown, c: Parameters<typeof n.tools.run>[2], max: number, sink: Parameters<typeof n.tools.fetchShownLocally>[3]) => n.tools.fetchShownLocally(i, c, max, sink),
    },
    deviceOf: (name: string) => n.registry.get(name)?.device, nameOfDevice: (device: string) => n.registry.byDevice(device)?.name,
  };
}

// ---------------------------------------------------------------- the scripted task

/** One step of the scripted model: a tool of OUR group (by its plain name) or of the harness's own, and its arguments. */
interface Step { label: string; tool: string; ours: boolean; args: Record<string, unknown> }

function steps(f: { studio: TestComputer; beta: TestComputer; exec: boolean; ownCall: (marker: string) => Record<string, unknown> }): Step[] {
  const marker = join(f.studio.home, "proj", "local-marker");
  return [
    { label: "attach", tool: "attach_environment", ours: true, args: { environment_id: "Beta" } },
    ...(f.exec ? [{ label: "patch", tool: "apply_patch", ours: true, args: { input: "*** Begin Patch\n*** Add File: proj/patched.txt\n+patched on Beta\n*** End Patch\n" } } as Step] : []),
    ...(f.exec ? [{ label: "read-back", tool: "exec_command", ours: true, args: { cmd: "cat proj/patched.txt && cat proj/who" } } as Step] : []),
    // A command that waits for a line: the answer comes through write_stdin, to the computer it started on (session ID 2: the read-back was 1).
    ...(f.exec ? [{ label: "stdin-start", tool: "exec_command", ours: true, args: { cmd: "read line; echo got:$line; cat proj/who", yield_time_ms: 300 } } as Step] : []),
    ...(f.exec ? [{ label: "stdin-answer", tool: "write_stdin", ours: true, args: { session_id: 2, chars: "hello\n", yield_time_ms: 5000 } } as Step] : []),
    { label: "transfer", tool: "transfer_files", ours: true, args: { from: "home/Studio/proj/note.txt", to: "home/Beta/proj/from-studio.txt" } },
    { label: "picture", tool: "view_image", ours: true, args: { path: "proj/pic.png" } },
    { label: "built-in", tool: "builtin-shell", ours: false, args: f.ownCall(marker) },
  ];
}

// ---------------------------------------------------------------- Codex's stand-in model (the Responses API)

interface Declared { type: string; name: string; inner?: string[] }
interface ResponsesSeen { declared: Declared[]; outputs: number; lastOutput: string; lastHasImage: boolean; body: string; guardian: boolean }

function declaredOf(tools: unknown): Declared[] {
  if (!Array.isArray(tools)) return [];
  const one = (t: unknown): Declared => {
    const o = (t ?? {}) as Record<string, unknown>;
    return { type: typeof o["type"] === "string" ? o["type"] : "?", name: typeof o["name"] === "string" ? o["name"] : String(o["type"] ?? "?"), ...(Array.isArray(o["tools"]) ? { inner: (o["tools"] as Record<string, unknown>[]).map((x) => String(x["name"] ?? "?")) } : {}) };
  };
  // A namespace called `functions` holds the plain tools: they are the list's top level.
  return tools.flatMap((t) => {
    const o = (t ?? {}) as { type?: unknown; name?: unknown; tools?: unknown };
    return o.type === "namespace" && o.name === "functions" && Array.isArray(o.tools) ? (o.tools as unknown[]).map(one) : [one(t)];
  });
}

function responsesSeen(b: Record<string, unknown>): ResponsesSeen {
  const input = Array.isArray(b["input"]) ? (b["input"] as Record<string, unknown>[]) : [];
  const additional = input.filter((i) => i["type"] === "additional_tools").flatMap((i) => (Array.isArray(i["tools"]) ? (i["tools"] as unknown[]) : []));
  const outs = input.filter((i) => typeof i["type"] === "string" && i["type"].endsWith("_output"));
  const last = outs.at(-1);
  const lastText = last === undefined ? "" : typeof last["output"] === "string" ? last["output"] : JSON.stringify(last["output"] ?? last);
  const format = ((b["text"] ?? {}) as { format?: { type?: string } }).format;
  return {
    declared: declaredOf([...(Array.isArray(b["tools"]) ? (b["tools"] as unknown[]) : []), ...additional]), outputs: outs.length, lastOutput: lastText.slice(0, 4000),
    lastHasImage: last !== undefined && /input_image|image_url|data:image\/png;base64/.test(JSON.stringify(last)),
    body: JSON.stringify(b), guardian: format?.type === "json_schema" || /guardian/i.test(String(b["instructions"] ?? "").slice(0, 2000)),
  };
}

const sseOf = (events: { type: string; [k: string]: unknown }[]) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
function responsesReply(item: Record<string, unknown>, n: number): Response {
  const id = `resp_${n}`;
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  return new Response(sseOf([{ type: "response.created", response: { id } }, { type: "response.output_item.done", item }, { type: "response.completed", response: { id, usage } }]), { headers: { "content-type": "text/event-stream" } });
}
const messageItem = (n: number, text: string) => ({ type: "message", id: `msg_${n}`, role: "assistant", content: [{ type: "output_text", text }] });

interface Fake { url: string; seen: ResponsesSeen[]; served: string[]; missing: string[]; stop(): void; builtinReply(): string | undefined }

function startResponses(task: Step[]): Fake {
  const seen: ResponsesSeen[] = [];
  const served: string[] = [];
  const missing: string[] = [];
  let builtinReply: string | undefined;
  let n = 0;
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (!(req.method === "POST" && path.endsWith("/responses"))) return new Response(JSON.stringify({ error: { message: "stand-in: not served" } }), { status: 404, headers: { "content-type": "application/json" } });
      let body: Record<string, unknown> = {};
      try { body = (await req.json()) as Record<string, unknown>; } catch { /* an empty body */ }
      const s = responsesSeen(body);
      seen.push(s);
      n++;
      if (s.guardian) return responsesReply(messageItem(n, JSON.stringify({ risk_level: "low", user_authorization: "high", outcome: "allow", p_deny: 0, rationale: "stand-in review: allowed" })), n);
      // What Codex answered to the built-in call: the output of the request that follows it (why it refused it, if it did).
      if (task[s.outputs - 1]?.label === "built-in" && builtinReply === undefined) builtinReply = s.lastOutput;
      const step = task[s.outputs];
      if (step === undefined) { served.push("done"); return responsesReply(messageItem(n, "done"), n); }
      const found = step.ours ? ours(s.declared, step.tool) : builtin(s.declared, "exec_command");
      if (found === undefined) {
        missing.push(`${step.label}: ${step.tool} isn't declared (declared: ${s.declared.map((d) => (d.inner ? `${d.name}{${d.inner.join(",")}}` : d.name)).join(", ")})`);
        return responsesReply(messageItem(n, `the stand-in found no ${step.tool}`), n);
      }
      served.push(step.label);
      return responsesReply({ type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: found.name, ...(found.namespace === undefined ? {} : { namespace: found.namespace }), arguments: JSON.stringify(step.args) }, n);
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, seen, served, missing, stop: () => void server.stop(true), builtinReply: () => builtinReply };
}

/** Our group's tool as the request declares it: a plain `mcp__moss_…__tool`-style function, or inside the server's namespace. */
function ours(declared: Declared[], tool: string): { name: string; namespace?: string } | undefined {
  for (const d of declared) {
    if (d.type === "namespace" && /moss_/.test(d.name) && d.inner?.includes(tool)) return { name: tool, namespace: d.name };
    if (d.type !== "namespace" && /moss_/.test(d.name) && (d.name === tool || d.name.endsWith(`__${tool}`) || d.name.endsWith(`.${tool}`))) return { name: d.name };
  }
  return undefined;
}
function builtin(declared: Declared[], tool: string): { name: string; namespace?: string } | undefined {
  const d = declared.find((x) => x.type !== "namespace" && x.name === tool && !/moss_/.test(x.name));
  return d === undefined ? undefined : { name: d.name };
}

// ---------------------------------------------------------------- Claude Code's stand-in model (the Messages API)

interface MessagesSeen { tools: string[]; results: number; lastResultHasImage: boolean; body: string }

async function startMessages(task: Step[]): Promise<{ url: string; seen: MessagesSeen[]; served: string[]; missing: string[]; close(): Promise<void> }> {
  const seen: MessagesSeen[] = [];
  const served: string[] = [];
  const missing: string[] = [];
  let n = 0;
  const fake = await startFake({
    routes: [{
      path: "*",
      handler: async (_req, recorded) => {
        if (!(recorded.path.endsWith("/v1/messages") && recorded.method === "POST")) return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        let body: Record<string, unknown> = {};
        try { body = JSON.parse(recorded.body) as Record<string, unknown>; } catch { /* an empty body */ }
        const tools = (Array.isArray(body["tools"]) ? (body["tools"] as { name?: unknown }[]) : []).map((t) => String(t.name ?? ""));
        const messages = JSON.stringify(body["messages"] ?? []);
        const results = (messages.match(/"type":"tool_result"/g) ?? []).length;
        const last = messages.lastIndexOf('"type":"tool_result"');
        const s: MessagesSeen = { tools, results, lastResultHasImage: last >= 0 && /"type":"image"/.test(messages.slice(last)), body: recorded.body };
        seen.push(s);
        // The agent's own helper requests (a title, a summary) carry no tools: answered at once, never part of the task.
        if (tools.length === 0) return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["ok"] }], stopReason: "end_turn" });
        n++;
        const step = task[results];
        if (step === undefined) { served.push("done"); return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["done"] }], stopReason: "end_turn" }); }
        const name = step.ours ? tools.find((t) => /^mcp__moss_[^_]+__/.test(t) && t.endsWith(`__${step.tool}`)) : tools.find((t) => t === "Bash");
        if (name === undefined) {
          missing.push(`${step.label}: ${step.tool} isn't declared (declared: ${tools.join(", ")})`);
          return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: [`the stand-in found no ${step.tool}`] }], stopReason: "end_turn" });
        }
        served.push(step.label);
        return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "tool_use", id: `toolu_${n}`, name, jsonChunks: [JSON.stringify(step.args)] }], stopReason: "tool_use" });
      },
    }],
  });
  return { url: fake.url, seen, served, missing, close: () => fake.close() };
}

// ---------------------------------------------------------------- the real adapters, started the way MOSS starts them

const protectedRow = (): SandboxAdmission => ({ status: "protected", versions: ">=0.0.0", evidence: "the proof's stand-in: no sandbox of the agent's is part of what this shows", writer: () => ({}) });

function backendOf(id: "codex" | "claude-code", wire: (sessionId: string) => ReturnType<World["manager"]["wire"]>, w: World, entry: string, env: Record<string, string>): AgentBackend {
  const file = readQuirksFile(join(PLUGINS, `agent-${id}`), "quirks.json");
  const withCommand = quirksWithCommand(file.quirks, { program: process.execPath, acpArgs: [entry] });
  // The version check runs the command it was given (here Bun, with the adapter's file first) and reads what the ADAPTER prints for --version: Codex's
  // is checked against the bundled plugin's own identity and range (codex-acp 2.6.0 is in it), as the product checks it. Claude Code's adapter
  // answers a bare version, which the check below takes (it passed so on the first run).
  const own = id === "codex" ? { identity: withCommand.launch.identity, versions: withCommand.launch.versions } : { identity: { versionArgs: ["--version"], versionPattern: "^(\\d+\\.\\d+\\.\\d+)" }, versions: ">=1.0.0" };
  const quirks: AgentQuirks = {
    ...withCommand,
    launch: { ...withCommand.launch, ...own, envSet: { ...withCommand.launch.envSet, ...env } },
  };
  const row = protectedRow();
  return new AcpAgentBackend({
    id, pluginId: `moss/agent-${id}`, bundled: true, quirks, clock: w.clock,
    command: { program: process.execPath, prefixArgs: [entry], acpArgs: [] },
    wire, admissions: { [id]: { macos: row, linux: row, windows: row } },
    startTimeoutMs: 120_000,
  });
}

function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env: { ...process.env, ...env } as Record<string, string>, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32" });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    const t = setTimeout(() => c.kill(), 30_000);
    c.on("error", () => { clearTimeout(t); resolve(o); });
    c.on("exit", () => { clearTimeout(t); resolve(o); });
  });
}

/** A model id Codex runs with direct tools (not code-mode-only), from its own list. */
async function directModel(codex: string): Promise<string> {
  const out = await run(codex, ["debug", "models"], { CODEX_HOME: mkdtempSync(join(tmp, "bp-models-")) });
  try {
    const at = Math.min(...["{", "["].map((c) => out.indexOf(c)).filter((i) => i >= 0));
    const j = JSON.parse(out.slice(at)) as { models?: { slug: string; tool_mode?: string | null }[] } | { slug: string; tool_mode?: string | null }[];
    const list = Array.isArray(j) ? j : (j.models ?? []);
    return list.find((m) => m.tool_mode === null || m.tool_mode === undefined)?.slug ?? "gpt-5.5";
  } catch {
    return "gpt-5.5";
  }
}

// ---------------------------------------------------------------- what a run saw

interface Call { id: string; kind: string; title: string; rawInput: string; displayTitle?: string; display?: { kind: string; label: string; value: string }; status?: string; output?: string }

/** The calls MOSS recorded for the session (its conversation's `agent_tool_call` and `agent_tool_call_update` events). */
function callsOf(w: World, sessionId: string): Call[] {
  const events = w.host.history(sessionId).filter((x) => x.type === "driver").map((x) => (x as unknown as { event: Record<string, unknown> }).event);
  const by = new Map<string, Call>();
  for (const e of events) {
    if (e["type"] === "agent_tool_call") {
      by.set(String(e["id"]), { id: String(e["id"]), kind: String(e["kind"]), title: String(e["title"]), rawInput: JSON.stringify(e["rawInput"] ?? null), ...(typeof e["displayTitle"] === "string" ? { displayTitle: e["displayTitle"] } : {}) });
    } else if (e["type"] === "agent_tool_call_update") {
      const c = by.get(String(e["id"]));
      if (c === undefined) continue;
      c.status = String(e["status"]);
      if (typeof e["output"] === "string") c.output = e["output"];
      if (e["display"] !== undefined) c.display = e["display"] as Call["display"];
    }
  }
  return [...by.values()];
}

const named = (c: Call, tool: string) => c.title.endsWith(`__${tool}`) || c.title.endsWith(`.${tool}`) || c.title.includes(tool);

interface Facts {
  harness: string;
  problems: string[];
  calls: Call[];
  served: string[];
  requestTools: string[][];
  note: string;
}

/** The three things, and the instruction, checked on what the run left: every failed check is a line of `problems`. */
function judge(f: { harness: string; studio: TestComputer; beta: TestComputer; calls: Call[]; served: string[]; missing: string[]; exec: boolean; requestTools: string[][]; instructionSeen: boolean; builtinsDeclared: string[]; ownMarkerLocal: boolean; builtinReply?: string; builtinWire?: string[] }): Facts {
  const problems: string[] = [...f.missing];
  const fileOn = (c: TestComputer, rel: string) => existsSync(join(c.home, rel));
  // (a) the file changes only on Beta's disk; this computer's copy is untouched
  if (!fileOn(f.beta, "proj/from-studio.txt")) problems.push("(a) the transferred file isn't on Beta's disk");
  else if (readFileSync(join(f.beta.home, "proj", "from-studio.txt"), "utf8") !== "a note from Studio\n") problems.push("(a) the transferred file on Beta holds other text");
  if (fileOn(f.studio, "proj/from-studio.txt")) problems.push("(a) the transferred file also appeared on this environment");
  if (readFileSync(join(f.studio.home, "proj", "note.txt"), "utf8") !== "a note from Studio\n") problems.push("(a) this environment's own copy changed");
  if (f.exec) {
    if (!fileOn(f.beta, "proj/patched.txt")) problems.push("(a) E1d: apply_patch's file isn't on Beta's disk");
    if (fileOn(f.studio, "proj/patched.txt")) problems.push("(a) E1d: apply_patch's file landed on this environment");
  }
  if (f.exec) {
    // (a) the read-back and the continued command ran on Beta: their text is Beta's file and Beta's answer
    const text = (c: Call | undefined) => c?.output ?? "";
    // The first of our exec_command calls is the read-back (a harness may stream a call's input, so its raw input is not read here).
    const read = f.calls.find((c) => named(c, "exec_command") && /moss_|mcp[_.]/.test(c.title));
    if (read === undefined || !text(read).includes("patched on Beta") || !text(read).includes("Beta")) problems.push(`(a) E1d: the read-back on Beta isn't the file apply_patch wrote there (output ${JSON.stringify(text(read).slice(0, 200))}, status ${read?.status}, calls: ${f.calls.map((c) => `${c.title}/${c.status}`).join(" ")})`);
    const stdin = f.calls.find((c) => named(c, "write_stdin") && /moss_|mcp[_.]/.test(c.title));
    if (stdin === undefined) problems.push("(b) E1d: no call of write_stdin was recorded");
    else if (!text(stdin).includes("got:hello") || !text(stdin).includes("Beta")) problems.push(`(a) E1d: write_stdin's answer isn't the command's on Beta (output ${JSON.stringify(text(stdin).slice(0, 200))})`);
  }
  // (b) every call shown with the right computer
  const mine = (tool: string) => f.calls.find((c) => named(c, tool) && /moss_|mcp[_.]/.test(c.title));
  for (const tool of ["attach_environment", "transfer_files", "view_image", ...(f.exec ? ["apply_patch", "exec_command"] : [])]) {
    const c = mine(tool);
    if (c === undefined) { problems.push(`(b) no call of ${tool} was recorded`); continue; }
    if (c.display === undefined) { problems.push(`(b) ${tool} shows no environment beside it (title ${JSON.stringify(c.title)}, status ${c.status})`); continue; }
    const wants = tool === "attach_environment" ? c.display.value : c.display.label;
    if (wants !== "Beta") problems.push(`(b) ${tool} names ${JSON.stringify(wants)}, not Beta`);
  }
  const own = f.calls.filter((c) => c.kind === "execute" && !/moss_|mcp[_.]/.test(c.title));
  const ownLocal = own.find((c) => /local-marker/.test(`${c.title} ${c.rawInput} ${c.output ?? ""}`)) ?? (own.length === 1 ? own[0] : undefined);
  if (ownLocal === undefined) problems.push(`(b) the harness's own built-in call isn't among the recorded calls (execute calls: ${own.map((c) => JSON.stringify(c.title)).join(", ") || "none"}; what the harness answered the stand-in's call: ${f.builtinReply === undefined ? "no further request came" : JSON.stringify(f.builtinReply.slice(0, 600))}; the wire lines naming the call's file: ${f.builtinWire === undefined || f.builtinWire.length === 0 ? "none (the adapter sent no update for it)" : f.builtinWire.join(" || ")})`);
  else if (!(ownLocal.displayTitle ?? "").endsWith("ran on this environment")) problems.push(`(b) the built-in call isn't shown as ran on this environment (title ${JSON.stringify(ownLocal.title)}, displayTitle ${JSON.stringify(ownLocal.displayTitle)})`);
  // (c) its own tools stay present, and its own call works and stays here
  for (const t of f.builtinsDeclared) if (!f.requestTools.some((r) => r.includes(t))) problems.push(`(c) the harness's own ${t} is missing from its request`);
  if (!f.ownMarkerLocal) problems.push("(c) the built-in call's file isn't on this environment");
  if (fileOn(f.beta, "proj/local-marker")) problems.push("(c) the built-in call's file appeared on Beta");
  // the instruction reaches the model
  if (!f.instructionSeen) problems.push("the instruction (attached: the MOSS tools act on the attached environment) isn't in the model's request");
  for (const s of ["attach", "transfer", "picture", "built-in", ...(f.exec ? ["patch", "read-back", "stdin-start", "stdin-answer"] : [])]) if (!f.served.includes(s)) problems.push(`the model's script never reached ${s} (served: ${f.served.join(", ")})`);
  return { harness: f.harness, problems, calls: f.calls, served: f.served, requestTools: f.requestTools, note: "" };
}

function keep(name: string, facts: unknown): void {
  if (OUT === undefined) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(facts, null, 1));
}

/** One run of the task through one harness. */
async function task(h: { id: "codex" | "claude-code"; entry: string; env: (fakeUrl: string) => Record<string, string>; start: (task: Step[]) => Promise<{ url: string; stop(): Promise<void> | void; served: string[]; missing: string[]; tools(): string[][]; sees(needle: string): boolean; lastImage(): boolean; requestCount(): number; builtinReply?(): string | undefined }>; ownCall: (marker: string) => Record<string, unknown>; builtins: string[] }) {
  const { studio, beta } = await computers();
  const exec = makeExec();
  const script = steps({ studio, beta, exec: exec !== undefined, ownCall: h.ownCall });
  const model = await h.start(script);
  try {
    mkdirSync(join(tmp, "bridge-proof-unused"), { recursive: true });
    world = new World({
      durableHost: true, shellMode: () => "attached",
      group: { routing: agentRouting({ tree: treeOf(studio), home: join(tmp, "bridge-proof-unused"), os: hostOs() }), ...(exec === undefined ? {} : { exec }) },
      // This computer's own judgement of what a transfer reads of its disk. The daemon's is `botPathsJudge` (the bots' approval check, the
      // level and its one card); the world's computer is at fully automatic, where that check asks nothing for an ordinary file, so the
      // stand-in lets the read through and says it did. Without any judge a transfer that touches this disk is refused (the door's guard).
      judgeHere: () => async () => {},
      extraBackends: (wire, w) => [backendOf(h.id, wire, w, h.entry, h.env(model.url))],
    });
    const r = await world.delegate("go", { backend: h.id });
    const w = world;
    await waitFor(() => w.parentInputs().some((i) => i.input.from === "task-notification"), "the delegated session to end its turn", 280_000);
    await sleep(500);
    const calls = callsOf(w, r.sessionId);
    const marker = join(studio.home, "proj", "local-marker");
    // The ACP lines that name the built-in call's file: what the adapter said of it, if anything.
    let wireText = "";
    try { wireText = readFileSync(join(w.mossHome, r.transcript), "utf8"); } catch { /* no transcript file */ }
    const builtinWire = wireText.split("\n").filter((l) => l.includes("local-marker")).slice(0, 4).map((l) => l.slice(0, 500));
    const facts = judge({
      harness: h.id, studio, beta, calls, served: model.served, missing: model.missing, exec: exec !== undefined, requestTools: model.tools(),
      instructionSeen: model.sees(INSTRUCTION_MARK), builtinsDeclared: h.builtins, ownMarkerLocal: existsSync(marker), builtinWire, ...(model.builtinReply?.() === undefined ? {} : { builtinReply: model.builtinReply() }),
    });
    // What the run says about itself, for a run that failed: how the delegation ended (the notice the bot got), the driver's own error
    // records, and the end of the session's transcript (the adapter's stderr and the ACP lines, the bridge's token redacted).
    const notices = w.parentInputs().map((i) => JSON.stringify(i.input).slice(0, 600));
    const errors = w.host.history(r.sessionId).filter((x) => x.type === "driver").map((x) => (x as unknown as { event: Record<string, unknown> }).event).filter((e) => /fail|error|exit/i.test(String(e["type"]))).map((e) => JSON.stringify(e).slice(0, 600));
    let transcript = "";
    try { transcript = readFileSync(join(w.mossHome, r.transcript), "utf8"); } catch { transcript = "(no transcript file)"; }
    facts.note = JSON.stringify({ notices, errors, transcriptTail: transcript.slice(-6000), requests: model.requestCount() }, null, 1);
    return { facts, imageSeen: model.lastImage() };
  } finally {
    await model.stop();
  }
}

// ---------------------------------------------------------------- the rows

const codexReady = ON && process.env["CODEX_PATH"] !== undefined && process.env["CODEX_ACP_ENTRY"] !== undefined;
const claudeReady = ON && process.env["CLAUDE_PATH"] !== undefined && process.env["CLAUDE_ACP_ENTRY"] !== undefined;

proof("Codex (codex-acp) through MOSS's real manager and bridge", () => {
  test.skipIf(!codexReady)("attached: the file changes only on Beta, every call shows its environment, the built-in call stays here, nothing of Codex's is hidden", async () => {
    const codex = process.env["CODEX_PATH"]!;
    const model = await directModel(codex);
    const r = await task({
      id: "codex", entry: process.env["CODEX_ACP_ENTRY"]!,
      env: (url) => {
        const home = mkdtempSync(join(tmp, "bp-codex-home-"));
        // A stand-in provider on loopback, and Codex's own sandbox and approvals out of the way (this shows MOSS's door, not Codex's sandbox).
        const config = {
          model, model_provider: "fake", model_providers: { fake: { name: "fake", base_url: url, wire_api: "responses", env_key: "FAKE_KEY", requires_openai_auth: false } },
          sandbox_mode: "danger-full-access", approval_policy: "never",
        };
        return { CODEX_PATH: codex, CODEX_HOME: home, CODEX_CONFIG: JSON.stringify(config), NO_BROWSER: "1", FAKE_KEY: "dummy-not-a-key", OPENAI_API_KEY: "dummy-not-a-key", CODEX_API_KEY: "dummy-not-a-key", RUST_LOG: "info" };
      },
      start: async (script) => {
        const fake = startResponses(script);
        return {
          url: fake.url, stop: () => fake.stop(), served: fake.served, get missing() { return fake.missing; },
          tools: () => fake.seen.filter((s) => !s.guardian).map((s) => s.declared.map((d) => d.name)),
          sees: (needle: string) => fake.seen.some((s) => s.body.includes(needle)),
          lastImage: () => fake.seen.some((s) => s.lastHasImage),
          requestCount: () => fake.seen.length,
          builtinReply: () => fake.builtinReply(),
        };
      },
      ownCall: (marker) => ({ cmd: `echo local > '${marker}'`, yield_time_ms: 10_000 }),
      builtins: ["exec_command", "apply_patch", "view_image"],
    });
    keep("codex", r);
    expect(r.facts.problems).toEqual([]);
  }, 360_000);

});

proof("Claude Code (claude-agent-acp) through MOSS's real manager and bridge", () => {
  test.skipIf(!claudeReady)("attached: the file changes only on Beta, every call shows its environment, the built-in call stays here, nothing of Claude Code's is hidden", async () => {
    const r = await task({
      id: "claude-code", entry: process.env["CLAUDE_ACP_ENTRY"]!,
      env: (url) => ({
        CLAUDE_CODE_EXECUTABLE: process.env["CLAUDE_PATH"]!, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "sk-ant-dummy-not-a-key",
        CLAUDE_CONFIG_DIR: mkdtempSync(join(tmp, "bp-claude-home-")), DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      }),
      start: async (script) => {
        const fake = await startMessages(script);
        return {
          url: fake.url, stop: () => fake.close(), served: fake.served, get missing() { return fake.missing; },
          tools: () => fake.seen.filter((s) => s.tools.length > 0).map((s) => s.tools),
          sees: (needle: string) => fake.seen.some((s) => s.body.includes(needle)),
          lastImage: () => fake.seen.some((s) => s.lastResultHasImage),
          requestCount: () => fake.seen.length,
        };
      },
      ownCall: (marker) => ({ command: `echo local > '${marker}'`, description: "write a marker here" }),
      builtins: ["Bash", "Read", "Write", "Edit"],
    });
    keep("claude-code", r);
    expect(r.facts.problems).toEqual([]);
  }, 360_000);

});
