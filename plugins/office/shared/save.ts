// The save rules, pure: where a Save goes, when it must be a Save as…, and what a file an editor hands over (its
// `<app>:save` event) may replace. The one rule above the others: an editor's round trip can lose content, so nothing
// is ever written over the person's file but by their own Save (the header's, or a bot's OfficeSave), and an export
// never replaces the open file.
import { baseName, extOf, nameKey, withExt, type OfficeApp } from "./apps";

/** Where the open document's Save writes: a tree path (opened from the Files panel or by a bot), or a file the person
 *  picked (a grant token: an Open… pick is read-only, a Save as… pick is writable). */
export type Target =
  | { kind: "path"; path: string }
  /** `path`: a file of the person's own whose place is known, though it is written by a permission (`vendor/craft/edit.ts`). */
  | { kind: "grant"; token: string; name: string; writable: boolean; path?: string };

export interface DocInfo {
  /** The name the editor knows the document by (its file's name, or the new document's). */
  name: string;
  target?: Target;
}

export function targetName(t: Target): string {
  return t.kind === "path" ? baseName(t.path) : t.name;
}

export type SavePlan =
  | { action: "write"; target: Target; format: string }
  | { action: "save-as"; suggestedName: string; reason: string };

/** Where a Save of this document goes. */
export function planSave(app: OfficeApp, doc: DocInfo): SavePlan {
  const asNew = (reason: string, from = doc.name || app.untitled): SavePlan => ({ action: "save-as", suggestedName: withExt(from, app.native), reason });
  const t = doc.target;
  if (t === undefined) return asNew("a new document has no file yet");
  if (t.kind === "grant" && !t.writable) return asNew("a file opened with Open… is read-only here", t.name);
  const name = targetName(t);
  const ext = extOf(name);
  if (app.importOnly.includes(ext)) return asNew(`${app.title} opens .${ext} files but can't write them`, name);
  if (!app.writes.includes(ext)) return asNew(`${app.title} doesn't write .${ext || "(no extension)"} files`, name);
  return { action: "write", target: t, format: ext };
}

/** A save to the document's own file, which isn't there any more: never written back unasked, whoever took it away. */
export const GONE_LINE = "The file isn't there any more: it was moved or deleted while it was open here. Use Save as to keep your work in a new file";
/** The line a save says when the editor couldn't keep part of what the document holds (see shared/save-guard.ts). */
export const SAVE_REFUSED_LINE = "This document has content the editor can't keep: use Save as";

/** The format a Save as… writes for the name the person chose, or why that name can't be used. */
export function saveAsFormat(app: OfficeApp, chosen: string): { format: string } | { refused: string } {
  const ext = extOf(chosen);
  if (app.writes.includes(ext)) return { format: ext };
  return { refused: `${app.title} saves .${app.writes.join(" or .")} files; choose a name ending in ${app.writes.map((w) => `.${w}`).join(" or ")}` };
}

/** The format a copy at a path of its own is made in (a bot's OfficeSave with a path), or why not. */
export function copyFormat(app: OfficeApp, path: string): { format: string } | { refused: string } {
  const ext = extOf(path);
  if (app.copies.includes(ext)) return { format: ext };
  return { refused: `${app.title} can save a copy as ${app.copies.map((c) => `.${c}`).join(", ")}; ${baseName(path)} isn't one of them` };
}

/** A file an editor handed over (`<app>:save`): its name, and `saveAs` where the editor says it. */
export interface SaveEvent { name: string; saveAs?: boolean; size: number }

/** What a handed-over file is for: the bytes of the Save or copy we asked for (`use`), or something else (the editor's
 *  own Save or Save As, an export, an autosave), which is held for the person's Save as… and never written over the open
 *  file (`hold`). A Save we asked for is used only when the file is in the format we asked for and isn't the editor
 *  making a new file of it (`saveAs`): GridCraft says no `saveAs`, so the format decides there.
 *
 *  A Save of the open file (not a copy) names a document: when `names` is given (every name the open document goes by)
 *  and the event names another, it is another document's save (`other`): never used, never held, and the Save stops
 *  there, whatever `saveAs` says. */
export function routeSaveEvent(e: SaveEvent, asked: { format: string; copy?: boolean; names?: ReadonlySet<string> } | undefined): "use" | "hold" | "other" {
  if (asked === undefined) return "hold";
  if (extOf(e.name) !== asked.format) return "hold";
  if (asked.copy !== true && asked.names !== undefined && !asked.names.has(nameKey(e.name))) return "other";
  // A copy we asked for may come as a new file (WordCraft's export to .docx or .odt says `saveAs: true`): it is still
  // ours, and the open file isn't touched by it. A Save we asked for that the editor makes a new file of isn't.
  if (e.saveAs === true && asked.copy !== true) return "hold";
  return "use";
}

/** Whether these bytes look like the format: the zip formats start with "PK\x03\x04". Anything else passes. */
export function looksLike(format: string, bytes: Uint8Array): boolean {
  if (["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(format)) return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  return bytes.length > 0;
}
