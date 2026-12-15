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

export function answer(msg: { id?: number | string; method?: string; params?: Record<string, unknown> }, log?: string): unknown | undefined {
  if (msg.id === undefined || msg.method === undefined) return undefined;
  switch (msg.method) {
    case "initialize":
      return { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: (msg.params?.protocolVersion as string | undefined) ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "moss-stand-in", version: "0.0.0" } } };
    case "tools/list":
      return { jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } };
    case "tools/call": {
      const name = String(msg.params?.name ?? "?");
      if (log) appendFileSync(log, `${name}\n`);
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
        const r = answer(JSON.parse(line), process.env.MCP_STAND_IN_LOG);
        if (r !== undefined) process.stdout.write(`${JSON.stringify(r)}\n`);
      } catch { /* not ours */ }
    }
  });
}
