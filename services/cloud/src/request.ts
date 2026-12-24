// What of a request goes on to the upstream. The body is built anew from the fields a turn of MOSS's needs: the model is the server's own, a picture is only
// one that came in the request itself, a tool only a function MOSS runs, and nothing else a request carries leaves this Worker. The parts keep their order
// and their text as they came: the upstream's cache of what it read already (most of a turn's cost) works on the unchanged beginning of a request.

import type { Config, Effort } from "./env";
import { EFFORTS } from "./env";

export type Refused = { refused: "bad_request" | "model_not_found" | "context_length_exceeded"; message: string };
export interface Prepared {
  body: string;
  /** The input's tokens as they are reckoned before the upstream counts them: high rather than low. */
  input: number;
  /** The same as an ordinary text has it: what an answer is counted at when the upstream never said. */
  usual: number;
  /** The most it may answer. */
  output: number;
  /** In the middle of a turn: what goes on is a tool's result. */
  midTurn: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (message: string): Refused => ({ refused: "bad_request", message });
class Bad extends Error {}

const PICTURE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
/** What a picture is reckoned at; the upstream's own count stands afterwards. */
const PICTURE_TOKENS = 1_600;
/** A token is about four bytes of English and of JSON, and fewer of other scripts: reckoned at three for what is set aside. */
const BYTES_SET_ASIDE = 3, BYTES_USUAL = 4;

function text(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Bad(`${what} isn't text`);
  return v;
}

function parts(v: unknown, pictures: { n: number; bytes: number }): unknown {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) throw new Bad("a message's content is neither text nor a list of parts");
  return v.map((p) => {
    if (!isObj(p)) throw new Bad("a part of a message isn't one");
    if (p.type === "text") return { type: "text", text: text(p.text, "a text part") };
    if (p.type === "image_url") {
      const url = isObj(p.image_url) ? p.image_url.url : undefined;
      if (typeof url !== "string" || !PICTURE.test(url)) throw new Bad("a picture has to be in the request itself (PNG, JPEG, WebP or GIF)");
      pictures.n += 1;
      pictures.bytes += url.length;
      return { type: "image_url", image_url: { url } };
    }
    throw new Bad("a message may hold text and pictures only");
  });
}

function message(v: unknown, pictures: { n: number; bytes: number }): Obj {
  if (!isObj(v)) throw new Bad("a message isn't one");
  switch (v.role) {
    case "system":
    case "developer":
      return { role: "system", content: parts(v.content, pictures) };
    case "user":
      return { role: "user", content: parts(v.content, pictures) };
    case "tool":
      return { role: "tool", tool_call_id: text(v.tool_call_id, "a tool result's call"), content: parts(v.content, pictures) };
    case "assistant": {
      const calls = v.tool_calls === undefined ? undefined : v.tool_calls;
      if (calls !== undefined && !Array.isArray(calls)) throw new Bad("a message's tool calls aren't a list");
      return {
        role: "assistant",
        content: v.content === null || v.content === undefined ? null : parts(v.content, pictures),
        ...(calls === undefined || calls.length === 0 ? {} : { tool_calls: calls.map((c) => {
          if (!isObj(c) || c.type !== "function" || !isObj(c.function)) throw new Bad("a tool call isn't a function's");
          return { id: text(c.id, "a tool call's id"), type: "function", function: { name: text(c.function.name, "a tool call's name"), arguments: text(c.function.arguments, "a tool call's arguments") } };
        }) }),
      };
    }
    default:
      throw new Bad("a message's role isn't known");
  }
}

function tool(v: unknown): Obj {
  if (!isObj(v) || v.type !== "function" || !isObj(v.function)) throw new Bad("only MOSS's own tools can be used");
  const f = v.function;
  if (f.parameters !== undefined && !isObj(f.parameters)) throw new Bad("a tool's parameters aren't a schema");
  return { type: "function", function: { name: text(f.name, "a tool's name"), ...(f.description === undefined ? {} : { description: text(f.description, "a tool's description") }), ...(f.parameters === undefined ? {} : { parameters: f.parameters }) } };
}

function toolChoice(v: unknown): unknown {
  if (v === undefined || v === "auto") return "auto";
  if (v === "none" || v === "required") return v;
  if (isObj(v) && v.type === "function" && isObj(v.function)) return { type: "function", function: { name: text(v.function.name, "the chosen tool's name") } };
  throw new Bad("the tool choice isn't known");
}

/** The effort asked for, never above the most that is served; asked for none, that most (the model's own default is its highest). */
export function effortOf(asked: unknown, most: Effort): Effort {
  const at = EFFORTS.indexOf(asked as Effort);
  return at < 0 ? most : EFFORTS[Math.min(at, EFFORTS.indexOf(most))]!;
}

export function prepare(raw: Obj, c: Config): Prepared | Refused {
  if (raw.model !== c.model) return { refused: "model_not_found", message: `MOSS Cloud serves ${c.model} only.` };
  if (raw.stream !== true) return bad("MOSS Cloud answers as a stream only.");
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) return bad("The request has no messages.");
  if (raw.tools !== undefined && !Array.isArray(raw.tools)) return bad("The request's tools aren't a list.");
  const pictures = { n: 0, bytes: 0 };
  let body: string;
  const asked = [raw.max_completion_tokens, raw.max_tokens].find((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
  const output = Math.min(asked ?? c.maxOutput, c.maxOutput);
  try {
    const messages = raw.messages.map((m) => message(m, pictures));
    const tools = (raw.tools as unknown[] | undefined)?.map(tool) ?? [];
    body = JSON.stringify({
      model: c.upstream.model,
      messages,
      ...(tools.length === 0 ? {} : { tools, tool_choice: toolChoice(raw.tool_choice) }),
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: effortOf(raw.reasoning_effort, c.maxEffort),
      [c.upstream.outputField]: output,
    });
  } catch (err) {
    if (err instanceof Bad) return bad(`${err.message[0]!.toUpperCase()}${err.message.slice(1)}.`);
    throw err;
  }
  const words = new TextEncoder().encode(body).length - pictures.bytes;
  const usual = Math.ceil(words / BYTES_USUAL) + pictures.n * PICTURE_TOKENS;
  if (usual > c.maxInput) return { refused: "context_length_exceeded", message: `The conversation is longer than the ${c.maxInput} tokens MOSS Cloud reads at once.` };
  const last = raw.messages.at(-1) as Obj;
  return { body, input: Math.ceil(words / BYTES_SET_ASIDE) + pictures.n * PICTURE_TOKENS, usual, output, midTurn: last.role === "tool" };
}
