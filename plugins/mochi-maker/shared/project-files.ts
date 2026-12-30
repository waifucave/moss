// Which files make a Mochi Maker project, and which paths a folder write may take. These are Mochi Maker's own rules
// (its desktop build's project folder writer), so a folder this plugin saves is exactly the folder that build saves.

export const JOURNAL = ".mochi-save.json";
export const LOCK = ".mochi-save.lock";
export const PROJECT_FILE = /^(mochi-project|parameters|parts|layers|glues|physics|motionsync|sounds)\.json$|^(meshes|deformers|expressions|motions)\/[^/\\:\0]+\.json$|^assets\/sha256-[0-9a-f]{64}\.(png|wav)$/;
export const isProjectFile = (path: string): boolean => PROJECT_FILE.test(path) && !path.includes("..");
export const isOwnFile = isProjectFile;
export const isSaveFile = (rel: string) => rel === JOURNAL || rel === LOCK || /^\.mochi-[^/]+\.tmp$|^\.mochi-save-[^/]+\.ignored$/.test(rel);

/** A path inside a folder: relative, with `/`, and no `..` or empty step. */
export function isRelativeInside(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((step) => step !== "" && step !== "." && step !== "..");
}

const MiB = 2 ** 20;
/** What a folder read may be, as Mochi Maker's desktop build caps it (a project folder, a model folder). */
export const CAPS = {
  project: { maxEntryBytes: 256 * MiB, maxTotalBytes: 1024 * MiB, maxEntries: 50_000 },
  model: { maxEntryBytes: 64 * MiB, maxTotalBytes: 256 * MiB, maxEntries: 2000 },
  fileBytes: 512 * MiB,
} as const;
export type FolderCaps = { maxEntryBytes: number; maxTotalBytes: number; maxEntries: number };

/** How many autosaved copies of a project are kept. */
export const KEEP = 5;
/** An autosave key, as the editor makes them. */
export const isAutosaveKey = (key: string): boolean => /^[A-Za-z0-9._-]{1,80}$/.test(key);

export const objectFolders = ["assets", "meshes", "deformers", "expressions", "motions"];
/** The project layout has one spelling in memory on a case-insensitive disk. */
export function memberName(path: string, fold: boolean): string {
  if (!fold) return path;
  const lower = path.toLowerCase();
  return isOwnFile(lower) || isSaveFile(lower) || objectFolders.includes(lower) ? lower : path;
}

export type Observation = { stamp: string; fold: boolean; linked?: string; unsupported?: boolean };
