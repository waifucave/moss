/** Any card's fields as something every screen can draw, whether or not it has heard of them: one rule, kept once for the
 *  desktop apps' sealed pages and followed by the two phones' own copies (`CardReadable.swift`, `CardReadable.kt`), all held to
 *  the same examples (`packages/core/test/approvals/engine-cards.json`). Nothing of a value is left out: a list stays a list,
 *  anything nested becomes rows whose labels say where each value sits ("Address › City"), a picture is a picture. Pure. */

import { CARD_FIELD_NAMES, type SealedValue } from "./approvals";

/** What a screen draws for a field: one of the four sealed shapes, or a picture (`data` is base64). */
export type ReadableValue = SealedValue | { type: "picture"; mime: string; data: string };

/** The headings of the fields the protocol names, for a card that carries none of its own (`say.labels`). */
export const CARD_FIELD_LABELS: Readonly<Record<string, string>> = {
  title: "What", what: "Tool", command: "Command", computer: "Environment", risk: "Risk", reason: "Why", source: "From", host: "Site",
  paths: "Files", detail: "Details", expires: "Expires", rule: "What Always would keep",
};

/** The input keys a tool's call is read in first, in this order; the rest follow by name. JSON's own order is lost on one of the
 *  phones, so every screen uses this one. */
export const CARD_KEY_ORDER = ["file_path", "path", "command", "url", "query", "description", "old_string", "new_string", "content"] as const;

const MAX_DEPTH = 12;
const PICTURE_MIME = /^image\/(png|jpeg|webp|gif)$/;

/** A name from a program as words: `old_string` and `oldString` read "Old string". */
export function humanLabel(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return words === "" ? "Value" : words.charAt(0).toUpperCase() + words.slice(1);
}

/** A field's heading: the engine's own, else the one this build knows, else its name as words. */
export function fieldLabel(name: string, labels?: Readonly<Record<string, unknown>>): string {
  const given = labels !== undefined && Object.hasOwn(labels, name) ? labels[name] : undefined;
  if (typeof given === "string" && given.trim() !== "") return given;
  return Object.hasOwn(CARD_FIELD_LABELS, name) ? CARD_FIELD_LABELS[name]! : humanLabel(name);
}

/** The names of the fields a card carries, the protocol's first and in its order, then any other by name: none is skipped. */
export function cardFieldNames(fields: Readonly<Record<string, unknown>>): string[] {
  const known = CARD_FIELD_NAMES.filter((n) => fields[n] !== undefined);
  const others = Object.keys(fields).filter((n) => fields[n] !== undefined && !(CARD_FIELD_NAMES as readonly string[]).includes(n)).sort(byUnits);
  return [...known, ...others];
}

const byUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isScalar = (v: unknown): boolean => v === null || typeof v !== "object";
const scalar = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "None" : v === true ? "Yes" : v === false ? "No" : JSON.stringify(v));

function keysOf(o: Readonly<Record<string, unknown>>): string[] {
  const lead = CARD_KEY_ORDER.filter((k) => Object.hasOwn(o, k)) as string[];
  return [...lead, ...Object.keys(o).filter((k) => !lead.includes(k)).sort(byUnits)];
}

function flatten(v: unknown, at: string, depth: number, out: { label: string; value: string }[], input = false): void {
  const here = at === "" ? "Value" : at;
  if (isScalar(v)) {
    const kind = input && typeof v !== "string" ? ` [${v === null ? "null" : typeof v}]` : "";
    out.push({ label: here + kind, value: scalar(v) });
    return;
  }
  const under = (l: string): string => (at === "" ? l : `${at} › ${l}`);
  if (Array.isArray(v)) {
    if (v.length === 0) out.push({ label: input ? here + " []" : here, value: "None" });
    else if (!input && v.every(isScalar)) out.push({ label: at === "" ? "Value" : at, value: v.map(scalar).join("\n") });
    else if (depth >= MAX_DEPTH) out.push({ label: at, value: JSON.stringify(v) });
    else v.forEach((x, i) => flatten(x, input ? `${here} [${i + 1}]` : under(String(i + 1)), depth + 1, out, input));
    return;
  }
  const o = v as Record<string, unknown>;
  const keys = keysOf(o);
  if (keys.length === 0) out.push({ label: input ? here + " {}" : here, value: "None" });
  else if (depth >= MAX_DEPTH) out.push({ label: at, value: JSON.stringify(o) });
  else for (const k of keys) {
    // Only the canonical snake_case spelling becomes words. Quote other keys verbatim,
    // including camelCase and punctuation that could read as part of the path or type.
    const key = input && !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(k) ? JSON.stringify(k) : humanLabel(k);
    flatten(o[k], under(key), depth + 1, out, input);
  }
}

/** A value as rows: every leaf with the way to it. */
export function readableRows(v: unknown): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  flatten(v, "", 0, out);
  return out;
}

/** Whether an object holds these keys and no other: a shape this build knows that carries something more is drawn as rows instead,
 *  so the something more is on screen too. */
