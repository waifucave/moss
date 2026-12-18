// The save rules, pure. Where a Save goes:
//  - A project (.fcproj, or Motion's .ecproj) opened from a path is saved in place, as its own format. A new project, one opened
//    with Open… (read-only here) or a file that isn't a project goes to Save as….
//  - Media files are read-only: a Save never writes one, and nothing here is a path to one.
// And what a saved project records for its media: the editor keeps a loaded file at a virtual `/files/<name>`, and a project it
// saves records that. `relocateMedia` writes each such path back as the name the file has beside the project (or below its
// folder), so the project on disk still finds its media the way the fence reads them.
import { baseName, extOf, withExt, type MediaApp } from "./apps";

export type Target =
  | { kind: "path"; path: string }
  | { kind: "grant"; token: string; name: string; writable: boolean };

export interface DocInfo { name: string; target?: Target }

export const targetName = (t: Target): string => (t.kind === "path" ? baseName(t.path) : t.name);

export type SavePlan =
  | { action: "write"; target: Target; format: string }
  | { action: "save-as"; suggestedName: string; reason: string; /** The project can't be written over its own file (a footage project): only a copy is. */ guarded?: true };

export function planSave(app: MediaApp, doc: DocInfo): SavePlan {
  const from = doc.target !== undefined ? targetName(doc.target) : doc.name || app.untitled;
  const asNew = (reason: string): SavePlan => ({ action: "save-as", suggestedName: withExt(from, app.copies[0]!), reason });
  const t = doc.target;
  if (t === undefined) return asNew("a new project has no file yet");
  if (t.kind === "grant" && !t.writable) return asNew("a file opened with Open… is read-only here");
  const ext = extOf(targetName(t));
  if (!app.inPlace.includes(ext)) return asNew(`${app.title} writes .${app.inPlace.join(" or .")} files, never a .${ext || "(no extension)"} file`);
  return { action: "write", target: t, format: ext };
}

/** The plan once the editor has handed over the bytes of a save in place: a project the editor can't keep whole (Motion's, when it records
 *  footage: its browser build never relinks it) is never written over its own file, whether the bytes about to be written hold footage or
 *  the project was opened with it. The reason is the one sentence the person and the bot are told. */
export function guardPlan(app: MediaApp, plan: SavePlan, bytes: Uint8Array, openedWithFootage = false): SavePlan {
  const g = app.saveGuard;
  if (plan.action !== "write" || g === undefined) return plan;
  if (!openedWithFootage && !g.recordsFootage(bytes)) return plan;
  return { action: "save-as", suggestedName: withExt(targetName(plan.target), app.copies[0]!), reason: g.sentence, guarded: true };
}

/** The format a Save as… or a copy writes for the name chosen, or why that name can't be used. */
export function copyFormat(app: MediaApp, path: string): { format: string } | { refused: string } {
  const ext = extOf(path);
  if (app.copies.includes(ext)) return { format: ext };
  return { refused: `${app.title} saves ${app.copies.map((c) => `.${c}`).join(" or ")} files; ${baseName(path)} isn't one: choose a name ending in ${app.copies.map((c) => `.${c}`).join(" or ")}` };
}

/** Whether these bytes look like the format. */
export function looksLike(format: string, bytes: Uint8Array): boolean {
  if (format === "ecproj") {
    // The editor's own project file: one JSON object (its top-level keys are `schema`, `settings`, `items`, …: there is no `format` key).
    const head = new TextDecoder().decode(bytes.subarray(0, 8192));
    return /^\s*\{/.test(head) && (head.includes('"schema"') || head.includes('"items"'));
  }
  if (format === "gif") return bytes.length > 6 && String.fromCharCode(...bytes.subarray(0, 4)) === "GIF8";
  if (format === "webm") return bytes.length > 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  if (format === "fcproj") return /^\s*\{/.test(new TextDecoder().decode(bytes.subarray(0, 64))) && new TextDecoder().decode(bytes.subarray(0, 400)).includes("filmcraft.project");
  return bytes.length > 0;
}

/** A file the editor keeps at a virtual path, and where it was read from in the tree. `recorded` is the path the project recorded for it
 *  when it was loaded from beside the project at open: only such a file is written back by that string. */
export interface LoadedMedia { virtual: string; tree: string; recorded?: string }

/** The same project with each file loaded from beside it at open written back by the string the project recorded for it: its virtual
 *  path (`/files/<name>`, or its relative form `../files/<name>` from the editor's /projects/ folder) becomes that string again. Only
 *  those whole JSON strings, matched exactly in the text as it is (escaped as JSON), are replaced: any other path (a clip brought in with
 *  Import…, a look-alike, a substring) and everything else in the file is untouched, byte for byte. */
export function relocateMedia(bytes: Uint8Array, loaded: readonly LoadedMedia[]): { bytes: Uint8Array; rewritten: number } {
  let text = new TextDecoder().decode(bytes);
  let rewritten = 0;
  for (const m of loaded) {
    if (m.recorded === undefined) continue;
    const to = JSON.stringify(m.recorded);
    for (const f of [m.virtual, `..${m.virtual}`].map((v) => JSON.stringify(v))) {
      const n = text.split(f).length - 1;
      if (n > 0) {
        text = text.split(f).join(to);
        rewritten += n;
      }
    }
  }
  return rewritten === 0 ? { bytes, rewritten } : { bytes: new TextEncoder().encode(text), rewritten };
}
