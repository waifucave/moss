// The folders of a bundled plugin that are used where the engine's copy of the build keeps them (`<home>/bin/plugins/<id>/…`,
// or the dev stage's `run/dev-bundled/plugins/<id>/…`), never copied into the run's staged copy (`run/bundled-plugins`).
//
// A plugin whose build stages folders (its `moss.build.json`: another project's program or web build, pinned by its SHA-256)
// ships ONE list of them in its top folder, `moss.placed.json`: `{ "placed": ["server"] }`. The list is a file of the build like
// any other: measured into the compiled-in manifest and read through `readBundledFile`, so its bytes are the build's. A folder
// it names is a plain relative path inside the plugin; its files keep the digests the compiled-in manifest has for them, and
// whatever uses one (a server, a spawn, a file the panel loads) checks it against those digests, not the copy's.
//
// This module is the ONE place the list is read, so where it comes from can change in one place.
import { validBundledPath } from "../bundled-plugins-dir";

/** The list's file name, in a plugin's top folder. */
export const PLACED_FILE = "moss.placed.json";
/** The most folders one list may name. */
export const PLACED_MAX = 32;
const MAX_BYTES = 16 * 1024;

export type PlacedList = { ok: true; folders: string[] } | { ok: false; reason: string };

/** The folders a list names (each a plain relative path inside the plugin, none inside another), or why it isn't a list. */
export function parsePlacedList(bytes: Uint8Array): PlacedList {
  if (bytes.length > MAX_BYTES) return { ok: false, reason: `${PLACED_FILE} is larger than ${MAX_BYTES} bytes` };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, reason: `${PLACED_FILE} isn't JSON` };
  }
  const placed = (raw as { placed?: unknown } | null)?.placed;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(placed)) return { ok: false, reason: `${PLACED_FILE} isn't { "placed": [folders] }` };
  if (Object.keys(raw).some((k) => k !== "placed" && k !== "$comment")) return { ok: false, reason: `${PLACED_FILE} has a field other than "placed"` };
  if (placed.length > PLACED_MAX) return { ok: false, reason: `${PLACED_FILE} names more than ${PLACED_MAX} folders` };
  const folders: string[] = [];
  for (const f of placed) {
    if (typeof f !== "string" || !validBundledPath(f) || f === PLACED_FILE || f === "moss.json") return { ok: false, reason: `${PLACED_FILE}: ${JSON.stringify(f).slice(0, 80)} isn't a plain relative folder of the plugin` };
    if (folders.some((g) => g === f || g.startsWith(`${f}/`) || f.startsWith(`${g}/`))) return { ok: false, reason: `${PLACED_FILE}: ${f} is named twice or inside another folder it names` };
    folders.push(f);
  }
  return { ok: true, folders };
}

/** Whether `rel` (a path from the plugin's top folder) is inside one of `folders`. */
export function inPlaced(folders: readonly string[], rel: string): boolean {
  return folders.some((f) => rel.startsWith(`${f}/`));
}