const only = (o: object, keys: readonly string[]): boolean => Object.entries(o).every(([k, v]) => v === undefined || keys.includes(k));
const isRow = (r: unknown): boolean => r !== null && typeof r === "object" && typeof (r as { label?: unknown }).label === "string" && typeof (r as { value?: unknown }).value === "string"
  && ((r as { name?: unknown }).name === undefined || (r as { name?: unknown }).name === true) && only(r, ["label", "value", "name"]);

/** A field's value, whatever its shape, as something to draw. */
export function readableValue(v: unknown): ReadableValue {
  if (isScalar(v)) return { type: "text", text: scalar(v) };
  if (Array.isArray(v)) return v.length > 0 && v.every(isScalar) ? { type: "list", items: v.map(scalar) } : { type: "rows", rows: readableRows(v) };
  const o = v as Record<string, unknown>;
  switch (o.type) {
    case "text": if (typeof o.text === "string" && only(o, ["type", "text"])) return v as SealedValue; break;
    case "code": if (typeof o.code === "string" && (o.language === undefined || typeof o.language === "string") && only(o, ["type", "code", "language"])) return v as SealedValue; break;
    case "list": if (Array.isArray(o.items) && o.items.every((i) => typeof i === "string") && only(o, ["type", "items"])) return v as SealedValue; break;
    case "rows": if (Array.isArray(o.rows) && o.rows.every(isRow) && only(o, ["type", "rows"])) return v as SealedValue; break;
    default:
  }
  const mime = typeof o.mime === "string" ? o.mime : typeof o.mimeType === "string" ? o.mimeType : undefined;
  if (mime !== undefined && PICTURE_MIME.test(mime) && only(o, ["type", "mime", "mimeType", "data"]) && typeof o.data === "string" && o.data !== "" && /^[A-Za-z0-9+/]+={0,2}$/.test(o.data)) return { type: "picture", mime, data: o.data };
  return { type: "rows", rows: readableRows(v) };
}

/** The parts of a card and of its answers this build reads by name. */
export const CARD_KEYS = ["id", "kind", "computer", "session", "bot", "pluginId", "ownedBy", "origin", "subject", "issuedAt", "expiresAt", "options", "hash", "change", "binds", "fields", "children", "say", "access", "accessRow"] as const;
const OPTION_KEYS = ["id", "kind", "label", "remember", "more"] as const;
const CHILD_KEYS = ["id", "label", "checked"] as const;
const wordsOf = (t: unknown, or: string): string => (typeof t === "string" && t.trim() !== "" ? t
  : t !== null && typeof t === "object" && typeof (t as { en?: unknown }).en === "string" ? (t as { en: string }).en : humanLabel(or));

/** What a card carries that this build has no name for: a part of the card itself, or something said of one of its answers or
 *  boxes. Each is drawn as one more field, so nothing the answer covers is off the screen. */
export function cardExtras(card: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(card).filter((x) => card[x] !== undefined && !(CARD_KEYS as readonly string[]).includes(x)).sort(byUnits)) out[k] = card[k];
  const about = (list: unknown, known: readonly string[]): Record<string, unknown> => {
    const more: Record<string, unknown> = {};
    for (const x of Array.isArray(list) ? list as Record<string, unknown>[] : []) {
      if (x === null || typeof x !== "object") continue;
      const rest = Object.fromEntries(Object.entries(x).filter(([k, v]) => v !== undefined && (!known.includes(k) || (k === "remember" && v !== "always"))));
      if (Object.keys(rest).length === 0) continue;
      const id = typeof x.id === "string" ? x.id : "";
      const name = wordsOf(x.label, id);
      more[Object.hasOwn(more, name) ? `${name} (${id})` : name] = rest;
    }
    return more;
  };
  const answers = about(card.options, OPTION_KEYS);
  if (Object.keys(answers).length > 0) out.answers = answers;
  const boxes = about(card.children, CHILD_KEYS);
  if (Object.keys(boxes).length > 0) out.boxes = boxes;
  return out;
}

/** Every field a screen draws for a card, in order: the fields it carries and what else it carries (`cardExtras`). */
export function drawnFields(card: Readonly<Record<string, unknown>>): { name: string; value: ReadableValue }[] {
  const all: Record<string, unknown> = { ...(card.fields !== null && typeof card.fields === "object" ? (card.fields as Record<string, unknown>) : {}) };
  for (const [k, v] of Object.entries(cardExtras(card))) all[all[k] === undefined ? k : `${k} 2`] = v;
  return cardFieldNames(all).map((name) => ({ name, value: readableValue(all[name]) }));
}

/** A tool call's input as the phones draw it: the JSON of a `json` code field as rows; anything that isn't a whole JSON object
 *  (a very long input is clipped by the engine) stays the code it is. */
export function readableInput(v: SealedValue): SealedValue {
  if (v.type !== "code" || v.language !== "json") return v;
  try {
    const o: unknown = JSON.parse(v.code);
    if (o === null || typeof o !== "object" || Array.isArray(o)) return v;
    const rows: { label: string; value: string }[] = [];
    flatten(o, "", 0, rows, true);
    return { type: "rows", rows };
  } catch { return v; }
}

/** The words a screen draws as ordinary text though they came as code: a task a bot wrote for an agent, a bot's instructions. */
export const isProse = (v: { type: string; language?: string }): boolean => v.type === "code" && (v.language === "text" || v.language === "markdown");
