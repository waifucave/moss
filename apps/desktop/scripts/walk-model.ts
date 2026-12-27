// The made-up model of the walk (walk-probe.ts): Anthropic's Messages API on 127.0.0.1, answering a person's plain words with a
// scripted turn of several rounds (a thought, words streamed a few at a time, calls of tools), at the pace a real model writes. It
// takes no key, sends nothing anywhere and knows nothing of the product: what a session shows is what the engine made of these rounds.
import { randomUUID } from "node:crypto";
import { toolNamed } from "../../../scripts/acceptance/fake-anthropic";

export interface Call { tool: string; input: Record<string, unknown> }
/** One answer of the model within a turn: what it thinks, says and calls. `pace` is the wait between two pieces of its words. */
export interface Round { think?: string; text?: string; calls?: Call[]; pace?: number; /** Before its first word. */ wait?: number; /** Provider-reported usage, to exercise automatic compaction without a huge request. */ inputTokens?: number; /** The request is refused (an overloaded or failing provider). */ refuse?: { status: number; type: string; message: string } }
export interface Turn { phrase: string; title?: string; rounds: Round[] | ((n: number) => Round | undefined) }

type Block = { type?: string; text?: string; content?: unknown };
type Msg = { role?: string; content?: string | Block[] };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const wordsOf = (m: Msg): string => typeof m.content === "string" ? m.content : (m.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
/** What the engine adds beside a person's words is not the person's. */
const plain = (s: string): string => s.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, "").replace(/<task-notification[\s\S]*?(?:<\/task-notification>|$)/g, "");

/** What the walk has an agent remember. No person's message holds these words, so a request that has them got them from the project's memory. */
export const NOTE = "Closed on the first Monday of the month";

export interface WalkModel { url: string; asked(): { at: number; kind: string; said: string; /** The request holds the note a session before it kept (`NOTE`). */ note: boolean }[]; /** The provider can't be reached (`true`): every connection is dropped. */ gone(v: boolean): void; stop(): void }

