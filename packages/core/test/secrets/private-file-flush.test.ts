import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { drainPrivateWrites, privateWritesInFlight, setWindowsAclForTests, withSecretsLock, writePrivateFile, type PrivateFileDeps } from "../../src/secrets/private-file";

// The flushes of a secret's write do not hold the engine's event loop: a slow disk (an fsync that waits on the
// journal for seconds) leaves timers, sockets and hellos running while the write waits. What a unit row can show:
// with a flush made slow by the `beforeFlush` seam, a timer on the loop still fires before the write returns, and the
// durable order holds: data flushed, then the rename, then the rename's folder flush (on Windows the renamed file's
// flush) before the write returns. Throwaway folders only.

const home = () => mkdtempSync(join(tmpdir(), "moss-pff-"));
const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("a write's flushes leave the event loop running", () => {
  test("a timer on the loop fires while a secret is being written", async () => {
    const h = home();
    const target = join(h, "x.bin");
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    try {
      const started = Date.now();
      await writePrivateFile(target, "data", { beforeFlush: () => nap(300) });
      // Two slow flushes (the file, then its folder; on Windows the renamed file's flush alone): the loop ran through them.
      expect(Date.now() - started).toBeGreaterThanOrEqual(280);
      expect(ticks).toBeGreaterThanOrEqual(8);
    } finally { clearInterval(timer); }
    expect(readFileSync(target, "utf8")).toBe("data");
  });

  test("a timer fires during each flush of a write whose temporary file is in another folder", async () => {
    const h = home();
    const target = join(h, "x.bin");
    const flushes: number[] = [];
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 10);
    try {
      await writePrivateFile(target, "data", {
        tmpDir: join(h, "run"),
        beforeFlush: async () => { const before = ticks; await nap(120); flushes.push(ticks - before); },
      });
    } finally { clearInterval(timer); }
    expect(flushes.length).toBeGreaterThanOrEqual(2);
    for (const n of flushes) expect(n).toBeGreaterThanOrEqual(5);
  });

  test("the data is flushed before the rename, and the rename's flush is done before the write returns", async () => {
    const h = home();
    const target = join(h, "x.bin");
    const run = join(h, "run");
    const events: string[] = [];
    const where = (p: string) => (p === target ? "target" : p === h ? "target-folder" : p === run ? "temp-folder" : "temp");
    const deps: PrivateFileDeps = {
      tmpDir: run,
      step: (n) => events.push(n),
      beforeFlush: async (kind, path) => { events.push(`flush ${kind} ${where(path)} begins`); await nap(40); events.push(`flush ${kind} ${where(path)} ends`); },
    };
    await writePrivateFile(target, "data", deps);
    events.push("returned");
    const flushOfTheRename = process.platform === "win32"
      ? ["flush file target begins", "flush file target ends"]
      : ["flush folder target-folder begins", "flush folder target-folder ends", "flush folder temp-folder begins", "flush folder temp-folder ends"];
    expect(events).toEqual([
      "created", "locked", "written",
      "flush file temp begins", "flush file temp ends", "file-flushed",
      "renamed", ...flushOfTheRename, "rename-flushed",
      "returned",
    ]);
    expect(readFileSync(target, "utf8")).toBe("data");
  });

  test("on Windows the renamed file is flushed after the rename and no folder is", async () => {
    setWindowsAclForTests(async () => {});
    try {
      const h = home();
      const target = join(h, "x.bin");
      const events: string[] = [];
      await writePrivateFile(target, "data", {
        platform: "win32",
        step: (n) => events.push(n),
        beforeFlush: async (kind, path) => { events.push(`flush ${kind} ${path === target ? "target" : "temp"} begins`); await nap(30); events.push(`flush ${kind} ${path === target ? "target" : "temp"} ends`); },
      });
      expect(events).toEqual([
        "created", "locked", "written",
        "flush file temp begins", "flush file temp ends", "file-flushed",
        "renamed", "flush file target begins", "flush file target ends", "rename-flushed",
      ]);
    } finally { setWindowsAclForTests(undefined); }
  });
});

