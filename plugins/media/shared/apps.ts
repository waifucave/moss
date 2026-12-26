// The editors the Media plugin's panels run, one per panel: Video (FilmCraft) and Motion (EffectCraft), each MOSS's own web
// build from the moss-craft release, shipped inside the plugin (`bundled`). A further panel is one
// more entry here with its own `id` and `panel`: everything else (the frames, the tools, the channel) is keyed by `AppId`. The
// panels' titles are plain words; the editors' own names appear only in the credit line and the notices.

import { recordsFootage, SAVE_GUARD_SENTENCE } from "./ecproj";

export type AppId = "filmcraft" | "effectcraft";
export type PanelKey = "video" | "motion";

export interface MediaApp {
  /** The editor's own id: its download's name, its global (`window.<id>`) and its events' prefix. */
  id: AppId;
  /** The panel's key in the manifest and what `shell.openPanel` takes. */
  panel: PanelKey;
  /** The panel's title. */
  title: string;
  /** The editor, by name, for the credit line only (never in a title or a name). */
  editor: string;
  kind: string;
  source: string;
  version: string;
  /** The download's size in bytes (the manifest's `size`). */
  size: number;
  /** The glue module and wasm of the pinned build, by their path inside the download. */
  glue: string;
  wasm: string;
  /** The canvas's id the editor looks up. */
  canvasId: string;
  /** The folder of the plugin its build ships in (release staging fills it, it is never committed). */
  bundled?: string;
  /** The document formats the editor opens (a project). */
  opens: readonly string[];
  /** Formats the document's own Save may write in place. */
  inPlace: readonly string[];
  /** Formats a Save as… or a copy is made in. */
  copies: readonly string[];
  /** The media the editor imports into the open project: read, never written. */
  imports: readonly string[];
  untitled: string;
  /** Whether a project's media that the editor reports missing are read from beside the project and linked (Video does; Motion's editor
   *  never relinks footage in its browser build, so a project that records footage opens with it missing). */
  relinks: boolean;
  /** A project the editor can't keep whole when it is opened again is never saved in place: judged from the bytes (the project's own item list),
   *  and said in one sentence. Only Motion has one (its footage is never relinked). */
  saveGuard?: { recordsFootage(bytes: Uint8Array): boolean; sentence: string };
}

/** Video, audio and stills the Files panel shows no preview of (a still it previews already has its stock preview, which stays). */
export const VIDEO_IMPORTS = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "wav", "mp3", "m4a", "aac", "flac", "ogg", "aif", "aiff", "tif", "tiff", "tga"] as const;
/** What the editor also imports that the Files panel previews: a bot may import them, the Files panel's own preview stays. */
export const STOCK_PREVIEWED_IMPORTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp"] as const;

export const APPS: readonly MediaApp[] = [
  {
    id: "filmcraft", bundled: "editors/filmcraft-web", panel: "video", title: "Video", editor: "FilmCraft", kind: "a video editor",
    source: "github.com/waifucave/moss-craft", version: "0.21.1", size: 23606304,
    glue: "filmcraft_web.js", wasm: "filmcraft_web_bg.wasm", canvasId: "filmcraft_canvas",
    opens: ["fcproj"], inPlace: ["fcproj"], copies: ["fcproj"],
    imports: [...VIDEO_IMPORTS, ...STOCK_PREVIEWED_IMPORTS],
    untitled: "Untitled",
    relinks: true,
  },
  {
    id: "effectcraft", bundled: "editors/effectcraft-web", panel: "motion", title: "Motion", editor: "EffectCraft", kind: "a motion graphics editor",
    source: "github.com/waifucave/moss-craft", version: "0.26.0", size: 28405686,
    glue: "effectcraft_web.js", wasm: "effectcraft_web_bg.wasm", canvasId: "effectcraft_canvas",
    opens: ["ecproj"], inPlace: ["ecproj"], copies: ["ecproj"],
    imports: [...VIDEO_IMPORTS, ...STOCK_PREVIEWED_IMPORTS],
    untitled: "Untitled",
    relinks: false,
    saveGuard: { recordsFootage, sentence: SAVE_GUARD_SENTENCE },
  },
];

export const appById = (id: string): MediaApp | undefined => APPS.find((a) => a.id === id);

/** The editor a bot names: its id, its panel's key or title (any case). */
export function appNamed(name: string): MediaApp | undefined {
  const n = name.trim().toLowerCase();
  return APPS.find((a) => a.id === n || a.panel === n || a.title.toLowerCase() === n || a.editor.toLowerCase() === n);
}

export function extOf(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

export const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** A file name as the editors compare it: its last part, lower case. */
export const nameKey = (name: string): string => baseName(name).trim().toLowerCase();

/** Whether two tree paths name the same file: slashes, `.` and `..` resolved, case ignored (the disks here are case-insensitive). */
export function samePath(a: string, b: string): boolean {
  const canon = (p: string): string => {
    const out: string[] = [];
    for (const part of p.replace(/\\/g, "/").split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part.trim().toLowerCase());
    }
    return out.join("/");
  };
  return canon(a) !== "" && canon(a) === canon(b);
}

export function withExt(name: string, ext: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return `${dot <= 0 ? base : base.slice(0, dot)}.${ext}`;
}

/** What a file is to the editor that takes it: a project it opens, or media it imports. */
export type FileKind = "project" | "media";

export function kindOf(app: MediaApp, name: string): FileKind | undefined {
  const ext = extOf(name);
  return app.opens.includes(ext) ? "project" : app.imports.includes(ext) ? "media" : undefined;
}

/** The editor that takes a file, by its name's extension (a project, or media to import). */
export function appForFile(name: string): MediaApp | undefined {
  return APPS.find((a) => kindOf(a, name) !== undefined);
}

export const aboutSize = (bytes: number): string => `about ${Math.round(bytes / 1_000_000)} MB`;

export const creditOf = (app: MediaApp): string => `Based on ${app.editor} ${app.version} by the ArtCraft team (MIT or Apache-2.0), in MOSS's own build of it.`;

/** The largest file the panels read whole (a project, or one media file): under the editor's own 512 MiB open limit and a channel message. */
export const OPEN_MAX = 128 * 1024 * 1024 - 64 * 1024;
export const PENDING_OPEN_MS = 10 * 60_000;
export const READ_PIECE = 1024 * 1024;
