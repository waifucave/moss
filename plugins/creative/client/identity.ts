// Which document an editor shows, as the editor itself says it: what an open is confirmed by, and what a save is checked
// against. Neither editor answers an open (VectorCraft's `openFile` says true or false, PdfCraft's `pdfcraft:open` event
// says nothing), so the open is known only from the editor's own report of its documents:
//   Vector  `document.inspect` (`docInspect()`): `fileInfoTitle`/`title` and `dirty` of the shown document; "no document open"
//           is the empty state. The editor's own `inspect()` may list `documents`.
//   PDF     `ui.state`: `documents` (each with an id and a name) and `active.doc` (the shown one's id).
// Everything here is pure: tolerant readers of what the editors answer.
import { baseName, nameKey } from "../shared/apps";

export interface DocRef {
  /** The editor's id for the document where it gives one. */
  key?: string;
  /** Every name the editor gives it (title, file name, path), as written. */
  names: string[];
  dirty?: boolean;
}

export interface Snapshot {
  docs: DocRef[];
  /** The shown document. */
  active?: DocRef;
  /** What was read, for a reason's detail. */
  via: string;
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const NAME_KEYS = ["fileInfoTitle", "title", "name", "file_name", "fileName", "file", "path", "filename"];
const DIRTY_KEYS = ["dirty", "modified", "unsaved", "changed", "is_dirty"];
const ID_KEYS = ["id", "doc", "key", "index"];

/** A document's names and unsaved flag out of whatever object the editor describes it with. */
export function refOf(v: unknown): DocRef | undefined {
  if (typeof v === "string" && v !== "") return { names: [v] };
  const o = obj(v);
  if (o === undefined) return undefined;
  const names = NAME_KEYS.map((k) => o[k]).filter((s): s is string => typeof s === "string" && s !== "");
  const id = ID_KEYS.map((k) => o[k]).find((x) => typeof x === "number" || (typeof x === "string" && x !== ""));
  const flag = DIRTY_KEYS.map((k) => o[k]).find((x) => typeof x === "boolean");
  return { ...(id !== undefined ? { key: String(id) } : {}), names, ...(typeof flag === "boolean" ? { dirty: flag } : {}) };
}

const stem = (key: string): string => {
  const dot = key.lastIndexOf(".");
  return dot > 0 ? key.slice(0, dot) : key;
};

/** Whether a document is the file `name` (a title may leave the extension off). */
export function titleIs(d: DocRef | undefined, name: string): boolean {
  if (d === undefined) return false;
  const want = nameKey(name);
  return d.names.some((s) => {
    const k = nameKey(s);
    return k === want || k === stem(want);
  });
}

export const shownName = (d: DocRef | undefined): string => (d?.names[0] !== undefined ? baseName(d.names[0]) : "the open document");

const sameIdent = (a: DocRef | undefined, b: DocRef | undefined): boolean => a !== undefined && b !== undefined && a.key === b.key && a.names.join("|") === b.names.join("|");

/** Whether `d` is a document this open made: one the editor didn't hold before, or one whose identity changed. */
export function isFresh(d: DocRef, before: Snapshot, after: Snapshot): boolean {
  if (d.key !== undefined && before.docs.some((x) => x.key !== undefined)) {
    const old = before.docs.find((x) => x.key === d.key);
    return old === undefined || old.names.join("|") !== d.names.join("|");
  }
  return before.active === undefined || after.docs.length > before.docs.length || !sameIdent(before.active, d);
}

/** What the editor's report now says of the file Creative handed over: it is a document the editor shows (`confirmed`) or not. */
export function judgeOpen(before: Snapshot, after: Snapshot, name: string): { confirmed: DocRef } | { none: true } {
  const a = after.active;
  return a !== undefined && titleIs(a, name) && isFresh(a, before, after) ? { confirmed: a } : { none: true };
}

/** The document Creative opened (or saved as): the editor's id for it where there is one, and every name it goes by. */
export interface Bound { key?: string; names: Set<string> }

export function bind(d: DocRef | undefined, ...names: string[]): Bound {
  const set = new Set<string>();
  for (const n of [...names, ...(d?.names ?? [])]) if (n !== "") set.add(nameKey(n));
  return { ...(d?.key !== undefined ? { key: d.key } : {}), names: set };
}

/** Whether the shown document is the bound one: by the editor's id where both have one, else by a name they share. */
export function isBound(b: Bound, shown: DocRef | undefined): boolean {
  if (shown === undefined) return false;
  if (b.key !== undefined && shown.key !== undefined) return b.key === shown.key;
  return shown.names.some((s) => b.names.has(nameKey(s)));
}

export function describeSnapshot(s: Snapshot | undefined): string {
  if (s === undefined) return "nothing read";
  const one = (d: DocRef) => `${d.key !== undefined ? `#${d.key} ` : ""}${d.names[0] ?? "untitled"}${d.dirty === true ? " (unsaved)" : ""}${d === s.active ? " *" : ""}`;
  const list = s.docs.map(one).join("; ");
  return `${s.via}: ${list === "" ? "no documents" : list}${s.active !== undefined && !s.docs.includes(s.active) ? ` | shown: ${one(s.active)}` : ""}`.slice(0, 400);
}

/** What a user reads when a save would have gone to the wrong document. */
export const DIFFERENT_DOCUMENT = "The editor is showing a different document than the one this would save over: nothing was written.";

/** What an open of a file over an unsaved one says (the host half's tool adds nothing but the file's name). */
export const unsavedReason = (name: string): string => `${name} has unsaved changes`;

/** The ids in a command listing, whatever its shape. */
export function commandIds(list: unknown): string[] {
  const arr = Array.isArray(list) ? list : obj(list) !== undefined ? ((list as { commands?: unknown; items?: unknown }).commands ?? (list as { items?: unknown }).items ?? Object.keys(list as object)) : [];
  if (!Array.isArray(arr)) return [];
  return arr.map((c: unknown) => (typeof c === "string" ? c : String(obj(c)?.id ?? obj(c)?.name ?? obj(c)?.command ?? ""))).filter((s) => s !== "");
}
