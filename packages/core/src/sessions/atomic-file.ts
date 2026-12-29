// Small files the core rewrites whole (a session's meta, a bot's user layer and state): written to a temporary file
// beside the target, flushed to the drive, then renamed over it, and the folder flushed, so a crash or a power cut
// leaves either the old file or the new one, never half of one. Owner: lane D.
import { randomBytes } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, fchmodSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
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

/** Whether `now` is what writing `after` over `before` can leave: the new text up to some point and the old from there on (the program
 *  stopped), or some blocks of each, in any order (the power went). The file is as long as the old or the new text, or, where the new
 *  one is longer, anything between. */
function partWritten(now: Buffer, before: Buffer, after: Buffer): boolean {
  const n = now.length;
  if (after.length >= before.length ? n < before.length || n > after.length : n !== before.length && n !== after.length) return false;
  // What the write leaves before a longer old text is cut off.
  const written = after.length < before.length ? Buffer.concat([after, before.subarray(after.length)]) : after;
  let k = 0;
  while (k < n && k < written.length && now[k] === written[k]) k++;
  if (now.subarray(k).equals(before.subarray(k))) return true;
  for (let at = 0; at < n; at += BLOCK) {
    const block = now.subarray(at, at + BLOCK);
    if (!block.equals(before.subarray(at, at + block.length)) && !block.equals(written.subarray(at, at + block.length))) return false;
  }
  return true;
}

/** Writes the noted text into the file, where the file holds what the note says was there or what writing over that leaves part way.
 *  One that holds anything else was changed or removed since (by the person, by another program): it stays so, and the log says so.
 *  False: the file's folder isn't there (its disk or synced folder not mounted yet), so the note is kept for later. */
function finishFrom(note: string): boolean {
  let kept: Note;
  try {
    kept = JSON.parse(readFileSync(note, "utf8")) as Note;
  } catch (err) {
    if (err instanceof SyntaxError) return true; // the note itself was cut, so the file was never touched
    throw err;
  }
  const before = Buffer.from(kept.before, "base64"), after = Buffer.from(kept.after, "base64");
  let now: Buffer;
  try {
    now = readFileSync(kept.target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    if (!existsSync(dirname(kept.target))) return false;
    console.error(`${kept.target} was removed after a save of it was cut, so it is not made again`);
    return true;
  }
  if (now.equals(after)) return true;
  if (!partWritten(now, before, after)) {
    console.error(`${kept.target} was changed after a save of it was cut, so it is left as it is`);
    return true;
  }
  const fd = openSync(kept.target, "r+");
  try { overwrite(fd, after); } finally { closeSync(fd); }
  return true;
}

/** Finishes the saves into a file itself that a stop or a power cut left part way, from the notes in `folder`. A note is judged by what
 *  it says and the file it names, however old it is and whoever has its program's number now: finishing one that another program is
 *  still saving writes the same text that program writes. */
export function finishCutSaves(folder: string): void {
  let names: string[];
  try { names = readdirSync(folder); } catch { return; }
  for (const n of names) {
    const made = /\.next-(\d+)-[0-9a-f]{8}(\.part)?$/.exec(n);
    if (made === null) continue;
    const note = join(folder, n);
    try {
      // (A note still being written says nothing yet, and its file hasn't been touched: it goes once nobody is writing it.)
      if (made[2] !== undefined) {
        if (!stillSaving(Number(made[1]), note)) rmSync(note, { force: true });
      } else if (finishFrom(note)) rmSync(note, { force: true });
    } catch (err) {
      console.error(`a save that was cut couldn't be finished yet (${(err as NodeJS.ErrnoException).code ?? "error"}): ${note} is kept`);
    }
  }
}

/** Writes `data` over the file itself, which stays the same file. The two texts are first noted in `notes` (owner-only, flushed), so a
 *  stop part way is finished from there (`finishCutSaves`); a write that fails (a full disk) puts the old text back. */
function writeOver(target: string, data: Buffer, notes: string): void {
  const before = readFileSync(target);
  const kept: Note = { target, before: before.toString("base64"), after: data.toString("base64") };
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
    } catch { /* the first failure is the one to tell; the note stays, and the next start finishes the save */ }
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
 *    was changed or removed since.
 *  - Links: the file a link leads to is the one saved, and the link stays; a link to a folder that isn't there is refused.
 *  - A file the person made read-only is refused. A full disk leaves the old text.
 *  - Temporary files and notes of this save are removed; those a cut save left, at the next start or save.
 *  - On macOS and Windows the file is replaced whole (written beside it, then renamed over it); a folder that can't be flushed after
 *    the rename is no failure.
 *  - On Linux, and everywhere with `inPlace`, an existing file is written into itself and stays the same file, after a note of the
 *    save is flushed beside it. `inPlace` is for a file inside a project: the folder in the MOSS home for its note (`cutSaveNotes`). */
export function saveJsonFile(path: string, value: unknown, opts: { mode?: number; inPlace?: string; platform?: NodeJS.Platform } = {}): void {
  const notes = opts.inPlace ?? dirname(path);
  finishCutSaves(notes);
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
