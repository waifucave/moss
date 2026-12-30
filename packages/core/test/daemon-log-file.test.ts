import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonLogPathFor, installDaemonLogFile, logBatchLanded } from "../src/daemon-log-file";

describe("daemon log file (tee of stdout/stderr into <home>/logs/daemon.log)", () => {
  const homes: string[] = [];
  const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-daemon-log-")); homes.push(h); return h; };
  afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

  test("every stdout and stderr line lands in the file, timestamped, and the streams still work", () => {
    const h = home();
    const handle = installDaemonLogFile(h, { now: () => new Date("2026-09-17T00:00:00Z") });
    try {
      process.stdout.write("hello from stdout\n");
      process.stderr.write("runtime-sdk: something typed\n");
      console.error("via console.error", 42); // Bun's console bypasses the stream — wrapped separately
      console.log("via console.log");
    } finally { handle.close(); }
    const text = readFileSync(daemonLogPathFor(h), "utf8");
    expect(text).toBe([
      "2026-09-17T00:00:00.000Z hello from stdout",
      "2026-09-17T00:00:00.000Z runtime-sdk: something typed",
      "2026-09-17T00:00:00.000Z via console.error 42",
      "2026-09-17T00:00:00.000Z via console.log",
      "",
    ].join("\n"));
    // after close() the tee is gone: a later write does not reach the file
    process.stderr.write("after close\n");
    expect(readFileSync(daemonLogPathFor(h), "utf8")).not.toContain("after close");
  });

  test("written in place, rotation: past maxBytes the file becomes daemon.log.1 and a fresh daemon.log continues", () => {
    const h = home();
    const handle = installDaemonLogFile(h, { later: false, maxBytes: 200 });
    try {
      for (let i = 0; i < 10; i++) process.stderr.write(`line ${i} ${"x".repeat(40)}\n`);
    } finally { handle.close(); }
    const current = daemonLogPathFor(h);
    expect(existsSync(`${current}.1`)).toBe(true);
    expect(statSync(current).size).toBeLessThanOrEqual(200);
    expect(readFileSync(`${current}.1`, "utf8").length).toBeGreaterThan(0);
  });

  test("written later (Windows): the lines land in order with the time they were said, rotate, and none is missing after the end", async () => {
    const h = home();
    const path = daemonLogPathFor(h);
    let t = 0;
    const handle = installDaemonLogFile(h, { later: true, maxBytes: 4_000, now: () => new Date(Date.UTC(2026, 11, 22) + 1000 * t++) });
    const said: string[] = [];
    try {
      for (let i = 0; i < 60; i++) {
        said.push(`later ${i}`);
        process.stderr.write(`later ${i}\n`);
        if (i % 7 === 0) await new Promise((r) => setTimeout(r, 2));
      }
      for (let i = 0; i < 200 && !(existsSync(path) && readFileSync(path, "utf8").includes("later 59\n")); i++) await new Promise((r) => setTimeout(r, 5));
      expect(readFileSync(path, "utf8")).toContain("later 59\n");
      process.stderr.write("the last one\n"); // still queued when the tee closes
      said.push("the last one");
    } finally { handle.close(); }
    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    expect(lines.map((l) => l.slice(25))).toEqual(said);
    expect(lines.map((l) => l.slice(0, 24))).toEqual([...lines].map((l) => l.slice(0, 24)).sort());
  });

  test("at shutdown only a complete append at its own byte offset counts, even with repeated lines", () => {
    const path = join(home(), "daemon.log");
    const batch = Buffer.from("one é\ntwo\n");
    expect(logBatchLanded(path, 0, batch)).toBe(false);
    writeFileSync(path, batch);
    expect(logBatchLanded(path, 0, batch)).toBe(true);
    expect(logBatchLanded(path, batch.length, batch)).toBe(false);
    writeFileSync(path, Buffer.concat([batch, batch.subarray(0, -1)]));
    expect(logBatchLanded(path, batch.length, batch)).toBe(false);
    writeFileSync(path, Buffer.concat([batch, Buffer.alloc(batch.length)]));
    expect(logBatchLanded(path, batch.length, batch)).toBe(false);
    writeFileSync(path, Buffer.concat([batch, batch]));
    expect(logBatchLanded(path, batch.length, batch)).toBe(true);
  });

  test("written later: past maxBytes the file becomes daemon.log.1 and a fresh one continues", async () => {
    const h = home();
    const path = daemonLogPathFor(h);
    const handle = installDaemonLogFile(h, { later: true, maxBytes: 200 });
    try {
      // The file may be renamed between being seen and being read (seen on Windows): then it isn't there now, and the next look finds it.
      const read = (p: string): string => { try { return readFileSync(p, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""; throw e; } };
      const kept = (line: string): boolean => [path, `${path}.1`].some((p) => read(p).includes(line));
      for (let i = 0; i < 10; i++) {
        process.stderr.write(`line ${i} ${"x".repeat(40)}\n`);
        // Each line once the disk has the one before: two of them are all that may wait at this size, and more would be dropped (the test below).
        for (let n = 0; n < 1_000 && !kept(`line ${i} `); n++) await new Promise((r) => setTimeout(r, 5));
      }
    } finally { handle.close(); }
    expect(existsSync(`${path}.1`)).toBe(true);
    expect(statSync(path).size).toBeLessThanOrEqual(200);
    expect(readFileSync(path, "utf8")).toContain("line 9");
  });

  test("written later: when more waits than one file holds, the log says how many lines it lost, also when it closes at once", () => {
    const h = home();
    const handle = installDaemonLogFile(h, { later: true, maxBytes: 200 });
    try {
      for (let i = 0; i < 10; i++) process.stderr.write(`line ${i} ${"x".repeat(40)}\n`);
    } finally { handle.close(); }
    const current = daemonLogPathFor(h);
    const kept = [`${current}.1`, current].filter((p) => existsSync(p)).map((p) => readFileSync(p, "utf8")).join("");
    const lines = kept.match(/line \d x+/g)?.length ?? 0;
    expect(lines).toBeGreaterThan(0);
    expect(kept).toContain(`daemon log: ${10 - lines} line(s) not kept`);
  });

  // The engine as a program of its own, its output read by nobody for a while: a pipe holds some tens of kilobytes, and this says far more.
  test("a reader of the engine's output that takes nothing doesn't hold the engine: it goes on, and everything arrives, in order, once it is read", async () => {
    const h = home();
    const through = join(h, "through");
    const program = join(h, "says-much.ts");
    writeFileSync(program, [
      `import { writeFileSync } from "node:fs";`,
      `import { installDaemonLogFile } from ${JSON.stringify(join(import.meta.dir, "..", "src", "daemon-log-file.ts"))};`,
      `installDaemonLogFile(${JSON.stringify(h)});`,
      `for (let i = 0; i < 3000; i++) (i % 2 === 0 ? console.error : (l: string) => process.stderr.write(l + "\\n"))("said " + i + " " + "x".repeat(200));`,
      `writeFileSync(${JSON.stringify(through)}, "through");`,
    ].join("\n"));
    const child = spawn(process.execPath, [program], { stdio: ["ignore", "ignore", "pipe"] });
    try {
      for (let i = 0; i < 400 && !existsSync(through); i++) await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(through)).toBe(true);
      let read = "";
      child.stderr!.setEncoding("utf8").on("data", (d: string) => { read += d; });
      await new Promise((r) => child.once("close", r));
      const numbers = [...read.matchAll(/^said (\d+) /gm)].map((m) => Number(m[1]));
      expect(numbers).toEqual(Array.from({ length: 3000 }, (_, i) => i));
    } finally {
      child.kill();
    }
  }, 60_000);

  test("an unwritable home disables the sink without throwing into the daemon", () => {
    const handle = installDaemonLogFile("/dev/null/not-a-dir");
    try { expect(() => process.stderr.write("still fine\n")).not.toThrow(); } finally { handle.close(); }
  });
});
