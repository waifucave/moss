// Mochi Maker's save journal, by its own rules (its packages/core/src/journal.ts and node.ts): `.mochi-save.json` in the project's folder
// holds, while a save goes on, what every changed file was (its hash) and what it becomes. Its writing is what makes the save: cut short
// before, the project is as it was; after, the next one to open the folder finishes it. The desktop app, the command and the MCP server
// refuse to save where one lies that they can't finish, so it goes once everything it says is done.

import { sha256Hex } from "../../office/shared/save-guard";

import { kitText } from "@waifucave/moss-plugin-sdk/ui";
import { CAPS, JOURNAL, isOwnFile } from "../shared/project-files";
export { isOwnFile, JOURNAL } from "../shared/project-files";
export const MANIFEST = "mochi-project.json";
const MiB = 2 ** 20;
const FILE_MAX = 64 * MiB, PROJECT_JSON_MAX = 512 * MiB;
/** How many changes a journal may tell (twice the files a project may have, and its own few). */
const CHANGES_MAX = 100_010;

export class ProjectIssue extends Error {}
export interface Change { path: string; oldHash: string | null; newHash: string | null; text: string | null }

/** A file's hash, in a page that has no `crypto.subtle` too (one that isn't served over HTTPS). */
export const hashOf = (bytes: Uint8Array): Promise<string> => sha256Hex(bytes);
const textOf = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
const isHash = (h: unknown): boolean => h === null || (typeof h === "string" && /^[a-f0-9]{64}$/.test(h));

/** A large disk journal is one JSON document, with one replacement per line.
 * Decode its members individually so a single JavaScript string need not hold it. */
type RecordData = { version?: unknown; files?: unknown; unchanged?: unknown };
function decodeRecord(bytes: Uint8Array): RecordData {
  if (bytes.length <= CAPS.project.maxEntryBytes) return JSON.parse(textOf(bytes));
  const opening = '{"version":1,"files":[', tail = '],"unchanged":';
  const lines: Change[] = [];
  let pos = 0;
  for (;;) {
    const next = bytes.indexOf(10, pos);
    const end = next < 0 ? bytes.length : next;
    if (end - pos > CAPS.project.maxEntryBytes) return {};
    const line = textOf(bytes.subarray(pos, end));
    if (pos === 0) {
      if (line !== opening) return {};
    } else if (next < 0) {
      if (!line.startsWith(tail) || !line.endsWith("}")) return {};
      return { version: 1, files: lines, unchanged: JSON.parse(line.slice(tail.length, -1)) };
    } else {
      if (lines.length >= CHANGES_MAX || (lines.length > 0) !== line.startsWith(",")) return {};
      lines.push(JSON.parse(lines.length ? line.slice(1) : line));
    }
    pos = next + 1;
  }
}

async function parseJournal(bytes: Uint8Array): Promise<{ changes: Change[]; unchanged?: Record<string, string> } | undefined> {
  let record: RecordData;
  try { record = decodeRecord(bytes); } catch { return undefined; }
  if (record?.version !== 1 || !Array.isArray(record.files) || record.files.length > CHANGES_MAX) return undefined;
  let total = 0;
  const seen = new Set<string>();
  for (const c of record.files as (Change | null)[]) {
    if (c === null || typeof c !== "object" || typeof c.path !== "string" || !isOwnFile(c.path) || seen.has(c.path) || !isHash(c.oldHash) || !isHash(c.newHash) || c.oldHash === c.newHash) return undefined;
    seen.add(c.path);
    if (c.text === null) {
      if (c.newHash !== null || c.path === MANIFEST) return undefined;
    } else {
      if (typeof c.text !== "string" || !c.path.endsWith(".json")) return undefined;
      const text = new TextEncoder().encode(c.text);
      total += text.length;
      if (total > PROJECT_JSON_MAX || text.length > FILE_MAX || (await hashOf(text)) !== c.newHash) return undefined;
    }
  }
  const unchanged = record.unchanged;
  if (unchanged !== undefined) {
    if (!unchanged || typeof unchanged !== "object" || Array.isArray(unchanged)) return undefined;
    for (const [path, hash] of Object.entries(unchanged)) {
      if (seen.has(path) || !isOwnFile(path) || typeof hash !== "string" || !isHash(hash)) return undefined;
    }
  }
  return { changes: record.files as Change[], unchanged: unchanged as Record<string, string> | undefined };
}

export async function readJournal(bytes: Uint8Array): Promise<Change[] | undefined> {
  return (await parseJournal(bytes))?.changes;
}

