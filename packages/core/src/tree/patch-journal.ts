// What a `tree.patch` keeps until all of it is written (`holder.ts` `patch`): the text of every file before and after, in one record in the MOSS
// home's run folder (`run/tree-patches/`, which nobody reads through the tree). Files are written in place, as `tree.write` writes them, so they
// stay the files they were (their mode, their links, what a system keeps beside them). When a write fails, and when the engine stopped in the
// middle and starts again, the record says what stood there and it is put back.
//
// Only what the patch left is ever changed back: a file that holds the new text, or a beginning of it or of the old one (a write that was cut),
// is ours. One that somebody else has changed since stays as they left it.
import { randomUUID } from "node:crypto";
import { constants as FS, promises as fsp } from "node:fs";
import { dirname, join } from "node:path";

/** One file of a patch, by its real path: its text before and after (null: no file), and its mode before. */
export interface PatchedFile { real: string; was: string | null; now: string | null; mode?: number }
interface PatchRecord { v: 1; files: PatchedFile[]; /** The folders it makes, the uppermost first. */ folders: string[] }

const NAME = /^[0-9a-f-]{36}\.json$/;
/** (The texts of one patch, JSON's escapes included, are well under it.) */
const RECORD_MAX = 256 * 1024 * 1024;
const bytes = (text: string | null) => Buffer.from(text ?? "", "utf8");
const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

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

/** One file as it was before the patch; false: somebody else has changed it since, and it stays as it is. */
async function putBack(f: PatchedFile): Promise<boolean> {
  const have = await contentOf(f);
  if (have === undefined) return false;
  if (have === null) {
    if (f.was === null) return true;
    if (f.now !== null) return false;
    const fh = await fsp.open(f.real, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, f.mode ?? 0o644);
    try { await fh.writeFile(bytes(f.was)); if (f.mode !== undefined) await fh.chmod(f.mode).catch(() => {}); await fh.datasync(); } finally { await fh.close(); }
    return true;
  }
  if (f.was !== null && have.equals(bytes(f.was))) return true;
  if (!((f.now !== null && begins(bytes(f.now), have)) || (f.was !== null && begins(bytes(f.was), have)))) return false;
  if (f.was === null) { await fsp.unlink(f.real); return true; }
  const fh = await fsp.open(f.real, FS.O_WRONLY | (process.platform === "win32" ? 0 : FS.O_NOFOLLOW));
  try { await fh.truncate(0); await fh.writeFile(bytes(f.was)); await fh.datasync(); } finally { await fh.close(); }
  return true;
}

/** `files` as they were, the last changed first, then the folders made for them that are empty. The files that couldn't be (`failed`), and those
 *  somebody else has changed since (`theirs`). */
async function putAllBack(files: readonly PatchedFile[], folders: readonly string[]): Promise<{ failed: string[]; theirs: string[] }> {
  const failed: string[] = [], theirs: string[] = [];
  // New files first: what they took of a full disk is free again for the texts that go back.
  for (const f of [...files].reverse().sort((a, b) => Number(a.was !== null) - Number(b.was !== null))) {
    try { if (!(await putBack(f))) theirs.push(f.real); } catch { failed.push(f.real); }
  }
  for (const d of [...folders].reverse()) await fsp.rmdir(d).catch(() => {});
  return { failed, theirs };
}

async function syncFolder(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const fh = await fsp.open(dir, FS.O_RDONLY).catch(() => undefined);
  try { await fh?.sync(); } catch { /* a disk that can't */ } finally { await fh?.close(); }
}

export class PatchJournal {
  constructor(private readonly dir: string) {}

  /** Keeps what stands there, on the disk before the first file is changed. */
  async begin(files: readonly PatchedFile[], folders: readonly string[]): Promise<{ done(): Promise<void>; undo(touched: readonly PatchedFile[]): Promise<{ failed: string[]; theirs: string[] }> }> {
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, `${randomUUID()}.json`), record: PatchRecord = { v: 1, files: [...files], folders: [...folders] };
    const fh = await fsp.open(`${file}.new`, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, 0o600);
    try { await fh.writeFile(JSON.stringify(record)); await fh.sync(); } catch (e) { await fh.close(); await fsp.unlink(`${file}.new`).catch(() => {}); throw e; }
    await fh.close();
    await fsp.rename(`${file}.new`, file);
    await syncFolder(this.dir);
    const done = async () => { await fsp.unlink(file).catch(() => {}); };
    return {
      done,
      undo: async (touched) => {
        const left = await putAllBack(touched, folders);
        // What a full or read-only disk kept from going back is tried again when the engine starts.
        if (left.failed.length === 0) await done();
        return left;
      },
    };
  }

  /** What an engine that stopped in the middle of a patch left: put back, or, where all of it was written, left as it is. */
  async recover(log: (line: string) => void): Promise<void> {
    const names = await fsp.readdir(this.dir).catch(() => [] as string[]);
    for (const name of names) {
      const file = join(this.dir, name);
      // (Not kept whole yet: no file had been changed.)
      if (!NAME.test(name)) { if (name.endsWith(".new")) await fsp.unlink(file).catch(() => {}); continue; }
      try {
        const st = await fsp.lstat(file);
        const r = st.isFile() && st.size <= RECORD_MAX ? JSON.parse(await fsp.readFile(file, "utf8")) as PatchRecord : undefined;
        if (r?.v !== 1) { log(`tree: a patch's record (${name}) can't be read by this MOSS; it stays`); continue; }
        const stand = await Promise.all(r.files.map(async (f) => { const have = await contentOf(f); return f.now === null ? have === null : have?.equals(bytes(f.now)) === true; }));
        if (!stand.every(Boolean)) {
          const left = await putAllBack(r.files, r.folders);
          log(`tree: a patch was cut in the middle; ${r.files.length - left.failed.length - left.theirs.length} of its ${r.files.length} files are as they were${left.theirs.length > 0 ? `, ${left.theirs.length} changed since and stay` : ""}${left.failed.length > 0 ? `, ${left.failed.length} couldn't be written and are tried again at the next start` : ""}`);
          if (left.failed.length > 0) continue;
        }
        await fsp.unlink(file);
      } catch (e) {
        log(`tree: a patch's record (${name}) couldn't be settled (${(e as NodeJS.ErrnoException).code ?? "unreadable"}); it is tried again at the next start`);
      }
    }
  }
}
