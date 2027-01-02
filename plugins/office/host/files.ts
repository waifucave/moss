// The host half's reads and writes of a document: read whole in pieces (`files.readBytes` with offset and length), and
// written, whatever the size, through the SDK's `writeLarge` (a pieced write: a hidden temp beside the file, moved into its
// place at the end, so the old file stays whole if a write fails part way). There is no size cap on a write.
import { hashOf, IN_A_PANEL, LastSaved, type Changed } from "../shared/last-saved";
import { checkedBytes } from "../../../vendor/craft/edit";
import { writeLarge, type FilesApi } from "@waifucave/moss-plugin-sdk";
import { extOf, OPEN_MAX, READ_PIECE } from "../shared/apps";
import { buildManifest, checkSave, FALLBACK_NOTE, keptNote, openNotes, scanOpen, TOO_BIG_NOTE, UNREADABLE_NOTE, type Manifest, type Refused } from "../shared/save-guard";
import { GONE_LINE } from "../shared/save";

export type FileCalls = Pick<FilesApi, "stat" | "readBytes" | "writeBegin" | "writePiece" | "writeEnd" | "move">;

/** MEASURING ONLY. */
export const spans: string[] = [];
export const span = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => { const at = Date.now(); try { return await fn(); } finally { spans.push(`${name} ${Date.now() - at}`); } };

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The whole file at `path` (a tree path or a grant token), read in pieces of READ_PIECE. */
export async function readWhole(files: FileCalls, path: string, piece = READ_PIECE): Promise<Uint8Array> {
  const st = await files.stat(path);
  if (st === null) throw new Error(`${path} doesn't exist`);
  if (st.type !== "file") throw new Error(`${path} isn't a file`);
  if (st.size > OPEN_MAX) throw new Error(`${path} is ${mb(st.size)}; the Office panels open files of up to ${mb(OPEN_MAX)}`);
  const out = new Uint8Array(st.size);
  let at = 0;
  while (at < st.size) {
    const part = await files.readBytes(path, { offset: at, length: Math.min(piece, st.size - at) });
    if (part.length === 0) break;
    out.set(part.subarray(0, Math.min(part.length, st.size - at)), at);
    at += part.length;
  }
  if (at < st.size) throw new Error(`${path} ended after ${at} of ${st.size} bytes (it changed while it was read)`);
  return out;
}

/** A refusal said plainly; anything else keeps its own words. The engine marks a refusal that waits on the person's
 *  answer with `detail.needsAnswer` (and `detail.computer`); the text is never matched. When the detail names no
 *  computer it is named from the tree path (`home/<computer>/…`). */
export function writeFailure(err: unknown, path = ""): Error {
  const text = err instanceof Error ? err.message : String(err);
  const d = (err as { detail?: { needsAnswer?: unknown; computer?: unknown } } | null)?.detail;
  if (d?.needsAnswer === true) {
    const name = typeof d.computer === "string" && d.computer !== "" ? d.computer : /^(?:home|computers)\/([^/]+)\//.exec(path)?.[1];
    return new Error(`Saving to ${name ?? "that environment"} needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode.`);
  }
  return err instanceof Error ? err : new Error(text);
}

/** Who saved each file last through this plugin, and what (shared/last-saved.ts). */
const lastSaved = new LastSaved((path) => keyOf(path));
export const changedSince = (files: FileCalls, path: string, was: string | undefined): Promise<Changed | undefined> => lastSaved.since((p) => readWhole(files, p), path, was);

/** The last save, for OfficeStatus: which file, whose (a session's id, or `IN_A_PANEL`) and when. */
export interface WriteRecord { path: string; bytes: number; by: string; at: number }
let last: WriteRecord | undefined;
export const lastWrite = (): WriteRecord | undefined => last;

/** Writes `bytes` to `path` (a tree path or a save grant's token), of any size, by the pieced write: a hidden temp beside the
 *  file, moved into place at the end (the old file or the whole new one, never part of either). A failure is thrown with its
 *  reason, as the engine words it. */
export async function writeDocument(files: FileCalls, path: string, bytes: Uint8Array, by: string = IN_A_PANEL, was?: string): Promise<WriteRecord> {
  try {
    await span("writeLarge in all", () => writeLarge(files, path, was === undefined ? bytes : checkedBytes(bytes, async () => {
      if ((await files.stat(path)) === null) throw new Error(GONE_LINE);
      if (hashOf(await span("read again", () => readWhole(files, path))) !== was) throw new Error("The file changed while saving. Save a copy to keep both versions.");
    })));
  } catch (e) {
    throw writeFailure(e, path);
  }
  lastSaved.saved(path, bytes, by);
  last = { path, bytes: bytes.length, by, at: Date.now() };
  return last;
}

