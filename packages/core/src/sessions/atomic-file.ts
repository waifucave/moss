// Small files the core rewrites whole (a session's meta, a bot's user layer and state): written to a temporary file
// beside the target, flushed to the drive, then renamed over it, and the folder flushed, so a crash or a power cut
// leaves either the old file or the new one, never half of one. Owner: lane D.
import { randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { queuedText } from "../file-writes";
import { syncDir, syncFile, writeAll } from "./durable-io";
import { renameOverSync } from "../platform/rename-retry";

/** `mode`: the file's permissions (before the umask); 0600 for one that holds a conversation, as its log is. */
export function writeJsonAtomic(path: string, value: unknown, opts: { mode?: number } = {}): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  const fd = openSync(tmp, "wx", opts.mode ?? 0o666);
  try {
    writeAll(data.length, (at) => writeSync(fd, data, at, data.length - at));
    syncFile(fd);
  } catch (err) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw err;
  }
  closeSync(fd);
  try {
    renameOverSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  syncDir(dirname(path));
}

/** Longer than any save takes: a temporary file this old is left over even when its program's number is in use again. */
const CUT_SAVE_MS = 10 * 60_000;
const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === "EPERM"; }
};
/** Whether the save that made `file` may still be going on, in another program than this one. */
const stillSaving = (pid: number, file: string): boolean => pid !== process.pid && running(pid) && Date.now() - statSync(file).mtimeMs < CUT_SAVE_MS;

/** Where `path` leads, link by link, whether or not what it leads to is there; `path` itself when it is no link. */
function linkedTo(path: string): string {
  let at = path;
  for (let i = 0; i < 40; i++) {
    let to: string;
    try { to = readlinkSync(at); } catch { return at; }
    at = resolve(realpathSync(dirname(at)), to);
  }
  throw Object.assign(new Error(`${path} leads round in links, so nothing was saved.`), { code: "ELOOP" });
}

/** Removes what a `saveJsonFile` save of `path` left beside it when the program stopped between its write and its rename. One that
 *  another running program is writing now is left to it. */
export function removeCutSaves(path: string): void {
  let folder: string, name: string, names: string[];
  try {
    const target = linkedTo(path);
    [folder, name] = [dirname(target), basename(target)];
    names = readdirSync(folder);
  } catch { return; }
  for (const n of names) {
    if (!n.startsWith(`${name}.tmp-`)) continue;
    const made = /^(\d+)-[0-9a-f]{8}$/.exec(n.slice(name.length + 5));
    if (made === null) continue;
    try {
      if (stillSaving(Number(made[1]), join(folder, n))) continue;
      rmSync(join(folder, n), { force: true });
    } catch { /* gone meanwhile */ }
  }
}

/** A save into a file itself, noted before the file is touched: what it held and what it is to hold (base64). */
interface Note { target: string; before: string; after: string }

/** The folder of the notes of saves into files inside projects, in the MOSS home. */
export const cutSaveNotes = (mossHome: string): string => join(mossHome, "run", "cut-saves");

/** Writes `bytes` over the open file from its start, then cuts what is left of a longer old text. */
function overwrite(fd: number, bytes: Buffer): void {
  writeAll(bytes.length, (at) => writeSync(fd, bytes, at, bytes.length - at, at));
  ftruncateSync(fd, bytes.length);
  syncFile(fd);
}

/** The smallest piece a drive writes whole. */
const BLOCK = 512;

const zeros = (b: Buffer): boolean => b.every((byte) => byte === 0);

/** Whether `now` is what writing `after` over `before` can leave: the new text up to some point and the old from there on (the program
 *  stopped), or some blocks of each, in any order (the power went). The file is as long as the old or the new text, or, where the new
 *  one is longer, anything between; and where the drive kept the length but not the text (a power cut, on NTFS), zeros stand there. */
function partWritten(now: Buffer, before: Buffer, after: Buffer): boolean {
  const n = now.length;
  if (after.length >= before.length ? n < before.length || n > after.length : n !== before.length && n !== after.length) return false;
  // What the write leaves before a longer old text is cut off, and the old text as a file already grown reads: zeros after it.
  const written = after.length < before.length ? Buffer.concat([after, before.subarray(after.length)]) : after;
  const old = n > before.length ? Buffer.concat([before, Buffer.alloc(n - before.length)]) : before;
  let k = 0;
  while (k < n && k < written.length && now[k] === written[k]) k++;
  if (now.subarray(k).equals(old.subarray(k)) || zeros(now.subarray(k))) return true;
  for (let at = 0; at < n; at += BLOCK) {
    const block = now.subarray(at, at + BLOCK);
    if (!zeros(block) && !block.equals(old.subarray(at, at + block.length)) && !block.equals(written.subarray(at, at + block.length))) return false;
  }
  return true;
}

