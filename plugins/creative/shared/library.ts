// The Photo library panel's editor (LightCraft), apart from the document editors in apps.ts: a library holds many photos and has no
// "open document", no save in place and no unsaved dot. Photos are ADDED (a copy inside the library), and what leaves it is an
// EXPORT to a new file. The panel's title is a plain word; the editor's own name appears only in the credit line and the notices.
import { baseName, extOf } from "./apps";

export const LIBRARY = {
  /** The editor's own id: its global (`window.lightcraft`) and its events' prefix. Also the channel's `app`. */
  id: "lightcraft",
  /** MOSS's own patched web build, bundled in this folder (vendor/craft). */
  bundled: "editors/lightcraft-web",
  /** The panel's key in the manifest and what `shell.openPanel` takes. */
  panel: "photos",
  title: "Photo library",
  editor: "LightCraft",
  kind: "a photo library and developer",
  source: "github.com/storytold/lightcraft",
  version: "0.22.0",
  size: 58614949,
  glue: "lightcraft_web.js",
  wasm: "lightcraft_web_bg.wasm",
  font: "lightcraft_zh_hans.otf",
  canvasId: "lightcraft_canvas",
} as const;

export type LibraryId = typeof LIBRARY.id;

/** Photos the Files panel offers "Open in Photo library" for (the formats proven here: a JPEG, PNG, WebP and TIFF were added). */
export const LIBRARY_OPENS = ["jpg", "jpeg", "png", "webp", "tif", "tiff"] as const;
/** What the editor also lists as photos but nothing here has tried: a bot may add one, and is told it is untested. */
export const LIBRARY_RAW = ["dng", "cr2", "cr3", "nef", "nrw", "arw", "raf", "rw2", "pef", "orf"] as const;
/** What an export may be written as (the editor refuses AVIF and JPEG XL). */
export const LIBRARY_EXPORTS = ["jpg", "png", "tif", "webp"] as const;

/** Said to the person once, in the panel: where the photos live. */
export const LIBRARY_NOTICE = "Adding a photo copies it into Photo library's own storage inside MOSS; the files on your disk are never changed, and Export writes a new file.";

export const libraryCredit = (): string => `Based on ${LIBRARY.editor} ${LIBRARY.version} by the ArtCraft team (MIT or Apache-2.0), in MOSS's own build of it.`;

/** The photo's file name when it came from a path: every addable extension, case aside. */
export const isAddable = (name: string): { ok: true; raw: boolean } | { ok: false } => {
  const e = extOf(name);
  if ((LIBRARY_OPENS as readonly string[]).includes(e)) return { ok: true, raw: false };
  if ((LIBRARY_RAW as readonly string[]).includes(e)) return { ok: true, raw: true };
  return { ok: false };
};

export const RAW_NOTE = "RAW files have not been tried in Photo library: it may not take this one.";

/** The extension an export is written as, or why not: only the formats the editor produced bytes for. */
export function exportFormat(path: string): { ext: (typeof LIBRARY_EXPORTS)[number] } | { refused: string } {
  const e = extOf(path) === "jpeg" ? "jpg" : extOf(path) === "tiff" ? "tif" : extOf(path);
  const hit = (LIBRARY_EXPORTS as readonly string[]).includes(e) ? (e as (typeof LIBRARY_EXPORTS)[number]) : undefined;
  if (hit !== undefined) return { ext: hit };
  return { refused: `Photo library exports ${LIBRARY_EXPORTS.map((x) => `.${x}`).join(", ").replace(/, ([^,]*)$/, " or $1")} files; ${baseName(path) || "that name"} isn't one` };
}

/** What an export to a name that is already a file says: Export writes a new file, never over the photo the library took in. */
export const exportExists = (name: string): string => `Export writes a new file, never over an existing one (the photo the library took in included): ${name} already exists. Choose another name.`;

/** What the panel says of files the editor made that wait for a place. */
export function madeText(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} is ready.`;
  return `${names.length} ${names.every((n) => /\.(jpe?g|png|webp|tiff?)$/i.test(n)) ? "photos" : "files"} are ready.`;
}

/** What the panel says when MOSS ended while files waited for a place and nobody could be asked (a logout on Linux, a crash). */
export function lostText(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} wasn't saved last time. Export it again if you want it.`;
  return `${madeText(names).replace(" are ready.", "")} you exported weren't saved last time. Export them again if you want them.`;
}

/** What an image file's first bytes say it is ("" when none of the types known here). */
export function magicOf(b: Uint8Array): "jpg" | "png" | "webp" | "tif" | "zip" | "" {
  const at = (i: number, str: string): boolean => str.split("").every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, "PNG")) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a)) return "tif";
  if (b[0] === 0x50 && b[1] === 0x4b) return "zip";
  return "";
}

/** The editor restores a backup into a NEW folder, `library-restored-<ms>`, and points its active library at it: a document whose active
 *  library is one of those, made at or after `since` (the moment the restore began), is the restored library. Nothing else is. */
export function restoredSince(active: string | undefined, since: number): boolean {
  const m = /^library-restored-(\d{10,})$/.exec(active ?? "");
  return m !== null && Number(m[1]) >= since;
}

export const looksLikeExport = (ext: string, b: Uint8Array): boolean => b.length > 0 && magicOf(b) === ext;

// ---- the library's own backup, kept in the plugin's data folder ----

export const BACKUP_FILE = "library-backup.zip";
export const BACKUP_META = "library-backup.json";
export const NOTICE_FILE = "library-notice.json";
/** The names of the exported files that wait for a place, by the panel they wait in. */
export const WAITING_FILE = "library-waiting.json";
/** Present while a restore at open has failed: no backup is written over the kept one until the library is brought back. */
export const HELD_FILE = "library-held.json";
/** The pieces a backup travels in between the panel and the host half (a channel message holds more; a piece keeps one small). */
export const BACKUP_PIECE = 4 * 1024 * 1024;
/** The quiet time after the last change before the backup is written. */
export const BACKUP_DEBOUNCE_MS = 5_000;

export type BackupState = "none" | "writing" | "saved" | "failed" | "held";

export interface BackupInfo { bytes: number; at: number; photos?: number }

/** What the panel says of the library to the host half (and so to the status tool). */
export interface LibraryState {
  photos?: number;
  backup: BackupState;
  backupBytes?: number;
  backupAt?: number;
  backupError?: string;
  /** "running" while a restore is made, "failed" with `restoreError` when the one at open didn't work (the kept backup is untouched). */
  restore?: "none" | "running" | "done" | "failed";
  restoreError?: string;
}

/** Plain words for a backup that isn't written (shown in the panel and said by the status tool). */
export const backupFailed = (why: string): string => `The library's backup could not be written: ${why}`;
export const restoreFailed = (why: string): string => `The library could not be brought back from its backup: ${why}. The backup file is kept as it was.`;
/** After a failed restore at open nothing is written over the kept backup until the person restores again or presses Backup. */
export const HELD_NOTE = "The kept backup is not replaced until the library is restored again.";
