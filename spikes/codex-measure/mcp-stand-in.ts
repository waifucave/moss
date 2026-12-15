// A stand-in MCP tool server over stdio (NDJSON JSON-RPC), run by Codex as a bridge would be: four tools shaped like
// ours (an exec-like one, an agent one, a stop and a question). Each call answers a fixed text and appends the tool's
// name to the file named by MCP_STAND_IN_LOG, so a run can tell a call reached it. Measurement only.
import { appendFileSync } from "node:fs";

export const TOOLS = [
  { name: "Bash", description: "Runs a command on the computer the session is on.", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
  { name: "Agent", description: "Starts another agent with a task.", inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } },
  { name: "TaskStop", description: "Stops a running task.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "AskUserQuestion", description: "Asks the person a question.", inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } },
] as const;

/** Round 6's extra tools: a 200 KB answer, a 30 s answer, and a picture. */
export const EXTRA_TOOLS = [
  { name: "Long", description: "Answers with 200 KB of text ending in END.", inputSchema: { type: "object", properties: {} } },
  { name: "Slow", description: "Answers after a long wait.", inputSchema: { type: "object", properties: {} } },
  { name: "Shot", description: "Answers with a picture.", inputSchema: { type: "object", properties: {} } },
] as const;
/** With MCP_TOOLSET=plain: tools under the names of Codex's own, apply_patch in JSON (a `patch` string), view_image answering a picture. */
export const PLAIN_TOOLS = [
  { name: "exec_command", description: "Runs a command on the computer the session is on.", inputSchema: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] } },
  { name: "write_stdin", description: "Writes to a running command.", inputSchema: { type: "object", properties: { session_id: { type: "number" }, chars: { type: "string" } }, required: ["session_id"] } },
  { name: "apply_patch", description: "Applies a change to files (JSON, not Codex's grammar).", inputSchema: { type: "object", properties: { patch: { type: "string" } }, required: ["patch"] } },
  { name: "view_image", description: "Shows a picture.", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
] as const;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function answer(msg: { id?: number | string; method?: string; params?: Record<string, unknown> }, log?: string, plain = false, slowMs = 30_000): unknown | Promise<unknown> | undefined {
  if (msg.method === "notifications/cancelled" && log) appendFileSync(log, "CANCELLED\n");
  if (msg.id === undefined || msg.method === undefined) return undefined;
  switch (msg.method) {
    case "initialize":
      return { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: (msg.params?.protocolVersion as string | undefined) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "moss-stand-in", version: "0.0.0" } } };
    case "tools/list":
      return { jsonrpc: "2.0", id: msg.id, result: { tools: [...TOOLS, ...EXTRA_TOOLS, ...(plain ? PLAIN_TOOLS : [])] } };
    case "tools/call": {
      const name = String(msg.params?.name ?? "?");
      if (log) appendFileSync(log, `${name}\n`);
      const reply = (content: unknown[]) => ({ jsonrpc: "2.0", id: msg.id, result: { content, isError: false } });
      if (name === "Long") return reply([{ type: "text", text: `${"x".repeat(200_000)}END` }]);
      if (name === "Slow") return new Promise((r) => setTimeout(() => r(reply([{ type: "text", text: "slow done" }])), slowMs));
      if (name === "Shot" || name === "view_image") return reply([{ type: "image", data: PNG, mimeType: "image/png" }, { type: "text", text: "a picture" }]);
      return { jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `stand-in ran ${name}` }], isError: false } };
    }
    case "ping":
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } };
  }
}

if (import.meta.main) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c: string) => {
    buf += c;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        void Promise.resolve(answer(JSON.parse(line), process.env.MCP_STAND_IN_LOG, process.env.MCP_TOOLSET === "plain", Number(process.env.MCP_SLOW_MS ?? 30_000))).then((r) => {
          if (r !== undefined) process.stdout.write(`${JSON.stringify(r)}\n`);
        });
      } catch { /* not ours */ }
    }
  });
}
