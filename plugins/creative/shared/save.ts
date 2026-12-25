// The save rules, pure. Where a Save goes and when it must be a Save as…:
//  - Vector never saves in place: whatever it opened (.svg, .ai, .eps, .pdf, .vectorcraft) its Save is a Save as… to .svg.
//    (An .ai, .eps or .pdf is another program's file; an .svg is rewritten by the editor; .vectorcraft is the editor's own
//    format, but no key for writing it was found in the editor's command list, so it is a Save as… to .svg too.)
//    A Save as… may name the file that was opened: the normal replace question, then the file is overwritten.
//    From then on the drawing is the .svg the person picked, written by Vector itself: its Save goes there without asking.
//  - PDF saves a .pdf it opened from a path in place (PdfCraft's own format).
//  - Design saves a .figcraft in place. A .fig is opened as a copy and a REST .json read-only: neither is written in place
//    (a save of one says so, word for word: `app.refusals`); their Save as… goes to .figcraft. A .fig, .png, .jpg, .webp, .svg
//    or .pdf may be exported under another name (`app.exports`), which is never the document's own file.
//  - Photo saves a .psd in place. A .png, .jpg or another picture it opened stays as it is (`app.beside`): the first Save writes a
//    .psd beside it, if none is there, says so, and is that .psd's Save from then on. A picture in such a format is an export.
import { baseName, extOf, nameKey, withExt, type CreativeApp } from "./apps";

export type Target =
  | { kind: "path"; path: string }
  /** `path`: a file of the person's own whose place is known, though it is written by a permission (`vendor/craft/edit.ts`). */
  | { kind: "grant"; token: string; name: string; writable: boolean; path?: string };

export interface DocInfo { name: string; target?: Target }

export const targetName = (t: Target): string => (t.kind === "path" ? baseName(t.path) : t.name);

/** What the Save as… sheet says for a document opened from an .svg (word for word). */
export const SVG_NOTE = "The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change";

export type SavePlan =
  | { action: "write"; target: Target; format: string }
  /** A new document beside the opened picture, only where nothing is yet. */
  | { action: "beside"; path: string; format: string; suggestedName: string }
  | { action: "save-as"; suggestedName: string; reason: string; note?: string };

/** The document the editor was handed: its own name (what the person opened) decides the sheet's note. */
export const noteFor = (app: CreativeApp, openedName: string | undefined): string | undefined => (app.panel === "vector" && openedName !== undefined && extOf(openedName) === "svg" ? SVG_NOTE : undefined);

export function planSave(app: CreativeApp, doc: DocInfo): SavePlan {
  const from = doc.target !== undefined ? targetName(doc.target) : doc.name || app.untitled;
  const asNew = (reason: string): SavePlan => ({ action: "save-as", suggestedName: withExt(from, app.copies[0]!), reason, ...(noteFor(app, from) !== undefined ? { note: noteFor(app, from)! } : {}) });
  if (app.panel === "vector") {
    const ext = extOf(from);
    if (doc.target?.kind === "grant" && doc.target.writable && app.copies.includes(ext)) return { action: "write", target: doc.target, format: ext };
    if (doc.target === undefined && doc.name === "") return asNew("a new drawing has no file yet");
    return asNew(ext === "vectorcraft" ? "Vector saves .svg only for now" : ext === "svg" ? "an .svg is saved with Save as…, so its markup is rewritten only on purpose" : `a .${ext || "(no extension)"} file is never saved in place`);
  }
  const t = doc.target;
  if (t === undefined) return asNew("a new document has no file yet");
  if (t.kind === "grant" && !t.writable) return asNew("a file opened with Open… is read-only here");
  const ext = extOf(targetName(t));
  if (app.beside?.includes(ext) === true) {
    const format = app.copies[0]!;
    const file = targetName(t);
    if (t.kind === "path") return { action: "beside", path: `${t.path.slice(0, t.path.length - file.length)}${withExt(file, format)}`, format, suggestedName: withExt(file, format) };
    return asNew(keptWords(file));
  }
  if (!app.inPlace.includes(ext)) return asNew(app.refusals[ext] ?? `${app.title} doesn't write .${ext || "(no extension)"} files`);
  return { action: "write", target: t, format: ext };
}

/** What the first Save of a picture that is kept says (once: the document is the file beside it from then on). */
export const keptWords = (name: string, saved?: string): string => (saved === undefined ? `${name} stays as it is; the work is saved as a .psd` : `${name} stays as it is; the work is saved beside it as ${saved}`);

/** The sentence a save of a document opened from this file says when it is never written in place (a .fig, a .json), if the app has one. */
export const inPlaceRefusal = (app: CreativeApp, name: string): string | undefined => (app.inPlace.length > 0 ? app.refusals[extOf(name)] : undefined);

/** The format a Save as… or a copy writes for the name chosen, or why that name can't be used. */
export function copyFormat(app: CreativeApp, path: string): { format: string } | { refused: string } {
  const ext = extOf(path);
  if (app.copies.includes(ext) || app.exports.includes(ext)) return { format: ext };
  const all = [...app.copies, ...app.exports].map((c) => `.${c}`);
  const list = all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all[all.length - 1]}` : all.join("");
  return { refused: `${app.title} saves ${list} files; ${baseName(path)} isn't one: choose a name ending in ${list}` };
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
  // .figcraft and .fig are ZIP archives.
  if (format === "figcraft" || format === "fig") return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (format === "png") return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (format === "jpg" || format === "jpeg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (format === "webp") return bytes.length > 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP";
  const starts = (text: string): boolean => bytes.length > text.length && [...text].every((c, i) => bytes[i] === c.charCodeAt(0));
  if (format === "psd") return starts("8BPS");
  if (format === "gif") return starts("GIF8");
  if (format === "bmp") return starts("BM");
  if (format === "tif" || format === "tiff") return starts("II*\0") || starts("MM\0*") || starts("II+\0") || starts("MM\0+");
  return bytes.length > 0;
}
