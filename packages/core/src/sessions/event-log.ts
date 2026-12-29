// One session's event log on disk (spec §3.2 "Event log and storage", §8.5 "Transcripts: append-only logs"). Owner:
// lane D.
//
// The log is NDJSON, one `SessionRecord` per line, in `seq` order from 0, append-only. The file is the truth: the host
// keeps only each record's byte offset in memory and reads records back on demand, a page at a time, so a bot's one
// long conversation (§6.3) never has to fit in memory. Each batch closes its file beside the engine's thread.
//
// * **Written at once, flushed beside the main thread.** An append is in the file when it returns, in order. The records
//   that must survive a power cut (inputs, turn boundaries, status changes) are then flushed to the drive itself
//   (durable-io.ts), and the folder too when the append created the file, without holding the engine: on Windows a flush
//   can wait for seconds. One flush carries every record written before it began. `told` says how many records may be
//   told of: all before the first that still waits for its flush. The host lets nothing out of a record past it, to a
//   client, an agent, another environment or as an answer (`DurableSessionHost`, `#out`).
// * **Appends land at the log's known end.** Each record is written at the byte offset after the last good one, never
//   in append mode, so a write that failed part way (a full disk) can't put the next record after half of one; the
//   half is cut back off at once, and if even that fails, the next record overwrites it. A log is appended to only
//   after it was loaded, so a new session never writes after an old log's lines.
// * **A failed flush makes the log read-only** for the rest of the process: what the drive holds is unknown then, and
//   the next start's load is the one that can tell. The records that waited for it leave the log's memory: nobody was
//   told of them.
// * **No record is larger than `MAX_RECORD_BYTES`**: the host refuses a larger input to its sender, and cuts a larger
//   runtime event's long fields before recording (`shrinkRecord`).
// * **Loading repairs, and cuts only the tail.** A last line with no newline is a write that never finished, and is
//   dropped. A bad line (one that doesn't parse, breaks the `seq` order, or is longer than any record can be) followed
//   by good lines whose `seq` goes on is a lost record, or several where the damage took their newlines too (`heldElsewhere` says otherwise, below): the log keeps loading, and the file is rewritten once with a
//   placeholder in its place (`LOST_EVENT_TYPE`), and without lines that were no record at all. Bad lines with no good
//   line after them are cut. Either way the whole file is first copied aside as `<file>.corrupt-<time>`, so nothing is
//   lost silently. Where that can't be written now (a full disk, a read-only one) the log is read as it is, a lost
//   record as its placeholder, and the repair runs before the next record goes in. A line is scanned in pieces and joined once, and only up to the cap, so one huge line costs no more
//   than the cap to load.
import { randomBytes } from "node:crypto";
import {
  close, closeSync, constants, copyFileSync, fstatSync, fsync, ftruncateSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeSync,
} from "node:fs";
import { dirname } from "node:path";
import type { SessionRecord } from "../contracts/session-host";
import { fsWriteIo } from "../file-writes";
import { syncDir, syncFile } from "./durable-io";

/** The largest line a log holds, its newline included: room for the longest message the protocol takes (1,000,000
 *  UTF-16 units, at most 6 bytes each as JSON). A larger input is refused to its sender; a larger runtime event is cut. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;
/** What a lost record reads back as: a runtime event no reader projects or counts. */
export const LOST_EVENT_TYPE = "record_lost";

/** No record's line is shorter: its four fields and nothing in them. */
const LEAST_RECORD_BYTES = `{"type":"","seq":0,"sessionId":"","ts":0}\n`.length;
const CHUNK_BYTES = 1 << 20;
const RECENT_RECORDS = 512;
/** How much one read of a range takes from the file at most. */
const READ_WINDOW_BYTES = 8 * 1024 * 1024;

/** `heldElsewhere`: another of the person's environments holds the session too. Damage that took several records in one line then ends the log there,
 *  so the sync, which goes by where a log ends, brings the real records back: a copy pulls them from the environment running the session, and one that runs
 *  it gets them from the copies. Placeholders in their place would keep the length, and nothing would ask for them again. */
export interface LogLoadOptions { heldElsewhere?: boolean }

export interface LogLoadResult {
  records: number;
  /** Records in the middle that couldn't be read: read back as placeholders. */
  lost?: number;
  /** What loading cut: a torn last line, or bad lines at the end (copied aside first). */
  repaired?: "torn-tail" | "corrupt";
}

