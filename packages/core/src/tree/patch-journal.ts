// What a `tree.patch` keeps until all of it is written (`holder.ts` `patch`): the text of every file before and after, in one record in the MOSS
// home's run folder (`run/tree-patches/`, which nobody reads through the tree). Files are written in place, as `tree.write` writes them, so they
// stay the files they were (their mode, their links, what a system keeps beside them). When a write fails, and when the engine stopped in the
// middle and starts again, the record says what stood there and it is put back.
//
// Old text goes only over a file that is exactly as the patch left it. The record's first line has a place of its own for each file, written over
// in place and flushed before the file is touched: not begun, being written, written (with what the disk says of the file then), being put back,
// settled. A file the patch hadn't come to is never touched, one written since by anybody else is never written over, be it with the same text, and
// of the one it stopped in only a beginning of the new text is taken for its own. A patch that went through says so in its record, flushed, before
// the record goes: one that comes to light again later (it couldn't be removed, a power cut undid the removal) is only ever removed.
import { createHash, randomUUID } from "node:crypto";
import { constants as FS, promises as fsp } from "node:fs";
import { dirname, join } from "node:path";
import { isTransientRenameError, renameRetryDelays } from "../platform/rename-retry";

/** One file of a patch, by its real path: its text before and after (null: no file), and its mode before. */
export interface PatchedFile { real: string; was: string | null; now: string | null; mode?: number }
interface PatchRecord { files: PatchedFile[]; /** The folders it makes, the uppermost first. */ folders: string[] }

/** What the first line says of a file: not begun (`.`), being written (`w`), written (`W`), being put back (`b`), a putting-back that failed (`f`), settled
 *  (`-`). After `W` and `f`: what the disk said of the file then (`stampOf`). */
type Mark = { s: "." | "w" | "W" | "b" | "f" | "-"; stamp: string };

const NAME = /^[0-9a-f-]{36}\.json$/;
const HEAD = "moss-patch 1 ", NO_STAMP = "0".repeat(16), SLOT = 1 + NO_STAMP.length;
/** (The texts of one patch, JSON's escapes included, are well under it.) */
const RECORD_MAX = 256 * 1024 * 1024;
const bytes = (text: string | null) => Buffer.from(text ?? "", "utf8");
const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

/** A file as it lies there: which one, when it was last written, how large. (Not when its other properties changed: a scanner or a tag does that.) */
async function stampOf(real: string): Promise<string> {
  const st = await fsp.lstat(real, { bigint: true }).catch((e: unknown) => { if (gone(e)) return undefined; throw e; });
  return createHash("sha256").update(st === undefined ? "none" : `${st.ino}/${st.mtimeNs}/${st.size}`).digest("hex").slice(0, NO_STAMP.length);
}

/** What stands at a file's place: null when nothing does, undefined when it is no file of a size the patch could have left. */
async function contentOf(f: PatchedFile): Promise<Buffer | null | undefined> {
  // A folder above it that is another now (moved, gone, a link) isn't the one the patch wrote in.
  const dir = await fsp.realpath(dirname(f.real)).catch((e: unknown) => { if (gone(e)) return null; throw e; });
  if (dir === null) return f.was === null ? null : undefined;
  if (dir !== dirname(f.real)) return undefined;
  const st = await fsp.lstat(f.real).catch((e: unknown) => { if (gone(e)) return null; throw e; });
  if (st === null) return null;
  if (!st.isFile() || st.size > Math.max(bytes(f.was).length, bytes(f.now).length)) return undefined;
  return fsp.readFile(f.real);
}

/** Whether `have` is a beginning of `whole` (what a cut write leaves; zeros at its end where the disk never got the rest). */
function begins(whole: Buffer, have: Buffer): boolean {
  if (have.length > whole.length) return false;
  let end = have.length;
  while (end > 0 && have[end - 1] === 0) end--;
  return whole.subarray(0, end).equals(have.subarray(0, end));
}

/** Whether a file is as the patch, or a putting-back that didn't end, left it. */
async function asLeft(f: PatchedFile, mark: Mark, have: Buffer | null): Promise<boolean> {
  switch (mark.s) {
    case ".": case "-": return false;
    case "f": return mark.stamp === await stampOf(f.real);
    case "W": return (f.now === null ? have === null : have?.equals(bytes(f.now)) === true) && mark.stamp === await stampOf(f.real);
    case "w": return have === null ? f.now === null : f.now !== null && begins(bytes(f.now), have);
    case "b": return have === null ? f.now === null : (f.now !== null && begins(bytes(f.now), have)) || (f.was !== null && begins(bytes(f.was), have));
  }
}

