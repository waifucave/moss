// The editors the Creative panels run, one per panel: Vector (VectorCraft), PDF (PdfCraft), Design (FigCraft) and Photo (PhotoCraft), each
// MOSS's own patched web build, bundled with MOSS (vendor/craft), so none downloads at first open. The panels' titles
// are plain words; the editors' own names appear only in the credit line.

export type AppId = "vectorcraft" | "pdfcraft" | "figcraft" | "photocraft";
export type PanelKey = "vector" | "pdf" | "design" | "photo";

export interface CreativeApp {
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
  bundled?: string;
  /** Formats the editor opens. */
  opens: readonly string[];
  /** Formats the document's own Save may write in place (never for Vector: see save.ts). */
  inPlace: readonly string[];
  /** Formats a Save as… or a copy is made in (a document format: the written file becomes the document's own). */
  copies: readonly string[];
  /** Formats a copy may be exported in, to a name other than the document's own: never the document's file. */
  exports: readonly string[];
  /** Formats the editor opens that are never saved in place, by their extension: what a save of one says (word for word). */
  refusals: Readonly<Record<string, string>>;
  /** Formats a picture is opened from and kept as it is: its Save writes a document (`copies[0]`) beside it, which is the document from
   *  then on; a picture in such a format is an export, over the opened one only when the person picks its name. */
  beside?: readonly string[];
  /** The media types the Files panel's preview sends here. */
  mediaTypes: readonly string[];
  untitled: string;
  /** Unsaved work has its copy on this environment (plugins/office/client/kept.ts). Not of a PDF: the editor hands its file over only by its own Save, which ends the typing, may
   *  ask about a signature and takes the document for saved. Not of a photo: its editor packs every layer at once, seconds in which the page stands still. */
  keeps?: true;
  /** The largest file it opens, where that is more than OPEN_MAX. */
  openMax?: number;
}

export const MEDIA = {
  pdf: "application/pdf",
  ai: "application/illustrator",
  eps: "application/postscript",
  vectorcraft: "application/x-vectorcraft",
} as const;

/** What a save of a document opened from a .fig says, to the person and to the bot (word for word). */
export const FIG_COPY = "a .fig is opened as a copy; save as .figcraft, or export a .fig under another name";
/** What a save of a document opened from a REST .json says. */
export const JSON_READ_ONLY = "a .json is opened read-only; save as .figcraft";

export const APPS: readonly CreativeApp[] = [
  {
    id: "vectorcraft", bundled: "editors/vectorcraft-web", panel: "vector", title: "Vector", editor: "VectorCraft", kind: "a vector drawing editor",
    source: "github.com/storytold/vectorcraft", version: "0.25.3", size: 192841636,
    glue: "vectorcraft-web-7bfc91cd38f74009.js", wasm: "vectorcraft-web-7bfc91cd38f74009_bg.wasm", canvasId: "vectorcraft_canvas",
    opens: ["svg", "ai", "eps", "pdf", "vectorcraft"], inPlace: [], copies: ["svg"], exports: [], refusals: {},
    mediaTypes: [], untitled: "Drawing", keeps: true,
  },
  {
    id: "pdfcraft", bundled: "editors/pdfcraft-web", panel: "pdf", title: "PDF", editor: "PdfCraft", kind: "a PDF editor",
    source: "github.com/storytold/pdfcraft", version: "0.23.2", size: 109435310,
    glue: "pdfcraft-web-afbffb8e63461de1.js", wasm: "pdfcraft-web-afbffb8e63461de1_bg.wasm", canvasId: "pdfcraft",
    opens: ["pdf"], inPlace: ["pdf"], copies: ["pdf"], exports: [], refusals: {},
    mediaTypes: [MEDIA.pdf], untitled: "Document",
  },
  {
    id: "figcraft", bundled: "editors/figcraft-web", panel: "design", title: "Design", editor: "FigCraft", kind: "a design editor",
    source: "github.com/storytold/figcraft", version: "0.20.0", size: 13022548,
    glue: "figcraft-web-22ac0e7faa817e29.js", wasm: "figcraft-web-22ac0e7faa817e29_bg.wasm", canvasId: "figcraft_canvas",
    opens: ["figcraft", "fig", "json"], inPlace: ["figcraft"], copies: ["figcraft"], exports: ["fig", "png", "jpg", "webp", "svg", "pdf"],
    refusals: { fig: FIG_COPY, json: JSON_READ_ONLY },
    mediaTypes: [], untitled: "Design", keeps: true,
  },
  {
    id: "photocraft", bundled: "editors/photocraft-web", panel: "photo", title: "Photo", editor: "PhotoCraft", kind: "a photo editor",
    source: "github.com/storytold/photocraft", version: "0.24.6", size: 79592343,
    glue: "photocraft-web.js", wasm: "photocraft-web_bg.wasm", canvasId: "photocraft_canvas",
    opens: ["psd", "png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"], inPlace: ["psd"], copies: ["psd"],
    exports: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"], refusals: {},
    beside: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif"],
    mediaTypes: [], untitled: "Picture",
    // A photo of 24 megapixels is 72 MB a layer, before the .psd packs it.
    openMax: 512 * 1024 * 1024,
  },
];

