// A question an outside agent puts to whoever sits in front of it, as ACP has it (`elicitation/create`, a form), and as some agents put
// it where they can't show a form: a permission request whose "allow" answers are the question's (Kimi, Qwen; `permissions.questions`
// in the quirks). It is no permission, so no level answers it: a yes to such a request would pick the first answer in the person's name.
// Here a form becomes the questions MOSS's own question card shows, and the person's answers become the form's content again.
import { z } from "zod";
import type { AgentPermissionAsk, AgentQuirks } from "../contracts/agent-backend";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** How an agent marks a permission request that is a question: a pattern its answers' ids have, or a field of the call's `_meta`. */
export const QuestionMarkSchema = z.strictObject({
  optionIds: z.string().min(1).max(256).refine((p) => { try { new RegExp(p); return true; } catch { return false; } }, { message: "not a pattern" }).optional(),
  meta: z.string().min(1).max(128).optional(),
  value: z.string().max(128).optional(),
});

export interface FormField {
  key: string;
  question: string;
  header: string;
  type: "choice" | "choices" | "yes-no" | "number" | "text";
  options: { label: string; value: string; description?: string }[];
  /** The free text field that stands beside this one, for an answer of one's own (`question_0` and `question_0_custom`). */
  own?: string;
  required: boolean;
}
export interface AgentForm {
  callId?: string;
  fields: FormField[];
}
/** A page it wants the person to open (a sign-in). */
export interface AgentPage { url: string; message: string }
export type FormContent = Record<string, string | number | boolean | string[]>;
export type FormAnswer = { action: "accept"; content: FormContent } | { action: "decline" };

