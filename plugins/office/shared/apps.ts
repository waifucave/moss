// The three editors the Office panels run, one per panel: Documents (WordCraft), Sheets (GridCraft), Slides (DeckCraft).
// Documents and Slides are unmodified web builds from their GitHub releases (the manifest's `downloads`, fetched by the
// engine on the person's press). Sheets is MOSS's own build of GridCraft (vendor/craft), shipped inside the plugin
// (`bundled`), drawn in MOSS's look. What each one's files are called inside its download, the canvas id and global its page host mode looks up,
// and which formats it opens and writes.

export type AppId = "wordcraft" | "gridcraft" | "deckcraft";
export type PanelKey = "documents" | "sheets" | "slides";

export interface OfficeApp {
  /** The editor's own id: its download's name, its canvas id's prefix, its global and its event names' prefix. */
  id: AppId;
  /** The panel's key in the manifest (`panel` entry) and what `shell.openPanel` takes. */
  panel: PanelKey;
  /** The panel's title. */
  title: string;
  /** The editor, by name, for the credit line only (never in a title or a name). */
  editor: string;
  /** What it is, in a few words. */
  kind: string;
  /** Where it comes from, as the person reads it. */
  source: string;
  version: string;
  /** The download's size in bytes (the manifest's `size`). */
  size: number;
  glue: string;
  wasm: string;
  /** The format it writes a document in, and the ones it writes besides (Save keeps one of these). */
  native: string;
  writes: readonly string[];
  /** Formats it opens but never writes back: Save goes to Save as…, in `native`. */
  importOnly: readonly string[];
  /** Formats it exports as copies only: never the open file's target. */
  exports: readonly string[];
  /** The formats a copy can be made in at a path of its own (a bot's OfficeSave with a path): `file.saveBytes` for
   *  GridCraft and DeckCraft, `file.saveAs` with `copy` for WordCraft. */
  copies: readonly string[];
  /** The media types the Files panel's preview sends here. */
  mediaTypes: readonly string[];
  /** A name for a new document. */
  untitled: string;
  /** MOSS's own build of the editor ships in this folder of the plugin (vendor/craft; release staging fills it, it is
   *  never committed): the panel loads it from there and has no download for it. */
  bundled?: string;
}

export const MEDIA = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
} as const;

export const APPS: readonly OfficeApp[] = [
  {
    id: "wordcraft", panel: "documents", title: "Documents", editor: "WordCraft", kind: "a word processor",
    source: "github.com/storytold/wordcraft", version: "0.21.0", size: 44087302,
    glue: "wordcraft-web-b872e7deba1bf0a8.js", wasm: "wordcraft-web-b872e7deba1bf0a8_bg.wasm",
    native: "docx", writes: ["docx", "odt"], importOnly: ["doc"], exports: ["pdf", "png", "md", "txt", "html", "rtf"],
    copies: ["docx", "odt", "rtf", "html", "md", "txt", "pdf"],
    mediaTypes: [MEDIA.docx, MEDIA.doc, MEDIA.odt], untitled: "Document",
  },
  {
    id: "gridcraft", panel: "sheets", title: "Sheets", editor: "GridCraft", kind: "a spreadsheet editor",
    source: "github.com/storytold/gridcraft", version: "0.20.0", size: 14452431,
    glue: "gridcraft-web-6924d78356f5e513.js", wasm: "gridcraft-web-6924d78356f5e513_bg.wasm",
    native: "xlsx", writes: ["xlsx"], importOnly: ["xls", "ods", "xlsb", "csv", "tsv"], exports: ["pdf", "csv", "tsv", "html", "json"],
    copies: ["xlsx", "csv", "tsv", "json", "html"],
    mediaTypes: [MEDIA.xlsx, MEDIA.xls, MEDIA.ods], untitled: "Workbook",
    bundled: "editors/gridcraft-web",
  },
  {
    id: "deckcraft", panel: "slides", title: "Slides", editor: "DeckCraft", kind: "a presentation editor",
    source: "github.com/storytold/deckcraft", version: "0.20.0", size: 14201850,
    glue: "deckcraft-web-27935687ad1ad1bb.js", wasm: "deckcraft-web-27935687ad1ad1bb_bg.wasm",
    native: "pptx", writes: ["pptx"], importOnly: ["ppt", "pot", "pps"], exports: ["pdf", "png", "jpg", "gif", "deckcraft"],
    copies: ["pptx"],
    mediaTypes: [MEDIA.pptx, MEDIA.ppt], untitled: "Presentation",
  },
];