/** The old text (or no file) at a file's place, over what is there. */
async function writeBack(f: PatchedFile, have: Buffer | null): Promise<void> {
  if (f.was === null) { if (have !== null) await fsp.unlink(f.real); return; }
  const nofollow = process.platform === "win32" ? 0 : FS.O_NOFOLLOW;
  const fh = await fsp.open(f.real, have === null ? FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL : FS.O_WRONLY | nofollow, f.mode ?? 0o644);
  try {
    if (have === null && f.mode !== undefined) await fh.chmod(f.mode).catch(() => {});
    await fh.truncate(0);
    await fh.writeFile(bytes(f.was));
    await fh.datasync();
  } finally { await fh.close(); }
}

async function syncFolder(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const fh = await fsp.open(dir, FS.O_RDONLY).catch(() => undefined);
  try { await fh?.sync(); } catch { /* a disk that can't */ } finally { await fh?.close(); }
}

/** `step`, again after each of `delays` while another program holds the file (a scanner reads a new one on Windows). */
async function whileHeld<T>(step: () => Promise<T>, delays: readonly number[]): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await step(); } catch (e) {
      if (!isTransientRenameError(e) || i >= delays.length) throw e;
      await Bun.sleep(delays[i]!);
    }
  }
}

/** The waits for opening a file that is held. (Elsewhere than on Windows the same errors are a permission that no wait changes.) */
const HELD_WAITS = process.platform === "win32" ? renameRetryDelays() : [];

export interface PatchLeft { /** Couldn't be written back. */ failed: string[]; /** Changed by somebody else since. */ theirs: string[] }

/** One patch's record. It is opened for each word it takes and closed again: one can lie here for as long as the engine runs. */
class OpenRecord {
  constructor(readonly file: string, readonly record: PatchRecord, readonly marks: Mark[], private readonly o: PatchJournalOptions) {}

