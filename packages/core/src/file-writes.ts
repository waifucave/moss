// Whole-file writes made off the main thread: the engine's records and caches that are replaced whole, written to a
// temporary file beside them and renamed over the name. A rename over an existing file can wait on the disk for seconds
// (ext4 first writes the new file's data out, behind whatever else is being written), and done synchronously it held the
// engine's event loop.
//
// * One queue per file: a write lands after every earlier one to the same file. The newest queued text supersedes one
//   still waiting (never one being written); a removal is queued the same way.
// * Until a file's last queued change has landed, this process reads it from that text (`queuedText`), so a read right
//   after a write sees it.
// * A write that fails is never dropped: its text stays queued and is served to reads, and it is tried again on the next
//   write to the file and on a timer (1 s, 5 s, then every 30 s; not by the timer when its folder went away). The callers waiting on it get the error, and the log
//   line names the file and the error's code (ENOSPC, EACCES, ...).
// * On disk it is the same as a synchronous write: the text in the temporary file, then the rename, so a stop between
//   the two leaves the old file whole. The engine's stop waits for the queues (`fileWritesSettled`).
// * With `flush` it is what `writeJsonAtomic` is (sessions/atomic-file.ts): the text is on the drive before the rename and the rename after it, so a power
//   cut leaves the old file or the new one too, and a wait that resolved holds through one.
// * One way per file: a file written here is written and removed only here. A write or a removal at once beside it could be undone by one under way.
// * Once an engine has stopped, nothing of it is written under its home (`closeFileWritesUnder`): what is still queued
//   there is dropped with a line, its retry timers go, and a write that comes after is dropped too, never making a folder
//   again. The next engine on that home opens it again (`openFileWritesUnder`).
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, sep } from "node:path";
import { isTransientRenameError, renameRetryDelays } from "./platform/rename-retry";
import { syncFile } from "./sessions/durable-io";

/** What makes a folder, writes, renames and removes a file: node:fs/promises, or a test's own. */
export interface FileWriteIo {
  mkdir(dir: string, mode?: number): Promise<unknown>;
  writeFile(file: string, text: string | Uint8Array, mode?: number): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  remove(file: string): Promise<unknown>;
  /** Flushes a file, or a folder's entries, to the drive itself. */
  flush?(path: string, kind: "file" | "folder"): Promise<unknown>;
}

export const fsWriteIo: FileWriteIo = {
  mkdir: (dir, mode) => mkdir(dir, { recursive: true, ...(mode !== undefined ? { mode } : {}) }),
  writeFile: (file, text, mode) => writeFile(file, text, { mode: mode ?? 0o600 }),
  // Windows holds a file for a moment while another program looks at it: tried again as every rename of the core is.
  rename: async (from, to) => {
    const delays = renameRetryDelays();
    for (let i = 0; ; i++) {
      try { return await rename(from, to); } catch (err) {
        if (!isTransientRenameError(err) || i >= delays.length) throw err;
        await Bun.sleep(delays[i]!);
      }
    }
  },
  remove: (file) => rm(file, { force: true }),
  flush: async (path, kind) => {
    if (kind === "folder" && process.platform === "win32") return; // Windows can't open a folder for that and doesn't need it
    const f = await open(path, kind === "folder" ? "r" : "r+");
    // macOS: only `syncFile` has the drive's own cache written out too (a few ms, on the main thread as `writeJsonAtomic`'s).
    try { if (process.platform === "darwin") syncFile(f.fd); else await f.sync(); } finally { await f.close(); }
  },
};

export interface FileWriteOptions {
  io?: FileWriteIo;
  /** The temporary file's name, beside the file. Default `<file>.tmp-<pid>`. */
  tmp?: (path: string) => string;
  /** The file's mode. Default 0600. */
  mode?: number;
  /** The folder's mode when it is made. Default: the process's. */
  dirMode?: number;
  /** Flushed to the drive, so what landed survives a power cut. Default: no. */
  flush?: boolean;
  /** What the file is, the log line's lead ("plugin records"). */
  what?: string;
  /** Where a failed or recovered write is said. Default: stderr (the daemon's log). */
  log?: (line: string) => void;
  /** Runs once this text, or a newer one that superseded it, is on disk. */
  landed?: () => void;
}

/** The waits between tries of a write that failed: 1 s, 5 s, then 30 s for every later try. */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000, 30_000];