/** The file calls an append makes, so a test can fail one part way. */
export interface AppendIo {
  writeSync(fd: number, buffer: Buffer, offset: number, length: number, position: number): number;
  ftruncateSync(fd: number, length: number): void;
}

/** The calls a repair puts its file in place with, so a test can fail one. */
export const repairIo = { rename: renameSync, cut: ftruncateSync, flushFile: syncFile, flushFolder: syncDir };

const FS_IO: AppendIo = { writeSync: (fd, b, o, l, p) => writeSync(fd, b, o, l, p), ftruncateSync };

/** Flushes an open log to the drive itself, off the main thread. macOS: only `syncFile` has the drive's own cache written out too (a few ms, on
 *  the main thread as ever). `path`: the log's, for a test that holds or fails one. */
export type LogFlush = (fd: number, path: string) => Promise<void>;
const flushFd: LogFlush = async (fd) => {
  if (process.platform === "darwin") return syncFile(fd);
  await new Promise<void>((ok, fail) => fsync(fd, (err) => { if (err) fail(err); else ok(); }));
};
let flushOf = flushFd;
/** A test's own flush; undefined puts the real one back. */
export function logFlushForTests(fn?: LogFlush): void { flushOf = fn ?? flushFd; }
/** The flushes under way in this process. */
const underWay = new Set<Promise<void>>();
/** Resolves once the flushes under way now have ended (`contracts/fakes/clock.ts`, `flush`); undefined when none is, or while a test holds them itself. */
export function logFlushesForTests(): Promise<unknown> | undefined { return underWay.size === 0 || flushOf !== flushFd ? undefined : Promise.all(underWay); }
const closeLater = (fd: number, warn?: (err: Error) => void): Promise<void> =>
  new Promise((done) => close(fd, err => { if (err) warn?.(err); done(); }));

/** A failed flush: the log takes no more records in this process. */
export class FlushError extends Error {}

/** A record over `MAX_RECORD_BYTES`; the host cuts it (`shrinkRecord`) and appends it again. */
export class RecordTooLargeError extends Error {
  constructor(readonly bytes: number, seq: number) {
    super(`record ${seq} is ${bytes} bytes, over ${MAX_RECORD_BYTES}`);
  }
}

/** Writes one whole line at byte `size`, the end of the file's good part. A failed write is cut back to `size` before
 *  the error goes up. */
export function appendLine(fd: number, line: Buffer, size: number, io: AppendIo = FS_IO): void {
  let written = 0;
  try {
    while (written < line.length) written += io.writeSync(fd, line, written, line.length - written, size + written);
  } catch (err) {
    try {
      io.ftruncateSync(fd, size);
    } catch {
      // The next append writes at `size` over it, and a load drops what is left as a torn line.
    }
    throw err;
  }
}

export class SessionLogFile {
  readonly path: string;
  readonly #sessionId: string;
  readonly #warn: (message: string) => void;
  /** Where each record's line starts. */
  #offsets: number[] = [];
  #size = 0;
  #loaded = false;
  #exists = false;
  #broken: string | undefined;
  /** The records appended or read most recently, least recent first. */
  readonly #recent = new Map<number, SessionRecord>();
  /** The records that still wait for their flush, by seq, oldest first. */
  #unflushed: number[] = [];
  /** One handle for the writes in this step. A durable record anywhere in
   *  the batch asks for a flush before the handle is closed. */
  #fd: number | undefined;
  #needsFlush = false;
  #flushing = false;
  #newFolders = false;
  /** The repair the drive didn't take at the load: run before anything is written. */
  #repair: (() => void) | undefined;
  /** The lost records while that repair waits, with the time each reads back with. */
  #lost: ReadonlyMap<number, number> = new Map();
  /** Told after each flush: `told` has moved. With an error, the log is `broken` and holds only what was told. */
  flushed: ((err?: FlushError) => void) | undefined;

  constructor(path: string, sessionId: string, warn: (message: string) => void = () => {}) {
    this.path = path;
    this.#sessionId = sessionId;
    this.#warn = warn;
  }

  get length(): number {
    return this.#offsets.length;
  }

  /** How many records may be told of: all before the first that still waits for its flush. */
  get told(): number {
    return this.#unflushed[0] ?? this.#offsets.length;
  }

  /** Why the log takes no more records, after a failed flush. */
  get broken(): string | undefined {
    return this.#broken;
  }

