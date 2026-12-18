// Which document an editor shows, as the editor itself says it: what an open is confirmed by, and what a save is checked
// against. The editors take a file by a page-host event (`<app>:open`) that answers nothing, and a document opened that way
// may land BESIDE the one shown, so the event proves nothing. What does prove it is the editor's own list of its open
// documents (and which one is active):
//   WordCraft  `view.switchWindows`: `{ documents: [{ id, title, path, dirty, active }] }`; `{ id }` makes one active.
//   GridCraft  `window.list`: `[{ window, doc, title, dirty, active, hidden }]`; `window.activate { window }` makes one active.
//   DeckCraft  `document.inspect`'s `path` (the shown deck) and `ui.inspect`'s `documents: [{ title, dirty, path }]`.
// Everything here is pure apart from `ask`, the call into the editor; the editor's class (editor.ts) owns the waiting.
import { baseName, nameKey, type AppId } from "../shared/apps";

/** One document the editor holds. `key` is the editor's own id for it where it gives one (a document or window id). */
export interface DocRef { key?: string; title?: string; path?: string; dirty?: boolean; active?: boolean }

/** What an editor said about its documents at one moment. */
export interface Snapshot { docs: DocRef[]; active?: DocRef; /** Where the active document came from (for a reason's detail). */ via: string }

/** The call into the editor: its page API (`window.<app>`), with each call bounded by the caller. */
export type Ask = (method: "execute" | "request" | "docInspect" | "uiInspect", args: unknown[]) => Promise<unknown>;

const obj = (v: unknown): Record<string, unknown> | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
/** The file a document came from, under the names the editors give it (DeckCraft's `document.inspect` says `path`). */
const pathOf = (o: Record<string, unknown> | undefined): string | undefined => str(o?.path) ?? str(o?.file) ?? str(o?.fileName);
const idOf = (v: unknown): string | undefined => (typeof v === "number" || typeof v === "string" ? String(v) : undefined);

const stem = (key: string): string => {
  const dot = key.lastIndexOf(".");
  return dot > 0 ? key.slice(0, dot) : key;
};

/** Whether a document's title or path is the file `name` (a title may leave the extension off). */
export function titleIs(d: DocRef | undefined, name: string): boolean {
  if (d === undefined) return false;
  const want = nameKey(name);
  return [d.title, d.path].some((s) => {
    if (s === undefined || s === "") return false;
    const k = nameKey(s);
    return k === want || k === stem(want);
  });
}

function refOf(v: unknown, keyOf: (o: Record<string, unknown>) => string | undefined): DocRef | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const key = keyOf(o);
  const title = str(o.title) ?? str(o.name);
  const path = pathOf(o);
  return { ...(key !== undefined ? { key } : {}), ...(title !== undefined ? { title } : {}), ...(path !== undefined ? { path } : {}), ...(typeof o.dirty === "boolean" ? { dirty: o.dirty } : {}), ...(typeof o.active === "boolean" ? { active: o.active } : {}) };
}

/** The list inside an editor's answer: the answer itself, or its `field`. */
function listOf(answer: unknown, field: string): unknown[] | undefined {
  if (Array.isArray(answer)) return answer;
  const a = obj(answer)?.[field];
  return Array.isArray(a) ? a : undefined;
}

function fromList(list: unknown[], keyOf: (o: Record<string, unknown>) => string | undefined, via: string): Snapshot {
  const docs = list.map((x) => refOf(x, keyOf)).filter((d): d is DocRef => d !== undefined);
  const active = docs.find((d) => d.active === true);
  return { docs, ...(active !== undefined ? { active } : {}), via };
}

/** Reads which documents the editor holds and which one it shows. Throws what the editor said when it can't say. */
export async function readSnapshot(app: AppId, ask: Ask): Promise<Snapshot> {
  if (app === "wordcraft") {
    const listed = async (method: "execute" | "request") => listOf(await ask(method, ["view.switchWindows", {}]), "documents");
    let list = await listed("execute").catch(() => undefined);
    list ??= await listed("request");
    if (list === undefined) throw new Error("view.switchWindows listed no documents");
    return fromList(list, (o) => idOf(o.id), "view.switchWindows");
  }
  if (app === "gridcraft") {
    const answer = await ask("request", ["window.list", {}]);
    const list = listOf(answer, "windows") ?? listOf(answer, "result");
    if (list === undefined) throw new Error("window.list listed no windows");
    // A workbook may have several windows: the window is what is shown and what is switched to.
    return fromList(list.filter((w) => obj(w)?.hidden !== true), (o) => idOf(o.window) ?? idOf(o.doc), "window.list");
  }
  // DeckCraft with nothing open has no document to inspect: its own list of documents (empty) then says so.
  const inspected = obj(await ask("docInspect", []).catch(async (e: unknown) => {
    const none = listOf(obj(await ask("uiInspect", []).catch(() => undefined))?.documents, "documents");
    if (none !== undefined && none.length === 0) return null;
    throw e;
  }));
  if (inspected === undefined) return { docs: [], via: "document.inspect (nothing open)" };
  const path = pathOf(inspected);
  const shown: DocRef = { ...(path !== undefined ? { path, title: baseName(path) } : {}), ...(typeof inspected?.dirty === "boolean" ? { dirty: inspected.dirty } : {}), active: true };
  const listedDocs = listOf(obj(await ask("uiInspect", []).catch(() => undefined))?.documents, "documents") ?? [];
  const docs = listedDocs.map((x) => refOf(x, () => undefined)).filter((d): d is DocRef => d !== undefined);
  return { docs: docs.length > 0 ? docs : [shown], active: shown, via: "document.inspect" };
}