interface Waiter { resolve: () => void; reject: (err: unknown) => void }
/** One queued change to a file: its new text, or its removal (`undefined`). */
interface Change { text: string | Uint8Array | undefined; waiters: Waiter[]; landed: Array<() => void>; opts: FileWriteOptions }
interface FileQueue {
  /** The newest change not yet landed: what reads are served. */
  latest: Change;
  /** The change to write next (the newest queued, or a failed one kept for its retry). */
  next: Change | undefined;
  running: Promise<void> | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  failures: number;
  /** Its folder went away under a try (ENOENT: a home erased, a test's folder removed): kept and served, tried again only
   *  at the next write to it or a caller's wait, never by the timer, so a folder removed on purpose isn't made again. */
  parked: boolean;
}

/** Every file with a change not yet landed, in this process (one map, so every reader of the same file sees the same). */
const queues = new Map<string, FileQueue>();

/** The homes of the engines that stopped in this process (until one starts on it again): nothing is written under them. */
const closedRoots = new Set<string>();

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

function closedRootOf(path: string): string | undefined {
  for (const root of closedRoots) if (within(path, root)) return root;
  return undefined;
}

/** A write dropped because the engine that made it stopped. */
export class FileWriteDropped extends Error {
  constructor(path: string) {
    super(`${path} was not written: the engine that wrote it stopped`);
    this.name = "FileWriteDropped";
  }
}

/** A change that will not be written: its waiters told, said once. */
function drop(path: string, change: Change): void {
  const log = change.opts.log ?? ((line: string) => console.error(line));
  log(`${change.opts.what ?? "file writes"}: ${path} not written: the engine that wrote it stopped`);
  const err = new FileWriteDropped(path);
  for (const w of change.waiters.splice(0)) w.reject(err);
}

/** An engine on `root` starts: its writes are made again (after an engine on it stopped in this process). */
export function openFileWritesUnder(root: string): void {
  closedRoots.delete(root);
}

/** The engine on `root` has stopped (after its queues' one try, `fileWritesSettled`): every change still queued under it is
 *  dropped with a line, its retry timers go, and nothing queued under it from now on is written. A write already under way
 *  is waited for (the promise; undefined when none is), so none lands after the stop. */
export function closeFileWritesUnder(root: string): Promise<void> | undefined {
  closedRoots.add(root);
  const running: Promise<void>[] = [];
  for (const [path, q] of [...queues]) {
    if (!within(path, root)) continue;
    if (q.timer !== undefined) {
      clearTimeout(q.timer);
      q.timer = undefined;
    }
    if (q.next !== undefined) {
      drop(path, q.next);
      q.next = undefined;
    }
    if (q.running !== undefined) running.push(q.running);
    else queues.delete(path);
  }
  return running.length === 0 ? undefined : Promise.all(running).then(() => undefined);
}

/** A file's newest queued change not yet landed: `{ text }` (undefined for a removal), or undefined when none is queued. */
export function queuedText(path: string): { text: string | Uint8Array | undefined } | undefined {
  const q = queues.get(path);
  return q === undefined ? undefined : { text: q.latest.text };
}

/** The files with a change not yet landed. */
export function queuedFiles(): string[] {
  return [...queues.keys()];
}

/** Resolves once the file's newest queued change is on disk (at once when none is queued); rejects with the error of the
 *  next try that fails. A file waiting for its retry is tried again now. */
export function fileLanded(path: string): Promise<void> {
  const q = queues.get(path);
  if (q === undefined) return Promise.resolve();
  const done = new Promise<void>((resolve, reject) => q.latest.waiters.push({ resolve, reject }));
  done.catch(() => undefined);
  kick(path, q);
  return done;
}

/** The error's code (ENOSPC) or its name. */
export function errorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.name : typeof err;
}

/** Queues `text` (or the file's removal, `undefined`) for `path`. Resolves once it, or a newer text that superseded it,
 *  is on disk; rejects with the error when the try that carried it failed (the text stays queued and is tried again).
 *  A caller that doesn't wait needs no catch: the promise's rejection is handled here too. */
export function queueFileWrite(path: string, text: string | Uint8Array | undefined, opts: FileWriteOptions = {}): Promise<void> {
  const change: Change = { text, waiters: [], landed: opts.landed === undefined ? [] : [opts.landed], opts };
  const done = new Promise<void>((resolve, reject) => change.waiters.push({ resolve, reject }));
  done.catch(() => undefined);
  if (closedRootOf(path) !== undefined) {
    drop(path, change);
    return done;
  }
  const q = queues.get(path);
  if (q === undefined) {
    const queue: FileQueue = { latest: change, next: change, running: undefined, timer: undefined, failures: 0, parked: false };
    queues.set(path, queue);
    kick(path, queue);
    return done;
  }
  // A change still waiting (or a failed one kept for its retry) is superseded: its waiters and `landed` go with the newer.
  if (q.next !== undefined) {
    change.waiters.unshift(...q.next.waiters);
    change.landed.unshift(...q.next.landed);
  }
  q.next = change;
  q.latest = change;
  // The next write to a file whose last try failed tries again at once.
  kick(path, q);
  return done;
}

