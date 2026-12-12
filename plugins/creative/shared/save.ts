// The save rules, pure. Where a Save goes and when it must be a Save as…:
//  - Vector never saves in place: whatever it opened (.svg, .ai, .eps, .pdf, .vectorcraft) its Save is a Save as… to .svg.
//    (An .ai, .eps or .pdf is another program's file; an .svg is rewritten by the editor; .vectorcraft is the editor's own
//    format, but no key for writing it was found in the editor's command list, so it is a Save as… to .svg too.)
//    A Save as… may name the file that was opened: the normal replace question, then the file is overwritten.
//  - PDF saves a .pdf it opened from a path in place (PdfCraft's own format).
import { baseName, extOf, nameKey, withExt, type CreativeApp } from "./apps";

export type Target =
  | { kind: "path"; path: string }
  | { kind: "grant"; token: string; name: string; writable: boolean };

export interface DocInfo { name: string; target?: Target }

export const targetName = (t: Target): string => (t.kind === "path" ? baseName(t.path) : t.name);

/** What the Save as… sheet says for a document opened from an .svg (word for word). */
export const SVG_NOTE = "The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change";

export type SavePlan =
  | { action: "write"; target: Target; format: string }
  | { action: "save-as"; suggestedName: string; reason: string; note?: string };

/** The document the editor was handed: its own name (what the person opened) decides the sheet's note. */
export const noteFor = (app: CreativeApp, openedName: string | undefined): string | undefined => (app.panel === "vector" && openedName !== undefined && extOf(openedName) === "svg" ? SVG_NOTE : undefined);

export function planSave(app: CreativeApp, doc: DocInfo): SavePlan {
  const from = doc.target !== undefined ? targetName(doc.target) : doc.name || app.untitled;
  const asNew = (reason: string): SavePlan => ({ action: "save-as", suggestedName: withExt(from, app.copies[0]!), reason, ...(noteFor(app, from) !== undefined ? { note: noteFor(app, from)! } : {}) });
  if (app.panel === "vector") {
    const ext = extOf(from);
    if (doc.target === undefined && doc.name === "") return asNew("a new drawing has no file yet");
    return asNew(ext === "vectorcraft" ? "Vector saves .svg only for now" : ext === "svg" ? "an .svg is saved with Save as…, so its markup is rewritten only on purpose" : `a .${ext || "(no extension)"} file is never saved in place`);
  }
  const t = doc.target;
  if (t === undefined) return asNew("a new document has no file yet");
  if (t.kind === "grant" && !t.writable) return asNew("a file opened with Open… is read-only here");
  const ext = extOf(targetName(t));
  if (!app.inPlace.includes(ext)) return asNew(`${app.title} doesn't write .${ext || "(no extension)"} files`);
  return { action: "write", target: t, format: ext };
}

/** The format a Save as… or a copy writes for the name chosen, or why that name can't be used. */
export function copyFormat(app: CreativeApp, path: string): { format: string } | { refused: string } {
  const ext = extOf(path);
  if (app.copies.includes(ext)) return { format: ext };
  return { refused: `${app.title} saves ${app.copies.map((c) => `.${c}`).join(" or ")} files; ${baseName(path)} isn't one: choose a name ending in ${app.copies.map((c) => `.${c}`).join(" or ")}` };
}

/** A file an editor handed over (`<app>:save`). */
export interface SaveEvent { name: string; saveAs?: boolean; size: number }

/** PdfCraft's `pdfcraft:save` while a Save of ours is in flight: the bytes of that Save (`use`) only when it names the document
 *  Creative opened; another document's is `other`; anything with no Save of ours in flight is held back (`hold`: ignored). */
export function routeSaveEvent(e: SaveEvent, asked: { format: string; names?: ReadonlySet<string> } | undefined): "use" | "hold" | "other" {
  if (asked === undefined || extOf(e.name) !== asked.format) return "hold";
  if (asked.names !== undefined && !asked.names.has(nameKey(e.name))) return "other";
  return "use";
}

/** Whether these bytes look like the format. */
export function looksLike(format: string, bytes: Uint8Array): boolean {
  if (format === "pdf") return bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  if (format === "svg") return /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4000)));
  return bytes.length > 0;
}
