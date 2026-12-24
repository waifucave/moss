// What of a request goes on to the upstream. The body is built anew from the fields a turn of MOSS's needs: the model is the server's own, a picture is only
// one that came in the request itself, a tool only one MOSS runs, and nothing else a request carries leaves this Worker. The parts keep their order and
// their text as they came, MOSS's marks for the cache among them: the upstream's cache of what it read already (most of a turn's cost) works on the
// unchanged beginning of a request, and it takes its own thinking back only as it gave it.

import type { Config, Effort } from "./env";
import { EFFORTS } from "./env";

export type Refused = { refused: "bad_request" | "model_not_found" | "context_length_exceeded"; message: string };
export interface Prepared {
  /** The request as it goes on. */
  body: string;
  /** The same as the upstream counts it for nothing, asked where the reckoning is too near the most it may be. */
  toCount?: string;
  /** The input's tokens as they are reckoned before the upstream counts them: high rather than low. */
  input: number;
  /** The same as an ordinary text has it: what an answer is counted at when the upstream never said. */
  usual: number;
  /** The most it may answer. */
  output: number;
  /** Some of it is to be kept for an hour, which costs more. */
  forAnHour: boolean;
  /** In the middle of a turn: what goes on is a tool's result. */
  midTurn: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (message: string): Refused => ({ refused: "bad_request", message });
class Bad extends Error {}

const PICTURES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** The most tokens a picture can take, and what an ordinary one does; the upstream's own count stands afterwards. */
const PICTURE_MOST = 4_800, PICTURE_USUAL = 1_600;
/** The upstream's tokenizer has a token for about three bytes of English and of code. Set aside at that; near the most it may be, one for two bytes is
 *  taken as possible, and it is counted there. */
const BYTES_A_TOKEN = 3, BYTES_AT_WORST = 2, BYTES_AT_BEST = 6;
/** The words the runtime knows a conversation that is too long by, and makes it shorter. */
export const tooLong = (most: number, tokens: number): Refused => ({ refused: "context_length_exceeded", message: `prompt is too long: ${tokens} tokens > ${most} maximum` });

function text(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Bad(`${what} isn't text`);
  return v;
}

/** What a request is found to hold on its way through. */
class Seen { pictures = 0; pictureBytes = 0; hour = false; }

function mark(v: Obj, seen: Seen): Obj {
  const c = v.cache_control;
  if (c === undefined || c === null) return {};
  if (!isObj(c) || c.type !== "ephemeral" || (c.ttl !== undefined && c.ttl !== "5m" && c.ttl !== "1h")) throw new Bad("a mark for the cache isn't known");
  if (c.ttl === "1h") seen.hour = true;
  return { cache_control: { type: "ephemeral", ...(c.ttl === undefined ? {} : { ttl: c.ttl }) } };
}

function textPart(v: Obj, seen: Seen): Obj {
  return { type: "text", text: text(v.text, "a text part"), ...mark(v, seen) };
}

function picture(v: Obj, seen: Seen): Obj {
  const s = v.source;
  if (!isObj(s) || s.type !== "base64" || typeof s.media_type !== "string" || !PICTURES.has(s.media_type) || typeof s.data !== "string" || !BASE64.test(s.data)) throw new Bad("a picture has to be in the request itself (PNG, JPEG, WebP or GIF)");
  seen.pictures += 1;
  seen.pictureBytes += s.data.length;
  return { type: "image", source: { type: "base64", media_type: s.media_type, data: s.data }, ...mark(v, seen) };
}

/** What a tool gave back: text, pictures, and the names of tools it found. */
function result(v: unknown, seen: Seen): unknown {
  if (v === undefined || typeof v === "string") return v;
  if (!Array.isArray(v)) throw new Bad("a tool's result is neither text nor a list of parts");
  return v.map((p) => {
    if (isObj(p) && p.type === "text") return textPart(p, seen);
    if (isObj(p) && p.type === "image") return picture(p, seen);
    if (isObj(p) && p.type === "tool_reference") return { type: "tool_reference", tool_name: text(p.tool_name, "a found tool's name") };
    throw new Bad("a tool's result may hold text and pictures only");
  });
}

function parts(v: unknown, role: "user" | "assistant", seen: Seen): unknown {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) throw new Bad("a message's content is neither text nor a list of parts");
  return v.map((p) => {
    if (!isObj(p)) throw new Bad("a part of a message isn't one");
    if (p.type === "text") return textPart(p, seen);
    if (role === "user" && p.type === "image") return picture(p, seen);
    if (role === "user" && p.type === "tool_result") {
      const content = result(p.content, seen);
      return { type: "tool_result", tool_use_id: text(p.tool_use_id, "a tool result's call"), ...(content === undefined ? {} : { content }), ...(p.is_error === true ? { is_error: true } : {}), ...mark(p, seen) };
    }
    if (role === "assistant" && p.type === "tool_use") {
      if (!isObj(p.input)) throw new Bad("a tool call's input isn't one");
      return { type: "tool_use", id: text(p.id, "a tool call's id"), name: text(p.name, "a tool call's name"), input: p.input, ...mark(p, seen) };
    }
    // Its own thinking, as it gave it, also where the text is empty.
    if (role === "assistant" && p.type === "thinking") return { type: "thinking", thinking: text(p.thinking, "a thinking part"), signature: text(p.signature, "a thinking part's signature") };
    if (role === "assistant" && p.type === "redacted_thinking") return { type: "redacted_thinking", data: text(p.data, "a thinking part") };
    throw new Bad("a message may hold text, pictures, and MOSS's own tools' calls and results only");
  });
}