describe("a flush that fails", () => {
  test("a folder that has no flush (EINVAL) is let go and the write completes", async () => {
    const h = home();
    const target = join(h, "x.bin");
    await writePrivateFile(target, "data", {
      beforeFlush: (kind) => { if (kind === "folder") throw Object.assign(new Error("not supported"), { code: "EINVAL" }); },
    });
    expect(readFileSync(target, "utf8")).toBe("data");
  });

  test("any other failure of a flush reaches the caller, the old file stays and no half-made copy is left", async () => {
    const h = home();
    const target = join(h, "x.bin");
    writeFileSync(target, "old");
    const run = join(h, "run");
    await expect(writePrivateFile(target, "new", {
      tmpDir: run,
      beforeFlush: (kind) => { if (kind === "file") throw Object.assign(new Error("disk error"), { code: "EIO" }); },
    })).rejects.toThrow("disk error");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(existsSync(run) ? readdirSync(run) : []).toEqual([]);
    expect(readdirSync(dirname(target)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("the secrets module's flushes", () => {
  test("none is the synchronous kind: the write, the rename and the sealed key's flush all wait on the disk off the loop", () => {
    const here = import.meta.dir;
    const file = readFileSync(join(here, "../../src/secrets/private-file.ts"), "utf8");
    const store = readFileSync(join(here, "../../src/secrets/moss-secret-store.ts"), "utf8");
    expect(file).not.toContain("fsyncSync");
    expect(store).toContain("await flushFile(");
    const calls = store.split("\n").filter((l) => l.includes("flushFile(") && !l.includes("import"));
    expect(calls.length).toBeGreaterThan(0);
    for (const l of calls) expect(l).toContain("await flushFile(");
  });
});

describe("a stop waits for the writes under way", () => {
  test("with nothing under way the drain answers at once, with no wait", () => {
    expect(privateWritesInFlight()).toBe(0);
    expect(drainPrivateWrites(1000)).toBeUndefined();
  });

  test("a write under way when the drain starts is on disk when the drain answers true", async () => {
    const h = home();
    const target = join(h, "x.bin");
    const writing = writePrivateFile(target, "dummy-value", { beforeFlush: () => nap(150) });
    expect(privateWritesInFlight()).toBeGreaterThan(0);
    expect(await drainPrivateWrites(5000)).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("dummy-value");
    expect(privateWritesInFlight()).toBe(0);
    await writing;
  });

  test("the drain waits for a write the held lock starts after the first one ends (an index, then its copy)", async () => {
    const h = home();
    const held = withSecretsLock(join(h, "run", "x.lock"), async () => {
      await writePrivateFile(join(h, "a.bin"), "one", { beforeFlush: () => nap(80) });
      await writePrivateFile(join(h, "b.bin"), "two", { beforeFlush: () => nap(80) });
    });
    await nap(10);
    expect(await drainPrivateWrites(5000)).toBe(true);
    expect(readFileSync(join(h, "a.bin"), "utf8")).toBe("one");
    expect(readFileSync(join(h, "b.bin"), "utf8")).toBe("two");
    await held;
  });

  test("a drain for one folder does not wait for a write in another (another engine's home in the same process)", async () => {
    const mine = home(), other = home();
    const writing = writePrivateFile(join(other, "x.bin"), "dummy-value", { beforeFlush: () => nap(300) });
    expect(privateWritesInFlight(other)).toBeGreaterThan(0);
    expect(privateWritesInFlight(mine)).toBe(0);
    expect(drainPrivateWrites(1000, mine)).toBeUndefined();
    await writing;
  });

  test("past its bound the drain answers false, and the write still finishes after", async () => {
    const h = home();
    const target = join(h, "x.bin");
    const writing = writePrivateFile(target, "dummy-value", { beforeFlush: () => nap(400) });
    const started = Date.now();
    expect(await drainPrivateWrites(50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(350);
    await writing;
    expect(readFileSync(target, "utf8")).toBe("dummy-value");
    expect(privateWritesInFlight()).toBe(0);
  });
});