export const appById = (id: string): CreativeApp | undefined => APPS.find((a) => a.id === id);

/** The editor a bot names: its id, its panel's key or title (any case). */
export function appNamed(name: string): CreativeApp | undefined {
  const n = name.trim().toLowerCase();
  return APPS.find((a) => a.id === n || a.panel === n || a.title.toLowerCase() === n || a.editor.toLowerCase() === n);
}

export function extOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

export const baseName = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** A file name as the editors compare it: its last part, lower case, a window's ":2" suffix cut off. */
export function nameKey(name: string): string {
  return baseName(name).trim().toLowerCase().replace(/:\d+$/, "");
}

/** A tree path as one spelling: slashes, `.` and `..` resolved, case ignored (the disks here are case-insensitive). */
export function pathKey(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part.trim().toLowerCase());
  }
  return out.join("/");
}

/** Whether two tree paths name the same file. */
export const samePath = (a: string, b: string): boolean => pathKey(a) !== "" && pathKey(a) === pathKey(b);

export function withExt(name: string, ext: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return `${dot <= 0 ? base : base.slice(0, dot)}.${ext}`;
}

/** The editor that opens a file, by its name's extension (Vector for a .pdf only when asked: the PDF panel is its home). */
export function appForFile(name: string): CreativeApp | undefined {
  const ext = extOf(name);
  return APPS.find((a) => a.panel === "pdf" && a.opens.includes(ext)) ?? APPS.find((a) => a.opens.includes(ext));
}

export const appForMediaType = (mediaType: string): CreativeApp | undefined => APPS.find((a) => a.mediaTypes.includes(mediaType));

export const aboutSize = (bytes: number): string => `about ${Math.round(bytes / 1_000_000)} MB`;

export const creditOf = (app: CreativeApp): string => `Based on ${app.editor} ${app.version} by the ArtCraft team (MIT or Apache-2.0), in MOSS's own build of it.`;

/** The largest file an editor opens: what one message of the panel's channel carries. */
export const OPEN_MAX = 128 * 1024 * 1024 - 64 * 1024;
/** From here a file goes past the panel's channel: the panel reads and writes it itself (client/large.ts). */
export const LARGE = 8 * 1024 * 1024;
export const PENDING_OPEN_MS = 10 * 60_000;
export const READ_PIECE = 1024 * 1024;

/** PhotoCraft's command-line program (the Photo tools, no panel): what it opens, what it saves over the picture's own file and
 *  what a copy may be made in (`convert`, by the extension). Layered documents (.psd, .pcraft) are saved only as themselves. */
export const PHOTO = {
  version: "0.24.6",
  opens: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif", "psd", "pcraft"],
  layered: ["psd", "pcraft"],
  /** The program's own document format, which keeps everything it can hold. */
  own: "pcraft",
  copies: ["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp", "gif", "psd"],
} as const;

/** The program's downloads (the manifest's `photocraft-cli-<platform>`), by name: their archives' sizes in bytes, for the card that
 *  asks before one is fetched. A test holds them equal to the manifest's. */
export const PHOTO_SIZES: Record<string, number> = {
  "photocraft-cli-darwin-arm64": 142933916, "photocraft-cli-linux-x64": 208252657, "photocraft-cli-linux-arm64": 199586125, "photocraft-cli-windows-x64": 216408913,
};