export function startWalkModel(port: number, turns: () => Turn[], say: (line: string) => void, summary?: string): WalkModel {
  const asked: ReturnType<WalkModel["asked"]> = [];
  const unknown = new Set<string>();
  const open = () => Bun.serve({
    hostname: "127.0.0.1", port, idleTimeout: 0,
    async fetch(req) {
      const raw = await req.text().catch(() => "");
      const path = new URL(req.url).pathname;
      if (req.method !== "POST" || !path.endsWith("/messages")) return Response.json({ type: "error", error: { type: "not_found_error", message: "not served" } }, { status: 404 });
      const body = JSON.parse(raw || "{}") as { model?: string; stream?: boolean; tools?: { name?: string }[]; messages?: Msg[] };
      const messages = body.messages ?? [];
      const all = turns();
      // The newest message a script knows; what the model did since then says which round is next.
      let at = -1;
      let turn: Turn | undefined;
      for (let i = messages.length - 1; i >= 0 && turn === undefined; i--) {
        if (messages[i]!.role !== "user") continue;
        const said = plain(wordsOf(messages[i]!));
        // The last one said, when a message holds several.
        turn = all.map((t) => ({ t, p: said.lastIndexOf(t.phrase) })).filter((x) => x.p >= 0).sort((a, b) => b.p - a.p || b.t.phrase.length - a.t.phrase.length)[0]?.t;
        if (turn !== undefined) at = i;
      }
      const first = messages.map(wordsOf).join("\n");
      const title = /^USER MESSAGE:/.test(first.trimStart());
      // When the runtime summarizes over a cached prefix it still sends the tools and the newest user message.
      // Its final instruction asks for a summary. Replaying the user's slow turn here would stall the compaction itself.
      const last = messages.at(-1);
      const compact = last?.role === "user" && /conversation above is being compacted|compacting a conversation/i.test(wordsOf(last));
      const tools = (body.tools ?? []).map((t) => String(t.name ?? ""));
      let round: Round;
      let kind = "turn";
      if (title) { kind = "title"; round = { text: turn?.title ?? "A new session", pace: 0 }; }
      else if (summary !== undefined && compact) { kind = "summary"; round = { text: summary, pace: 0 }; }
      else if (tools.length === 0) { kind = "other"; round = { text: "The person and the agent worked on the shop: the sign-out loop is fixed, the release notes are written, and the menus on three screens are still open.", pace: 0 }; }
      else if (turn === undefined) round = { text: "All right." };
      else {
        const n = messages.slice(at + 1).filter((m) => m.role === "assistant").length;
        round = (typeof turn.rounds === "function" ? turn.rounds(n) : turn.rounds[n]) ?? { text: "That’s done." };
      }
      asked.push({ at: Date.now(), kind, said: (turn?.phrase ?? "").slice(0, 60), note: raw.includes(NOTE) });
      const id = `msg_walk_${randomUUID().slice(0, 12)}`;
      if (round.refuse !== undefined) return Response.json({ type: "error", error: { type: round.refuse.type, message: round.refuse.message } }, { status: round.refuse.status });
      const calls = (round.calls ?? []).flatMap((c) => {
        const name = tools.find((t) => t === c.tool) ?? tools.find((t) => toolNamed(t, c.tool));
        if (name === undefined && !unknown.has(c.tool)) { unknown.add(c.tool); say(`model: no tool ${c.tool} is offered (${tools.join(",").slice(0, 900)})`); }
        return name === undefined ? [] : [{ id: `toolu_walk_${randomUUID().replaceAll("-", "").slice(0, 16)}`, name, input: c.input }];
      });
      const usage = { input_tokens: round.inputTokens ?? Math.min(150_000, Math.ceil(raw.length / 5)), output_tokens: Math.max(4, Math.ceil((round.text ?? "").length / 4)) };
      const stop = calls.length > 0 ? "tool_use" : "end_turn";
      if (body.stream !== true) {
        return Response.json({ id, type: "message", role: "assistant", model: body.model, content: [...(round.text !== undefined ? [{ type: "text", text: round.text }] : []), ...calls.map((c) => ({ type: "tool_use", ...c }))], stop_reason: stop, stop_sequence: null, usage });
      }
      const pace = round.pace ?? 18;
      const enc = new TextEncoder();
      let off = false;
      return new Response(new ReadableStream<Uint8Array>({
        async start(c) {
          const put = (type: string, o: object) => { if (!off) try { c.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)); } catch { off = true; } };
          req.signal.addEventListener("abort", () => { off = true; });
          put("message_start", { message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
          for (let t = 0; t < (round.wait ?? 0) && !off; t += 100) await sleep(100);
          let i = 0;
          if (round.think !== undefined) {
            put("content_block_start", { index: i, content_block: { type: "thinking", thinking: "", signature: "" } });
            for (const w of round.think.match(/\S+\s*/g) ?? []) { if (off) break; put("content_block_delta", { index: i, delta: { type: "thinking_delta", thinking: w } }); await sleep(pace); }
            put("content_block_delta", { index: i, delta: { type: "signature_delta", signature: "d2Fsaw==" } });
            put("content_block_stop", { index: i++ });
          }
          if (round.text !== undefined) {
            put("content_block_start", { index: i, content_block: { type: "text", text: "" } });
            for (const w of pace === 0 ? [round.text] : round.text.match(/\s*\S+\s*/g) ?? [round.text]) { if (off) break; put("content_block_delta", { index: i, delta: { type: "text_delta", text: w } }); if (pace > 0) await sleep(pace); }
            put("content_block_stop", { index: i++ });
          }
          for (const call of calls) {
            put("content_block_start", { index: i, content_block: { type: "tool_use", id: call.id, name: call.name, input: {} } });
            const j = JSON.stringify(call.input);
            for (let k = 0; k < j.length && !off; k += 60) { put("content_block_delta", { index: i, delta: { type: "input_json_delta", partial_json: j.slice(k, k + 60) } }); if (pace > 0) await sleep(6); }
            put("content_block_stop", { index: i++ });
          }
          put("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
          put("message_stop", {});
          try { c.close(); } catch { /* the reader went */ }
        },
        cancel() { off = true; },
      }), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    },
  });
  let server: ReturnType<typeof open> | undefined = open();
  return {
    url: `http://127.0.0.1:${server.port}`, asked: () => asked,
    gone: (v) => { if (v) { void server?.stop(true); server = undefined; } else server ??= open(); },
    stop: () => void server?.stop(true),
  };
}
