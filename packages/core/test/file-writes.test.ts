// The engine's queued whole-file writes (src/file-writes.ts): a write that fails is kept, served and tried again, and the
// callers waiting on it get its error.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileLanded, fileWritesSettled, queuedText, queueFileWrite, RETRY_DELAYS_MS, type FileWriteIo } from "../src/file-writes";

const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "moss-file-writes-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** node:fs/promises with a disk that is full while `full.on` is true: each write fails with ENOSPC. */
function fullDiskIo() {
  const full = { on: true, writes: 0 };
  const io: FileWriteIo = {
    mkdir: (d) => mkdir(d, { recursive: true }),
    writeFile: async (f, text, mode) => {
      full.writes++;
      if (full.on) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      await writeFile(f, text, { mode: mode ?? 0o600 });
    },
    rename: (a, b) => rename(a, b),
    remove: (f) => rm(f, { force: true }),
  };
  return { io, full };
}

describe("queued file writes", () => {
  test("a full disk loses nothing: the write's caller gets ENOSPC, reads keep the text, and it lands on the next write once there is room", async () => {
    const dir = temp();
    const file = join(dir, "record.json");
    const { io, full } = fullDiskIo();
    const lines: string[] = [];
    let landed = 0;
    const first = queueFileWrite(file, "one", { io, log: (l) => lines.push(l), what: "a test record", landed: () => landed++ });
    const err = await first.then(() => undefined, (e: unknown) => e as NodeJS.ErrnoException);
    expect(err?.code).toBe("ENOSPC");
    // Kept: served to reads, not on disk, and the log names the file and the code.
    expect(queuedText(file)?.text).toBe("one");
    expect(existsSync(file)).toBe(false);
    expect(lines.some((l) => l.includes(file) && l.includes("ENOSPC"))).toBe(true);
    expect(landed).toBe(0);
    // Room again: the next write to the file tries at once and lands, carrying the first one's `landed`.
    full.on = false;
    await queueFileWrite(file, "two", { io, log: (l) => lines.push(l), what: "a test record" });
    expect(readFileSync(file, "utf8")).toBe("two");
    expect(queuedText(file)).toBeUndefined();
    expect(landed).toBe(1);
    expect(lines.at(-1)).toContain("after 1 failed try");
    // No temporary file is left from the failed try.
    expect(readdirSync(dir)).toEqual(["record.json"]);
  });

  test("a failed write is tried again on its own after a second, and lands once there is room", async () => {
    expect(RETRY_DELAYS_MS).toEqual([1_000, 5_000, 30_000]);
    const file = join(temp(), "record.json");
    const { io, full } = fullDiskIo();
    await queueFileWrite(file, "kept", { io, log: () => undefined }).catch(() => undefined);
    full.on = false;
    const started = Date.now();
    await fileLanded(file).catch(() => undefined);
    // `fileLanded` tries a waiting file at once; the timer alone is the next row's.
    expect(readFileSync(file, "utf8")).toBe("kept");
    expect(Date.now() - started).toBeLessThan(900);
  });

  test("the retry timer lands a kept write with no other write to the file", async () => {
    const file = join(temp(), "record.json");
    const { io, full } = fullDiskIo();
    await queueFileWrite(file, "by the timer", { io, log: () => undefined }).catch(() => undefined);
    const tries = full.writes;
    full.on = false;
    await Bun.sleep(RETRY_DELAYS_MS[0]! + 300);
    expect(full.writes).toBe(tries + 1);
    expect(readFileSync(file, "utf8")).toBe("by the timer");
    expect(queuedText(file)).toBeUndefined();
  });

  test("the engine's stop doesn't wait on a disk that stays full: one more try, then it resolves", async () => {
    const file = join(temp(), "record.json");
    const { io, full } = fullDiskIo();
    await queueFileWrite(file, "never", { io, log: () => undefined }).catch(() => undefined);
    const tries = full.writes;
    await fileWritesSettled();
    expect(full.writes).toBe(tries + 1);
    expect(queuedText(file)?.text).toBe("never");
    // Room again (so the queue ends for the rows after this one).
    full.on = false;
    await fileLanded(file);
    expect(readFileSync(file, "utf8")).toBe("never");
  });

  test("a write whose folder went away is kept and served, never tried again by the timer, and lands on the next write", async () => {
    const file = join(temp(), "record.json");
    let gone = true;
    let tries = 0;
    const io: FileWriteIo = {
      mkdir: (d) => mkdir(d, { recursive: true }),
      writeFile: async (f, text) => {
        tries++;
        if (gone) throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
        await writeFile(f, text);
      },
      rename: (a, b) => rename(a, b),
      remove: (f) => rm(f, { force: true }),
    };
    await queueFileWrite(file, "parked", { io, log: () => undefined }).catch(() => undefined);
    await Bun.sleep(RETRY_DELAYS_MS[0]! + 300);
    expect(tries).toBe(1);
    expect(queuedText(file)?.text).toBe("parked");
    // The engine's stop doesn't try it either.
    await fileWritesSettled();
    expect(tries).toBe(1);
    gone = false;
    await queueFileWrite(file, "next", { io, log: () => undefined });
    expect(readFileSync(file, "utf8")).toBe("next");
  });

  test("a newer write that comes while one fails supersedes it, and the failed one's caller still gets its error", async () => {
    const file = join(temp(), "record.json");
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let calls = 0;
    const io: FileWriteIo = {
      mkdir: (d) => mkdir(d, { recursive: true }),
      writeFile: async (f, text) => {
        if (calls++ === 0) {
          await held;
          throw Object.assign(new Error("EIO"), { code: "EIO" });
        }
        await writeFile(f, text);
      },
      rename: (a, b) => rename(a, b),
      remove: (f) => rm(f, { force: true }),
    };
    const a = queueFileWrite(file, "a", { io, log: () => undefined });
    const b = queueFileWrite(file, "b", { io, log: () => undefined });
    expect(queuedText(file)?.text).toBe("b");
    release();
    expect(await a.then(() => "landed", (e: NodeJS.ErrnoException) => e.code)).toBe("EIO");
    await b;
    expect(readFileSync(file, "utf8")).toBe("b");
  });
});
