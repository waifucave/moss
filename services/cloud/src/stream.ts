// The upstream's answer on its way back: each piece passes as it comes, with only the fields an answer needs, and what it says of its use is noted. The text
// is counted by its length for an answer that ends without a word on its use; it is kept nowhere.
import type { Usage } from "./money";

export interface Heard {
  /** As the upstream says it, once it does. */
  usage?: Usage;
  /** The answer's bytes so far: text, thinking and tool calls. */
  bytes: number;
  /** It came to its end. */
  whole: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const tokens = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const utf8 = new TextEncoder();
/** An answer's tokens where the upstream names none: a token for three bytes, high rather than low. */
export const tokensOf = (bytes: number): number => Math.ceil(bytes / 3);

/** Null where it says nothing that can be counted. */
export function usageOf(v: unknown): Usage | undefined {
  if (!isObj(v)) return undefined;
  const input = tokens(v.prompt_tokens), output = tokens(v.completion_tokens);
  if (input === undefined || output === undefined || input + output === 0) return undefined;
  const details = isObj(v.prompt_tokens_details) ? v.prompt_tokens_details : undefined;
  const cached = tokens(details?.cached_tokens) ?? tokens(v.prompt_cache_hit_tokens);
  return { input, output, ...(cached === undefined ? {} : { cached: Math.min(cached, input) }) };
}

function textBytes(v: unknown): number {
  if (typeof v === "string") return utf8.encode(v).length;
  if (Array.isArray(v)) return v.reduce<number>((n, x) => n + textBytes(x), 0);
  return 0;
}
/** The answer's own bytes in one piece: the providers' names for the text, the thinking and a tool call's arguments. */
function bytesOf(choices: unknown): number {
  let n = 0;
  for (const c of Array.isArray(choices) ? choices : []) {
    const d = isObj(c) && isObj(c.delta) ? c.delta : {};
    n += textBytes(d.content) + Math.max(textBytes(d.reasoning_content), textBytes(d.reasoning));
    for (const t of Array.isArray(d.tool_calls) ? d.tool_calls : []) if (isObj(t) && isObj(t.function)) n += textBytes(t.function.name) + textBytes(t.function.arguments);
  }
  return n;
}

export class UpstreamBroke extends Error {}

/** One line of the stream as it goes on, or undefined for one that doesn't. Throws where the upstream says it failed. */
export function pieceOf(line: string, model: string, heard: Heard): string | undefined {
  if (!line.startsWith("data:")) return undefined;
  const data = line.slice(5).trim();
  if (data === "[DONE]") {
    heard.whole = true;
    return "data: [DONE]\n\n";
  }
  let v: unknown;
  try { v = JSON.parse(data); } catch { return undefined; }
  if (!isObj(v)) return undefined;
  if (v.error !== undefined) throw new UpstreamBroke();
  const usage = usageOf(v.usage);
  if (usage !== undefined) heard.usage = usage;
  heard.bytes += bytesOf(v.choices);
  if (Array.isArray(v.choices) && v.choices.some((c) => isObj(c) && typeof c.finish_reason === "string")) heard.whole = true;
  const out: Obj = { id: typeof v.id === "string" ? v.id : "chatcmpl", object: "chat.completion.chunk", created: tokens(v.created) ?? 0, model, choices: Array.isArray(v.choices) ? v.choices : [] };
  if (usage !== undefined) out.usage = { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output, ...(usage.cached === undefined ? {} : { prompt_tokens_details: { cached_tokens: usage.cached } }) };
  return `data: ${JSON.stringify(out)}\n\n`;
}

/** The answer as it goes on to MOSS. `ended` is called once, however it ends: whole, broken off by the upstream, too long, or given up by the one who asked. */
export function passOn(from: ReadableStream<Uint8Array>, o: { model: string; mostBytes: number; giveUp(): void; ended(heard: Heard): void }): ReadableStream<Uint8Array> {
  const reader = from.getReader();
  const decoder = new TextDecoder();
  const heard: Heard = { bytes: 0, whole: false };
  let rest = "", over = false;
  const end = (): void => { if (!over) { over = true; o.ended(heard); } };
  const broke = (c: ReadableStreamDefaultController<Uint8Array>): void => {
    c.enqueue(utf8.encode(`data: ${JSON.stringify({ error: { type: "server_error", code: "upstream_error", message: "The answer broke off on the model's side." } })}\n\n`));
    c.close();
    o.giveUp();
    end();
  };
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = rest.split(/\r?\n/);
          rest = done ? "" : lines.pop()!;
          let out = "";
          for (const line of lines) out += pieceOf(line, o.model, heard) ?? "";
          if (out !== "") c.enqueue(utf8.encode(out));
          if (done) {
            // Closed with no end of its own: cut off, and MOSS is told so rather than taking the part for the whole.
            if (!heard.whole) { broke(c); return; }
            c.close();
            end();
            return;
          }
          if (heard.bytes > o.mostBytes) { broke(c); return; }
          if (out !== "") return;
        }
      } catch { broke(c); }
    },
    cancel() {
      o.giveUp();
      end();
    },
  });
}