function message(v: unknown, seen: Seen): Obj {
  if (!isObj(v)) throw new Bad("a message isn't one");
  if (v.role !== "user" && v.role !== "assistant") throw new Bad("a message's role isn't known");
  return { role: v.role, content: parts(v.content, v.role, seen) };
}

function system(v: unknown, seen: Seen): unknown {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) throw new Bad("the instructions are neither text nor a list of parts");
  return v.map((p) => {
    if (!isObj(p) || p.type !== "text") throw new Bad("the instructions may hold text only");
    return textPart(p, seen);
  });
}

/** Only one MOSS runs itself: the upstream's own tools (a search, a computer) carry a type and cost extra. */
function tool(v: unknown, seen: Seen): Obj {
  if (!isObj(v) || (v.type !== undefined && v.type !== "custom")) throw new Bad("only MOSS's own tools can be used");
  if (!isObj(v.input_schema)) throw new Bad("a tool's input isn't a schema");
  return { name: text(v.name, "a tool's name"), ...(v.description === undefined ? {} : { description: text(v.description, "a tool's description") }), input_schema: v.input_schema, ...(v.defer_loading === true ? { defer_loading: true } : {}), ...mark(v, seen) };
}

function toolChoice(v: unknown): Obj {
  if (isObj(v) && (v.type === "auto" || v.type === "any" || v.type === "none")) return { type: v.type };
  if (isObj(v) && v.type === "tool") return { type: "tool", name: text(v.name, "the chosen tool's name") };
  throw new Bad("the tool choice isn't known");
}

/** The model thinks as much as it sees fit; whether it says what about is MOSS's to ask. */
function thinking(v: unknown): Obj {
  if (isObj(v) && v.type === "disabled") return { type: "disabled" };
  return { type: "adaptive", ...(isObj(v) && (v.display === "summarized" || v.display === "omitted") ? { display: v.display } : {}) };
}

/** The effort asked for, never above the most that is served; asked for none, that most. */
export function effortOf(asked: unknown, most: Effort): Effort {
  const at = EFFORTS.indexOf(asked as Effort);
  return at < 0 ? most : EFFORTS[Math.min(at, EFFORTS.indexOf(most))]!;
}

/** `person`: the number the account goes by at the upstream (`personNumber`). */
export function prepare(raw: Obj, c: Config, person: string): Prepared | Refused {
  if (raw.model !== c.model) return { refused: "model_not_found", message: `MOSS Cloud serves ${c.model} only.` };
  if (raw.stream !== true) return bad("MOSS Cloud answers as a stream only.");
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) return bad("The request has no messages.");
  if (raw.tools !== undefined && !Array.isArray(raw.tools)) return bad("The request's tools aren't a list.");
  const seen = new Seen();
  const output = Math.min(typeof raw.max_tokens === "number" && Number.isSafeInteger(raw.max_tokens) && raw.max_tokens > 0 ? raw.max_tokens : c.maxOutput, c.maxOutput);
  let read: Obj, body: string;
  try {
    const tools = (raw.tools as unknown[] | undefined)?.map((t) => tool(t, seen)) ?? [];
    read = {
      model: c.upstream.model,
      ...(raw.system === undefined ? {} : { system: system(raw.system, seen) }),
      messages: raw.messages.map((m) => message(m, seen)),
      ...(tools.length === 0 ? {} : { tools, ...(raw.tool_choice === undefined ? {} : { tool_choice: toolChoice(raw.tool_choice) }) }),
      thinking: thinking(raw.thinking),
    };
    body = JSON.stringify({ ...read, output_config: { effort: effortOf(isObj(raw.output_config) ? raw.output_config.effort : undefined, c.maxEffort) }, max_tokens: output, stream: true, metadata: { user_id: person } });
  } catch (err) {
    if (err instanceof Bad) return bad(`${err.message[0]!.toUpperCase()}${err.message.slice(1)}.`);
    throw err;
  }
  const words = new TextEncoder().encode(body).length - seen.pictureBytes;
  if (words / BYTES_AT_BEST > c.maxInput) return tooLong(c.maxInput, Math.ceil(words / BYTES_A_TOKEN));
  const last = raw.messages.at(-1) as Obj;
  return {
    body, output, forAnHour: seen.hour,
    ...(words / BYTES_AT_WORST + seen.pictures * PICTURE_MOST > c.maxInput ? { toCount: JSON.stringify(read) } : {}),
    input: Math.min(c.maxInput, Math.ceil(words / BYTES_A_TOKEN) + seen.pictures * PICTURE_MOST), usual: Math.ceil(words / BYTES_A_TOKEN) + seen.pictures * PICTURE_USUAL,
    midTurn: Array.isArray(last.content) && last.content.some((p) => isObj(p) && p.type === "tool_result"),
  };
}
