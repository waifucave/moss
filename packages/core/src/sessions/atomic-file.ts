// Small files the core rewrites whole (a session's meta, a bot's user layer and state): written to a temporary file
// beside the target, flushed to the drive, then renamed over it, and the folder flushed, so a crash or a power cut
// leaves either the old file or the new one, never half of one. Owner: lane D.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fchmodSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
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

/** Removes what a `replaceJsonFile` save of `path` left beside it when the program stopped between its write and its rename. One that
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
      const pid = Number(made[1]);
      if (pid !== process.pid && running(pid) && Date.now() - statSync(join(folder, n)).mtimeMs < CUT_SAVE_MS) continue;
      rmSync(join(folder, n), { force: true });
    } catch { /* gone meanwhile */ }
  }
}

/** Replaces a file the person may edit (settings.json, the trust list) whole. At no moment is the text in a file wider than the one it
 *  replaces: the temporary file has that file's permissions before the first byte is in it. Where they linked the file elsewhere, the file
 *  the link leads to is replaced and the link stays. `mode`: the permissions of a file that isn't there yet. */
export function replaceJsonFile(path: string, value: unknown, opts: { mode?: number } = {}): void {
  const target = linkedTo(path);
  let kept: number | undefined;
  try {
    kept = statSync(target).mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  if (kept === undefined) {
    if (target === path) mkdirSync(dirname(target), { recursive: true });
    // A link to a place that isn't there (a drive not mounted) is not replaced by a file of its own: the person's file is there when the drive is back.
    else if (!existsSync(dirname(target))) throw Object.assign(new Error(`${path} links to ${target}, which isn't there, so nothing was saved.`), { code: "ENOENT" });
  }
  const mode = kept ?? opts.mode;
  removeCutSaves(target);
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const data = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  const fd = openSync(tmp, "wx", mode ?? 0o666);
  try {
    // (The umask narrows what a file is made with, never widens it: this gives the old file's own permissions, before the text.)
    if (mode !== undefined) fchmodSync(fd, mode);
    writeAll(data.length, (at) => writeSync(fd, data, at, data.length - at));
    syncFile(fd);
    closeSync(fd);
    renameOverSync(tmp, target);
  } catch (err) {
    try { closeSync(fd); } catch { /* closed already */ }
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
export function readJson(path: string): unknown {
  const queued = queuedText(path);
  if (queued === undefined ? !existsSync(path) : queued.text === undefined) return undefined;
  try {
    return JSON.parse(queued === undefined ? readFileSync(path, "utf8") : textOf(queued.text!)) as unknown;
  } catch {
    return undefined;
  }
}
