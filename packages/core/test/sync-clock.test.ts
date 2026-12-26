import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoopWatch, mossFile, pathKind, setSyncPathKinds } from "../src/loop-watch";
import { FRAMES_SAMPLED, NOTE_SINK, OS_CALLS, callerFrames, clearFrameSamples, clockConstructor, clockFfi, clockFunction, clockSqlite, databaseKind, frameFile, inFlight, coreFileOf, packageOf, sayClockNote, syncClockLine, syncClockState } from "../src/sync-clock";

const clock = () => {
  const c = { t: 1_000_000, cpu: 0 };
  return { c, now: () => c.t, cpu: () => c.cpu };
};

/** A watch on a test clock with the sync-call clock on, and an owner whose `readFileSync` takes `ms` on that clock. */
function watched(ms: number) {
  const k = clock();
  const said: string[] = [];
  const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
  w.syncClockOn(true);
  const owner: Record<string, unknown> = { readFileSync: (_p: unknown) => { k.c.t += ms; return "x"; } };
  clockFunction(owner, "readFileSync", "readFileSync", { sink: (t, n, a, d, where) => w.syncCall(t, n, a, d, where), now: k.now });
  return { k, said, w, read: owner.readFileSync as (p: unknown) => string };
}

afterEach(() => setSyncPathKinds({}));

describe("the sync-call clock", () => {
  test("a slow sync read names itself on the block line, by the kind of its path, and adds to the totals as sync <call>", () => {
    setSyncPathKinds({ mossHome: "/m", home: "/u", temp: "/t", program: "/p", os: "linux" });
    const { k, said, w, read } = watched(3_000);
    w.tick();
    expect(read("/m/scratch/bot/home/Studio/a.txt")).toBe("x");
    expect(inFlight.name).toBeUndefined();
    k.c.t += 250;
    w.tick();
    const block = said.find((l) => l.includes("the event loop was blocked"))!;
    expect(block).toContain("no named step ran in it; a sync call was under way in it: readFileSync live folder 3.0 s at ");
    // Where it was called from: this file, by its path from the checkout's packages/ and its line (no folder above it).
    expect(block).toMatch(/ at packages\/core\/test\/sync-clock\.test\.ts:\d+( < [^ ;]+:\d+)?$/);
    expect(block).not.toContain("Studio");
    // The run's records name it the same way.
    w.sayRecords();
    expect(said.at(-1)).toMatch(/no named step; a sync call was under way in it: readFileSync live folder 3\.0 s at packages\/core\/test\/sync-clock\.test\.ts:\d+/);
    w.stopSummary();
    expect(said.find((l) => l.includes("named step totals"))).toContain("sync readFileSync ×1 (3.00 s");
  });

  test("a flush or a write of an open file is told by the file it was opened as, until it is closed", () => {
    const got: [string, unknown][] = [];
    let n = 6;
    const owner: Record<string, unknown> = { openSync: () => ++n, fsyncSync: () => undefined, closeSync: () => undefined };
    for (const f of Object.keys(owner)) clockFunction(owner, f, f, { sink: (_t, name, arg) => got.push([name, arg]), now: () => 0 });
    const fs = owner as { openSync(p: string): number; fsyncSync(fd: number): void; closeSync(fd: number): void };
    const fd = fs.openSync("/m/lease/main.json");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fs.fsyncSync(fd);
    expect(got).toEqual([["openSync", "/m/lease/main.json"], ["fsyncSync", "/m/lease/main.json"], ["closeSync", "/m/lease/main.json"], ["fsyncSync", fd]]);
  });

  test("the totals line is followed by who made the sync calls: the first 20 of each name, by caller, the most time first", () => {
    clearFrameSamples();
    const { k, said, w, read } = watched(1);
    w.tick();
    const fromB = () => read("/b");
    const fromA = () => read("/a");
    for (let i = 0; i < 5; i++) fromB();
    for (let i = 0; i < 25; i++) fromA();
    k.c.t += 10;
    w.stopSummary();
    expect(said.find((l) => l.includes("named step totals"))).toContain("sync readFileSync ×30 (0.03 s");
    const line = said.find((l) => l.startsWith("[loop] sync callers"))!;
    console.log(`row: ${line}`);
    expect(FRAMES_SAMPLED).toBe(20);
    // Of the first 20: 15 from A's line and 5 from B's, each named by this file and its line (and its caller's).
    expect(line).toMatch(/^\[loop\] sync callers \(of the first 20 calls of each and every slow one\): sync readFileSync: packages\/core\/test\/sync-clock\.test\.ts:\d+[^,;]* ×15 \(0\.01 s\), packages\/core\/test\/sync-clock\.test\.ts:\d+[^,;]* ×5 \(0\.01 s\)$/);
    // A new window samples again.
    said.length = 0;
    for (let i = 0; i < 3; i++) fromB();
    w.stopSummary();
    expect(said.find((l) => l.startsWith("[loop] sync callers"))).toMatch(/sync readFileSync: packages\/core\/test\/sync-clock\.test\.ts:\d+[^,;]* ×3 \(0\.00 s\)$/);
  });

  test("a block with nothing in flight says no sync call", () => {
    const { k, said, w, read } = watched(50);
    w.tick();
    read("/anything");
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it; no sync call");
  });

  test("many short calls that hold the loop together are said by name, with what they add up to", () => {
    const { k, said, w } = watched(50);
    w.tick();
    w.syncCall("sync statSync", "statSync", "/x", 150);
    w.tick();
    said.length = 0;
    for (let i = 0; i < 20; i++) { k.c.t += 150; w.syncCall("sync lstatSync", "lstatSync", "/x", 150); }
    k.c.t += 350;
    w.syncCall("sync statSync", "statSync", "/x", 100);
    w.tick();
    const text = "no sync call of 0.2 s or more; 21 shorter ones took 3.1 s: lstatSync ×20 3.0 s, statSync ×1 0.1 s";
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith(`no named step ran in it; ${text}`);
    expect(said.find((l) => l.includes("the longest block so far"))).toContain(`no named step; ${text};`);
  });

  test("what the system is asked for its name, its user or its addresses is timed too", () => {
    const os = require("node:os") as Record<string, unknown>;
    expect(OS_CALLS.filter((c) => typeof os[c] !== "function")).toEqual([]);
    const seen: string[] = [];
    const own = { hostname: () => "studio" };
    clockFunction(own, "hostname", "os.hostname", { sink: (tally) => seen.push(tally), noPath: true });
    expect([own.hostname(), seen]).toEqual(["studio", ["sync os.hostname"]]);
  });

  test("a clock installed after the modules loaded names a call it saw, and says nothing when it saw none", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.syncClockOn(false);
    w.tick();
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it");
    said.length = 0;
    k.c.t += 2_000;
    w.syncCall("sync statSync", "statSync", "/x", 2_000);
    k.c.t += 250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it; a sync call was under way in it: statSync other 2.0 s");
  });

  test("with the clock off the block line says nothing of sync calls", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it");
  });

  test("the timed call keeps the result, the error, this and the function's own properties", () => {
    const owner: Record<string, unknown> = {
      f: Object.assign(function (this: unknown, a: number) { if (a < 0) throw new Error("negative"); return [this, a]; }, { native: (x: number) => x * 2 }),
    };
    const got: string[] = [];
    clockFunction(owner, "f", "f", { sink: (t) => got.push(t) });
    const f = owner.f as ((a: number) => unknown) & { native: (x: number) => number };
    expect(f.call(owner, 2)).toEqual([owner, 2]);
    expect(() => f(-1)).toThrow("negative");
    expect(f.native(4)).toBe(8);
    expect(got).toEqual(["sync f", "sync f", "sync f.native"]);
    clockFunction(owner, "f", "f", { sink: (t) => got.push(t) });
    f(1);
    expect(got.length).toBe(4);
  });
});