/** The folder's files with an interrupted save finished and the ones that save removes, or the file (`changed`) or the record (`damaged`) for which it can't be. */
export async function finished(files: readonly (readonly [string, Uint8Array])[], journal: Uint8Array): Promise<{ files: [string, Uint8Array][]; removed: string[]; kept: string[] } | { changed: string } | { damaged: true } | { missing: string; previous: boolean }> {
  const record = await parseJournal(journal), out = new Map(files.map(([p, b]) => [p, b] as const));
  if (!record) return { damaged: true };
  const { changes, unchanged } = record;
  const kept: string[] = [];
  let missing: string | undefined, previous = out.has(MANIFEST);
  if (unchanged) {
    const listed = new Set(changes.map((c) => c.path));
    for (const name of new Set([...Object.keys(unchanged), ...out.keys()])) {
      if (!isOwnFile(name) || listed.has(name)) continue;
      const data = out.get(name);
      if (!data && name.startsWith("assets/")) { missing ??= name; continue; }
      if (!data || unchanged[name] !== await hashOf(data)) { kept.push(name); previous = false; }
    }
  }
  for (const c of changes) {
    const now = out.get(c.path), actual = now === undefined ? null : await hashOf(now);
    if (actual !== c.oldHash) previous = false;
    if (actual !== c.oldHash && actual !== c.newHash) return missing ? { missing, previous: false } : { changed: c.path };
  }
  if (missing) {
    // The old JSON can still need one of the missing files, even if none
    // of the journaled replacements has landed yet.
    for (const [file, collection, ext] of [["layers.json", "layers", "png"], ["sounds.json", "sounds", "wav"]] as const) {
      const bytes = out.get(file);
      if (!bytes) continue;
      try {
        const objects = JSON.parse(textOf(bytes))[collection];
        if (!Array.isArray(objects)) previous = false;
        else for (const item of objects) {
          const path = "assets/sha256-" + item.asset + "." + ext;
          const asset = out.get(path);
          if (!asset || await hashOf(asset) !== item.asset) previous = false;
        }
      } catch { previous = false; }
    }
    return { missing, previous };
  }
  for (const c of changes) if (c.text === null) out.delete(c.path); else out.set(c.path, new TextEncoder().encode(c.text));
  return { files: [...out], kept, removed: changes.filter((c) => c.text === null).map((c) => c.path) };
}

/** Every change must have a recovery record before the first replacement. */
export async function journalOf(files: readonly (readonly [string, Uint8Array])[], removed: readonly string[], hashes: Map<string, string>): Promise<{ changes: Change[]; bytes: Uint8Array }> {
  const changes: Change[] = [];
  const unchanged = new Map(hashes);
  unchanged.delete(JOURNAL);
  let projectBytes = 0;
  for (const [path, bytes] of files) {
    projectBytes += bytes.length;
    if (projectBytes > PROJECT_JSON_MAX || bytes.length > FILE_MAX) throw new ProjectIssue(kitText("moss.kit.mochi.largeRecord"));
    if (!isOwnFile(path)) throw new ProjectIssue(kitText("moss.kit.mochi.invalidSave"));
    const oldHash = hashes.get(path) ?? null, newHash = await hashOf(bytes);
    if (oldHash !== newHash) changes.push({ path, oldHash, newHash, text: textOf(bytes) });
  }
  for (const path of removed) {
    const oldHash = hashes.get(path);
    if (oldHash) changes.push({ path, oldHash, newHash: null, text: null });
  }
  for (const c of changes) unchanged.delete(c.path);
  const enc = new TextEncoder(), chunks = [enc.encode('{"version":1,"files":[\n')];
  let total = chunks[0]!.length;
  for (const [i, change] of changes.entries()) {
    const row = enc.encode((i === 0 ? "" : ",") + JSON.stringify(change) + "\n");
    chunks.push(row);
    total += row.length;
    if (total > CAPS.project.maxTotalBytes) throw new ProjectIssue(kitText("moss.kit.mochi.largeRecord"));
  }
  const last = enc.encode('],"unchanged":' + JSON.stringify(Object.fromEntries(unchanged)) + "}");
  if (total + last.length > CAPS.project.maxTotalBytes || changes.length > CHANGES_MAX) throw new ProjectIssue(kitText("moss.kit.mochi.largeRecord"));
  const bytes = new Uint8Array(total + last.length);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  bytes.set(last, at);
  return { changes, bytes };
}