  /** Reads every good record in order, handing each to `each`, and repairs the file (above). Call once, first. */
  load(each: (record: SessionRecord) => void = () => {}, opts: LogLoadOptions = {}): LogLoadResult {
    if (this.#loaded) throw new Error(`session ${this.#sessionId}: its log is loaded already`);
    this.#loaded = true;
    // (Only one that isn't there is empty: one the drive refuses is an error.)
    try { statSync(this.path); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return { records: 0 }; throw err; }
    this.#exists = true;
    /** Bad lines since the last good one: lost if a good line follows, the tail if not. */
    let bad: number[] = [];
    /** Where each record's line ends (its newline), and the lost records, with the time of the record before each. */
    const ends: number[] = [];
    const lost = new Map<number, number>();
    let garbage = 0;
    let lastTs = 0;
    let size = 0;
    let lineStart = 0;
    let parts: Buffer[] = [];
    let partBytes = 0;
    const line = (end: number, tail: Buffer) => {
      const length = partBytes + tail.length;
      const record = length <= MAX_RECORD_BYTES ? this.#parse(parts.length === 0 ? tail : Buffer.concat([...parts, tail])) : undefined;
      const good = this.#offsets.length;
      // Damage can take the newlines with it (a block of the drive read back as zeros), so what is one bad line now may have been
      // several records: as many as its bytes had room for.
      const room = bad.length === 0 ? 0 : opts.heldElsewhere === true ? bad.length : Math.max(bad.length, Math.floor((lineStart - bad[0]!) / LEAST_RECORD_BYTES));
      if (record !== undefined && record.seq >= good && record.seq <= good + room) {
        // The bad lines before it held `record.seq - good` records; any others were not records at all.
        for (let seq = good; seq < record.seq; seq++) {
          lost.set(seq, lastTs);
          this.#offsets.push(bad[Math.min(seq - good, bad.length - 1)]!);
          ends.push(-1);
        }
        garbage += Math.max(0, bad.length - (record.seq - good));
        bad = [];
        this.#offsets.push(lineStart);
        ends.push(end);
        lastTs = record.ts;
        each(record);
      } else bad.push(lineStart);
      lineStart = end + 1;
      parts = [];
      partBytes = 0;
    };
    const fd = openSync(this.path, "r");
    try {
      size = fstatSync(fd).size;
      let pos = 0;
      // One read buffer, made again only while part of an unfinished line still points into it.
      let chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size));
      let held = false;
      while (pos < size) {
        if (held) chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - pos));
        held = false;
        const n = readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
        if (n <= 0) break;
        let start = 0;
        for (;;) {
          const nl = chunk.indexOf(10, start);
          if (nl < 0 || nl >= n) break;
          line(pos + nl, chunk.subarray(start, nl));
          start = nl + 1;
        }
        if (start < n) {
          // Part of a line that goes on in the next chunk; past the cap it is kept no more, only counted.
          if (partBytes + (n - start) <= MAX_RECORD_BYTES) {
            parts.push(chunk.subarray(start, n));
            held = true;
          } else parts = [];
          partBytes += n - start;
        }
        pos += n;
      }
    } finally {
      closeSync(fd);
    }
    const torn = partBytes > 0;
    const middle = lost.size > 0 || garbage > 0;
    const cutAt = bad.length > 0 ? bad[0]! : torn ? lineStart : undefined;
    this.#size = cutAt ?? size;
    let repaired: LogLoadResult["repaired"];
    if (bad.length > 0) repaired = "corrupt";
    else if (torn) repaired = "torn-tail";
    const what = [
      ...(lost.size > 0 ? [`${lost.size} unreadable record(s) in the middle, kept as lost`] : []),
      ...(garbage > 0 ? [`${garbage} line(s) in the middle that were no record`] : []),
      ...(bad.length > 0 ? [`${bad.length} bad line(s) at its end, cut`] : []),
    ].join(", ");
    const repair = (): void => {
      const aside = what === "" ? undefined : this.#copyAside();
      try {
        if (middle) this.#rewrite(ends, lost);
        else if (cutAt !== undefined) this.#cutFile(cutAt);
      } catch (err) {
        // (Both throw only while the file is still as it was: its copy is of no use, and the next try makes another.)
        if (aside !== undefined) this.#drop(aside);
        throw err;
      }
      if (aside !== undefined) this.#warn(`session ${this.#sessionId}: its log had ${what}; the file was copied to ${aside} first`);
      if (repaired === "torn-tail") this.#warn(`session ${this.#sessionId}: dropped an unfinished last line from its log (a crash during a write)`);
    };
    if (middle || cutAt !== undefined) {
      try {
        repair();
      } catch (err) {
        this.#warn(`session ${this.#sessionId}: its log couldn't be repaired now (${err instanceof Error ? err.message : String(err)}); it is read as it is, and repaired before the next record`);
        this.#repair = repair;
        this.#lost = lost;
      }
    }
    return { records: this.#offsets.length, ...(lost.size > 0 ? { lost: lost.size } : {}), ...(repaired === undefined ? {} : { repaired }) };
  }

  /** The whole file as it is, beside it; a copy that didn't go through leaves nothing. */
  #copyAside(): string {
    const aside = `${this.path}.corrupt-${Date.now()}`;
    try {
      copyFileSync(this.path, aside);
    } catch (err) {
      this.#drop(aside);
      throw err;
    }
    return aside;
  }

  /** (A read-only drive refuses this too: what went wrong first is what is said.) */
  #drop(path: string): void {
    try { rmSync(path, { force: true }); } catch { /* left there */ }
  }

  /** The repair that still waits, if any. Throws while the drive doesn't take it. */
  #repairFirst(): void {
    if (this.#repair === undefined) return;
    this.#repair();
    this.#repair = undefined;
    this.#lost = new Map();
  }

  /** What a lost record reads back as. */
  #placeholder(seq: number, ts: number): SessionRecord {
    return { type: "driver", event: { type: LOST_EVENT_TYPE }, seq, sessionId: this.#sessionId, ts } as SessionRecord;
  }

  /** Cuts the file's bad end off. Throws only when it is still there. */
  #cutFile(size: number): void {
    const fd = openSync(this.path, "r+");
    try {
      repairIo.cut(fd, size);
      // Cut, whether the drive says so or not: the next record that must last flushes the file, and until then a power cut can only bring
      // the bad end back, which the next load cuts again.
      try { repairIo.flushFile(fd); } catch (err) { this.#warn(`session ${this.#sessionId}: its repaired log couldn't be flushed yet: ${err instanceof Error ? err.message : String(err)}`); }
    } finally {
      closeSync(fd);
    }
  }

  /** Writes the log again with only its records: each good line as it was, a placeholder for each lost one. Throws only when the new file isn't in
   *  its place, and leaves nothing of it then. */
  #rewrite(ends: number[], lost: ReadonlyMap<number, number>): void {
    const tmp = `${this.path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    const offsets: number[] = [];
    let size = 0;
    const out = openSync(tmp, "wx", 0o600);
    try {
      for (let seq = 0; seq < this.#offsets.length; seq++) {
        const lostTs = lost.get(seq);
        const line = lostTs !== undefined
          ? Buffer.from(`${JSON.stringify(this.#placeholder(seq, lostTs))}\n`, "utf8")
          : this.#bytes(this.#offsets[seq]!, ends[seq]! + 1);
        offsets.push(size);
        appendLine(out, line, size);
        size += line.length;
      }
      syncFile(out);
    } catch (err) {
      closeSync(out);
      this.#drop(tmp);
      throw err;
    }
    closeSync(out);
    try {
      repairIo.rename(tmp, this.path);
    } catch (err) {
      this.#drop(tmp);
      throw err;
    }
    this.#offsets = offsets;
    this.#size = size;
    // In its place already, so this is no failed repair: the folder is flushed again with the next record that must last.
    try { repairIo.flushFolder(dirname(this.path)); } catch (err) {
      this.#newFolders = true;
      this.#warn(`session ${this.#sessionId}: the folder of its repaired log couldn't be flushed yet: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Cuts the log back to its first `to` records, flushed to the drive (a fork set aside, `DurableSessionHost.setAside`).
   *  What was cut is the caller's to keep first. */
  cut(to: number): void {
    if (!this.#loaded) throw new Error(`session ${this.#sessionId}: its log is cut before it was loaded`);
    if (to < 0 || to > this.#offsets.length) throw new Error(`session ${this.#sessionId}: can't cut its log to ${to} records (it holds ${this.#offsets.length})`);
    if (to === this.#offsets.length) return;
    this.#repairFirst();
    const size = this.#offsets[to]!;
    const fd = openSync(this.path, "r+");
    try {
      ftruncateSync(fd, size);
      syncFile(fd);
    } finally {
      closeSync(fd);
    }
    this.#offsets.length = to;
    this.#size = size;
    this.#unflushed = this.#unflushed.filter((seq) => seq < to);
    for (const seq of [...this.#recent.keys()]) if (seq >= to) this.#recent.delete(seq);
  }

  /** Appends one record, whose `seq` must be the log's length: it is in the file when this returns. `durable` has it flushed to the drive
   *  too, beside the main thread: `told` passes it once it is. */
  append(record: SessionRecord, opts: { durable: boolean }): void {
    if (!this.#loaded) throw new Error(`session ${this.#sessionId}: its log is appended to before it was loaded`);
    if (this.#broken !== undefined) throw new Error(`session ${this.#sessionId}: its log takes no more records: ${this.#broken}`);
    if (record.seq !== this.#offsets.length) throw new Error(`session ${this.#sessionId}: record ${record.seq} out of order (the log holds ${this.#offsets.length})`);
    const line = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
    if (line.length > MAX_RECORD_BYTES) throw new RecordTooLargeError(line.length, record.seq);
    this.#repairFirst();
    const creating = !this.#exists;
    if (creating) mkdirSync(dirname(this.path), { recursive: true });
    // One the next flush has open already takes this line too.
    const fd = this.#fd ?? openSync(this.path, constants.O_WRONLY | constants.O_CREAT, 0o600);
    const flush = opts.durable || creating;
    try {
      appendLine(fd, line, this.#size);
    } catch (err) {
      if (this.#fd === undefined) closeSync(fd);
      throw err;
    }
    if (creating) this.#exists = this.#newFolders = true;
    if (flush) this.#unflushed.push(record.seq);
    this.#offsets.push(this.#size);
    this.#size += line.length;
    this.#remember(record);
    this.#finishSoon(fd, flush);
  }

  /** Even a close without a flush can take seconds on Windows. The same
   *  queue keeps at most one handle being closed and one being written. */
  #finishSoon(fd: number, flush: boolean): void {
    this.#fd = fd;
    this.#needsFlush ||= flush;
    if (this.#flushing) return;
    this.#flushing = true;
    const going = this.#flush();
    underWay.add(going);
    void going.finally(() => underWay.delete(going));
  }

  async #flush(): Promise<void> {
    await Promise.resolve(); // what this step of the engine still writes goes with it
    while (this.#fd !== undefined) {
      const fd = this.#fd;
      this.#fd = undefined;
      if (!this.#needsFlush) {
        await closeLater(fd, err => this.#warn(`session ${this.#sessionId}: closing its log failed: ${err.message}`));
        continue;
      }
      this.#needsFlush = false;
      const upTo = this.#offsets.length;
      const folders = this.#newFolders;
      this.#newFolders = false;
      let failed: FlushError | undefined;
      try {
        await flushOf(fd, this.path);
        if (folders) for (const dir of [dirname(this.path), dirname(dirname(this.path))]) await fsWriteIo.flush!(dir, "folder");
      } catch (err) {
        failed = new FlushError(`the drive didn't confirm the write: ${err instanceof Error ? err.message : String(err)}`);
      }
      await closeLater(fd);
      if (failed !== undefined) {
        this.#broken = failed.message;
        this.#forgetFrom(this.told);
        if (this.#fd !== undefined) { const open = this.#fd; this.#fd = undefined; await closeLater(open); }
      } else while (this.#unflushed.length > 0 && this.#unflushed[0]! < upTo) this.#unflushed.shift();
      this.flushed?.(failed); // (what this writes goes in the next round)
    }
    this.#flushing = false;
  }

  /** Lets go of the records from `seq` on, which nobody was told of: what the file holds of them is the next load's to say. */
  #forgetFrom(seq: number): void {
    this.#unflushed = [];
    if (seq >= this.#offsets.length) return;
    this.#size = this.#offsets[seq]!;
    this.#offsets.length = seq;
    for (const s of [...this.#recent.keys()]) if (s >= seq) this.#recent.delete(s);
  }

  /** Records `from` up to (not including) `to`, in order. */
  read(from: number, to: number = this.#offsets.length): SessionRecord[] {
    const lo = Math.max(0, from);
    const hi = Math.min(to, this.#offsets.length);
    if (lo >= hi) return [];
    const out: SessionRecord[] = [];
    let seq = lo;
    while (seq < hi) {
      const known = this.#recent.get(seq);
      if (known !== undefined) {
        out.push(structuredClone(known));
        seq++;
        continue;
      }
      // A window of records with nothing cached among them, up to READ_WINDOW_BYTES.
      let last = seq;
      const startByte = this.#offsets[seq]!;
      while (last + 1 < hi && !this.#recent.has(last + 1) && this.#endOf(last + 1) - startByte <= READ_WINDOW_BYTES) last++;
      const buf = this.#bytes(startByte, this.#endOf(last));
      for (let s = seq; s <= last; s++) {
        const at = this.#offsets[s]! - startByte;
        const nl = buf.indexOf(10, at);
        const lostTs = this.#lost.get(s);
        const record = lostTs !== undefined ? this.#placeholder(s, lostTs) : JSON.parse(buf.subarray(at, nl < 0 ? buf.length : nl).toString("utf8")) as SessionRecord;
        // A restart can ask for tens of thousands of records. Only the last window can
        // stay in the cache. #remember takes its own copy, so this fresh parse belongs
        // to the caller, even when it changes a nested field.
        if (s >= hi - RECENT_RECORDS) this.#remember(record);
        out.push(record);
      }
      seq = last + 1;
    }
    return out;
  }

  /** Where record `seq`'s line ends: the next record's start, or the file's good end. */
  #endOf(seq: number): number {
    return seq + 1 < this.#offsets.length ? this.#offsets[seq + 1]! : this.#size;
  }

  #bytes(start: number, end: number): Buffer {
    const buf = Buffer.alloc(end - start);
    const fd = openSync(this.path, "r");
    try {
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, start + got);
        if (n <= 0) throw new Error(`session ${this.#sessionId}: its log ended early`);
        got += n;
      }
    } finally {
      closeSync(fd);
    }
    return buf;
  }

  #remember(record: SessionRecord): void {
    this.#recent.delete(record.seq);
    this.#recent.set(record.seq, structuredClone(record));
    while (this.#recent.size > RECENT_RECORDS) {
      const oldest = this.#recent.keys().next().value as number;
      this.#recent.delete(oldest);
    }
  }

  #parse(line: Buffer): SessionRecord | undefined {
    let text = line.toString("utf8");
    if (text.endsWith("\r")) text = text.slice(0, -1);
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const r = value as Partial<SessionRecord>;
    if (!Number.isSafeInteger(r.seq) || r.sessionId !== this.#sessionId || typeof r.type !== "string" || typeof r.ts !== "number") return undefined;
    // What every reader of these takes for granted. Any other kind of record, a later MOSS's too, is as it is.
    const { event, input } = value as { event?: { type?: unknown } | null; input?: { from?: unknown } | null };
    if (r.type === "driver" && typeof event?.type !== "string") return undefined;
    if (r.type === "input" && typeof input?.from !== "string") return undefined;
    return value as SessionRecord;
  }
}

/** The longest a string field stays in a record that would be over the cap. */
const SHRUNK_STRING_CHARS = 64 * 1024;

/** A record's body cut to fit `MAX_RECORD_BYTES`: its long strings shortened (marked `…`, and `truncated: true` on the
 *  body or its event), or, if that isn't enough, a runtime event reduced to its type. Undefined when it fits. */
export function shrinkRecord<T extends { type: string }>(body: T, bytes: number): T | undefined {
  if (bytes <= MAX_RECORD_BYTES) return undefined;
  const cut = (v: unknown): unknown => {
    if (typeof v === "string") return v.length > SHRUNK_STRING_CHARS ? `${v.slice(0, SHRUNK_STRING_CHARS)}…` : v;
    if (Array.isArray(v)) return v.map(cut);
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)]));
    return v;
  };
  const shrunk = cut(body) as T & { event?: { type: string; [k: string]: unknown }; truncated?: boolean };
  if (shrunk.type === "driver" && shrunk.event !== undefined) shrunk.event = { ...shrunk.event, truncated: true };
  else shrunk.truncated = true;
  if (Buffer.byteLength(JSON.stringify(shrunk)) + 512 <= MAX_RECORD_BYTES) return shrunk;
  if (shrunk.type === "driver" && shrunk.event !== undefined) return { ...shrunk, event: { type: shrunk.event.type, truncated: true } };
  throw new Error(`a ${body.type} record of ${bytes} bytes can't be cut to fit the log`);
}