describe("where a slow sync call came from", () => {
  test("the first two frames outside the clock, file and line, from the checkout's packages/ or the binary's embedded root", () => {
    const posix = [
      "Error",
      "    at timed (/Users/someone/src/moss/packages/core/src/sync-clock.ts:81:40)",
      "    at execFileSync (node:child_process:900:10)",
      "    at gitCommonRoot (/Users/someone/src/moss/node_modules/agent-sdk/src/paths/keys.ts:61:10)",
      "    at compatibilityKeys (/Users/someone/src/moss/node_modules/agent-sdk/src/paths/keys.ts:104:22)",
      "    at codeSessionProjectKeys (/Users/someone/src/moss/packages/core/src/runtime-sdk/mode-options.ts:1186:17)",
    ].join("\n");
    expect(callerFrames(posix)).toBe("node_modules/agent-sdk/src/paths/keys.ts:61 < node_modules/agent-sdk/src/paths/keys.ts:104");
    const compiled = ["Error", "    at timed (/$bunfs/root/sync-clock-preload.js:40:12)", "    at <anonymous> (/$bunfs/root/main.js:51234:9)", "    at x (/$bunfs/root/main.js:900:1)"].join("\n");
    expect(callerFrames(compiled)).toBe("$bunfs/root/main.js:51234 < $bunfs/root/main.js:900");
    const windows = ["Error", "    at timed (B:/~BUN/root/sync-clock-preload.js:40:12)", "    at y (B:/~BUN/root/main.js:7:3)"].join("\n");
    expect(callerFrames(windows)).toBe("~BUN/root/main.js:7");
    expect(callerFrames("Error\n    at native code\n    at processTicksAndRejections (native:7:39)")).toBeUndefined();
    expect(callerFrames(undefined)).toBeUndefined();
    expect(frameFile("/home/runner/work/moss/moss/scripts/acceptance/daemon.ts")).toBe("scripts/acceptance/daemon.ts");
    expect(frameFile("/tmp/elsewhere/x.ts")).toBe("x.ts");
  });

  test("a quick call keeps no frames once its name's first 20 in the window have theirs", () => {
    clearFrameSamples();
    const got: (string | undefined)[] = [];
    const owner: Record<string, unknown> = { f: () => 1 };
    clockFunction(owner, "f", "f", { sink: (_t, _n, _a, _ms, where) => got.push(where), now: () => 0 });
    for (let i = 0; i < 25; i++) (owner.f as () => number)();
    expect(got.slice(0, 20).every((w) => w !== undefined)).toBe(true);
    expect(got.slice(20)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("the path kind a block line names", () => {
  const roots = () => setSyncPathKinds({ mossHome: "/Users/a/.moss", home: "/Users/a", temp: "/var/tmp", program: "/Applications/MOSS.app/Contents/MacOS", os: "darwin" });
  test("live folder: another environment's folder in a bot's home, in either scratch form, case folded", () => {
    roots();
    expect(pathKind("/Users/a/.moss/scratch/bot/home/Studio/x")).toBe("live folder");
    expect(pathKind("/users/A/.MOSS/scratch/_/id/home/Studio")).toBe("live folder");
    expect(pathKind(["/Users/a/.moss/scratch/bot/home/Studio/run", "-x"])).toBe("live folder");
  });
  test("MOSS home: under MOSS's home, the bots' memory and their home folder itself included", () => {
    roots();
    expect(pathKind("/Users/a/.moss/run/core.sock")).toBe("MOSS home");
    expect(pathKind("/Users/a/.moss/scratch/bot/home/memory/a.md")).toBe("MOSS home");
    expect(pathKind("/Users/a/.moss/scratch/bot/home")).toBe("MOSS home");
  });
  test("MOSS's own files by their name in the home; a bot's, a session's and the person's own names are stars", () => {
    roots();
    const named = (p: string) => mossFile(`/Users/a/.moss/${p}`);
    expect([
      "lease/main.json", "settings/projects.json", "run/core.lock", "sessions/index.db-wal", "devices/registry.json.4711-ab.tmp", "devices/.registry.json.x.tmp",
      "transcripts/luna/b_1234567.ndjson", "transcripts/luna/b_1234567.meta.json", "bots/luna/memory/a birthday.md", "scratch/luna/home/memory/letter to mum.txt",
      "plugins/tarot/host/index.js", "settings/x/y/z/v/w/u.json",
    ].map(named)).toEqual([
      "lease/main.json", "settings/projects.json", "run/core.lock", "sessions/index.db.*", "devices/registry.json.*", "devices/registry.json.*",
      "transcripts/*/*.ndjson", "transcripts/*/*.meta.json", "bots/*/memory/*.md", "scratch/*/home/memory/*",
      "plugins/*/host/*.js", "settings/*/*/*/*/…/*.json",
    ]);
    // Nothing of a path that isn't MOSS's: the person's home, another environment's folder, the home itself, no path.
    for (const p of ["/Users/a/Documents/taxes.json", "/Users/a/.moss/scratch/bot/home/Studio/x.json", "/Users/a/.moss", 7, undefined]) expect(mossFile(p)).toBeUndefined();
  });
  test("home: under the person's home, outside MOSS's", () => {
    roots();
    expect(pathKind("/Users/a/Documents/x")).toBe("home");
    expect(pathKind(new URL("file:///Users/a/x%20y"))).toBe("home");
  });
  test("temp: under the temp folder", () => {
    roots();
    expect(pathKind("/var/tmp/moss-1/a")).toBe("temp");
  });
  test("program: the program's own folder, or a command named bare", () => {
    roots();
    expect(pathKind("/Applications/MOSS.app/Contents/MacOS/moss-core")).toBe("program");
    expect(pathKind("git")).toBe("program");
    expect(pathKind(["ps", "-o", "pid"])).toBe("program");
    expect(pathKind({ cmd: ["/Applications/MOSS.app/Contents/MacOS/moss-core", "x"] })).toBe("program");
  });
  test("other: anywhere else, a handle, nothing", () => {
    roots();
    expect(pathKind("/etc/hosts")).toBe("other");
    expect(pathKind(7)).toBe("other");
    expect(pathKind(undefined)).toBe("other");
    expect(pathKind("/Users/ab/x")).toBe("other");
  });
  test("Windows paths by either slash, case folded", () => {
    setSyncPathKinds({ mossHome: "C:\\Users\\a\\.moss", home: "C:\\Users\\a", os: "win32" });
    expect(pathKind("c:\\users\\a\\.moss\\scratch\\bot\\home\\Studio\\x")).toBe("live folder");
    expect(pathKind("C:/Users/a/Desktop")).toBe("home");
  });
});

describe("the rest of the class: a native call that can wait on the main thread", () => {
  /** A Database of its own (the real `bun:sqlite` prototype untouched) with the clock's calls in it. */
  const timedSqlite = (sink: (t: string, n: string, a: unknown, ms: number, where?: string) => void, note: (l: string) => void, now?: () => number) => {
    class TimedDb extends Database {}
    clockSqlite({ Database: TimedDb as unknown as { prototype: Record<string, unknown> } }, {
      sink, note, ...(now === undefined ? {} : { now }),
      header: (f) => { try { return new Uint8Array(readFileSync(f).subarray(0, 20)); } catch { return undefined; } },
    });
    return TimedDb;
  };

  test("a database's calls and its statements' are timed by the database's kind, never its path; its settings said once, after its PRAGMAs", () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-db-"));
    try {
      mkdirSync(join(dir, "sessions"));
      const got: [string, unknown][] = [];
      const notes: string[] = [];
      const Db = timedSqlite((t, _n, a) => got.push([t, a]), (l) => notes.push(l));
      const db = new Db(join(dir, "sessions", "index.db"), { create: true });
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA busy_timeout = 1234");
      expect(notes).toEqual([]);
      db.run("CREATE TABLE t (a INTEGER)");
      db.run("INSERT INTO t VALUES (1), (2)");
      expect(db.query("SELECT a FROM t WHERE a > ?").get(0)).toEqual({ a: 1 });
      expect(db.prepare("SELECT a FROM t").all()).toEqual([{ a: 1 }, { a: 2 }]);
      expect(db.query("SELECT a FROM t").values()).toEqual([[1], [2]]);
      expect([...db.query("SELECT a FROM t").iterate()].length).toBe(2);
      db.query("SELECT a FROM t").run();
      // A transaction, whole (its BEGIN and COMMIT are Bun's own statements), and each of its kinds.
      const insert = db.transaction((v: number) => { db.run("INSERT INTO t VALUES (?)", [v]); });
      insert(3);
      insert.immediate(4);
      expect(db.query("SELECT count(*) AS n FROM t").get()).toEqual({ n: 4 });
      db.run("DELETE FROM t WHERE a > 2");
      // The same cached statement again: its calls are timed once each, not twice.
      db.query("SELECT a FROM t WHERE a > ?").get(0);
      db.close();
      const names = got.map(([t]) => t);
      for (const n of ["exec", "run", "query", "prepare", "transaction", "transaction.immediate", "close", "Statement.get", "Statement.all", "Statement.values", "Statement.iterate", "Statement.iterate.next", "Statement.run"]) {
        expect(names).toContain(`sync sqlite sessions ${n}`);
      }
      expect(names.filter((n) => n === "sync sqlite sessions Statement.get").length).toBe(3);
      // No path is handed to the watch, and none is in a name.
      expect(got.every(([, a]) => a === undefined)).toBe(true);
      expect(names.some((n) => n.includes(dir))).toBe(false);
      expect(notes).toEqual(["[loop] database sessions: busy_timeout 1234 ms, journal wal"]);
      // A second connection with the same settings says nothing more.
      const again = new Db(join(dir, "sessions", "index.db"), { create: false });
      again.exec("PRAGMA busy_timeout = 1234");
      again.query("SELECT 1").get();
      expect(notes.length).toBe(1);
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a wait on a locked database is a timed call: a block line names it by its kind with no path kind", () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-lock-"));
    try {
      const file = join(dir, "routines.db");
      const holder = new Database(file, { create: true });
      holder.run("CREATE TABLE t (a INTEGER)");
      holder.run("BEGIN EXCLUSIVE");
      const k = clock();
      const said: string[] = [];
      const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
      w.syncClockOn(true);
      const longest: number[] = [];
      const Db = timedSqlite((t, n, a, ms, where) => { longest.push(ms); k.c.t += ms; w.syncCall(t, n, a, ms, where); }, () => {});
      w.tick();
      const waiter = new Db(file);
      waiter.exec("PRAGMA busy_timeout = 300");
      expect(() => waiter.query("SELECT a FROM t").all()).toThrow();
      // The rest of a block of more than a second around it.
      k.c.t += 1_250;
      w.tick();
      holder.run("COMMIT");
      waiter.close();
      holder.close();
      // It waited out the busy timeout (on the performance clock), and the block says so.
      expect(Math.max(...longest)).toBeGreaterThanOrEqual(250);
      const block = said.find((l) => l.includes("the event loop was blocked"))!;
      // As long as it really waited: a slow machine sleeps past the 300 ms (1.3 s on a runner, 2026-12-26).
      const told = /a sync call was under way in it: sqlite routines (?:Statement\.all|query) (\d+\.\d) s at /.exec(block)?.[1];
      expect(Math.abs(Number(told) * 1000 - Math.max(...longest))).toBeLessThanOrEqual(51);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a database's kind: its file's name, its folder's for a generic one, never a path", () => {
    expect(databaseKind("/Users/a/.moss/sessions/index.db")).toBe("sessions");
    expect(databaseKind("C:\\Users\\a\\.moss\\usage\\moss.db")).toBe("moss");
    expect(databaseKind("/x/runtime-state.db")).toBe("runtime-state");
    expect(databaseKind("/x/cowork-admission.sqlite")).toBe("cowork-admission");
    expect(databaseKind(":memory:")).toBe("in memory");
    expect(databaseKind("")).toBe("in memory");
    expect(databaseKind("/x/we ird$name.db")).toBe("we_ird_name");
  });

  test("Atomics.wait is timed, with no path", () => {
    const got: [string, unknown, number][] = [];
    const owner: Record<string, unknown> = { wait: Atomics.wait };
    clockFunction(owner, "wait", "Atomics.wait", { sink: (t, _n, a, ms) => got.push([t, a, ms]), noPath: true });
    const cell = new Int32Array(new SharedArrayBuffer(4));
    expect((owner.wait as typeof Atomics.wait)(cell, 0, 0, 30)).toBe("timed-out");
    expect(got.length).toBe(1);
    expect(got[0]![0]).toBe("sync Atomics.wait");
    expect(got[0]![1]).toBeUndefined();
    expect(got[0]![2]).toBeGreaterThanOrEqual(25);
  });

  test("a native symbol from dlopen is timed as ffi <symbol>, its pointer carried", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const real = require("bun:ffi") as typeof import("bun:ffi");
    const ffi: Record<string, unknown> = { dlopen: real.dlopen };
    const got: string[] = [];
    clockFfi(ffi, { sink: (t) => got.push(t) });
    const dlopen = ffi.dlopen as typeof real.dlopen;
    const [lib, name] = process.platform === "win32" ? ["kernel32.dll", "GetCurrentProcessId"] : process.platform === "darwin" ? ["/usr/lib/libSystem.B.dylib", "getpid"] : ["libc.so.6", "getpid"];
    const opened = dlopen(lib, { [name]: { args: [], returns: real.FFIType.u32 } });
    const fn = opened.symbols[name] as unknown as (() => number) & { ptr: unknown };
    expect(fn()).toBe(process.pid);
    expect(typeof fn.ptr).toBe("number");
    expect(got).toEqual(["sync dlopen", `sync ffi ${name}`]);
    opened.close();
  });

  test("a module's package: under node_modules, the checkout's packages/, the binary's root; anywhere else 'other'", () => {
    expect(packageOf("/w/moss/node_modules/@waifucave/agent-sdk/dist/index.js")).toBe("@waifucave/agent-sdk");
    expect(packageOf("/w/moss/node_modules/.bun/zod@4/node_modules/zod/v4/index.js")).toBe("zod");
    expect(packageOf("/w/moss/packages/core/src/daemon.ts")).toBe("core");
    expect(packageOf("C:\\w\\moss\\packages\\cli\\src\\main.ts")).toBe("cli");
    expect(packageOf("/$bunfs/root/main.js")).toBe("the program");
    expect(packageOf("/w/moss/scripts/acceptance/daemon.ts")).toBe("scripts");
    expect(packageOf("/Users/someone/Studio/x.ts")).toBe("other");
    expect(packageOf(undefined)).toBe("other");
  });

  test("a block with modules loading in it names their packages, the most first", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 100;
    for (let i = 0; i < 5; i++) w.moduleResolved("core");
    w.moduleResolved("zod");
    k.c.t += 2_150;
    k.c.cpu += 1_900;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it; modules loaded in it: 6 imports resolved (core ×5, zod ×1)");
    w.sayRecords();
    expect(said.at(-1)).toStartWith("[loop] the longest block in this run: 2.0 s (1.9 s CPU), no named step; modules loaded in it: 6 imports resolved (core ×5, zod ×1);");
    // With a point passed in it the record names the points first, the modules after.
    k.c.t += 100;
    w.point("asked");
    w.moduleResolved("core");
    k.c.t += 3_150;
    w.tick();
    expect(said.find((l) => l.startsWith("[loop] the longest block so far: 3.0 s"))).toContain("no named step; points passed in it: asked; modules loaded in it: 1 imports resolved (core ×1);");
  });

  test("a block names which of the core's own files imported in it, and no other path", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 100;
    w.moduleResolved("core", "daemon.ts");
    w.moduleResolved("core", "daemon.ts");
    w.moduleResolved("core", "plugin-host/daemon-host.ts");
    w.moduleResolved("zod");
    k.c.t += 2_150;
    k.c.cpu += 1_900;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("modules loaded in it: 4 imports resolved (core ×3, zod ×1); the core's importing files: daemon.ts ×2, plugin-host/daemon-host.ts ×1");
    expect(coreFileOf("/w/moss/packages/core/src/registry/open.ts")).toBe("registry/open.ts");
    expect(coreFileOf("C:\\w\\moss\\packages\\core\\src\\daemon.ts")).toBe("daemon.ts");
    expect(coreFileOf("/w/moss/node_modules/zod/packages/core/src/x.ts")).toBeUndefined();
    expect(coreFileOf("/home/someone/project/a.ts")).toBeUndefined();
    expect(coreFileOf(undefined)).toBeUndefined();
  });

  test("a line said before a watch takes them is kept, and said when one does", () => {
    const g = globalThis as unknown as Record<symbol, unknown>;
    const was = g[NOTE_SINK];
    const st = syncClockState();
    try {
      delete g[NOTE_SINK];
      sayClockNote("[loop] database x: busy_timeout 0 ms, journal rollback");
      expect(st.notes).toContain("[loop] database x: busy_timeout 0 ms, journal rollback");
    } finally {
      st.notes.length = 0;
      g[NOTE_SINK] = was;
    }
  });

  test("a start's synchronous part is timed up to its return: spawn, execFile, exec and Bun.spawn as calls, new Worker by its constructor", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const realCp = require("node:child_process") as typeof import("node:child_process");
    const got: [string, unknown][] = [];
    const sink = (t: string, _n: string, a: unknown) => got.push([t, a]);
    const cp: Record<string, unknown> = { spawn: realCp.spawn, execFile: realCp.execFile, exec: realCp.exec };
    for (const k of ["spawn", "execFile", "exec"]) clockFunction(cp, k, k, { sink });
    const bun: Record<string, unknown> = { spawn: Bun.spawn.bind(Bun) };
    clockFunction(bun, "spawn", "Bun.spawn", { sink, noPath: true });
    const exited = (c: import("node:child_process").ChildProcess) => new Promise<number | null>((r) => c.on("exit", r));
    expect(await exited((cp.spawn as typeof realCp.spawn)(process.execPath, ["-e", "0"]))).toBe(0);
    await new Promise<void>((r) => (cp.execFile as typeof realCp.execFile)(process.execPath, ["-e", "0"], () => r()));
    const hi = `"${process.execPath}" -e "process.stdout.write('hi')"`;
    expect(await new Promise((r) => (cp.exec as typeof realCp.exec)(hi, (_e, stdout) => r(stdout)))).toBe("hi");
    expect(await (bun.spawn as typeof Bun.spawn)([process.execPath, "-e", "0"]).exited).toBe(0);
    // `promisify(exec)` still resolves its stdout and stderr: the timed copy carries `util.promisify.custom` (which runs
    // the module's own exec).
    const { promisify } = await import("node:util");
    expect((await promisify(cp.exec as typeof realCp.exec)(hi)).stdout).toBe("hi");
    expect(got.map(([t]) => t)).toEqual(["sync spawn", "sync execFile", "sync exec", "sync Bun.spawn"]);
    // The program's path is given to the watch (it keeps its kind only); Bun.spawn's argument is no path.
    expect(got[0]![1]).toBe(process.execPath);
    expect(got[3]![1]).toBeUndefined();
    // A Worker: the same object, `instanceof` and a subclass hold.
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-worker-"));
    try {
      const script = join(dir, "w.ts");
      writeFileSync(script, `postMessage("up");`);
      const g: Record<string, unknown> = { Worker };
      const seen: string[] = [];
      clockConstructor(g, "Worker", "new Worker", { sink: (t) => seen.push(t) });
      const W = g.Worker as typeof Worker;
      const w = new W(script);
      expect(w instanceof Worker).toBe(true);
      expect(await new Promise((r) => (w.onmessage = (e) => r(e.data)))).toBe("up");
      w.terminate();
      class Sub extends W {}
      const sub = new Sub(script);
      expect(sub instanceof Sub && sub instanceof Worker).toBe(true);
      sub.terminate();
      expect(seen).toEqual(["sync new Worker", "sync new Worker"]);
      // Clocked once: a second install leaves it as it is.
      clockConstructor(g, "Worker", "new Worker", { sink: (t) => seen.push(`again ${t}`) });
      expect(g.Worker).toBe(W);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("what the clock costs a call (printed): a timed existsSync and a timed statement get, against the bare calls", () => {
    const N = 20_000;
    const fs = require("node:fs") as typeof import("node:fs");
    const bare = fs.existsSync;
    const owner: Record<string, unknown> = { existsSync: bare };
    // Into a real watch, as in the engine.
    const w = createLoopWatch({ say: () => {} });
    const sink = (t: string, n: string, a: unknown, ms: number, where?: string) => w.syncCall(t, n, a, ms, where);
    clockFunction(owner, "existsSync", "existsSync", { sink });
    const timedExists = owner.existsSync as typeof bare;
    const db = new Database(":memory:");
    const Db = timedSqlite(sink, () => {});
    const tdb = new Db(":memory:");
    const per = (f: () => unknown): number => {
      for (let i = 0; i < 2_000; i++) f();
      let best = Infinity;
      for (let r = 0; r < 5; r++) {
        const t0 = Bun.nanoseconds();
        for (let i = 0; i < N; i++) f();
        best = Math.min(best, (Bun.nanoseconds() - t0) / N);
      }
      return best;
    };
    const fsBare = per(() => bare("/")), fsTimed = per(() => timedExists("/"));
    // The stores' idiom: `db.query(sql).get()`, the query's cache and the statement's call both timed.
    const sqlBare = per(() => db.query("SELECT 1 AS a").get()), sqlTimed = per(() => tdb.query("SELECT 1 AS a").get());
    // A timed constructor (`new Worker`'s proxy) on a class that does nothing: the wrapper's own cost.
    class Plain { v = 1; }
    const holder: Record<string, unknown> = { Plain };
    clockConstructor(holder, "Plain", "new Plain", { sink });
    const TimedPlain = holder.Plain as typeof Plain;
    const newBare = per(() => new Plain()), newTimed = per(() => new TimedPlain());
    console.log(`sync clock cost: new (a constructor) ${newBare.toFixed(0)} ns bare, ${newTimed.toFixed(0)} ns timed (+${(newTimed - newBare).toFixed(0)} ns/call)`);
    expect(newTimed - newBare).toBeLessThan(2_000);
    console.log(`sync clock cost: existsSync ${fsBare.toFixed(0)} ns bare, ${fsTimed.toFixed(0)} ns timed (+${(fsTimed - fsBare).toFixed(0)} ns/call); db.query(sql).get() ${sqlBare.toFixed(0)} ns bare, ${sqlTimed.toFixed(0)} ns timed (+${(sqlTimed - sqlBare).toFixed(0)} ns/call, two timed calls)`);
    db.close();
    tdb.close();
    // A ceiling far above what it measures, so only a real regression (a stack read on every call) fails it.
    expect(fsTimed - fsBare).toBeLessThan(2_000);
    expect(sqlTimed - sqlBare).toBeLessThan(2_000);
  });
});

describe("installed in a process", () => {
  // From source; a compiled core's own bundle links its imports up front, so there the clock is installed by a preload, an
  // entry of its own with its OWN copy of sync-clock.ts: here too the clock is installed from a copy of the file, and the
  // engine's watch (the source's loop-watch.ts, with its own copy) still gets every call, through `globalThis`.
  test("installed first from its own copy, it times named, namespace, default and require imports alike, into the engine's watch, which says (complete)", () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-"));
    try {
      const src = join(import.meta.dir, "..", "src");
      writeFileSync(join(dir, "user.ts"), [
        `import { existsSync } from "node:fs";`, `import * as ns from "node:fs";`, `import dflt from "node:fs";`,
        `export const each = (): [string, () => void][] => [["named", () => existsSync("/")], ["namespace", () => ns.existsSync("/")], ["default", () => dflt.existsSync("/")], ["require", () => require("node:fs").existsSync("/")]];`,
      ].join("\n"));
      writeFileSync(join(dir, "clock-copy.ts"), readFileSync(join(src, "sync-clock.ts"), "utf8"));
      writeFileSync(join(dir, "entry.ts"), [
        `import { preloadSyncClock } from "./clock-copy.ts";`,
        `preloadSyncClock();`,
        `const { startLoopWatch } = await import(${JSON.stringify(join(src, "loop-watch.ts"))});`,
        `const stop = startLoopWatch();`,
        `const { each } = await import("./user.ts");`,
        `for (const [, f] of each()) f();`,
        `stop();`,
      ].join("\n"));
      const r = Bun.spawnSync([process.execPath, join(dir, "entry.ts")], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir }, stdout: "pipe", stderr: "pipe" });
      const err = r.stderr.toString();
      const totals = err.split("\n").find((l) => l.includes("named step totals")) ?? err;
      // Four calls, one by each form of import: all four went through the clock.
      expect(totals).toContain("sync existsSync ×4 (");
      expect(err.split("\n").filter((l) => l.startsWith("[loop] sync clock: "))).toEqual(["[loop] sync clock: installed before the program (complete)", "[loop] sync clock: installed before the program (complete)"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("installed first, it times a database, a native symbol, Atomics.wait and a spawn imported by name, Bun.spawn, and hands the watch each package's module loads", () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-class-"));
    try {
      const src = join(import.meta.dir, "..", "src");
      mkdirSync(join(dir, "node_modules", "fakepkg"), { recursive: true });
      writeFileSync(join(dir, "node_modules", "fakepkg", "package.json"), JSON.stringify({ name: "fakepkg", main: "index.js" }));
      writeFileSync(join(dir, "node_modules", "fakepkg", "index.js"), `const inner = require("./inner.js"); module.exports = { v: inner.v };`);
      writeFileSync(join(dir, "node_modules", "fakepkg", "inner.js"), `module.exports = { v: 7 };`);
      const [lib, sym] = process.platform === "win32" ? ["kernel32.dll", "GetCurrentProcessId"] : process.platform === "darwin" ? ["/usr/lib/libSystem.B.dylib", "getpid"] : ["libc.so.6", "getpid"];
      writeFileSync(join(dir, "user.ts"), [
        `import { Database } from "bun:sqlite";`, `import { dlopen, FFIType } from "bun:ffi";`, `import fp from "fakepkg";`, `import { spawn } from "node:child_process";`,
        `export function each(): number {`,
        `  const db = new Database(":memory:"); db.query("SELECT 1").get(); db.close();`,
        `  const l = dlopen(${JSON.stringify(lib)}, { ${sym}: { args: [], returns: FFIType.u32 } }); const pid = l.symbols.${sym}(); l.close();`,
        `  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);`,
        `  Bun.spawn([process.execPath, "-e", "0"]); spawn(process.execPath, ["-e", "0"]);`,
        `  return fp.v + (pid === process.pid ? 0 : 100);`,
        `}`,
      ].join("\n"));
      writeFileSync(join(dir, "clock-copy.ts"), readFileSync(join(src, "sync-clock.ts"), "utf8"));
      writeFileSync(join(dir, "entry.ts"), [
        `import { preloadSyncClock } from "./clock-copy.ts";`,
        `preloadSyncClock();`,
        `const { startLoopWatch } = await import(${JSON.stringify(join(src, "loop-watch.ts"))});`,
        `const stop = startLoopWatch();`,
        `const seen: string[] = [];`,
        `const g = globalThis as unknown as Record<symbol, (p: string) => void>;`,
        `const watch = g[Symbol.for("moss.syncClock.module")]!;`,
        `g[Symbol.for("moss.syncClock.module")] = (p) => { seen.push(p); watch(p); };`,
        `const { each } = await import("./user.ts");`,
        `console.log(JSON.stringify({ v: each(), seen: [...new Set(seen)] }));`,
        `stop();`,
      ].join("\n"));
      const r = Bun.spawnSync([process.execPath, join(dir, "entry.ts")], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir }, stdout: "pipe", stderr: "pipe" });
      const err = r.stderr.toString();
      const out = JSON.parse(r.stdout.toString().trim().split("\n").at(-1) ?? "{}") as { v?: number; seen?: string[] };
      expect(out.v).toBe(7);
      // fakepkg's own require of ./inner.js, by its package's name; the test's folder is "other", never its path.
      expect(out.seen).toContain("fakepkg");
      expect(out.seen?.some((p) => p.includes(dir))).toBe(false);
      const totals = err.split("\n").find((l) => l.includes("named step totals")) ?? err;
      expect(totals).toContain("sync sqlite in memory Statement.get ×1 (");
      expect(totals).toContain(`sync ffi ${sym} ×1 (`);
      expect(totals).toContain("sync Atomics.wait ×1 (");
      expect(totals).toContain("sync Bun.spawn ×1 (");
      expect(totals).toContain("sync spawn ×1 (");
      expect(err).toContain("[loop] database in memory: busy_timeout 0 ms, journal in memory");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the clock's line in each state: off, (complete), (late)", () => {
    const st = syncClockState();
    const was = { installed: st.installed, complete: st.complete };
    try {
      st.installed = false;
      expect(syncClockLine()).toBe("[loop] sync clock: off");
      st.installed = true; st.complete = true;
      expect(syncClockLine()).toBe("[loop] sync clock: installed before the program (complete)");
      st.complete = false;
      expect(syncClockLine()).toBe("[loop] sync clock: installed after the program loaded (late)");
    } finally {
      st.installed = was.installed; st.complete = was.complete;
    }
  });
});