/** What is known of a document read from a file, for the writes back to that file. How a write is checked depends on how the
 *  editor did with it:
 *   - `blocked`: it can't keep the file's content (found at open, or by the panel's round trip): a write back is refused;
 *   - `passed`: the editor's round trip of the untouched document kept all of it: a write back is written as it is, so the
 *     person's own deletions go through;
 *   - `diff`: not known yet, or the round trip couldn't be made (the editor gave no save for the unchanged document, or it
 *     timed out): a write back is compared with the original, so a deletion by the person is refused here too. The
 *     original is the manifest read at open; with none (the host half started after the open) it is read from the file;
 *   - `unchecked`: the file couldn't be read well enough to compare a write with it: a write back is refused.
 *  `id` says which open it is for (the panel tells it back with its round trip). */
interface Baseline { id: string; manifest?: Manifest; notes: string[]; mode: "diff" | "passed" | "blocked" | "unchecked"; kinds?: string; why?: string; settled: boolean; atOpen?: true }

/** What a panel says of its round trip (`{ op: "checked" }`): what the editor didn't keep, that it kept it all, or that it couldn't be made. */
export type RoundTrip = { kinds: string } | { passed: true } | { fallback: true; why?: string };

/** What is said at open about a file. */
export interface Opened { notes: string[]; blocked?: string }

/** A file read at open, ready to be a document's baseline: kept (`accept`) once the panel has taken the open. */
export interface Prepared { opened: Opened; id: string; accept(): void }

/** The formats whose packages are compared. */
const GUARDED = ["docx", "xlsx", "pptx"];
const KEPT = 64;

/** One name as the folder tree compares it (the fence's fold: Unicode NFC, then case folded both ways). */
const foldName = (name: string): string => name.normalize("NFC").toUpperCase().toLowerCase();

/** A tree path as the tree compares it: `.` and empty segments dropped, `..` resolved, each name folded (the tree itself
 *  refuses a path with `.` or `..`; a path that names the same file in a different spelling gets the same key). */
export function keyOf(path: string): string {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(foldName(seg));
  }
  return out.join("/");
}

/** Whether two paths name the same file: the same folded path, or (a link, a hard link) the files API's own id for the file
 *  on its computer (`stat().id`, tree protocol 1.2; absent on an older holder, then only the folded paths are compared). */
export async function sameFile(files: FileCalls, a: string, b: string): Promise<boolean> {
  if (keyOf(a) === keyOf(b)) return true;
  try {
    const [x, y] = await Promise.all([files.stat(a), files.stat(b)]);
    return x?.id !== undefined && x.id === y?.id;
  } catch {
    return false;
  }
}

let seq = 0;
const newId = (): string => `${++seq}-${Math.random().toString(36).slice(2, 8)}`;

/** The open documents' baselines, by the path each was read from: built from the bytes handed to the editor, kept once the
 *  panel has taken the open (a refused open leaves the open document's baseline alone). A write to that path by anything
 *  else forgets it. */
export class SaveGuards {
  readonly #by = new Map<string, Baseline>();
  readonly #waiting = new Map<string, (() => void)[]>();
  /** A round trip's result that came before its open was taken (or after the baseline was lost), by path. */
  readonly #early = new Map<string, { id: string; v: RoundTrip }>();