export function appById(id: string): OfficeApp | undefined {
  return APPS.find((a) => a.id === id);
}

/** The editor a bot names: its id, its panel's key or title (any case). */
export function appNamed(name: string): OfficeApp | undefined {
  const n = name.trim().toLowerCase();
  return APPS.find((a) => a.id === n || a.panel === n || a.title.toLowerCase() === n || a.editor.toLowerCase() === n);
}

/** A file name's extension, lower case, without the dot ("" when none). */
export function extOf(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/** The last part of a path or tree path. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A file name as the editors and the save events compare it: its last part, lower case, a window's ":2" suffix cut off. */
export function nameKey(name: string): string {
  return baseName(name.replace(/\\/g, "/")).trim().toLowerCase().replace(/:\d+$/, "");
}

/** Whether two tree paths name the same file: slashes, `.` and `..` resolved, case ignored (the disks here are
 *  case-insensitive), so a path spelled another way is still the open document's own file. */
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

/** A name with its extension changed (or added). */
export function withExt(name: string, ext: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return `${dot <= 0 ? base : base.slice(0, dot)}.${ext}`;
}

/** The editor that opens a file, by its name's extension. */
export function appForFile(name: string): OfficeApp | undefined {
  const ext = extOf(name);
  return APPS.find((a) => a.writes.includes(ext) || a.importOnly.includes(ext));
}

/** The editor the Files panel's preview sends a media type to. */
export function appForMediaType(mediaType: string): OfficeApp | undefined {
  return APPS.find((a) => a.mediaTypes.includes(mediaType));
}

/** "about 14 MB" */
export function aboutSize(bytes: number): string {
  return `about ${Math.round(bytes / 1_000_000)} MB`;
}

/** The credit line under the panel's first card, and in the about line of a bundled editor. */
export function creditOf(app: OfficeApp): string {
  return app.bundled !== undefined
    ? `Based on ${app.editor} by the ArtCraft team (MIT or Apache-2.0), built by MOSS from its ${app.version} source with MOSS's changes. Cells are drawn in Carlito by tyPoland Łukasz Dziedzic (SIL Open Font License 1.1, OFL-Carlito.txt).`
    : `Based on ${app.editor} ${app.version} by the ArtCraft team (MIT or Apache-2.0), downloaded unmodified from its GitHub release.`;
}

/** The most a document the plugin opens may be: one message on the panel's channel (CHANNEL_MESSAGE_MAX_BYTES). */
export const OPEN_MAX = 128 * 1024 * 1024 - 64 * 1024;
/** How long an open waiting for its panel is kept: a later one, or one older than this, never replaces a document. */
export const PENDING_OPEN_MS = 10 * 60_000;
/** One piece of a host read. */
export const READ_PIECE = 1024 * 1024;

/** The command-line program downloads (the manifest's `<app id>-cli-<platform>`), by name: their archives' sizes in bytes, for the
 *  card that asks before one is fetched. A test holds them equal to the manifest's. */
export const CLI_SIZES: Record<string, number> = {
  "wordcraft-cli-darwin-arm64": 120870652, "wordcraft-cli-linux-x64": 173578039, "wordcraft-cli-linux-arm64": 167189607, "wordcraft-cli-windows-x64": 174731870,
  "gridcraft-cli-darwin-arm64": 21049868, "gridcraft-cli-linux-x64": 63805153, "gridcraft-cli-linux-arm64": 61259583, "gridcraft-cli-windows-x64": 63113797,
  "deckcraft-cli-darwin-arm64": 96301900, "deckcraft-cli-linux-x64": 111511787, "deckcraft-cli-linux-arm64": 108231120, "deckcraft-cli-windows-x64": 111137479,
};
