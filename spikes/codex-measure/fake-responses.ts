// A scripted stand-in for the Responses API on loopback: records each request's declared tools and answers with
// scripted tool calls or a final text. No credential, no network beyond the runner. Measurement only.

export interface DeclaredTool {
  /** "function", "custom", "namespace", "local_shell", "web_search"… as the request declared it. */
  type: string;
  /** The group's name for a namespace, else the tool's. */
  name: string;
  /** For a namespace: the tool names inside it. */
  tools?: string[];
  /** The definition's own text (description), cut. */
  description?: string;
}

export interface CapturedRequest {
  at: number;
  path: string;
  model?: string;
  tools: DeclaredTool[];
  /** How many tool outputs the request's input already carries (the script's position). */
  outputs: number;
  /** The last tool output's text (cut), when there is one. */
  lastOutput?: string;
}

export type ScriptedCall =
  | { type: "function_call"; name: string; namespace?: string; arguments: string; label: string }
  | { type: "custom_tool_call"; name: string; input: string; label: string };

export type Reply = { kind: "text"; text: string } | { kind: "call"; call: ScriptedCall };

/** The reply for a request: `outputs` tool results are already in its input. */
export type Script = (req: CapturedRequest) => Reply;

export function declaredOf(tools: unknown): DeclaredTool[] {
  if (!Array.isArray(tools)) return [];
  return tools.map((t) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const type = typeof o.type === "string" ? o.type : "?";
    const name = typeof o.name === "string" ? o.name : type;
    const inner = Array.isArray(o.tools) ? (o.tools as Record<string, unknown>[]).map((x) => String(x.name ?? "?")) : undefined;
    const description = typeof o.description === "string" ? o.description : undefined;
    return { type, name, ...(inner ? { tools: inner } : {}), ...(description ? { description: description.slice(0, 4000) } : {}) };
  });
}

function outputText(item: Record<string, unknown>): string {
  const o = item.output;
  if (typeof o === "string") return o;
  try { return JSON.stringify(o); } catch { return ""; }
}

export function capture(path: string, body: unknown, at = Date.now()): CapturedRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const input = Array.isArray(b.input) ? (b.input as Record<string, unknown>[]) : [];
  const outs = input.filter((i) => typeof i.type === "string" && i.type.endsWith("_output"));
  const last = outs.at(-1);
  return {
    at, path, ...(typeof b.model === "string" ? { model: b.model } : {}), tools: declaredOf(b.tools), outputs: outs.length,
    ...(last ? { lastOutput: outputText(last).slice(0, 600) } : {}),
  };
}

const sse = (events: { type: string; [k: string]: unknown }[]): string => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

export function replyBody(reply: Reply, n: number): string {
  const id = `resp_${n}`;
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  const item = reply.kind === "text"
    ? { type: "message", id: `msg_${n}`, role: "assistant", content: [{ type: "output_text", text: reply.text }] }
    : reply.call.type === "function_call"
      ? { type: "function_call", id: `fc_${n}`, call_id: `call_${n}`, name: reply.call.name, ...(reply.call.namespace ? { namespace: reply.call.namespace } : {}), arguments: reply.call.arguments }
      : { type: "custom_tool_call", id: `ct_${n}`, call_id: `call_${n}`, name: reply.call.name, input: reply.call.input };
  return sse([
    { type: "response.created", response: { id } },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id, usage } },
  ]);
}

export interface FakeResponses {
  url: string;
  requests: CapturedRequest[];
  /** Every other path asked (models lists, telemetry…): path and method only. */
  other: string[];
  stop(): void;
}

export function startFakeResponses(script: Script, onServe?: (req: CapturedRequest, reply: Reply) => void): FakeResponses {
  const requests: CapturedRequest[] = [];
  const other: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path.endsWith("/responses")) {
        let body: unknown;
        try { body = await req.json(); } catch { body = {}; }
        const cap = capture(path, body);
        requests.push(cap);
        const reply = script(cap);
        onServe?.(cap, reply);
        return new Response(replyBody(reply, requests.length), { headers: { "content-type": "text/event-stream" } });
      }
      other.push(`${req.method} ${path}`);
      return new Response(JSON.stringify({ error: { message: "stand-in: not served" } }), { status: 404, headers: { "content-type": "application/json" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, other, stop: () => void server.stop(true) };
}