const LABEL_MAX = 200;
const FIELDS_MAX = 32;
/** One line, as an answer's label must be (`AskUserQuestionInput`). */
const oneLine = (s: string, max: number) => s.replace(/[\s\u0000-\u001f\u007f\u0085\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+/g, " ").trim().toWellFormed().slice(0, max);

function choicesOf(p: Obj): FormField["options"] {
  const titled = [p["oneOf"], p["anyOf"]].find(Array.isArray) as unknown[] | undefined;
  const plain = Array.isArray(p["enum"]) ? p["enum"] : undefined;
  const names = Array.isArray(p["enumNames"]) ? p["enumNames"] : [];
  const out = titled !== undefined
    ? titled.flatMap((o) => (isObj(o) && typeof o["const"] === "string" ? [{ value: o["const"], label: str(o["title"]) ?? o["const"], description: str(o["description"]) }] : []))
    : (plain ?? []).flatMap((v, i) => (typeof v === "string" ? [{ value: v, label: str(names[i]) ?? v, description: undefined }] : []));
  return out.slice(0, 64).map((o) => ({ value: o.value, label: oneLine(o.label, LABEL_MAX) || oneLine(o.value, LABEL_MAX), ...(o.description === undefined ? {} : { description: o.description.slice(0, 1_000) }) }));
}

/** An ACP form as questions; undefined where it holds nothing one can ask. */
export function readForm(params: unknown): AgentForm | undefined {
  if (!isObj(params)) return undefined;
  const schema = isObj(params["requestedSchema"]) ? params["requestedSchema"] : {};
  const props = isObj(schema["properties"]) ? Object.entries(schema["properties"]).filter((e): e is [string, Obj] => isObj(e[1])).slice(0, FIELDS_MAX) : [];
  const required = new Set(Array.isArray(schema["required"]) ? schema["required"].filter((k): k is string => typeof k === "string") : []);
  const message = (str(params["message"]) ?? "").trim();
  const free = (p: Obj) => p["type"] === "string" && choicesOf(p).length === 0;
  const asks = props.filter(([key, p]) => !(free(p) && !required.has(key) && props.some(([other, q]) => other !== key && key.startsWith(other) && !free(q))));
  if (asks.length === 0) return undefined;
  // (An agent that gives each field a short title writes the questions themselves in the message, a line each.)
  const lines = message.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const fields = asks.map(([key, p], i): FormField => {
    const items = isObj(p["items"]) ? p["items"] : {};
    const many = p["type"] === "array";
    const options = many ? choicesOf(items) : choicesOf(p);
    const title = (str(p["title"]) ?? "").trim(), more = (str(p["description"]) ?? "").trim();
    const said = asks.length === 1 && message !== "" ? message : lines.length === asks.length ? lines[i]! : [title, more].filter((s) => s !== "").join("\n") || message || key;
    const own = options.length === 0 ? undefined : props.find(([other, q]) => other !== key && other.startsWith(key) && free(q))?.[0];
    return {
      key, question: said.slice(0, 4_000), header: oneLine(title, 12).trim() || "Question",
      type: options.length > 0 ? (many ? "choices" : "choice") : p["type"] === "boolean" ? "yes-no" : p["type"] === "number" || p["type"] === "integer" ? "number" : "text",
      options, required: required.has(key), ...(own === undefined ? {} : { own }),
    };
  });
  // The answers come back by the question's words, so no two are the same.
  const seen = new Set<string>();
  for (const f of fields) {
    for (let n = 2, base = f.question; seen.has(f.question); n++) f.question = `${base} (${n})`;
    seen.add(f.question);
  }
  const callId = str(params["toolCallId"]);
  return { fields, ...(callId === undefined ? {} : { callId }) };
}

export function readPage(params: unknown): AgentPage | undefined {
  if (!isObj(params) || params["mode"] !== "url") return undefined;
  return { url: str(params["url"]) ?? "", message: (str(params["message"]) ?? "").trim() };
}

/** The form's questions as the question card takes them, at most four a card. */
export function cardQuestions(form: AgentForm): { question: string; header: string; options: { label: string; description?: string }[]; multiSelect: boolean }[][] {
  const all = form.fields.map((f) => {
    const options = f.type === "yes-no" ? [{ label: "Yes" }, { label: "No" }] : f.options.map(({ label, description }) => ({ label, ...(description === undefined || description === "" ? {} : { description }) }));
    // A card shows two to four answers; more of them are named in the question, and the person writes which.
    const shown = options.length >= 2 && options.length <= 4 && new Set(options.map((o) => o.label)).size === options.length;
    return { question: f.question, header: f.header, options: shown ? options : [], multiSelect: shown && f.type === "choices", ...(shown || options.length === 0 ? {} : { placeholder: options.map((o) => o.label).join(" / ").slice(0, 200) }) };
  });
  const cards: (typeof all)[] = [];
  for (let i = 0; i < all.length; i += 4) cards.push(all.slice(i, i + 4));
  return cards;
}

/** The person's answers (by question, as the card gives them) as the form's content, and what it has no place for: that is said to the agent. */
export function formContent(form: AgentForm, answers: Readonly<Record<string, string>>): { answer: FormAnswer; unsaid: string[] } {
  const content: FormContent = {};
  const unsaid: string[] = [];
  let missing = false;
  for (const f of form.fields) {
    const given = (answers[f.question] ?? "").trim();
    const labelled = (t: string) => f.options.find((o) => o.label.toLowerCase() === t.trim().toLowerCase())?.value;
    if (given === "") { missing ||= f.required; continue; }
    if (f.type === "text") content[f.key] = given;
    else if (f.type === "yes-no" && /^(yes|no)$/i.test(given)) content[f.key] = /^yes$/i.test(given);
    else if (f.type === "number" && Number.isFinite(Number(given))) content[f.key] = Number(given);
    else {
      const picked = f.type === "choice" ? [labelled(given)] : f.type === "choices" ? (labelled(given) === undefined ? given.split(", ").map(labelled) : [labelled(given)]) : [undefined];
      if (picked.every((p) => p !== undefined)) content[f.key] = f.type === "choices" ? (picked as string[]) : picked[0]!;
      else if (f.own !== undefined) content[f.own] = given;
      else { unsaid.push(`${f.question}: ${given}`); missing ||= f.required; }
    }
  }
  return { answer: missing || Object.keys(content).length === 0 ? { action: "decline" } : { action: "accept", content }, unsaid };
}

/** `text` in every place the form has for words of one's own; undefined where a question needs one of its own answers. */
export function answeredWith(form: AgentForm, text: string): FormContent | undefined {
  const content: FormContent = {};
  for (const f of form.fields) {
    const at = f.type === "text" ? f.key : f.own;
    if (at !== undefined) content[at] = text;
    else if (f.required) return undefined;
  }
  return Object.keys(content).length === 0 ? undefined : content;
}

/** A permission request that is a question, as a form of one field `answer`, whose values are the request's own answer ids. */
export function questionInAsk(mark: AgentQuirks["permissions"]["questions"], ask: AgentPermissionAsk, call: { meta?: unknown; content?: unknown }): AgentForm | undefined {
  if (mark === undefined) return undefined;
  const byId = mark.optionIds !== undefined && ask.options.length > 0 && ask.options.some((o) => new RegExp(mark.optionIds!).test(o.optionId));
  const byMeta = mark.meta !== undefined && isObj(call.meta) && call.meta[mark.meta] !== undefined && (mark.value === undefined || call.meta[mark.meta] === mark.value);
  if (!byId && !byMeta) return undefined;
  const text = (Array.isArray(call.content) ? call.content : []).flatMap((c) => (isObj(c) && isObj(c["content"]) && typeof c["content"]["text"] === "string" ? [c["content"]["text"]] : [])).join("\n\n").trim();
  const marked = mark.optionIds === undefined ? undefined : new RegExp(mark.optionIds);
  const options = ask.options.filter((o) => o.kind === "allow_once" && (marked === undefined || marked.test(o.optionId))).map((o) => ({ value: o.optionId, label: oneLine(o.name, LABEL_MAX) || o.optionId }));
  return { callId: ask.toolCallId, fields: [{ key: "answer", question: (text || ask.title).slice(0, 4_000), header: "Question", type: options.length > 0 ? "choice" : "text", options, required: true }] };
}