/** A short line naming what a snapshot holds, for a reason's detail. */
export function describeSnapshot(s: Snapshot | undefined): string {
  if (s === undefined) return "nothing read";
  const one = (d: DocRef) => `${d.key !== undefined ? `#${d.key} ` : ""}${d.title ?? d.path ?? "untitled"}${d.dirty === true ? " (unsaved)" : ""}${d === s.active || d.active === true ? " *" : ""}`;
  const list = s.docs.map(one).join("; ");
  return `${s.via}: ${list === "" ? "no documents" : list}${s.active !== undefined && !s.docs.some((d) => d.active === true) ? ` | shown: ${one(s.active)}` : ""}`.slice(0, 400);
}

/** The editor's call that makes `d` the shown document, if it has one. */
export function switchCall(app: AppId, d: DocRef): { method: "execute" | "request"; args: unknown[] } | undefined {
  if (d.key === undefined) return undefined;
  if (app === "wordcraft") return { method: "execute", args: ["view.switchWindows", { id: Number(d.key) }] };
  if (app === "gridcraft") return { method: "request", args: ["window.activate", { window: Number(d.key) }] };
  return undefined;
}

/** The editor's own calls that close `d`, each tried only if the one before it threw. `force` closes it though it has unsaved
 *  work (WordCraft and GridCraft refuse that otherwise; DeckCraft's `file.close` closes the shown document and never asks, so
 *  its caller closes only a document that is clean or that the open was told to discard). DeckCraft can close only the one it
 *  shows: it has no id to name another by. */
export function closeCalls(app: AppId, d: DocRef, force: boolean): { method: "execute" | "request"; args: unknown[] }[] {
  const f = force ? { force: true } : {};
  if (app === "wordcraft") return d.key === undefined ? [] : [{ method: "execute", args: ["file.closeDocument", { id: Number(d.key), ...f }] }];
  if (app === "gridcraft") return d.key === undefined ? [] : [{ method: "request", args: ["window.close", { window: Number(d.key), ...f }] }, { method: "execute", args: ["window.close", { window: Number(d.key), ...f }] }];
  return [{ method: "execute", args: ["file.close", {}] }, { method: "request", args: ["file.close", {}] }];
}

/** Whether `d` is no longer among the editor's documents: by its id where it has one, else by the list having shrunk. */
export function isGone(d: DocRef, before: Snapshot, now: Snapshot): boolean {
  return d.key !== undefined ? !now.docs.some((x) => x.key === d.key) : now.docs.length < before.docs.length;
}

const sameIdent = (a: DocRef | undefined, b: DocRef | undefined): boolean => a !== undefined && b !== undefined && a.key === b.key && a.title === b.title && a.path === b.path;

/** Whether `d` is a document this open made: one the editor didn't hold before, or one whose title or path changed (a blank
 *  document an open takes the place of). Without ids (DeckCraft): a longer list, or a different shown document. */
export function isFresh(d: DocRef, before: Snapshot, after: Snapshot): boolean {
  if (d.key !== undefined) {
    const old = before.docs.find((x) => x.key === d.key);
    return old === undefined || old.title !== d.title || old.path !== d.path;
  }
  return after.docs.length > before.docs.length || !sameIdent(before.active, d);
}

/** What the editor's list now says of the file Office handed over: the document that is it and is shown (`confirmed`), one
 *  that is it but not shown (`hidden`, to be made active), or neither. */
export function judgeOpen(before: Snapshot, after: Snapshot, name: string): { confirmed: DocRef } | { hidden: DocRef } | { none: true } {
  const mine = (d: DocRef | undefined): d is DocRef => d !== undefined && titleIs(d, name) && isFresh(d, before, after);
  if (mine(after.active)) return { confirmed: after.active };
  const beside = [...after.docs].reverse().find((d) => d !== after.active && d.active !== true && mine(d));
  return beside !== undefined ? { hidden: beside } : { none: true };
}

/** The document Office opened (or saved as): the editor's id for it where there is one, and every name it goes by. */
export interface Bound { key?: string; names: Set<string> }

export function bind(d: DocRef | undefined, ...names: string[]): Bound {
  const set = new Set<string>();
  for (const n of [...names, d?.title, d?.path]) if (n !== undefined && n !== "") set.add(nameKey(n));
  return { ...(d?.key !== undefined ? { key: d.key } : {}), names: set };
}

/** Whether the shown document is the bound one: by the editor's id where both have one, else by a name they share. */
export function isBound(b: Bound, shown: DocRef | undefined): boolean {
  if (shown === undefined) return false;
  if (b.key !== undefined && shown.key !== undefined) return b.key === shown.key;
  return [shown.title, shown.path].some((s) => s !== undefined && s !== "" && b.names.has(nameKey(s)));
}

/** What a user reads when a save would have gone to the wrong document. */
export const DIFFERENT_DOCUMENT = "The editor is showing a different document than the one this would save over: nothing was written.";