/** The note's content; undefined where the note itself was cut, so its file was never touched. */
function readNote(note: string): Note | undefined {
  try {
    return JSON.parse(readFileSync(note, "utf8")) as Note;
  } catch (err) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

/** The files whose note waits for them to be writable again, said once in a run. */
const saidReadOnly = new Set<string>();

/** Writes the noted text into the file, where writing it over the old text left the file part way. One that holds anything else was
 *  changed, removed or replaced since: it stays so, and the log says so. One that holds the old text whole stays too: it is as a save
 *  cut before its first byte leaves it, and as the person leaves it who takes the new part out again.
 *  False: the note is kept, because the file can't be finished now: its folder isn't there (its disk or synced folder not mounted yet),
 *  or it can't be written (made read-only, or on a drive mounted so), which is said once. */
function finishFrom({ target, before: was, after: next }: Note): boolean {
  const before = Buffer.from(was, "base64"), after = Buffer.from(next, "base64");
  const left = (what: string): true => {
    console.error(`${target} ${what} after a save of it was cut, so it is left as it is`);
    return true;
  };
  if (statSync(target, { throwIfNoEntry: false })?.isDirectory() === true) return left("was replaced");
  let now: Buffer;
  try {
    now = readFileSync(target);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") return left("was replaced");
    if (code !== "ENOENT") throw err;
    return existsSync(dirname(target)) ? left("was removed") : false;
  }
  if (now.equals(after) || now.equals(before)) return true;
  if (!partWritten(now, before, after)) return left("was changed");
  try {
    accessSync(target, constants.W_OK);
  } catch {
    if (!saidReadOnly.has(target)) console.error(`${target} can't be written, so the save cut there is finished once it can`);
    saidReadOnly.add(target);
    return false;
  }
  const fd = openSync(target, "r+");
  try { overwrite(fd, after); } finally { closeSync(fd); }
  return true;
}

/** How long a note is kept whose file can't be finished (its drive gone, its folder never back, read-only for good). */
const NOTE_KEPT_MS = 30 * 24 * 60 * 60_000;
/** A save takes milliseconds: a note this fresh, of a program that runs, is of a save going on there, and left to it. */
const LIVE_SAVE_MS = 10_000;
const NOTE = /\.next-(\d+)-[0-9a-f]{8}(\.part)?$/;

/** A file's folder by its real name, as a note records it and as it is looked up. */
function placeOf(path: string): string {
  const target = linkedTo(path);
  try { return join(realpathSync(dirname(target)), basename(target)); } catch { return target; }
}

/** Forgets a note that has waited `NOTE_KEPT_MS` for its file. */
function forgetWhenOld(note: string, target: string): boolean {
  try {
    if (Date.now() - statSync(note).mtimeMs <= NOTE_KEPT_MS) return false;
    rmSync(note, { force: true });
  } catch { return false; }
  console.error(`${target} couldn't be finished for a month, so its unfinished save is forgotten`);
  return true;
}

/** One note of `folder`; with `only`, another file's note is left unread beyond its own text, and that file unlooked at. */
function finishNote(folder: string, name: string, only?: string): void {
  const made = NOTE.exec(name);
  if (made === null) return;
  const note = join(folder, name), pid = Number(made[1]);
  let target: string | undefined;
  try {
    // (A note still being written says nothing yet, and its file hasn't been touched: it goes once nobody is writing it.)
    if (made[2] !== undefined) {
      if (!stillSaving(pid, note)) rmSync(note, { force: true });
      return;
    }
    if (pid !== process.pid && running(pid) && Date.now() - statSync(note).mtimeMs < LIVE_SAVE_MS) return;
    const kept = readNote(note);
    target = kept?.target;
    if (kept === undefined) rmSync(note, { force: true });
    else if (only !== undefined && kept.target !== only) return;
    else if (finishFrom(kept)) rmSync(note, { force: true });
    else forgetWhenOld(note, kept.target);
  } catch (err) {
    if (target !== undefined && forgetWhenOld(note, target)) return;
    console.error(`a save that was cut couldn't be finished yet (${(err as NodeJS.ErrnoException).code ?? "error"}): ${note} is kept`);
  }
}

/** Finishes the saves into a file itself that a stop or a power cut left part way, from the notes in `folder`. A note is judged by what
 *  it says and the file it names. With `file`, only that file's: a save must not wait for another project's folder. */
export function finishCutSaves(folder: string, file?: string): void {
  let names: string[];
  try { names = readdirSync(folder); } catch { return; }
  const only = file === undefined ? undefined : placeOf(file);
  for (const name of names) finishNote(folder, name, only);
}

/** Whether `path` is answered for (there or not) within `ms`, asked off the main thread. */
const answers = (path: string, ms: number): Promise<boolean> => new Promise((resolve) => {
  const late = setTimeout(() => resolve(false), ms);
  void stat(path).catch(() => {}).finally(() => {
    clearTimeout(late);
    resolve(true);
  });
});

/** `finishCutSaves` for the notes of project files, at the engine's start. A project may be on a network drive that is gone, where the
 *  first look at it takes long: each file's folder is asked for off the main thread first, and one that doesn't answer within `waitMs`
 *  is left for later. */
export async function finishCutSavesLater(folder: string, waitMs = 2_000): Promise<void> {
  let names: string[];
  try { names = await readdir(folder); } catch { return; }
  await Promise.all(names.map(async (name) => {
    const note = join(folder, name);
    let target: string | undefined;
    if (NOTE.exec(name)?.[2] === undefined) {
      try { target = (JSON.parse(await readFile(note, "utf8")) as Note).target; } catch { /* cut, or gone: judged below */ }
    }
    if (target !== undefined && !(await answers(dirname(target), waitMs))) forgetWhenOld(note, target);
    else finishNote(folder, name);
  }));
}

/** Writes `data` over the file itself, which stays the same file. The two texts are first noted in `notes` (owner-only, flushed), so a
 *  stop part way is finished from there (`finishCutSaves`); a write that fails (a full disk) puts the old text back. */
function writeOver(target: string, data: Buffer, notes: string): void {
  const before = readFileSync(target);
  const kept: Note = { target: placeOf(target), before: before.toString("base64"), after: data.toString("base64") };
  const bytes = Buffer.from(JSON.stringify(kept), "utf8");
  mkdirSync(notes, { recursive: true, mode: 0o700 });
  const note = join(notes, `${basename(target)}.next-${process.pid}-${randomBytes(4).toString("hex")}`);
  const part = `${note}.part`;
  const drop = (): void => {
    try {
      rmSync(part, { force: true });
      rmSync(note, { force: true });
    } catch { /* found and dropped at the next start: the file is whole */ }
  };
  let fd: number;
  try {
    // Written whole before it has a note's name, so what is read as a note is never one half written.
    const noted = openSync(part, "wx", 0o600);
    try {
      writeAll(bytes.length, (at) => writeSync(noted, bytes, at, bytes.length - at));
      syncFile(noted);
    } finally {
      closeSync(noted);
    }
    renameOverSync(part, note);
    try { syncDir(notes); } catch { /* a drive that can't flush a folder: the note is written all the same */ }
    fd = openSync(target, "r+");
  } catch (err) {
    drop();
    throw err;
  }
  try {
    overwrite(fd, data);
    drop();
  } catch (err) {
    try {
      overwrite(fd, before);
      drop();
    } catch {
      let old = false;
      try { old = readFileSync(target).equals(before); } catch { /* unreadable now: left to the note */ }
      if (old) {
        drop(); // nothing of the new text got in: the file is whole and the save is not made
        throw err;
      }
      // The file is left part way and the note stays, so the save is made after all: said with the failure, not left to surprise.
      const failed = err as NodeJS.ErrnoException;
      throw Object.assign(new Error(`${failed.message}. ${target} will be finished when MOSS next starts or saves it.`, { cause: err }), { code: failed.code });
    }
    throw err;
  } finally {
    closeSync(fd);
  }
}

/** Saves a file the person may edit (settings.json, the trust list, a project's local settings) as JSON.
 *
 *  - Permissions: an existing file keeps its own; a new one gets `mode` (before the umask). At no moment is the text in a file more
 *    accounts can read than that.
 *  - A cut save (a stop, a power cut) leaves the old text, or is finished with the new one at the next start or save, unless the file
 *    was changed or removed since. A file that holds exactly the old text is left with it: that save is not made. A file that can't be
 *    finished (its folder away, read-only) keeps its note for a month.
 *  - Links: the file a link leads to is the one saved, and the link stays; a link to a folder that isn't there is refused.
 *  - A file the person made read-only is refused. A full disk leaves the old text.
 *  - Temporary files and notes of this save are removed; those a cut save left, at the next start or save.
 *  - On macOS and Windows the file is replaced whole (written beside it, then renamed over it); a folder that can't be flushed after
 *    the rename is no failure.
 *  - On Linux, and everywhere with `inPlace`, an existing file is written into itself and stays the same file, after a note of the
 *    save is flushed beside it. `inPlace` is for a file inside a project: the folder in the MOSS home for its note (`cutSaveNotes`). */
export function saveJsonFile(path: string, value: unknown, opts: { mode?: number; inPlace?: string; platform?: NodeJS.Platform } = {}): void {
  const notes = opts.inPlace ?? dirname(path);
  // (A project's file: its own note alone. The home's notes are all of the home's files.)
  finishCutSaves(notes, opts.inPlace === undefined ? undefined : path);
  const target = linkedTo(path);
  let kept: number | undefined;
  try {
    kept = statSync(target).mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  if (kept === undefined) {
    if (target === path) mkdirSync(dirname(target), { recursive: true });
    // A link to a place that isn't there (a drive not mounted) is not replaced by a file of its own: the person's file is there when the drive is back.
    else if (!existsSync(dirname(target))) throw Object.assign(new Error(`${path} links to ${target}, which isn't there, so nothing was saved.`), { code: "ENOENT" });
  } else {
    try {
      accessSync(target, constants.W_OK);
    } catch (err) {
      throw Object.assign(new Error(`${path} is read-only, so nothing was saved.`), { code: (err as NodeJS.ErrnoException).code ?? "EACCES" });
    }
  }
  removeCutSaves(target);
  if (kept !== undefined && (opts.inPlace !== undefined || (opts.platform ?? process.platform) === "linux")) return writeOver(target, data, notes);
  const mode = kept ?? opts.mode;
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const fd = openSync(tmp, "wx", mode ?? 0o666);
  let open = true;
  try {
    // (The umask narrows what a file is made with, never widens it: this gives the old file's own permissions, before the text.)
    if (mode !== undefined) fchmodSync(fd, mode);
    writeAll(data.length, (at) => writeSync(fd, data, at, data.length - at));
    syncFile(fd);
    open = false;
    closeSync(fd);
    renameOverSync(tmp, target);
  } catch (err) {
    if (open) closeSync(fd);
    rmSync(tmp, { force: true });
    throw err;
  }
  // The new file is in place: a folder that can't be flushed after that is no failure of the save.
  try {
    syncDir(dirname(target));
  } catch (err) {
    console.error(`${target} was saved, but its folder wasn't flushed to the drive (${(err as NodeJS.ErrnoException).code ?? "error"})`);
  }
}

/** Removes a file and flushes its folder, so the removal survives a power cut. */
export function removeFileDurably(path: string): void {
  if (!existsSync(path)) return;
  unlinkSync(path);
  syncDir(dirname(path));
}

const textOf = (t: string | Uint8Array): string => (typeof t === "string" ? t : new TextDecoder().decode(t));

/** The file's JSON, or `undefined` when it doesn't exist or doesn't parse. One queued to be written (file-writes.ts) reads as what is queued. */
/** The same, and why the drive refused it (`refused`): one read, so its answer is the one that counts. Neither: none is there, or it isn't JSON. */
export function readJsonOrWhy(path: string, read: (path: string) => string): { value?: unknown; refused?: string } {
  const queued = queuedText(path);
  let text: string;
  try {
    if (queued !== undefined && queued.text === undefined) return {};
    text = queued === undefined ? read(path) : textOf(queued.text!);
  } catch (err) { return (err as NodeJS.ErrnoException).code === "ENOENT" ? {} : { refused: err instanceof Error ? err.message : String(err) }; }
  try { return { value: JSON.parse(text) as unknown }; } catch { return {}; }
}

export function readJson(path: string): unknown {
  const queued = queuedText(path);
  if (queued === undefined ? !existsSync(path) : queued.text === undefined) return undefined;
  try {
    return JSON.parse(queued === undefined ? readFileSync(path, "utf8") : textOf(queued.text!)) as unknown;
  } catch {
    return undefined;
  }
}
