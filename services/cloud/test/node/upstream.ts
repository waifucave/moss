// The made-up upstream the tests run against: it answers `POST /v1/messages` as the plan put for it says, counts a request where it is asked to, and
// remembers what it was sent. Every request the Worker makes in tests lands here; nothing reaches a network.

export interface Plan {
  /** The answer's pieces of text. */
  text?: string[];
  /** What it thinks first, with the signature it wants back. */
  thinking?: { text: string; signature: string };
  toolCall?: { id: string; name: string; arguments: string };
  /** What it says it used; null: nothing. */
  usage?: { input: number; write?: number; writeHour?: number; cached?: number; output: number } | null;
  stop?: string;
  /** The stream ends here with no end of its own. */
  breaks?: "cut" | "error-frame";
  /** An HTTP refusal instead of an answer. */
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  /** Before each piece. */
  pauseMs?: number;
  /** Before the answer begins. */
  waitMs?: number;
}

export interface Sent { url: string; headers: Record<string, string>; body: Record<string, unknown> }

export const UPSTREAM = "https://upstream.test";

export function createUpstream() {
  const plans: Plan[] = [];
  let sent: Sent[] = [], counted: Sent[] = [];
  let tokens: number | undefined;
  let given = 0;
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  const answer = (plan: Plan): Response => {
    if (plan.status !== undefined) return new Response(plan.body ?? "", { status: plan.status, headers: { "content-type": "application/json", ...plan.headers } });
    const frame = (v: { type: string; [k: string]: unknown }) => `event: ${v.type}\ndata: ${JSON.stringify(v)}\n\n`;
    const u: NonNullable<Plan["usage"]> | null = plan.usage === undefined ? { input: 100, output: 10 } : plan.usage;
    const read = u === null ? {} : { input_tokens: u.input, cache_creation_input_tokens: (u.write ?? 0) + (u.writeHour ?? 0), cache_read_input_tokens: u.cached ?? 0, cache_creation: { ephemeral_5m_input_tokens: u.write ?? 0, ephemeral_1h_input_tokens: u.writeHour ?? 0 } };
    const frames = [frame({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "vendor-its-own-name", content: [], stop_reason: null, stop_sequence: null, ...(u === null ? {} : { usage: { ...read, output_tokens: 1 } }) } }), frame({ type: "ping" })];
    let index = -1;
    const block = (content_block: unknown, ...deltas: unknown[]): void => {
      index += 1;
      frames.push(frame({ type: "content_block_start", index, content_block }), ...deltas.map((delta) => frame({ type: "content_block_delta", index, delta })), frame({ type: "content_block_stop", index }));
    };
    if (plan.thinking) block({ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: plan.thinking.text }, { type: "signature_delta", signature: plan.thinking.signature });
    const text = plan.text ?? ["Hello."];
    if (text.length > 0) block({ type: "text", text: "" }, ...text.map((t) => ({ type: "text_delta", text: t })));
    if (plan.toolCall) block({ type: "tool_use", id: plan.toolCall.id, name: plan.toolCall.name, input: {} }, { type: "input_json_delta", partial_json: plan.toolCall.arguments });
    if (plan.breaks !== undefined) frames.pop();
    if (plan.breaks === "error-frame") frames.push(frame({ type: "error", error: { type: "api_error", message: plan.body ?? "it failed" } }));
    if (plan.breaks === undefined) frames.push(frame({ type: "message_delta", delta: { stop_reason: plan.stop ?? (plan.toolCall ? "tool_use" : "end_turn"), stop_sequence: null }, ...(u === null ? {} : { usage: { output_tokens: u.output } }) }), frame({ type: "message_stop" }));
    const utf8 = new TextEncoder();
    let i = 0;
    return new Response(new ReadableStream<Uint8Array>({
      async pull(c) {
        if (plan.pauseMs !== undefined) await new Promise((r) => setTimeout(r, plan.pauseMs));
        const next = frames[i++];
        if (next !== undefined) c.enqueue(utf8.encode(next));
        else if (plan.breaks === "cut") c.error(new Error("cut"));
        else c.close();
      },
      cancel() { given += 1; },
    }), { headers: { "content-type": "text/event-stream" } });
  };
  /** One request of a turn, to whichever address. */
  const take = async (request: Request): Promise<Response> => {
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => { headers[k] = v; });
    const one = { url: request.url, headers, body: (await request.json()) as Record<string, unknown> };
    if (new URL(request.url).pathname.endsWith("/count_tokens")) {
      counted.push(one);
      return tokens === undefined ? new Response("{}", { status: 429 }) : json({ input_tokens: tokens });
    }
    sent.push(one);
    const plan = plans.shift() ?? {};
    if (plan.waitMs !== undefined) await new Promise((r) => setTimeout(r, plan.waitMs));
    return answer(plan);
  };
  const plan = (...more: Plan[]): void => void plans.push(...more);
  return {
    take, plan, sent: () => sent,
    async outbound(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.host === "control.test") {
        if (url.pathname === "/plan") { plan(...((await request.json()) as Plan[])); return json({}); }
        // What it counts a request as from now on; until then it doesn't say.
        if (url.pathname === "/counts") { tokens = (await request.json()) as number; return json({}); }
        if (url.pathname === "/sent") return json({ sent, counted, given });
        plans.length = 0; sent = []; counted = []; given = 0; tokens = undefined;
        return json({});
      }
      if (url.origin !== UPSTREAM) return new Response(`outbound request refused in tests: ${url.host}`, { status: 599 });
      return take(request);
    },
  };
}
