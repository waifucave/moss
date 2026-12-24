// A form an MCP server asks the person to fill in (`elicitation/create`, mode "form": a flat object of plain fields) as MOSS's own
// question cards, which every window and phone draws: a field with a few choices is a choice, any other is asked in words. The server's
// words stand in the question as its own, after the connector's name.
import { clip } from "../../bots/open-questions";

export interface FormQuestion {
  /** The field the answer goes back under. */
  field: string;
  question: string;
  header: string;
  options: { label: string; description?: string }[];
  multiSelect: boolean;
  placeholder?: string;
  /** The answer as the field's value; undefined leaves the field out. */
  read(answer: string | undefined): unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const words = (v: unknown, max: number): string => (typeof v === "string" ? clip(v.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim(), max) : "");

/** The choices of a field: its values and what to call each. */
function choicesOf(s: Record<string, unknown>): { value: string; label: string }[] | undefined {
  const named = Array.isArray(s.oneOf) ? s.oneOf : Array.isArray(s.anyOf) ? s.anyOf : undefined;
  if (named !== undefined) return named.flatMap((o) => (isObject(o) && typeof o.const === "string" ? [{ value: o.const, label: words(o.title, 200) || words(o.const, 200) }] : []));
  if (!Array.isArray(s.enum)) return undefined;
  const names = Array.isArray(s.enumNames) ? s.enumNames : [];
  return s.enum.flatMap((v, i) => (typeof v === "string" ? [{ value: v, label: words(names[i], 200) || words(v, 200) }] : []));
}

/** At most this many fields are asked. */
const FIELDS_MAX = 16;

export function formQuestions(connector: string, message: string, schema: unknown): FormQuestion[] {
  const fields = isObject(schema) && isObject(schema.properties) ? Object.entries(schema.properties).slice(0, FIELDS_MAX) : [];
  const required = new Set(isObject(schema) && Array.isArray(schema.required) ? schema.required : []);
  const used = new Set<string>();
  const said = words(message, 1_000);
  return fields.flatMap(([field, raw], i): FormQuestion[] => {
    if (!isObject(raw)) return [];
    const title = words(raw.title, 200) || words(field, 200);
    const help = words(raw.description, 300);
    const list = raw.type === "array" && isObject(raw.items);
    const choices = choicesOf(list ? raw.items as Record<string, unknown> : raw) ?? (raw.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : undefined);
    const distinct = choices !== undefined && new Set(choices.map((c) => c.label)).size === choices.length;
    const asOptions = choices !== undefined && distinct && choices.length >= 2 && choices.length <= 4;
    let question = [i === 0 && said !== "" ? `${connector}: ${said}` : `${connector}:`, `${title}${required.has(field) ? "" : " (optional)"}${help === "" || help === title ? "" : `. ${help}`}`, ...(choices !== undefined && !asOptions ? [`One of: ${choices.map((c) => c.label).join(", ")}`] : [])].join(i === 0 && said !== "" ? "\n" : " ");
    question = clip(question, 1_900);
    while (used.has(question)) question += " ";
    used.add(question);
    const valueOf = (text: string): string | undefined => choices?.find((c) => c.label.toLowerCase() === text.trim().toLowerCase() || c.value === text.trim())?.value;
    return [{
      field, question, header: clip(connector, 12), options: asOptions ? choices.map((c) => ({ label: c.label })) : [], multiSelect: asOptions && list,
      read(answer) {
        const text = answer?.trim() ?? "";
        if (text === "") return undefined;
        if (list) return text.split(",").flatMap((t) => { const v = choices === undefined ? t.trim() : valueOf(t); return v === undefined || v === "" ? [] : [v]; });
        if (raw.type === "boolean") return /^(?:yes|true)$/i.test(text) ? true : /^(?:no|false)$/i.test(text) ? false : undefined;
        if (raw.type === "number" || raw.type === "integer") {
          const n = Number(text.replace(",", "."));
          return Number.isFinite(n) && (raw.type === "number" || Number.isInteger(n)) ? n : undefined;
        }
        return choices === undefined ? text : valueOf(text) ?? text;
      },
    }];
  });
}
