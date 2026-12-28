import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, renameSync, statSync, writeSync } from "node:fs";
import { open as openLater, rename as renameLater, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { format as formatArg } from "node:util";
import { assertNotOtherInstallHome } from "./other-installs";
import { clockFunction } from "./sync-clock";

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
 *  - Tee, never redirect: the process streams keep working exactly as before (the dev daemon's
 *    terminal, a test's captured stdout).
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

  // Bun's `console.*` writes to the file descriptor directly — it never passes through
  // `process.stdout.write` — so the console methods are wrapped too. Under a Node-style console
  // (which DOES call the stream) the reentrancy flag keeps a line from landing twice.
  let inConsole = false;
  const wrapConsole = (): (() => void) => {
    const names = ["log", "info", "warn", "error", "debug"] as const;
    const originals = Object.fromEntries(names.map((n) => [n, console[n].bind(console)])) as Record<(typeof names)[number], (...a: unknown[]) => void>;
    // The console's own write to its descriptor, timed by the sync clock as one call ("console write", no path): a write that
    // waits (a pipe whose reader stopped reading, a stalled disk) names itself in a block line instead of leaving it unnamed.
    const written = { ...originals } as Record<string, unknown>;
    for (const n of names) clockFunction(written, n, "console write", { noPath: true });
    const forward = written as typeof originals;
    for (const n of names) {
      console[n] = ((...args: unknown[]) => {
        inConsole = true;
        try {
          sink(args.map((a) => (typeof a === "string" ? a : formatArg(a))).join(" "));
          forward[n](...args);
        } finally { inConsole = false; }
      }) as typeof console.log;
    }
    return () => { for (const n of names) console[n] = originals[n] as typeof console.log; };
  };

  const wrap = <T extends NodeJS.WriteStream>(stream: T, label: string): (() => void) => {
    const original = stream.write.bind(stream);
    // The stream's own write, timed as the console's is (`label`, no path).
    const written = { write: original } as Record<string, unknown>;
    clockFunction(written, "write", label, { noPath: true });
    const forward = written.write as typeof original;
    // `write` has two overloads; one shim covers both — the sink sees the chunk, the original sees every argument.
    const shim = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (!inConsole) sink(chunk);
      return (forward as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as T["write"];
    stream.write = shim;
    return () => { stream.write = original as T["write"]; };
  };

  try {
    open();
    // The pool opens the file itself for each batch: a second handle would keep Windows from renaming it at a rotation.
    if (later && fd !== undefined) { closeSync(fd); fd = undefined; }
  } catch (err) {
    disabled = true;
    process.stderr.write(`daemon log: could not open ${path} (${err instanceof Error ? err.name : "unknown"}) — logging to the terminal only\n`);
  }
  const restoreOut = wrap(process.stdout, "stdout write");
  const restoreErr = wrap(process.stderr, "stderr write");
  const restoreConsole = wrapConsole();
  if (later) process.once("exit", drain);
  return {
    path,
    close() {
      restoreConsole(); restoreOut(); restoreErr();
      if (later) { process.removeListener("exit", drain); drain(); }
      if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } fd = undefined; }
    },
  };
}
