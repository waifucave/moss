// The upstream's answer on its way back: each event passes as it comes, under the name MOSS asked for, and what it says of its use is noted. The text is
// counted by its length for an answer that ends without a word on what it wrote; it is kept nowhere.
import type { Usage } from "./money";

export interface Heard {
  /** What it read, said when it begins. */
  input?: Omit<Usage, "output">;
  /** What it wrote, thinking and all, said when it ends. */
  output?: number;
  /** The answer's bytes so far: text, thinking and tool calls. */
  bytes: number;
  /** It came to its end. */
  whole: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const tokens = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);
const utf8 = new TextEncoder();
/** An answer that broke off: a token for three bytes, or as many as so fast a model writes in that time, since most of its thinking is never sent. */
const BYTES_A_TOKEN = 3, TOKENS_A_SECOND = 200;
export const reckoned = (bytes: number, ms: number): number => Math.max(Math.ceil(bytes / BYTES_A_TOKEN), Math.ceil((ms / 1000) * TOKENS_A_SECOND));

/** Undefined where it says nothing that can be counted. */
export function readOf(v: unknown): Heard["input"] {
  if (!isObj(v)) return undefined;
  const input = tokens(v.input_tokens);
  if (input === undefined) return undefined;
  const written = tokens(v.cache_creation_input_tokens) ?? 0;
  const writeHour = Math.min(written, tokens(isObj(v.cache_creation) ? v.cache_creation.ephemeral_1h_input_tokens : undefined) ?? 0);
  return { input, write: written - writeHour, writeHour, cached: tokens(v.cache_read_input_tokens) ?? 0 };
}

const PASSED = new Set(["ping", "message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]);
const event = (v: Obj): string => `event: ${String(v.type)}\ndata: ${JSON.stringify(v)}\n\n`;
const bytes = (v: unknown): number => (typeof v === "string" ? utf8.encode(v).length : 0);

export class UpstreamBroke extends Error {
  constructor(readonly overloaded: boolean) { super("the upstream broke off"); }
}

/** One line of the stream as it goes on, or undefined for one that doesn't. Throws where the upstream says it failed. */
export function pieceOf(line: string, model: string, heard: Heard): string | undefined {
  if (!line.startsWith("data:")) return undefined;
  let v: unknown;
  try { v = JSON.parse(line.slice(5)); } catch { throw new UpstreamBroke(false); }
  if (!isObj(v) || typeof v.type !== "string") throw new UpstreamBroke(false);
  if (v.type === "error") throw new UpstreamBroke(isObj(v.error) && v.error.type === "overloaded_error");
  if (!PASSED.has(v.type)) return undefined;
  if (v.type === "message_start" && isObj(v.message)) {
    heard.input = readOf(v.message.usage) ?? heard.input;
    return event({ ...v, message: { ...v.message, model } });
  }
  if (v.type === "content_block_start" && isObj(v.content_block)) heard.bytes += bytes(v.content_block.text) + bytes(v.content_block.name);
  if (v.type === "content_block_delta" && isObj(v.delta)) heard.bytes += bytes(v.delta.text) + bytes(v.delta.thinking) + bytes(v.delta.partial_json);
  if (v.type === "message_delta" && isObj(v.usage)) {
    heard.output = tokens(v.usage.output_tokens) ?? heard.output;
    heard.input ??= readOf(v.usage);
  }
  if (v.type === "message_stop") heard.whole = true;
  return event(v);
}

/** The answer as it goes on to MOSS. `ended` is called once, however it ends: whole, broken off by the upstream, too long, or given up by the one who asked. */
export function passOn(from: ReadableStream<Uint8Array>, o: { model: string; mostBytes: number; giveUp(): void; ended(heard: Heard): void }): ReadableStream<Uint8Array> {
  const reader = from.getReader();
  const decoder = new TextDecoder();
  const heard: Heard = { bytes: 0, whole: false };
  let rest = "", over = false;
  const end = (): void => { if (!over) { over = true; o.ended(heard); } };
  const broke = (c: ReadableStreamDefaultController<Uint8Array>, overloaded = false): void => {
    c.enqueue(utf8.encode(event({ type: "error", error: { type: overloaded ? "overloaded_error" : "api_error", message: overloaded ? "The model has too many requests right now." : "The answer broke off on the model's side." } })));
    c.close();
    o.giveUp();
    end();
  };
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      let out = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = rest.split(/\r?\n/);
          rest = done ? "" : lines.pop()!;
          out = "";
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
      } catch (err) {
        // What came before the failure in the same piece belongs to the answer.
        if (err instanceof UpstreamBroke && out !== "") c.enqueue(utf8.encode(out));
        broke(c, err instanceof UpstreamBroke && err.overloaded);
      }
    },
    cancel() {
      o.giveUp();
      end();
    },
  });
}
