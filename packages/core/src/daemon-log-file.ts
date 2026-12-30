import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, renameSync, statSync, write, writeSync } from "node:fs";
import { open as openLater, rename as renameLater, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { format as formatArg } from "node:util";
import { assertNotOtherInstallHome } from "./other-installs";

/**
 * 2026-09-17 (field report, 0.114.x): the release app launches `moss-core` with stdout and stderr
 * on `/dev/null`, so every daemon line — the resolved runtime, each spawn's options, every typed
 * refusal, the child's relayed stderr — was discarded, and three incidents in one night each needed
 * a reproduction instead of a grep. The daemon now TEES both streams into
 * `<MOSS_HOME>/logs/daemon.log` itself (the directory already exists; `moss-dir.ts` creates it),
 * whoever launched it and however its stdio is wired.
 *
 *  - APPEND-only; rotation by size: past `maxBytes` the file is renamed to `daemon.log.1` (one previous
 *    generation kept, overwritten) and a fresh file opened. Rotation is checked before each write.
 *  - Tee, never redirect: what is printed still comes out on the process's stdout and stderr (the dev daemon's
 *    terminal, a test's captured stdout), from a queue of its own (`outputQueue`): the engine doesn't wait for whoever reads it.
 *  - Nothing is filtered here. The existing logging discipline (`projector/hooks.ts`'s allowlist,
 *    `describeError` = code/name only, locators never material) is what keeps secrets out of these
 *    lines; this sink only copies what would already have gone to a terminal.
 *  - On Windows a line is handed to the runtime's work pool instead of written in place (`later`): a write there waits for
 *    the disk (3.6 and 5.6 s were seen on a busy one), and the engine answered nobody meanwhile. The lines keep their order
 *    and the time they were said; what is still queued when the process exits or the tee closes is written then, in place.
 *    A process ended from outside loses only the lines the disk hadn't taken yet.
 *  - Best-effort: a sink that cannot open or write never throws into the daemon — it disables itself
 *    and says so once on the original stream.
 */
export const DAEMON_LOG_FILE = "daemon.log";
export const DAEMON_LOG_MAX_BYTES = 8 * 1024 * 1024;

export interface DaemonLogFileHandle {
  readonly path: string;
  /** Uninstall the tee and close the file (tests; the daemon itself just exits). */
  close(): void;
}

export function daemonLogPathFor(home: string): string {
  return join(home, "logs", DAEMON_LOG_FILE);
}

/** Shutdown only. The pool may have appended a batch whose completion hasn't reached this thread.
 *  Check both the offset and the bytes. A previous identical line with the same timestamp doesn't count. */
export function logBatchLanded(path: string, offset: number, batch: Buffer): boolean {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    if (fstatSync(file).size !== offset + batch.length) return false;
    const tail = Buffer.alloc(batch.length);
    return readSync(file, tail, 0, tail.length, offset) === tail.length && tail.equals(batch);
  } catch { return false; }
  finally { if (file !== undefined) { try { closeSync(file); } catch { /* best effort */ } } }
}

/** How much of the engine's output may wait for a reader that takes nothing before lines are no longer passed on (daemon.log has them all). */
const OUTPUT_WAITING_MAX = 4 * 1024 * 1024;
/** A write that has waited this long when the process ends has a reader that takes nothing: it isn't waited for. */
const OUTPUT_STUCK_MS = 500;

/** The engine's own stdout and stderr, written one piece at a time on the work pool, in the order said. Whoever reads them may be slow or stop for a while: a
 *  console with text selected, a busy disk under supervise.out.log, a pipe nobody empties. A write in place then stops the whole engine (6.4 s in one
 *  `console` call was seen on Windows); here the main thread waits for none of it. */
