// Live calls only. A transcript, a copied session and a history replay are never sources.
// The temporary join is per query. Only a tool name and two increments reach the ledger.
import { schemaError } from "../tree/run-tool";

export type CountTool = (name: string, field: "calls" | "invalid") => void;
export type ToolResultCount = (tool: string, failed: boolean) => void;
export type SessionToolCount = ((session: string, ...args: Parameters<CountTool>) => void) & {
  result?: (session: string, tool: string, failed: boolean) => void;
};

/** Private sessions and sessions no longer here contribute nothing, even on a late answer. */
export function sessionToolCount(view: (id: string) => { private?: boolean } | undefined, ledger: () => { countTool: CountTool } | undefined, report?: ToolResultCount): SessionToolCount {
  const count: SessionToolCount = (session, name, field) => {
    try {
      const current = view(session);
      if (current && !current.private) ledger()?.countTool(name, field);
    } catch { /* a diagnostic never stops the tool */ }
  };
  if (report) count.result = (session, name, failed) => {
    try {
      const current = view(session);
      if (current && !current.private) report(name, failed);
    } catch { /* optional */ }
  };
  return count;
}

/** The one server of MOSS's own tools for its bots; no plugin or connector can take its name. */
const CORE = "mcp__moss_core__";

export function toolName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return;
  // The bridge server's random suffix belongs to a session, never to the tool.
  const name = raw.replace(/^mcp__moss_(?:[a-f0-9]{16}|core)__/, "");
  return /^[a-zA-Z0-9_.-]{1,128}$/.test(name) ? name : undefined;
}

// An error alone says nothing about the arguments. Count explicit input diagnostics
// from the runtime and MCP only. Don't treat permission, network or command failures as mistakes.
export function invalidCall(output: unknown): boolean {
  const first = Array.isArray(output) ? output[0]?.text : output;
  if (typeof first !== "string") return false;
  const line = first.slice(0, 256).replace(/^(?:Error: |MCP error -32602: )/i, "");
  return /^(?:This call did not run\. Send it again with complete, valid JSON arguments\.|Not a valid call:|Invalid (?:arguments|params|input)\b|Unknown tool\b|Structured output validation failed:)/i.test(line)
    || /^(?:[\w.-]+: )?(?:input(?:\.\w+)?|["`]?\w+["`]?) (?:is required and must be |must be (?:an? |one of |true|false)|requires (?:both |a string field|string fields|exactly one of ))/.test(line)
    || /^(?:[\w.-]+ wasn't run: arguments\b|run_tool takes |Sessions takes do:|Name the session: its id, from list or search\.|Write the task\.|Name the words in query\.)/.test(line);
}

/** Before ACP turns a tool name into a free-form title (sometimes an entire command). */
export class ToolCalls {
  readonly #seen = new Map<string, { name: string; mismatch: boolean; external: boolean } | null>();
  /** `ours`: whether a tool of the bridge's is MOSS's own, by its name there. */
  constructor(private readonly count: CountTool, private readonly schemas?: ReadonlyMap<string, unknown>, private readonly result?: ToolResultCount, private readonly ours?: (name: string) => boolean) {}

  start(id: unknown, raw: unknown, input?: unknown): void {
    const name = toolName(raw);
    if (!name || typeof id !== "string" || !id || this.#seen.has(id)) return;
    // Keep only the verdict. The server may accept a compatibility spelling, so use it
    // only if the call actually fails. Never change which calls run.
    const schema = this.schemas?.get(name);
    let mismatch = false;
    if (schema !== undefined) {
      try {
        mismatch = schemaError(schema, input) !== undefined;
      } catch { /* a diagnostic must not fail the call */ }
    }
    this.#seen.set(id, { name, mismatch, external: name.startsWith("mcp__") || (raw !== name && !`${raw as string}`.startsWith(CORE) && this.ours?.(name) !== true) });
    if (this.#seen.size > 4096) this.#seen.delete(this.#seen.keys().next().value!);
    this.count(name, "calls");
  }

  end(id: unknown, failed: boolean, output: unknown, cancelled = false): void {
    if (typeof id !== "string") return;
    const call = this.#seen.get(id);
    if (!call) return;
    this.#seen.set(id, null);
    if (cancelled) return;
    this.result?.(call.external ? "other" : call.name, failed);
    if (failed && (call.mismatch || invalidCall(output))) this.count(call.name, "invalid");
  }

  frame(raw: unknown, hostName?: (name: string) => string): void {
    const m = raw as { type?: string; parent_tool_use_id?: unknown; message?: { content?: unknown } };
    if (m?.type === "result" && !m.parent_tool_use_id) this.#seen.clear();
    if (!Array.isArray(m?.message?.content)) return;
    for (const b of m.message.content) {
      if (m.type === "assistant" && b?.type === "tool_use" && typeof b.name === "string") this.start(b.id, hostName?.(b.name) ?? b.name, b.input);
      if (m.type === "user" && b?.type === "tool_result") this.end(b.tool_use_id,
        b.is_error === true || b.error === true, b.content, !!(b.denied || b.interrupted));
    }
  }
}
