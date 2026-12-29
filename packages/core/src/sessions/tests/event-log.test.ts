// The event log (../event-log.ts): appends land at the log's known end and only after a load; a failed write is cut
// back off, and a failed flush makes the log read-only; a bad line in the middle is a lost record, not the end of the
// log; a line over the cap is never held whole; a long field is cut to fit.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { closeSync, constants, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRecord } from "../../contracts/session-host";
import { fsWriteIo } from "../../file-writes";
import { appendLine, FlushError, logFlushForTests, logFlushesForTests, LOST_EVENT_TYPE, MAX_RECORD_BYTES, repairIo, SessionLogFile, shrinkRecord, type AppendIo } from "../event-log";

const dirs: string[] = [];
const realRepairIo = { ...repairIo };
afterEach(() => {
  logFlushForTests();
  Object.assign(repairIo, realRepairIo);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function logPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-d-log-"));
  dirs.push(dir);
  return join(dir, "b_alpha.ndjson");
}

const record = (seq: number, text = `m${seq}`): SessionRecord =>
  ({ type: "driver", event: { type: "assistant_message", text }, seq, sessionId: "b_alpha", ts: 1_000 + seq }) as SessionRecord;
const line = (seq: number) => `${JSON.stringify(record(seq))}\n`;

function loaded(path: string, warnings: string[] = []): { log: SessionLogFile; seqs: number[]; result: ReturnType<SessionLogFile["load"]> } {
  const log = new SessionLogFile(path, "b_alpha", (m) => warnings.push(m));
  const seqs: number[] = [];
  const result = log.load((r) => seqs.push(r.seq));
  return { log, seqs, result };
}

/** The real calls, except that a write stops half way and then fails (a full disk). */
function failing(how: "write" | "write-and-cut"): AppendIo {
  let writes = 0;
  return {
    writeSync: (fd, buffer, offset, length, position) => {
      if (writes++ > 0) throw new Error("ENOSPC: no space left on device");
      return writeSync(fd, buffer, offset, Math.ceil(length / 2), position);
    },
    ftruncateSync: (fd, length) => {
      if (how === "write-and-cut") throw new Error("EIO: can't cut either");
      ftruncateSync(fd, length);
    },
  };
}

test("a long read and overlapping pages each own their records, including nested fields on cache hits", () => {
  const path = logPath();
  const count = 1_200;
  const original = Array.from({ length: count }, (_, n) => JSON.stringify({
    ...record(n), event: { type: "tool_result", detail: { n } },
  }) + "\n").join("");
  writeFileSync(path, original);
  const { log } = loaded(path);
  const detail = (r: SessionRecord) => {
    if (r.type !== "driver") throw new Error("expected a result");
    return r.event.detail as { n: number };
  };
  const whole = log.read(0);
  expect(whole.map(r => detail(r).n)).toEqual(Array.from({ length: count }, (_, n) => n));
  for (const r of whole) detail(r).n = -1;
  const page = log.read(650, 720);
  expect(page.every(r => detail(r).n === r.seq)).toBe(true);
  for (const r of page) detail(r).n = -2;
  expect(log.read(0).every(r => detail(r).n === r.seq)).toBe(true);
  expect(readFileSync(path, "utf8")).toBe(original);
});

describe("appending", () => {
  test("a log takes records only once it was loaded, so a new session never writes after an old log's lines", () => {
    const path = logPath();
    writeFileSync(path, line(0) + line(1));
    const log = new SessionLogFile(path, "b_alpha");
    expect(() => log.append(record(0), { durable: true })).toThrow("before it was loaded");
    log.load();
    log.append(record(2), { durable: true });
    expect(loaded(path).seqs).toEqual([0, 1, 2]);
  });

  test("a write that fails part way is cut back off; if even that fails, the next record overwrites it", () => {
    const path = logPath();
    const log = loaded(path).log;
    log.append(record(0), { durable: true });
    const good = readFileSync(path);
    for (const how of ["write", "write-and-cut"] as const) {
      const fd = openSync(path, constants.O_WRONLY);
      try {
        expect(() => appendLine(fd, Buffer.from(line(1)), good.length, failing(how))).toThrow("ENOSPC");
      } finally {
        closeSync(fd);
      }
      if (how === "write") expect(readFileSync(path).equals(good)).toBe(true);
    }
    // The half record the failed cut left is written over at the log's known end.
    log.append(record(1), { durable: true });
    log.append(record(2), { durable: false });
    const warnings: string[] = [];
    const again = loaded(path, warnings);
    expect(again.seqs).toEqual([0, 1, 2]);
    expect(again.result.repaired).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  /** Each flush waits until the test ends it. */
  const heldFlushes = () => {
    const waiting: PromiseWithResolvers<void>[] = [];
    logFlushForTests(() => { const p = Promise.withResolvers<void>(); waiting.push(p); return p.promise; });
    return waiting;
  };
  const until = async (what: () => boolean) => { for (let n = 0; !what(); n++) { if (n > 2_000) throw new Error("timed out"); await Bun.sleep(1); } };

  test("a driver batch is readable at once, closes off the loop and still flushes if a durable record joins it", async () => {
    const path = logPath();
    writeFileSync(path, line(0));
    const log = loaded(path).log;
    let heard = 0;
    log.flushed = () => { heard++; };
    log.append(record(1), { durable: false });
    log.append(record(2), { durable: false });
    const closing = logFlushesForTests();
    expect(closing).toBeDefined();
    expect([log.told, loaded(path).seqs]).toEqual([3, [0, 1, 2]]);
    await closing;
    expect(heard).toBe(0);
    const flushes = heldFlushes();
    log.append(record(3), { durable: false });
    log.append(record(4), { durable: true });
    log.append(record(5), { durable: false });
    await until(() => flushes.length === 1);
    expect([log.told, loaded(path).seqs]).toEqual([4, [0, 1, 2, 3, 4, 5]]);
    flushes[0]!.resolve();
    await until(() => heard === 1);
    expect(log.told).toBe(6);
  });

  test("a record is in the file at once and told of once it is flushed; one flush carries all that was written before it began", async () => {
    const path = logPath();
    const log = loaded(path).log, flushes = heldFlushes();
    let heard = 0;
    log.flushed = () => { heard++; };
    log.append(record(0), { durable: true });
    log.append(record(1), { durable: false });
    log.append(record(2), { durable: true });
    expect([log.length, log.told, loaded(path).seqs]).toEqual([3, 0, [0, 1, 2]]);
    await until(() => flushes.length === 1);
    // Written after that flush began: the next one's.
    log.append(record(3), { durable: true });
    flushes[0]!.resolve();
    await until(() => heard === 1);
    expect(log.told).toBe(3);
    await until(() => flushes.length === 2);
    log.append(record(4), { durable: false });
    flushes[1]!.resolve();
    await until(() => heard === 2);
    expect(log.told).toBe(5);
    // Nothing waits for a record that needs no flush.
    log.append(record(5), { durable: false });
    expect(log.told).toBe(6);
  });

  test("a failed flush makes the log read-only for the rest of the process; it holds only what was told of", async () => {
    const path = logPath();
    const log = loaded(path).log;
    log.append(record(0), { durable: true });
    await until(() => log.told === 1);
    logFlushForTests(async () => { throw new Error("EIO: i/o error"); });
    const heard: unknown[] = [];
    log.flushed = (err) => heard.push(err);
    log.append(record(1), { durable: true });
    log.append(record(2), { durable: false });
    await until(() => heard.length === 1);
    expect(heard[0]).toBeInstanceOf(FlushError);
    expect([log.length, log.told]).toEqual([1, 1]);
    expect(log.read(0).map((r) => r.seq)).toEqual([0]);
    expect(() => log.append(record(1), { durable: false })).toThrow("takes no more records");
  });

  test("a record over the cap is refused, and the host's cut makes it fit", () => {
    const path = logPath();
    const log = loaded(path).log;
    const big = record(0, "x".repeat(MAX_RECORD_BYTES));
    expect(() => log.append(big, { durable: false })).toThrow(`over ${MAX_RECORD_BYTES}`);
    const bytes = Buffer.byteLength(JSON.stringify(big)) + 1;
    const cut = shrinkRecord(big, bytes)!;
    expect(cut).toMatchObject({ type: "driver", event: { type: "assistant_message", truncated: true } });
    expect((cut as unknown as { event: { text: string } }).event.text.length).toBe(64 * 1024 + 1);
    log.append(cut, { durable: false });
    expect(loaded(path).seqs).toEqual([0]);
    expect(shrinkRecord(record(1), 100)).toBeUndefined();
  });
});

describe("loading", () => {
  test("a bad line in the middle is a lost record: the log goes on, and is rewritten once with a placeholder", () => {
    const path = logPath();
    const lines = Array.from({ length: 1_000 }, (_, i) => line(i));
    lines[10] = `${lines[10]!.slice(0, 20)}\u0000garbage\n`;
    writeFileSync(path, lines.join(""));
    const warnings: string[] = [];
    const first = loaded(path, warnings);
    expect(first.result).toEqual({ records: 1_000, lost: 1 });
    expect(first.seqs).toHaveLength(999);
    expect(first.log.read(9, 12).map((r) => (r.type === "driver" ? r.event.type : r.type))).toEqual(["assistant_message", LOST_EVENT_TYPE, "assistant_message"]);
    expect(first.log.read(10, 11)[0]).toMatchObject({ seq: 10, ts: 1_009 });
    expect(warnings.join("\n")).toContain("1 unreadable record(s) in the middle");
    expect(readdirSync(join(path, "..")).filter((f) => f.includes(".corrupt-"))).toHaveLength(1);
    // The rewrite settles it: the next load is clean, and the log takes the next record.
    first.log.append(record(1_000), { durable: true });
    const later: string[] = [];
    const second = loaded(path, later);
    expect(second.result).toEqual({ records: 1_001 });
    expect(later).toEqual([]);
  });

  test("damage over several records, their newlines too, loses those alone: what comes after them stays", () => {
    const path = logPath();
    const whole = Buffer.from(Array.from({ length: 40 }, (_, i) => line(i)).join(""), "utf8");
    const from = whole.indexOf('"seq":10,') - 20, to = whole.indexOf('"seq":14,');
    whole.fill(0, from, to);
    writeFileSync(path, whole);
    const { log, seqs, result } = loaded(path);
    expect(result).toEqual({ records: 40, lost: 5 });
    expect(seqs).toEqual([...Array.from({ length: 10 }, (_, n) => n), ...Array.from({ length: 25 }, (_, n) => n + 15)]);
    expect(log.read(0).map((r) => r.seq)).toEqual(Array.from({ length: 40 }, (_, n) => n));
    log.append(record(40), { durable: false });
    expect(loaded(path).result).toEqual({ records: 41 });
  });

  test("a line that says it is a message or an event and holds none is a lost record", () => {
    const path = logPath();
    const bare = (type: string, seq: number) => `${JSON.stringify({ type, seq, sessionId: "b_alpha", ts: 1 })}\n`;
    writeFileSync(path, line(0) + bare("driver", 1) + bare("input", 2) + bare("a_later_kind", 3) + line(4));
    const { seqs, result } = loaded(path);
    expect(seqs).toEqual([0, 3, 4]);
    expect(result).toEqual({ records: 5, lost: 2 });
  });

  test("a line that was no record at all is dropped from the middle; bad lines at the end are cut", () => {
    const path = logPath();
    writeFileSync(path, line(0) + "{not a record}\n" + line(1) + line(2) + "bad\n" + "worse\n");
    const warnings: string[] = [];
    const { seqs, result } = loaded(path, warnings);
    expect(seqs).toEqual([0, 1, 2]);
    expect(result).toEqual({ records: 3, repaired: "corrupt" });
    expect(readFileSync(path, "utf8")).toBe(line(0) + line(1) + line(2));
    expect(warnings.join("\n")).toContain("1 line(s) in the middle that were no record");
  });

  test("a line longer than any record is never held whole: it is lost, and loading costs no more than the cap", () => {
    const path = logPath();
    const huge = `{"type":"driver","event":{"type":"tool_result","text":"${"y".repeat(3 * MAX_RECORD_BYTES)}"},"seq":1,"sessionId":"b_alpha","ts":1}\n`;
    writeFileSync(path, line(0) + huge + line(2));
    const before = process.memoryUsage().rss;
    const { seqs, result, log } = loaded(path);
    expect(process.memoryUsage().rss - before).toBeLessThan(6 * MAX_RECORD_BYTES);
    expect(seqs).toEqual([0, 2]);
    expect(result).toEqual({ records: 3, lost: 1 });
    expect(log.read(1, 2)[0]).toMatchObject({ type: "driver", event: { type: LOST_EVENT_TYPE } });
  });

  test("a torn last line is dropped without a copy", () => {
    const path = logPath();
    writeFileSync(path, line(0) + line(1).slice(0, 15));
    const warnings: string[] = [];
    expect(loaded(path, warnings).result).toEqual({ records: 1, repaired: "torn-tail" });
    expect(readdirSync(join(path, "..")).some((f) => f.includes(".corrupt-"))).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(line(0));
  });

  test("a log whose repair can't be written now is read all the same, and repaired before the next record", () => {
    for (const damaged of [line(0) + "not a record\n" + line(2), line(0) + line(1) + "not a record\n"]) {
      const path = logPath();
      writeFileSync(path, damaged);
      const now = spyOn(Date, "now").mockReturnValue(5_000);
      try {
        // No copy can be made under that name: a folder has it.
        mkdirSync(`${path}.corrupt-5000`);
        const warnings: string[] = [];
        const { log } = loaded(path, warnings);
        const held = log.length;
        expect(log.read(0).map((r) => r.seq)).toEqual(Array.from({ length: held }, (_, n) => n));
        expect(warnings.join("\n")).toContain("couldn't be repaired now");
        expect(() => log.append(record(held), { durable: false })).toThrow();
        expect(readFileSync(path, "utf8")).toBe(damaged);
        rmSync(`${path}.corrupt-5000`, { recursive: true });
        log.append(record(held), { durable: false });
        expect(readFileSync(`${path}.corrupt-5000`, "utf8")).toBe(damaged);
        const again: string[] = [];
        expect(loaded(path, again).result).toEqual({ records: held + 1 });
        expect(again).toEqual([]);
      } finally {
        now.mockRestore();
      }
    }
  });

  /** What lies beside the log: the copies of what it was, and a repair's own files. */
  const beside = (path: string) => readdirSync(join(path, "..")).filter((f) => f !== "b_alpha.ndjson");
  const damaged = line(0) + "not a record\n" + line(2) + line(3);

  test("a repair whose folder can't be flushed is done: the log reads and goes on, and its copy stays", () => {
    const path = logPath();
    writeFileSync(path, damaged);
    let flushes = 0;
    repairIo.flushFolder = () => { flushes++; throw new Error("EIO: i/o error, fsync"); };
    const { log } = loaded(path);
    expect(log.read(0).map((r) => r.seq)).toEqual([0, 1, 2, 3]);
    log.append(record(4), { durable: false });
    log.append(record(5), { durable: false });
    expect(flushes).toBe(1);
    expect(log.read(0).map((r) => r.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(beside(path)).toEqual([expect.stringContaining(".corrupt-")]);
    expect(readFileSync(join(path, "..", beside(path)[0]!), "utf8")).toBe(damaged);
    const again: string[] = [];
    expect(loaded(path, again).result).toEqual({ records: 6 });
    expect(again).toEqual([]);
  });

  test("the folder a repair couldn't flush is flushed with the next record that must last", async () => {
    const path = logPath();
    writeFileSync(path, damaged);
    repairIo.flushFolder = () => { throw new Error("EIO: i/o error, fsync"); };
    const flush = fsWriteIo.flush!, folders: string[] = [];
    fsWriteIo.flush = async (at, kind) => { if (kind === "folder") folders.push(at); await flush(at, kind); };
    try {
      const { log } = loaded(path);
      log.append(record(4), { durable: true });
      await logFlushesForTests();
      expect(log.told).toBe(5);
      expect(folders).toContain(join(path, ".."));
    } finally { fsWriteIo.flush = flush; }
  });

  test("a repair that keeps failing leaves the log as it is and no files beside it", () => {
    for (const [text, call] of [[damaged, "rename"], [line(0) + line(1) + "not a record\n", "cut"]] as const) {
      const path = logPath();
      writeFileSync(path, text);
      repairIo[call] = () => { throw new Error("EACCES: permission denied"); };
      const { log } = loaded(path);
      const held = log.length;
      expect(log.read(0).map((r) => r.seq)).toEqual(Array.from({ length: held }, (_, n) => n));
      for (let i = 0; i < 3; i++) expect(() => log.append(record(held), { durable: false })).toThrow("EACCES");
      expect(beside(path)).toEqual([]);
      expect(readFileSync(path, "utf8")).toBe(text);
      Object.assign(repairIo, realRepairIo);
      log.append(record(held), { durable: false });
      expect(loaded(path).result).toEqual({ records: held + 1 });
      expect(beside(path)).toEqual([expect.stringContaining(".corrupt-")]);
    }
  });

  test("bad lines cut from the end stay cut, and their copy stays, though the cut couldn't be flushed", () => {
    const path = logPath(), text = line(0) + line(1) + "not a record\n";
    writeFileSync(path, text);
    repairIo.flushFile = () => { throw new Error("EIO: i/o error, fsync"); };
    const { log } = loaded(path);
    log.append(record(2), { durable: false });
    log.append(record(3), { durable: false });
    expect(beside(path).map((f) => readFileSync(join(path, "..", f), "utf8"))).toEqual([text]);
    expect(loaded(path).result).toEqual({ records: 4 });
  });
});
