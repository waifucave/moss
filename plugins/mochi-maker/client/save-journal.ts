// Mochi Maker's save journal, by its own rules (its packages/core/src/journal.ts and node.ts): `.mochi-save.json` in the project's folder
// holds, while a save goes on, what every changed file was (its hash) and what it becomes. Its writing is what makes the save: cut short
// before, the project is as it was; after, the next one to open the folder finishes it. The desktop app, the command and the MCP server
// refuse to save where one lies that they can't finish, so it goes once everything it says is done.

export const JOURNAL = ".mochi-save.json";
export const MANIFEST = "mochi-project.json";
const MiB = 2 ** 20;
/** The most a changed file may be, and the most a journal may be to go to the host half in one message. */
const FILE_MAX = 64 * MiB, JOURNAL_MAX = 64 * MiB;
/** How many changes a journal may tell (twice the files a project may have, and its own few). */
const CHANGES_MAX = 100_010;

export interface Change { path: string; oldHash: string | null; newHash: string | null; text: string | null }

/** The project's own JSON files and assets, exactly as Mochi Maker names them: one other name makes a whole journal invalid. */
const OWN = /^(mochi-project|parameters|parts|layers|glues|physics|motionsync|sounds)\.json$|^(meshes|deformers|expressions|motions)\/[^/\\:\0]+\.json$|^assets\/sha256-[0-9a-f]{64}\.(png|wav)$/;
export const isOwnFile = (path: string): boolean => OWN.test(path) && !path.includes("..");

/** A file's hash; undefined where the page can't work one out. */
export async function hashOf(bytes: Uint8Array): Promise<string | undefined> {
  const d = await globalThis.crypto?.subtle?.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return d === undefined ? undefined : Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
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

/** The folder's files with an interrupted save finished, or the file (`changed`) or the record (`damaged`) for which it can't be. */
export async function finished(files: readonly (readonly [string, Uint8Array])[], journal: Uint8Array): Promise<{ files: [string, Uint8Array][] } | { changed: string } | { damaged: true }> {
  const changes = await readJournal(journal), out = new Map(files.map(([p, b]) => [p, b] as const));
  if (changes === undefined) return { damaged: true };
  for (const c of changes) {
    const now = out.get(c.path), actual = now === undefined ? null : await hashOf(now);
    if (actual !== c.oldHash && actual !== c.newHash) return { changed: c.path };
  }
  for (const c of changes) if (c.text === null) out.delete(c.path); else out.set(c.path, new TextEncoder().encode(c.text));
  return { files: [...out] };
}

/** The journal of a save: `now` gives what a file holds (null: there is none). Undefined where the save goes without one: it is too large
 *  for one, or the page can't work out hashes. */
export async function journalOf(files: readonly (readonly [string, Uint8Array])[], removed: readonly string[], now: (path: string) => Promise<Uint8Array | null>): Promise<{ changes: Change[]; bytes: Uint8Array } | undefined> {
  const changes: Change[] = [];
  const held = async (path: string): Promise<string | null | undefined> => { const b = await now(path); return b === null ? null : hashOf(b); };
  let size = 0;
  for (const [path, bytes] of files) {
    size += bytes.length;
    if (!isOwnFile(path) || bytes.length > FILE_MAX || size > JOURNAL_MAX) return undefined;
    const oldHash = await held(path), newHash = await hashOf(bytes);
    if (oldHash === undefined || newHash === undefined) return undefined;
    if (oldHash !== newHash) changes.push({ path, oldHash, newHash, text: textOf(bytes) });
  }
  for (const path of removed) {
    const oldHash = await held(path);
    if (oldHash === undefined || !isOwnFile(path)) return undefined;
    if (oldHash !== null) changes.push({ path, oldHash, newHash: null, text: null });
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ version: 1, files: changes }));
  return bytes.length > JOURNAL_MAX ? undefined : { changes, bytes };
}
