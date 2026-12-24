// The made-up upstream the tests run against: it answers `POST /v1/chat/completions` as the plan put for it says, and remembers what it was sent. Every
// request the Worker makes in tests lands here; nothing reaches a network.

export interface Plan {
  /** The answer's pieces of text. */
  text?: string[];
  toolCall?: { id: string; name: string; arguments: string };
  /** What it says it used; null: nothing. */
  usage?: { prompt: number; completion: number; cached?: number } | null;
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
  let sent: Sent[] = [];
  let given = 0;
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  const answer = (plan: Plan): Response => {
    if (plan.status !== undefined) return new Response(plan.body ?? "", { status: plan.status, headers: { "content-type": "application/json", ...plan.headers } });
    const frame = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
    const chunk = (delta: unknown, finish: string | null = null) => frame({ id: "gen-1", object: "chat.completion.chunk", created: 1, model: "vendor/its-own-name", provider: "someone", choices: [{ index: 0, delta, finish_reason: finish }] });
    const frames = (plan.text ?? ["Hello."]).map((content) => chunk({ role: "assistant", content }));
    if (plan.toolCall) frames.push(chunk({ tool_calls: [{ index: 0, id: plan.toolCall.id, type: "function", function: { name: plan.toolCall.name, arguments: plan.toolCall.arguments } }] }));
    if (plan.breaks === "error-frame") frames.push(frame({ error: { message: plan.body ?? "it failed", code: 500 } }));
    if (plan.breaks === undefined) {
      frames.push(chunk({}, plan.toolCall ? "tool_calls" : "stop"));
      const u = plan.usage === undefined ? { prompt: 100, completion: 10, cached: 0 } : plan.usage;
      if (u !== null) frames.push(frame({ id: "gen-1", choices: [], usage: { prompt_tokens: u.prompt, completion_tokens: u.completion, cost: 0.5, ...(u.cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: u.cached } }) } }));
      frames.push("data: [DONE]\n\n");
    }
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
    sent.push({ url: request.url, headers, body: (await request.json()) as Record<string, unknown> });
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
        if (url.pathname === "/sent") return json({ sent, given });
        plans.length = 0; sent = []; given = 0;
        return json({});
      }
      if (url.origin !== UPSTREAM) return new Response(`outbound request refused in tests: ${url.host}`, { status: 599 });
      return take(request);
    },
  };
}