function kick(path: string, q: FileQueue): void {
  if (q.running !== undefined) return;
  q.parked = false;
  if (q.timer !== undefined) {
    clearTimeout(q.timer);
    q.timer = undefined;
  }
  q.running = drain(path, q);
}

async function attempt(path: string, change: Change): Promise<void> {
  const io = change.opts.io ?? fsWriteIo;
  if (change.text === undefined) {
    await io.remove(path);
    return;
  }
  await io.mkdir(dirname(path), change.opts.dirMode);
  const tmp = (change.opts.tmp ?? ((p: string) => `${p}.tmp-${process.pid}`))(path);
  try {
    await io.writeFile(tmp, change.text, change.opts.mode ?? 0o600);
    if (change.opts.flush === true) await io.flush?.(tmp, "file");
    await io.rename(tmp, path);
  } catch (err) {
    await io.remove(tmp).catch(() => undefined);
    throw err;
  }
  if (change.opts.flush === true) await io.flush?.(dirname(path), "folder");
}

async function drain(path: string, q: FileQueue): Promise<void> {
  while (q.next !== undefined) {
    const change = q.next;
    q.next = undefined;
    // Its engine stopped while it waited: not written, and its folder isn't made again.
    if (closedRootOf(path) !== undefined) {
      drop(path, change);
      continue;
    }
    const log = change.opts.log ?? ((line: string) => console.error(line));
    const what = change.opts.what ?? "file writes";
    try {
      await attempt(path, change);
    } catch (err) {
      for (const w of change.waiters.splice(0)) w.reject(err);
      q.failures++;
      // Kept: a newer change that came meanwhile supersedes it, carries its `landed` and is tried now (it is the next
      // write to the file); otherwise it waits for its retry, and reads keep being served its text.
      // (Read again after the await: a write may have come meanwhile.)
      const newer = q.next as Change | undefined;
      if (newer !== undefined) {
        newer.landed.unshift(...change.landed);
        log(`${what}: couldn't write ${path} (${errorCode(err)}); a newer text is tried now`);
        continue;
      }
      // Its engine stopped while it was tried: not kept, and no retry.
      if (closedRootOf(path) !== undefined) {
        drop(path, change);
        q.running = undefined;
        if (queues.get(path) === q) queues.delete(path);
        return;
      }
      q.next = change;
      if (errorCode(err) === "ENOENT") {
        q.parked = true;
        log(`${what}: couldn't write ${path} (ENOENT: its folder went away); kept, and tried again at the next write to it`);
        q.running = undefined;
        return;
      }
      const delay = RETRY_DELAYS_MS[Math.min(q.failures, RETRY_DELAYS_MS.length) - 1]!;
      log(`${what}: couldn't write ${path} (${errorCode(err)}); kept, and tried again in ${delay / 1000} s or at the next write to it`);
      const t = setTimeout(() => {
        q.timer = undefined;
        kick(path, q);
      }, delay);
      (t as { unref?: () => void }).unref?.();
      q.timer = t;
      q.running = undefined;
      return;
    }
    if (q.failures > 0) log(`${what}: wrote ${path} after ${q.failures} failed ${q.failures === 1 ? "try" : "tries"}`);
    q.failures = 0;
    for (const fn of change.landed) try { fn(); } catch { /* a listener never stops the queue */ }
    for (const w of change.waiters.splice(0)) w.resolve();
  }
  q.running = undefined;
  if (q.next === undefined && queues.get(path) === q) queues.delete(path);
}

/** Resolves when every write queued so far in this process has landed, or has been tried once more and failed (the
 *  engine's stop never waits on a full disk for good; the text is lost only when the process ends then). */
export async function fileWritesSettled(): Promise<void> {
  const triedAgain = new Set<FileQueue>();
  for (;;) {
    const open = [...queues.values()].filter((q) => q.running !== undefined || (q.next !== undefined && !q.parked && !triedAgain.has(q)));
    if (open.length === 0) return;
    const before = new Map(open.map((q) => [q, q.failures]));
    for (const [path, q] of queues) {
      if (!open.includes(q)) continue;
      if (q.running === undefined) triedAgain.add(q);
      kick(path, q);
    }
    await Promise.all(open.map((q) => q.running));
    for (const q of open) if (q.failures > before.get(q)!) triedAgain.add(q);
  }
}