  /** `text` written over what stands at `at`; `flush`: on the disk before this returns, with every word before it. */
  async #say(at: number, text: string, flush: boolean): Promise<void> {
    const b = Buffer.from(text, "latin1"), fh = await whileHeld(() => fsp.open(this.file, "r+"), HELD_WAITS);
    try {
      if ((await fh.write(b, 0, b.length, at)).bytesWritten !== b.length) throw new Error("a patch's record couldn't be written");
      if (flush) await fh.datasync();
    } finally { await fh.close(); }
  }
  async #mark(i: number, s: Mark["s"], stamp = NO_STAMP, flush = false): Promise<void> {
    await this.#say(HEAD.length + 1 + i * SLOT, `${s}${stamp}`, flush);
    this.marks[i] = { s, stamp };
  }

  /** File `i` is changed now: said on the disk before it is. */
  async begins(i: number): Promise<void> {
    await this.#mark(i, "w", NO_STAMP, true);
  }
  /** It turned out to be somebody else's: the patch left nothing there. */
  async leaves(i: number): Promise<void> { await this.#mark(i, "-"); }
  /** File `i` is as the patch makes it. (Flushed with the next word.) */
  async wrote(i: number): Promise<void> { await this.#mark(i, "W", await stampOf(this.record.files[i]!.real)); }

  /** The files as they were before the patch, and none of the folders it made that are empty. What fails stays in the record, for the next start. */
  async putBack(): Promise<PatchLeft> {
    const { files, folders } = this.record, left: PatchLeft = { failed: [], theirs: [] };
    // New files first: what they took of a full disk is free again for the texts that go back.
    const order = files.map((_, i) => i).reverse().sort((a, b) => Number(files[a]!.was !== null) - Number(files[b]!.was !== null));
    for (const i of order) {
      const f = files[i]!, mark = this.marks[i]!;
      if (mark.s === "." || mark.s === "-") continue;
      try {
        const have = await contentOf(f);
        if (have === undefined || !(await asLeft(f, mark, have))) {
          if (!(f.was === null ? have === null : have?.equals(bytes(f.was)) === true)) left.theirs.push(f.real);
        } else {
          await this.#mark(i, "b", NO_STAMP, true);
          await this.o.beforePutBack?.(f.real);
          await whileHeld(() => writeBack(f, have), HELD_WAITS);
        }
        await this.#mark(i, "-", NO_STAMP, true);
      } catch {
        left.failed.push(f.real);
        // As it lies there now, and no other way, it is tried again.
        await this.#mark(i, "f", await stampOf(f.real).catch(() => NO_STAMP), true).catch(() => {});
      }
    }
    for (const d of [...folders].reverse()) await fsp.rmdir(d).catch(() => {});
    return left;
  }

  /** The record is over: it says so itself, on the disk, and then it goes. False: neither could be done. */
  async end(): Promise<boolean> {
    const said = await this.#say(HEAD.length, "d", true).then(() => true, () => false);
    return (await removeRecord(this.file, this.o)) || said;
  }
}

/** Removes a record that is over. False: another program held it for the whole wait, or MOSS may not. */
async function removeRecord(file: string, o: PatchJournalOptions): Promise<boolean> {
  try { await whileHeld(() => (o.unlink ?? fsp.unlink)(file), o.waits ?? renameRetryDelays()); } catch (e) { if (!gone(e)) return false; }
  await syncFolder(dirname(file));
  return true;
}

export interface PatchJournalOptions {
  /** Tests only: the removal of a record, the waits between its tries, and what comes before a file is written back. */
  unlink?: (file: string) => Promise<void>;
  waits?: readonly number[];
  beforePutBack?: (real: string) => void | Promise<void>;
}

export class PatchJournal {
  /** Records with files that couldn't be put back, until the next start or until somebody works on with those files. */
  #left: OpenRecord[] = [];
  /** Records that are over and couldn't say so or go: tried again with every patch. */
  #owed: OpenRecord[] = [];

  constructor(private readonly dir: string, private readonly o: PatchJournalOptions = {}) {}

  /** Keeps what stands there, on the disk before the first file is changed. */
  async begin(files: readonly PatchedFile[], folders: readonly string[]): Promise<{
    begins(i: number): Promise<void>; leaves(i: number): Promise<void>; wrote(i: number): Promise<void>; done(): Promise<void>; undo(): Promise<PatchLeft>;
  }> {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    for (const r of this.#owed.splice(0)) await this.#over(r);
    const file = join(this.dir, `${randomUUID()}.json`), marks: Mark[] = files.map(() => ({ s: ".", stamp: NO_STAMP }));
    const record: PatchRecord = { files: [...files], folders: [...folders] };
    const fh = await fsp.open(`${file}.new`, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, 0o600);
    try { await fh.writeFile(`${HEAD}o${marks.map((m) => `${m.s}${m.stamp}`).join("")}\n${JSON.stringify(record)}`); await fh.sync(); } catch (e) { await fh.close(); await fsp.unlink(`${file}.new`).catch(() => {}); throw e; }
    await fh.close();
    await whileHeld(() => fsp.rename(`${file}.new`, file), renameRetryDelays());
    await syncFolder(this.dir);
    const open = new OpenRecord(file, record, marks, this.o);
    return {
      begins: (i) => open.begins(i), leaves: (i) => open.leaves(i), wrote: (i) => open.wrote(i),
      done: async () => {
        await this.#over(open);
        // Files an earlier patch couldn't put back, and that this one went on with, stay as they are now.
        const now = new Set(files.map((f) => f.real));
        for (const r of this.#left.splice(0)) if (r.record.files.some((f) => now.has(f.real))) await this.#over(r); else this.#left.push(r);
      },
      undo: async () => this.#settle(open),
    };
  }

  async #settle(r: OpenRecord): Promise<PatchLeft> {
    const left = await r.putBack();
    // What a full or read-only disk kept from going back is tried again when the engine starts.
    if (left.failed.length === 0) await this.#over(r); else this.#left.push(r);
    return left;
  }

  async #over(r: OpenRecord): Promise<void> {
    // Neither its last word nor its removal reached the disk: both are tried again.
    if (!(await r.end())) this.#owed.push(r);
  }

  /** What an engine that stopped left: a patch it was in the middle of is put back, one that was over is only cleared away. */
  async recover(log: (line: string) => void): Promise<void> {
    const names = await fsp.readdir(this.dir).catch(() => [] as string[]);
    for (const name of names) {
      const file = join(this.dir, name);
      // (Not kept whole yet: no file had been changed.)
      if (!NAME.test(name)) { if (name.endsWith(".new")) await fsp.unlink(file).catch(() => {}); continue; }
      try {
        const st = await fsp.lstat(file), text = st.isFile() && st.size <= RECORD_MAX ? await fsp.readFile(file, "utf8") : "";
        const cut = text.indexOf("\n"), head = text.slice(0, Math.max(0, cut));
        if (!head.startsWith(HEAD)) { log(`tree: a patch's record (${name}) can't be read by this MOSS; it stays`); continue; }
        if (head[HEAD.length] === "d") { await removeRecord(file, this.o); continue; }
        const record = JSON.parse(text.slice(cut + 1)) as PatchRecord;
        const marks = record.files.map((_, i): Mark => { const at = HEAD.length + 1 + i * SLOT; return { s: head[at] as Mark["s"], stamp: head.slice(at + 1, at + SLOT) }; });
        const r = new OpenRecord(file, record, marks, this.o);
        // All of it had been written, and only the last word was missing: it went through.
        if (marks.every((m) => m.s === "W")) { await this.#over(r); continue; }
        const left = await this.#settle(r);
        log(`tree: a patch was cut in the middle; ${record.files.length - left.failed.length - left.theirs.length} of its ${record.files.length} files are as they were${left.theirs.length > 0 ? `, ${left.theirs.length} changed since and stay` : ""}${left.failed.length > 0 ? `, ${left.failed.length} couldn't be written and are tried again at the next start` : ""}`);
      } catch (e) {
        log(`tree: a patch's record (${name}) couldn't be settled (${(e as NodeJS.ErrnoException).code ?? "unreadable"}); it is tried again at the next start`);
      }
    }
  }
}