function outputQueue() {
  let waiting: { fd: 1 | 2; bytes: Buffer; done?: () => void }[] = [];
  let size = 0;
  let dropped = 0;
  /** Since when the piece in front is being written. */
  let since: number | undefined;
  const gone = new Set<number>();
  const piece = (fd: number, bytes: Buffer, at: number): Promise<number> =>
    new Promise((ok, fail) => write(fd, bytes, at, bytes.length - at, null, (err, n) => (err === null ? ok(n) : fail(err))));
  const pump = async (): Promise<void> => {
    while (waiting.length > 0) {
      const next = waiting[0]!;
      since = performance.now();
      for (let at = 0; at < next.bytes.length && !gone.has(next.fd); ) {
        try {
          at += await piece(next.fd, next.bytes, at);
        } catch (err) {
          // A reader that has gone is written to no more; one that is merely full is asked again.
          if ((err as NodeJS.ErrnoException).code !== "EAGAIN") gone.add(next.fd);
          else await new Promise((r) => setTimeout(r, 20));
        }
      }
      // Drained meanwhile: the rest was written there.
      if (waiting[0] !== next) return;
      waiting.shift();
      size -= next.bytes.length;
      since = undefined;
      next.done?.();
    }
  };
  const push = (fd: 1 | 2, bytes: Buffer, done?: () => void): void => {
    waiting.push({ fd, bytes, ...(done === undefined ? {} : { done }) });
    size += bytes.length;
    if (waiting.length === 1) void pump();
  };
  return {
    say(fd: 1 | 2, bytes: Buffer, done?: () => void): void {
      if (gone.has(fd) || (waiting.length > 0 && size + bytes.length > OUTPUT_WAITING_MAX)) {
        if (!gone.has(fd)) dropped++;
        if (done !== undefined) queueMicrotask(done);
        return;
      }
      if (dropped > 0) {
        push(2, Buffer.from(`daemon log: ${dropped} line(s) not passed on here: what reads the engine's output was too slow (daemon.log has them)\n`));
        dropped = 0;
      }
      push(fd, bytes, done);
    },
    /** The process is ending, or the tee closes: what waits is written in place (the piece in front may then come twice), unless its reader takes nothing. */
    drain(): void {
      const rest = waiting;
      waiting = [];
      size = 0;
      if (since !== undefined && performance.now() - since > OUTPUT_STUCK_MS) return;
      since = undefined;
      for (const { fd, bytes, done } of rest) {
        try { for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at, bytes.length - at); } catch { /* gone or full */ }
        done?.();
      }
    },
  };
}

