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
  /** The parameters' JSON schema as declared (cut), for a function tool. */
  schema?: string;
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
  /** A guardian (approval review) request: it asks for a structured JSON answer. */
  guardian: boolean;
  /** Every top-level key of the body: its type and size, or a short value (never `input` or `instructions` text). */
  keys: Record<string, string>;
  /** Whether the needle (the server's name) occurs in the body's tools, instructions and input. */
  has: { tools: boolean; instructions: boolean; input: boolean };
  /** The last tool output's full length in characters, its last 100, and whether it carries a picture. */
  lastOutputChars?: number;
  lastOutputTail?: string;
  lastOutputHasImage?: boolean;
  /** Around the first "truncated" in the last tool output, when Codex cut it. */
  lastOutputCutNote?: string;
  /** Where the marker text sits in the request: `instructions`, `tools`, or `input[i]:<role>`. */
  markerAt?: string[];
}

export type ScriptedCall =
  | { type: "function_call"; name: string; namespace?: string; arguments: string; label: string }
  | { type: "custom_tool_call"; name: string; input: string; label: string }
  /** A call of the client-executed `tool_search` tool (declared as `{type:"tool_search", execution:"client"}`): Codex runs the search itself. */
  | { type: "tool_search_call"; arguments: Record<string, unknown>; label: string };

export type Reply = { kind: "text"; text: string } | { kind: "call"; call: ScriptedCall };

/** The reply for a request: `outputs` tool results are already in its input. */
export type Script = (req: CapturedRequest) => Reply;

export function declaredOf(tools: unknown): DeclaredTool[] {
  if (!Array.isArray(tools)) return [];
  const one = (t: unknown): DeclaredTool => {
    const o = (t ?? {}) as Record<string, unknown>;
    const type = typeof o.type === "string" ? o.type : "?";
    const name = typeof o.name === "string" ? o.name : type;
    const inner = Array.isArray(o.tools) ? (o.tools as Record<string, unknown>[]).map((x) => String(x.name ?? "?")) : undefined;
    const description = typeof o.description === "string" ? o.description : undefined;
    const sch = o.parameters ?? o.input_schema;
    return { type, name, ...(sch === undefined ? {} : { schema: JSON.stringify(sch).slice(0, 2000) }), ...(inner ? { tools: inner } : {}), ...(description ? { description: description.slice(0, 12_000) } : {}) };
  };
  // A code-mode model's tools ride in an `additional_tools` input item, its plain tools inside a namespace called
  // `functions`: those are this list's top level, as a direct model's are.
  return tools.flatMap((t) => {
    const o = (t ?? {}) as { type?: unknown; name?: unknown; tools?: unknown };
    return o.type === "namespace" && o.name === "functions" && Array.isArray(o.tools) ? (o.tools as unknown[]).map(one) : [one(t)];
  });
}

function outputText(item: Record<string, unknown>): string {
  const o = item.output;
  if (typeof o === "string") return o;
  try { return JSON.stringify(o ?? item.tools ?? item); } catch { return ""; }
}

const mentions = (v: unknown, needle: string): boolean => { try { return JSON.stringify(v ?? null).includes(needle); } catch { return false; } };

const cutNote = (s: string): string | undefined => { const at = s.search(/truncat/i); return at < 0 ? undefined : s.slice(Math.max(0, at - 80), at + 120); };

export function capture(path: string, body: unknown, at = Date.now(), needle = "moss_m1", marker?: string): CapturedRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const text = (b.text ?? {}) as { format?: { type?: string } };
  const keys: Record<string, string> = {};
  for (const [k, v] of Object.entries(b)) {
    keys[k] = k === "input" || k === "instructions" ? (Array.isArray(v) ? `array(${v.length})` : `${typeof v}(${String(v ?? "").length})`) : (JSON.stringify(v) ?? "undefined").slice(0, 200);
  }
  const input = Array.isArray(b.input) ? (b.input as Record<string, unknown>[]) : [];
  const addl = input.filter((i) => i.type === "additional_tools").flatMap((i) => (Array.isArray(i.tools) ? (i.tools as unknown[]) : []));
  const outs = input.filter((i) => typeof i.type === "string" && i.type.endsWith("_output"));
  const last = outs.at(-1);
  return {
    at, path, guardian: text.format?.type === "json_schema" || /guardian/i.test(String(b.instructions ?? "").slice(0, 2000)), keys,
    has: { tools: mentions(b.tools, needle) || mentions(addl, needle), instructions: mentions(b.instructions, needle), input: mentions(input.filter((i) => i.type !== "additional_tools"), needle) },
    ...(typeof b.model === "string" ? { model: b.model } : {}), tools: declaredOf([...(Array.isArray(b.tools) ? b.tools : []), ...addl]), outputs: outs.length,
    ...(last ? { lastOutput: outputText(last).slice(0, 3000), lastOutputChars: outputText(last).length, lastOutputTail: outputText(last).slice(-100), lastOutputHasImage: JSON.stringify(last).includes("input_image"), ...(cutNote(outputText(last)) === undefined ? {} : { lastOutputCutNote: cutNote(outputText(last)) }) } : {}),
    ...(marker === undefined ? {} : { markerAt: [...(mentions(b.instructions, marker) ? ["instructions"] : []), ...(mentions(b.tools, marker) ? ["tools"] : []), ...input.flatMap((it, i) => (mentions(it, marker) ? [`input[${i}]:${String(it.role ?? it.type)}`] : []))] }),
  };
}

const sse = (events: { type: string; [k: string]: unknown }[]): string => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");

export function replyBody(reply: Reply, n: number): string {
  const id = `resp_${n}`;
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  const item = reply.kind === "text"
    ? { type: "message", id: `msg_${n}`, role: "assistant", content: [{ type: "output_text", text: reply.text }] }
    : reply.call.type === "tool_search_call"
      ? { type: "tool_search_call", id: `ts_${n}`, call_id: `call_${n}`, execution: "client", arguments: reply.call.arguments }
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
  /** The raw body of the first request, and of the first guardian request (cut at 600 KB), for the artifact. */
  raws: { kind: "first" | "guardian"; at: number; body: string }[];
  stop(): void;
}

export function startFakeResponses(script: Script, onServe?: (req: CapturedRequest, reply: Reply) => void, needle = "moss_m1", marker?: string): FakeResponses {
  const requests: CapturedRequest[] = [];
  const other: string[] = [];
  const raws: FakeResponses["raws"] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (req.method === "POST" && path.endsWith("/responses")) {
        let body: unknown;
        try { body = await req.json(); } catch { body = {}; }
        const cap = capture(path, body, Date.now(), needle, marker);
        requests.push(cap);
        const kind = cap.guardian ? "guardian" : "first";
        if (!raws.some((r) => r.kind === kind)) raws.push({ kind, at: cap.at, body: JSON.stringify(body).slice(0, 600_000) });
        const reply = script(cap);
        onServe?.(cap, reply);
        return new Response(replyBody(reply, requests.length), { headers: { "content-type": "text/event-stream" } });
      }
      other.push(`${req.method} ${path}`);
      return new Response(JSON.stringify({ error: { message: "stand-in: not served" } }), { status: 404, headers: { "content-type": "application/json" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, other, raws, stop: () => void server.stop(true) };
}
