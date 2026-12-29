// Mochi Maker's save journal, by its own rules (its packages/core/src/journal.ts and node.ts): `.mochi-save.json` in the project's folder
// holds, while a save goes on, what every changed file was (its hash) and what it becomes. Its writing is what makes the save: cut short
// before, the project is as it was; after, the next one to open the folder finishes it. The desktop app, the command and the MCP server
// refuse to save where one lies that they can't finish, so it goes once everything it says is done.

import { sha256Hex } from "../../office/shared/save-guard";

import { JOURNAL, isOwnFile } from "../shared/project-files";
export { isOwnFile, JOURNAL } from "../shared/project-files";
export const MANIFEST = "mochi-project.json";
const MiB = 2 ** 20;
/** The most a changed file may be, and the most a journal may be to go to the host half in one message. */
const FILE_MAX = 64 * MiB, JOURNAL_MAX = 64 * MiB;
/** How many changes a journal may tell (twice the files a project may have, and its own few). */
const CHANGES_MAX = 100_010;

export interface Change { path: string; oldHash: string | null; newHash: string | null; text: string | null }

/** A file's hash, in a page that has no `crypto.subtle` too (one that isn't served over HTTPS). */
export const hashOf = (bytes: Uint8Array): Promise<string> => sha256Hex(bytes);
const textOf = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const isHash = (h: unknown): boolean => h === null || (typeof h === "string" && /^[a-f0-9]{64}$/.test(h));

/** What a journal says, checked whole before one change of it is used; undefined for one that isn't valid. */
export async function readJournal(bytes: Uint8Array): Promise<Change[] | undefined> {
  let record: { version?: unknown; files?: unknown };
  try {
    record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as typeof record;
  } catch {
    return undefined;
  }
  if (record?.version !== 1 || !Array.isArray(record.files) || record.files.length > CHANGES_MAX) return undefined;
  const seen = new Set<string>();
  for (const c of record.files as (Change | null)[]) {
    if (c === null || typeof c !== "object" || typeof c.path !== "string" || !isOwnFile(c.path) || seen.has(c.path) || !isHash(c.oldHash) || !isHash(c.newHash) || c.oldHash === c.newHash) return undefined;
    seen.add(c.path);
    if (c.text === null) {
      if (c.newHash !== null || c.path === MANIFEST) return undefined;
    } else {
      if (typeof c.text !== "string" || !c.path.endsWith(".json")) return undefined;
      const text = new TextEncoder().encode(c.text);
      if (text.length > FILE_MAX || (await hashOf(text)) !== c.newHash) return undefined;
    }
  }
  return record.files as Change[];
}

/** The folder's files with an interrupted save finished and the ones that save removes, or the file (`changed`) or the record (`damaged`) for which it can't be. */
export async function finished(files: readonly (readonly [string, Uint8Array])[], journal: Uint8Array): Promise<{ files: [string, Uint8Array][]; removed: string[] } | { changed: string } | { damaged: true }> {
  const changes = await readJournal(journal), out = new Map(files.map(([p, b]) => [p, b] as const));
  if (changes === undefined) return { damaged: true };
  for (const c of changes) {
    const now = out.get(c.path), actual = now === undefined ? null : await hashOf(now);
    if (actual !== c.oldHash && actual !== c.newHash) return { changed: c.path };
  }
  for (const c of changes) if (c.text === null) out.delete(c.path); else out.set(c.path, new TextEncoder().encode(c.text));
  return { files: [...out], removed: changes.filter((c) => c.text === null).map((c) => c.path) };
}

/** Every change must have a recovery record before the first replacement. */
export async function journalOf(files: readonly (readonly [string, Uint8Array])[], removed: readonly string[], hashes: Map<string, string>): Promise<{ changes: Change[]; bytes: Uint8Array }> {
  const changes: Change[] = [];
  const unchanged = new Map(hashes);
  unchanged.delete(JOURNAL);
  for (const [path, bytes] of files) {
    if (!isOwnFile(path) || bytes.length > FILE_MAX) throw new Error("The project file is too large or has an invalid name.");
    const oldHash = hashes.get(path) ?? null, newHash = await hashOf(bytes);
    if (oldHash !== newHash) changes.push({ path, oldHash, newHash, text: textOf(bytes) });
  }
  for (const path of removed) {
    const oldHash = hashes.get(path);
    if (oldHash) changes.push({ path, oldHash, newHash: null, text: null });
  }
  for (const c of changes) unchanged.delete(c.path);
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, files: changes, unchanged: Object.fromEntries(unchanged) }));
  if (bytes.length > JOURNAL_MAX || changes.length > CHANGES_MAX) throw new Error("The save record is too large. No project file was replaced.");
  return { changes, bytes };
}