  /** Reads `bytes` (just read from `path`, and about to be handed to an editor) and says what to say at open: the notes
   *  (Strict Open XML, equations, parts it can't read), and `blocked` (what, as "equations") when a save of this file is
   *  refused whatever the editor writes. Nothing is kept until `accept()` (the panel took the open). A file that isn't a
   *  package this reads is a document whose in-place save is refused (`unchecked`), with the note saying so. */
  async prepare(path: string, bytes: Uint8Array): Promise<Prepared> {
    const id = newId();
    const k = keyOf(path);
    const done = (b: Baseline | undefined, opened: Opened): Prepared => ({ opened, id, accept: () => b !== undefined && this.#keep(k, b) });
    if (!GUARDED.includes(extOf(path))) return done(undefined, { notes: [] });
    let manifest: Manifest | undefined;
    try {
      manifest = await buildManifest(bytes);
    } catch {
      manifest = undefined;
    }
    if (manifest === undefined || manifest.partial) {
      const note = manifest === undefined ? UNREADABLE_NOTE : TOO_BIG_NOTE;
      return done({ id, notes: [note], mode: "unchecked", settled: true, atOpen: true }, { notes: [note] });
    }
    const found = scanOpen(manifest);
    const notes = openNotes(found);
    const blocked = found.cannotKeep.length > 0 ? found.cannotKeep.join(", ") : undefined;
    // A file refused at open needs no round trip: it is settled.
    return done({ id, manifest, notes, mode: blocked !== undefined ? "blocked" : "diff", ...(blocked !== undefined ? { kinds: blocked, atOpen: true as const } : {}), settled: blocked !== undefined }, { notes, ...(blocked !== undefined ? { blocked } : {}) });
  }

  /** `prepare` and `accept` at once: for an open the panel has taken already. */
  async record(path: string, bytes: Uint8Array): Promise<Opened> {
    const p = await this.prepare(path, bytes);
    p.accept();
    return p.opened;
  }

  #keep(k: string, b: Baseline): void {
    this.#by.set(k, b);
    if (this.#by.size > KEPT) this.#by.delete(this.#by.keys().next().value!);
    const early = this.#early.get(k);
    if (early?.id === b.id) {
      this.#early.delete(k);
      this.#apply(k, early.v);
    }
  }

  /** Where the editor's round trip of the document read from `path` stands, for OfficeStatus: `checking` until the panel has
   *  said, then `made` (what it kept is known) or `not made` (the save is compared with the original instead); `skipped` for a
   *  document refused or unreadable at open, for which none is made. */
  roundTrip(path: string | undefined): "checking" | "made" | "not made" | "skipped" | undefined {
    const b = path === undefined ? undefined : this.#by.get(keyOf(path));
    if (b === undefined) return undefined;
    if (b.atOpen) return "skipped";
    if (!b.settled) return "checking";
    return b.mode === "passed" || b.mode === "blocked" ? "made" : "not made";
  }

  /** Why the editor's round trip of the document read from `path` couldn't be made, when it couldn't (for OfficeStatus). */
  why(path: string | undefined): string | undefined {
    return path === undefined ? undefined : this.#by.get(keyOf(path))?.why;
  }

  /** What was said at open about the document read from `path`, if anything. */
  notes(path: string | undefined): string[] {
    return path === undefined ? [] : this.#by.get(keyOf(path))?.notes ?? [];
  }

  #apply(k: string, v: RoundTrip): void {
    const b = this.#by.get(k);
    if (b === undefined || b.mode === "blocked" || b.mode === "unchecked") return;
    if ("kinds" in v) this.#by.set(k, { ...b, mode: "blocked", kinds: v.kinds, notes: [...b.notes, keptNote(v.kinds)], settled: true });
    else if ("passed" in v) this.#by.set(k, { ...b, mode: "passed", settled: true });
    else this.#by.set(k, { ...b, mode: "diff", notes: [...b.notes, FALLBACK_NOTE], ...(v.why !== undefined ? { why: v.why } : {}), settled: true });
    for (const wake of this.#waiting.get(k)?.splice(0) ?? []) wake();
  }

  /** The panel's round trip of the document opened as `id` from `path` is done (or couldn't be made). A result for an open
   *  that isn't the kept one waits for it (it may not have been taken yet) and is never applied to another. With no baseline
   *  at all (the host half started after the open, or the baseline was let go) the result stands in for one: what is
   *  compared with is then read from the file. */
  settle(path: string, id: string | undefined, v: RoundTrip): void {
    const k = keyOf(path);
    const b = this.#by.get(k);
    if (b !== undefined && (id === undefined || b.id === id)) return this.#apply(k, v);
    if (id !== undefined) {
      this.#early.set(k, { id, v });
      if (this.#early.size > KEPT) this.#early.delete(this.#early.keys().next().value!);
    }
    if (b !== undefined) return;
    const base: Baseline = { id: id ?? "", notes: [], mode: "diff", settled: false };
    this.#by.set(k, base);
    this.#apply(k, v);
  }

  /** Waits (up to `ms`) until the round trip of the document read from `path` is settled; true when it is (or there is none to wait for). */
  async settled(path: string, ms: number): Promise<boolean> {
    const k = keyOf(path);
    if (this.#by.get(k)?.settled !== false) return true;
    if (ms <= 0) return false;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      const list = this.#waiting.get(k) ?? [];
      list.push(() => { clearTimeout(timer); resolve(true); });
      this.#waiting.set(k, list);
    });
  }

  /** Something other than the document's own save wrote to `path`: what was kept of it no longer says what it holds. */
  forget(path: string): void {
    const k = keyOf(path);
    this.#by.delete(k);
    this.#early.delete(k);
  }

  /** The file at `from` has another name now: what is known of it stays known. */
  moved(from: string, to: string): void {
    const b = this.#by.get(keyOf(from));
    this.forget(from);
    this.forget(to);
    if (b !== undefined) this.#by.set(keyOf(to), b);
  }

  has(path: string): boolean {
    return this.#by.has(keyOf(path));
  }

  /** The editor itself wrote the whole file at `path` (a document made in it, saved there for the first time): what it holds
   *  is what the editor has, so the person's later deletions are theirs. */
  adopted(path: string): void {
    this.#by.set(keyOf(path), { id: "", notes: [], mode: "passed", settled: true });
  }

  /** The original read from the file at `path` (no baseline held one): compared with from now on, as `prepare` would have made it. */
  original(path: string, manifest: Manifest): void {
    const k = keyOf(path);
    const found = scanOpen(manifest);
    const blocked = found.cannotKeep.length > 0 ? found.cannotKeep.join(", ") : undefined;
    const old = this.#by.get(k);
    if (old !== undefined && old.mode !== "diff") return;
    this.#by.set(k, { id: old?.id ?? "", manifest, notes: old?.notes ?? [], mode: blocked !== undefined ? "blocked" : "diff", ...(blocked !== undefined ? { kinds: blocked } : {}), settled: true });
  }

  /** Checks `bytes` against what is known of the document at `path`: what can't be kept (refused), what the file will hold
   *  once they are written (`next`, only when they were compared with the original), or `original: true` when the original
   *  isn't known and has to be read from the file. */
  async check(path: string, bytes: Uint8Array): Promise<{ refused: Refused } | { next?: Manifest } | { original: true }> {
    const b = this.#by.get(keyOf(path));
    if (b === undefined) return { original: true };
    if (b.mode === "blocked") return { refused: { kinds: b.kinds ?? "" } };
    if (b.mode === "unchecked") return { refused: { kinds: "", how: "unchecked" } };
    // The editor kept all of the document's content on a round trip: what it writes now is the person's own work.
    if (b.mode === "passed") return {};
    if (b.manifest === undefined) return { original: true };
    const v = await checkSave(b.manifest, bytes);
    return v.ok ? { next: v.next } : { refused: { kinds: v.kinds, how: v.how } };
  }

  /** The file at `path` now holds what `manifest` says: the next save's original. */
  rebase(path: string, manifest: Manifest): void {
    this.#by.set(keyOf(path), { id: this.#by.get(keyOf(path))?.id ?? "", manifest, notes: [], mode: "diff", settled: true });
  }
}

export type Written = { written: true } | { written: false; refused: Refused };

/** The file at `path` as an original to compare with: its manifest, nothing (no such file), or that it can't be read. */
async function originalOf(files: FileCalls, path: string): Promise<{ manifest: Manifest } | { none: true } | { unreadable: true }> {
  try {
    if ((await files.stat(path)) === null) return { none: true };
    const m = await buildManifest(await readWhole(files, path));
    return m === undefined || m.partial ? { unreadable: true } : { manifest: m };
  } catch {
    return { unreadable: true };
  }
}

/** `writeDocument` for a write back to the document's own file: refused, with nothing written, when the editor's package
 *  lacks content the opened one had, or when it can't be compared. The file stays as it was. `key` is the path the document's
 *  baseline is held under (the panel's own target, when `path` is another spelling of it). A document with no baseline here
 *  (the host half started after it opened, or the baseline was let go) is compared with the file as it is on disk: never
 *  written unchecked. */
export async function writeInPlace(files: FileCalls, guards: SaveGuards, path: string, bytes: Uint8Array, key = path, by: string = IN_A_PANEL, was?: string): Promise<Written> {
  if (was !== undefined && (await files.stat(path)) === null) return { written: false, refused: { kinds: "", how: "gone" } };
  if (!GUARDED.includes(extOf(path))) {
    await writeDocument(files, path, bytes, by, was);
    return { written: true };
  }
  let c = await span("guard", () => guards.check(key, bytes));
  let fresh = false;
  if ("original" in c) {
    const o = await originalOf(files, path);
    if ("unreadable" in o) return { written: false, refused: { kinds: "", how: "unchecked" } };
    if ("none" in o) {
      c = {};
      fresh = true;
    } else {
      guards.original(key, o.manifest);
      c = await guards.check(key, bytes);
    }
  }
  if ("refused" in c) return { written: false, refused: c.refused };
  if ("original" in c) return { written: false, refused: { kinds: "", how: "unchecked" } };
  await writeDocument(files, path, bytes, by, was);
  if (c.next !== undefined) guards.rebase(key, c.next);
  else if (fresh) guards.adopted(key);
  return { written: true };
}