export function installDaemonLogFile(home: string, opts: { maxBytes?: number; now?: () => Date; userHomeForTests?: string; later?: boolean } = {}): DaemonLogFileHandle {
  // Never a log inside another install's home (`other-installs.ts` names them).
  assertNotOtherInstallHome(home, opts.userHomeForTests);
  const path = daemonLogPathFor(home);
  const maxBytes = opts.maxBytes ?? DAEMON_LOG_MAX_BYTES;
  const now = opts.now ?? (() => new Date());
  let fd: number | undefined;
  let disabled = false;
  let bytes = 0;

  const open = (): void => {
    mkdirSync(join(home, "logs"), { recursive: true });
    fd = openSync(path, "a");
    bytes = existsSync(path) ? statSync(path).size : 0;
  };
  const rotate = (): void => {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
    try { renameSync(path, `${path}.1`); } catch { /* nothing to rotate */ }
    open();
  };
  const put = (stamped: string): void => {
    if (fd === undefined) open();
    if (bytes + Buffer.byteLength(stamped) > maxBytes) rotate();
    bytes += writeSync(fd!, stamped);
  };
  const later = opts.later ?? process.platform === "win32";
  let queue: string[] = [];
  let queued = 0;
  let dropped = 0;
  /** The lines the work pool is writing now. */
  let going: string[] = [];
  let pumping = false;
  let closed = false;
  const pump = async (): Promise<void> => {
    let file: FileHandle | undefined;
    try {
      while (queue.length > 0 && !closed) {
        file ??= await openLater(path, "a");
        if (closed) return;
        if (bytes > 0 && bytes + Buffer.byteLength(queue[0]!) > maxBytes) {
          await file.close();
          file = undefined;
          await renameLater(path, `${path}.1`).catch(() => undefined);
          bytes = 0;
          continue;
        }
        let n = 0;
        let size = 0;
        while (n < queue.length) {
          const next = Buffer.byteLength(queue[n]!);
          if (n > 0 && bytes + size + next > maxBytes) break;
          size += next;
          n++;
        }
        going = queue.splice(0, n);
        queued -= size;
        await file.appendFile(going.join(""));
        bytes += size;
        going = [];
      }
    } catch {
      disabled = true;
    } finally {
      await file?.close().catch(() => undefined);
      pumping = false;
      if (queue.length > 0) start();
    }
  };
  const start = (): void => {
    if (pumping || disabled || closed) return;
    pumping = true;
    setImmediate(() => void pump());
  };
  const lostNote = (): string => {
    const note = `${now().toISOString()} daemon log: ${dropped} line(s) not kept: the disk was too slow\n`;
    dropped = 0;
    return note;
  };
  /** Replay an uncertain batch rather than lose a line. A completed append needs no second copy. */
  const drain = (): void => {
    if (closed) return;
    closed = true;
    const landed = going.length > 0 && logBatchLanded(path, bytes, Buffer.from(going.join("")));
    const rest = [...(landed ? [] : going), ...queue, ...(dropped > 0 ? [lostNote()] : [])];
    queue = [];
    try { for (const line of rest) put(line); } catch { /* best effort, as every write here */ }
  };
  const sink = (chunk: string | Uint8Array): void => {
    if (disabled || closed) return;
    try {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      const line = text.endsWith("\n") ? text : `${text}\n`;
      const stamped = `${now().toISOString()} ${line}`;
      if (!later) { put(stamped); return; }
      // A disk that takes nothing: at most one file's worth waits, and the log says what it lost.
      const size = Buffer.byteLength(stamped);
      if (queued + size > maxBytes && queue.length > 0) { dropped++; return; }
      if (dropped > 0) { const note = lostNote(); queue.push(note); queued += Buffer.byteLength(note); }
      queue.push(stamped);
      queued += size;
      start();
    } catch {
      disabled = true;
    }
  };

  // Bun's `console.*` writes to the file descriptor directly (it never passes through `process.stdout.write`), so the console's
  // methods are replaced as the streams' `write` is. Both hand their line to the file's sink and to the output's queue.
  const out = outputQueue();
  const wrapConsole = (): (() => void) => {
    const names = ["log", "info", "warn", "error", "debug"] as const;
    const originals = Object.fromEntries(names.map((n) => [n, console[n]])) as Record<(typeof names)[number], (...a: unknown[]) => void>;
    for (const n of names) {
      const fd = n === "warn" || n === "error" ? 2 : 1;
      console[n] = ((...args: unknown[]) => {
        const text = args.map((a) => (typeof a === "string" ? a : formatArg(a))).join(" ");
        sink(text);
        out.say(fd, Buffer.from(`${text}\n`));
      }) as typeof console.log;
    }
    return () => { for (const n of names) console[n] = originals[n] as typeof console.log; };
  };

  const wrap = <T extends NodeJS.WriteStream>(stream: T, fd: 1 | 2): (() => void) => {
    const original = stream.write;
    // `write` has two overloads; one shim covers both. The callback is told once the piece has gone to the reader.
    stream.write = ((chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
      const done = typeof encoding === "function" ? encoding : callback;
      sink(chunk);
      out.say(fd, typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8") : Buffer.from(chunk),
        typeof done === "function" ? () => (done as () => void)() : undefined);
      return true;
    }) as T["write"];
    return () => { stream.write = original; };
  };

  try {
    open();
    // The pool opens the file itself for each batch: a second handle would keep Windows from renaming it at a rotation.
    if (later && fd !== undefined) { closeSync(fd); fd = undefined; }
  } catch (err) {
    disabled = true;
    process.stderr.write(`daemon log: could not open ${path} (${err instanceof Error ? err.name : "unknown"}) — logging to the terminal only\n`);
  }
  const restoreOut = wrap(process.stdout, 1);
  const restoreErr = wrap(process.stderr, 2);
  const restoreConsole = wrapConsole();
  const end = (): void => {
    if (later) drain();
    out.drain();
  };
  process.once("exit", end);
  return {
    path,
    close() {
      restoreConsole(); restoreOut(); restoreErr();
      process.removeListener("exit", end);
      end();
      if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } fd = undefined; }
    },
  };
}
