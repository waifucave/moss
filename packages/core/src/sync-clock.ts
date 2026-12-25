// The sync-call clock: every synchronous call of `node:fs` (`*Sync`, `realpathSync.native` too), of `node:child_process`
// (`execSync`, `execFileSync`, `spawnSync`), `Bun.spawnSync` and `Bun.sleepSync` is timed, two clock reads a call. Each call
// adds to the loop watch's totals as `sync <call>`; one of 200 ms or more is kept, so a block the named steps don't account
// for says which call was under way in it and the KIND of path it was given (loop-watch.ts `pathKind`), never the path.
// While a call runs, `inFlight` holds its name and start (a diagnosis reads it; nothing waits on it). The watch stamps a
// call on its own clock when it returns, so a call and a block are compared on one clock.
//
// It replaces the functions on the modules' own objects. A module that imports a function by name (`import { readFileSync }
// from "node:fs"`) binds it when its graph is linked, so the clock covers it only when installed BEFORE that graph loads:
// first in the process, with the rest of the program loaded after it (`--preload`, or an entry that installs and then
// `import()`s the program by its path). Installed later it still covers `require("node:fs").x`, a default import's `fs.x`,
// and every later-loaded module. Print only: it changes no call's result, error or timing beyond the two clock reads.
//
// Its state lives on `globalThis`, never in this module: in a compiled core the preload is an entry of its own, with its own
// copy of this file, and the engine's copy (startDaemon) and the loop watch must see the clock the preload installed. The
// watch registers where a timed call goes (`SYNC_SINK`); with none registered (a Worker, a CLI command) a call is only timed.
// This file imports nothing of the core's, so the preload stays a few lines of code.
//
// A start's synchronous part is timed as a call too, up to its return: `Bun.spawn`, `node:child_process`'s `spawn`,
// `execFile`, `exec` and `fork`, and `new Worker` (the constructor's return), with no path for `Bun.spawn`.
//
// The rest of the class "a native call that can wait on the main thread" is timed the same way, with no path: `bun:sqlite`
// (a database's `run`/`exec`/`query`/`prepare` and its statements' `get`/`all`/`run`/`values`/`iterate`, named by the
// database's kind, `databaseKind`, never its path; each kind's busy_timeout and journal mode said once, at its first
// statement that isn't a PRAGMA), `Atomics.wait`, a `bun:ffi` `dlopen` and every symbol it gives, `Bun.which`, and what `node:os` asks the
// system (`hostname`, `userInfo`, `networkInterfaces` …: on Windows the machine's name is read from the registry). Module loads are not timed
// (Bun calls a plugin for an import's resolution, not around its load): each import a module resolves is handed to the watch
// by the importing module's package name only (`packageOf`), so a block names the packages whose modules loaded in it.
import { createRequire } from "node:module";

const CLOCKED = Symbol.for("moss.syncClock");
/** Where the engine's loop watch takes a timed call (loop-watch.ts registers it). */
export const SYNC_SINK = Symbol.for("moss.syncClock.sink");
const STATE = Symbol.for("moss.syncClock.state");
/** Where the watch takes a line the clock says (a database's settings); said lines wait in the state until one is registered. */
export const NOTE_SINK = Symbol.for("moss.syncClock.note");
/** Where the watch takes an import a module resolved, by the importing module's package name. */
export const MODULE_SINK = Symbol.for("moss.syncClock.module");
export type NoteSink = (line: string) => void;
export type ModuleSink = (pkg: string, coreFile?: string) => void;
/** The lines kept for a watch not yet registered. */
const NOTES_KEPT = 32;

/** A timed call: its tally name, its name, its first argument (the watch keeps only its path's kind), how long it took,
 *  and for a slow one (200 ms or more) where it was called from (`callerFrames`). */
export type SyncSink = (tallyName: string, name: string, arg: unknown, ms: number, where?: string) => void;

/** A call this long or longer is kept with where it came from (the loop watch's NOTE_MS). */
export const SLOW_SYNC_MS = 200;
/** The first calls of each tally name since the watch's last totals line that are given with where they came from, however
 *  quick, so the watch can say which callers make a name's count (`framesSampled`). */
export const FRAMES_SAMPLED = 20;
/** This file's own frames (and the compiled preload's bundle, which holds it). */
const OWN_FRAME = /[\\/]sync-clock(?:-preload)?\.[cm]?[jt]s$/;

/** A frame's file as a line says it: from the binary's embedded root (`$bunfs/root/main.js`, `~BUN/root/main.js`), or
 *  from the checkout's `packages/`, `scripts/` or a package's folder, never the folders above it (a person's home). */
export function frameFile(file: string): string {
  const f = file.replace(/\\/g, "/").replace(/^file:\/\//, "");
  for (const root of ["$bunfs/", "~BUN/"]) { const i = f.indexOf(root); if (i >= 0) return f.slice(i); }
  const at = Math.max(f.lastIndexOf("/packages/"), f.lastIndexOf("/scripts/"), f.lastIndexOf("/node_modules/"));
  return at >= 0 ? f.slice(at + 1) : f.slice(f.lastIndexOf("/") + 1);
}

/** The first two frames of `stack` outside this file, as `file:line < file:line`; undefined when none can be read.
 *  File and line only: no function's arguments or values. */
export function callerFrames(stack: string | undefined): string | undefined {
  if (stack === undefined) return undefined;
  const out: string[] = [];
  for (const raw of stack.split("\n").slice(1)) {
    const m = /\(?((?:[A-Za-z]:)?[^\s()]+?):(\d+)(?::\d+)?\)?\s*$/.exec(raw.trim());
    if (m === null) continue;
    const file = m[1]!;
    if (OWN_FRAME.test(file) || file.startsWith("node:") || !/[\\/]/.test(file)) continue;
    out.push(`${frameFile(file)}:${m[2]}`);
    if (out.length === 2) break;
  }
  return out.length === 0 ? undefined : out.join(" < ");
}
export interface SyncClockState {
  installed: boolean;
  /** Installed before the program's modules loaded: every call is timed. */
  complete: boolean;
  /** The sync call running now, if any (its name and its start on the performance clock). */
  inFlight: { name: string | undefined; at: number };
  /** Lines said before a watch took them (`NOTE_SINK`), oldest first. */
  notes: string[];
  /** The calls of each tally name given with their frames since the watch last cleared this (`clearFrameSamples`). */
  sampled: Map<string, number>;
}

const g = globalThis as unknown as Record<symbol, unknown>;
/** This thread's clock state, shared by every copy of this file in it. */
export function syncClockState(): SyncClockState {
  let s = g[STATE] as SyncClockState | undefined;
  if (s !== undefined) s.sampled ??= new Map();
  if (s === undefined) {
    s = { installed: false, complete: false, inFlight: { name: undefined, at: 0 }, notes: [], sampled: new Map() };
    g[STATE] = s;
  }
  return s;
}
/** The sync call running now, if any. */
export const inFlight = syncClockState().inFlight;

type Fn = (...args: unknown[]) => unknown;

/** Where a timed call goes and the clock it is read on (the engine's watch through `SYNC_SINK` and `performance`; a test's own).
 *  `noPath`: the call's first argument is not a path (a database's statement, `Atomics.wait`, a native symbol), so the watch
 *  is given none. */
export interface ClockOptions {
  sink?: SyncSink;
  now?: () => number;
  noPath?: boolean;
}

const toWatch: SyncSink = (tallyName, name, arg, ms, where) => {
  const sink = g[SYNC_SINK] as SyncSink | undefined;
  if (sink !== undefined) sink(tallyName, name, arg, ms, where);
};
const perfNow = (): number => performance.now();

/** Says `line` through the watch (`NOTE_SINK`), or keeps it until one is registered. */
export function sayClockNote(line: string): void {
  const sink = g[NOTE_SINK] as NoteSink | undefined;
  if (sink !== undefined) { sink(line); return; }
  const notes = syncClockState().notes;
  if (notes.length < NOTES_KEPT) notes.push(line);
}

/** Whether a call tallied as `tallyName` is given with its frames: a slow one always, else one of the first
 *  `FRAMES_SAMPLED` of its name since the last clear. */
function wantsFrames(tallyName: string, ms: number): boolean {
  if (ms >= SLOW_SYNC_MS) return true;
  const sampled = syncClockState().sampled;
  const n = sampled.get(tallyName) ?? 0;
  if (n >= FRAMES_SAMPLED) return false;
  sampled.set(tallyName, n + 1);
  return true;
}

/** Starts a new sample: the next `FRAMES_SAMPLED` calls of each name are given with their frames again (the watch, at each
 *  totals line). */
export function clearFrameSamples(): void {
  syncClockState().sampled.clear();
}

/** The files open by `openSync` now, by their number, so a flush or a write is told by its file as an open is. */
const opened = new Map<unknown, string>();
const OPENED_MAX = 512;

/** One call of `orig` timed as `label` (tallied as `tallyName`): two clock reads, the frames only for a slow one. */
function runTimed(label: string, tallyName: string, orig: Fn, self: unknown, args: ArrayLike<unknown>, sink: SyncSink, now: () => number, noPath: boolean): unknown {
  const flight = syncClockState().inFlight;
  let arg: unknown = typeof args[0] === "number" && !noPath ? opened.get(args[0]) ?? args[0] : args[0];
  // A timed call made inside another (node's `spawn` is built on `Bun.spawn`) is the outer call's time, counted once.
  if (label === "closeSync") { const file = opened.get(args[0]); opened.delete(args[0]); if (file !== undefined) arg = file; }
  if (flight.name !== undefined) return orig.apply(self, args as unknown[]);
  const t0 = now();
  flight.name = label;
  flight.at = t0;
  try {
    const out = orig.apply(self, args as unknown[]);
    if (label === "openSync" && typeof args[0] === "string") {
      if (opened.size >= OPENED_MAX) opened.clear();
      opened.set(out, args[0]);
    }
    return out;
  } finally {
    const ms = now() - t0;
    flight.name = undefined;
    // Where the call came from: read for a slow one and for the first few of each name in a totals window, so most quick
    // calls pay nothing for it.
    const where = wantsFrames(tallyName, ms) ? callerFrames(new Error().stack) : undefined;
    sink(tallyName, label, noPath ? undefined : arg, ms, where);
  }
}

/** A function's own properties a timed copy carries (`realpathSync.native`, a native symbol's `ptr`), not its own shape. */
const SHAPE = new Set(["length", "name", "prototype", "caller", "arguments"]);

/** `owner[key]` timed as `label`, its own properties (`realpathSync.native`, a native symbol's `ptr`) carried over, and a
 *  function among them (`.native`) timed too. */
export function clockFunction(owner: Record<string, unknown>, key: string, label: string, o: ClockOptions = {}): void {
  const orig = owner[key] as Fn | undefined;
  if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) return;
  const tallyName = `sync ${label}`;
  const sink = o.sink ?? toWatch;
  const now = o.now ?? perfNow;
  const noPath = o.noPath === true;
  const timed = function (this: unknown): unknown {
    // eslint-disable-next-line prefer-rest-params
    return runTimed(label, tallyName, orig, this, arguments, sink, now, noPath);
  };
  // Its symbol-keyed ones too: `exec` and `execFile` carry `util.promisify.custom`, which `promisify` reads.
  for (const k of [...Object.getOwnPropertyNames(orig), ...Object.getOwnPropertySymbols(orig)]) {
    if (typeof k === "string" ? SHAPE.has(k) : k === CLOCKED) continue;
    const d = Object.getOwnPropertyDescriptor(orig, k)!;
    Object.defineProperty(timed, k, "value" in d ? { value: d.value, writable: true, enumerable: d.enumerable === true, configurable: true } : d);
  }
  Object.defineProperty(timed, CLOCKED, { value: true });
  Object.defineProperty(timed, "name", { value: orig.name });
  // One level only: a native symbol's `.native` has a `.native` of its own.
  if (!label.endsWith(".native") && typeof (orig as unknown as { native?: unknown }).native === "function") clockFunction(timed as unknown as Record<string, unknown>, "native", `${label}.native`, o);
  owner[key] = timed;
}

/** `owner[key]`, a class (`Worker`), its construction timed as `label` up to the constructor's return (the synchronous part
 *  of a start): `new` gives the same object, `instanceof` and a subclass hold, and every property reads through. */
export function clockConstructor(owner: Record<string, unknown>, key: string, label: string, o: ClockOptions = {}): void {
  const orig = owner[key] as (new (...args: unknown[]) => object) | undefined;
  if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) return;
  const tallyName = `sync ${label}`;
  const sink = o.sink ?? toWatch;
  const now = o.now ?? perfNow;
  const noPath = o.noPath === true;
  owner[key] = new Proxy(orig, {
    construct(target, args, newTarget) {
      const flight = syncClockState().inFlight;
      const t0 = now();
      flight.name = label;
      flight.at = t0;
      try {
        return Reflect.construct(target, args, newTarget);
      } finally {
        const ms = now() - t0;
        flight.name = undefined;
        const where = wantsFrames(tallyName, ms) ? callerFrames(new Error().stack) : undefined;
        sink(tallyName, label, noPath ? undefined : args[0], ms, where);
      }
    },
    get(target, p, receiver) {
      return p === CLOCKED ? true : Reflect.get(target, p, receiver);
    },
  });
}

/** The file names a database is named by its folder for (`sessions/index.db` is "sessions"). */
const GENERIC_DB = new Set(["index", "data", "db", "store", "state", "database"]);
/** A database's kind as a line says it: its file's name without the extension (its folder's for a generic name), never its
 *  path; "in memory" for one with no file. */
export function databaseKind(filename: unknown): string {
  if (typeof filename !== "string" || filename === "" || filename === ":memory:") return "in memory";
  const parts = filename.replace(/\\/g, "/").split("/").filter((p) => p !== "");
  let base = (parts.at(-1) ?? "").replace(/\.(?:db3?|sqlite3?)$/i, "");
  if (GENERIC_DB.has(base.toLowerCase()) && parts.length > 1) base = parts.at(-2)!;
  return base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40) || "unnamed";
}

/** The package a module belongs to, by its file: the package under its last `node_modules`, the checkout's `packages/<name>`,
 *  "scripts", "the program" (a compiled binary's own root) or "other" (anywhere else: never a folder's name). */
/** A module of the core's own source, by its path under `packages/core/src` (a block names which of its files imported);
 *  undefined for any other file, whose path is never said. */
export function coreFileOf(file: unknown): string | undefined {
  if (typeof file !== "string") return undefined;
  const f = file.replace(/\\/g, "/");
  const at = f.lastIndexOf("/packages/core/src/");
  return at < 0 || f.includes("/node_modules/") ? undefined : f.slice(at + "/packages/core/src/".length) || undefined;
}

export function packageOf(file: unknown): string {
  if (typeof file !== "string" || file === "") return "other";
  const f = file.replace(/\\/g, "/");
  const nm = f.lastIndexOf("/node_modules/");
  if (nm >= 0) {
    const [a = "", b] = f.slice(nm + "/node_modules/".length).split("/");
    return (a.startsWith("@") && b !== undefined ? `${a}/${b}` : a) || "other";
  }
  if (f.includes("$bunfs/") || f.includes("~BUN/")) return "the program";
  const pk = f.lastIndexOf("/packages/");
  if (pk >= 0) return f.slice(pk + "/packages/".length).split("/")[0] || "other";
  if (f.includes("/scripts/")) return "scripts";
  return "other";
}

/** A database's journal mode, from its file's header (bytes 18 and 19: 2 is WAL), read with the untimed `fs`: no statement
 *  is run, so reading it never waits on the database's lock. */
type HeaderReader = (file: string) => Uint8Array | undefined;
function journalOf(filename: unknown, header: HeaderReader | undefined): string {
  if (typeof filename !== "string" || filename === "" || filename === ":memory:") return "in memory";
  const h = header?.(filename);
  if (h === undefined) return "unread";
  if (h.length < 20) return "none yet (an empty file)";
  return h[18] === 2 && h[19] === 2 ? "wal" : h[18] === 1 && h[19] === 1 ? "rollback" : "unknown";
}

const STATEMENT_CALLS = ["get", "all", "run", "values", "iterate"] as const;
const DATABASE_CALLS = ["run", "exec", "query", "prepare", "close"] as const;
const PRAGMA = /^\s*pragma\b/i;

/** `bun:sqlite` timed: the database's calls on its prototype (`close` too: it can checkpoint), each statement's calls (they
 *  are its own properties) as `query`/`prepare` hand it out, named `sqlite <kind> <call>`. A transaction (`transaction(fn)`
 *  and its `deferred`/`immediate`/`exclusive`) is timed whole: its BEGIN and COMMIT are statements Bun prepares itself. Opening one (`new Database`) is not
 *  timed: the class is not replaced, and SQLite reads nothing of the file until the first statement. */
export function clockSqlite(sqlite: { Database?: { prototype: Record<string, unknown> } }, o: ClockOptions & { header?: HeaderReader; note?: NoteSink } = {}): void {
  const proto = sqlite.Database?.prototype;
  if (proto === undefined) return;
  const sink = o.sink ?? toWatch;
  const now = o.now ?? perfNow;
  const note = o.note ?? sayClockNote;
  type Named = { kind: string; labels: Map<string, [string, string]>; said: boolean };
  const named = new WeakMap<object, Named>();
  const said = new Set<string>();
  const origPrepare = proto.prepare as Fn;
  const nameOf = (db: object): Named => {
    let n = named.get(db);
    if (n === undefined) {
      n = { kind: databaseKind((db as { filename?: unknown }).filename), labels: new Map(), said: false };
      named.set(db, n);
    }
    return n;
  };
  const labelOf = (n: Named, call: string): [string, string] => {
    let l = n.labels.get(call);
    if (l === undefined) { l = [`sqlite ${n.kind} ${call}`, `sync sqlite ${n.kind} ${call}`]; n.labels.set(call, l); }
    return l;
  };
  // Its busy_timeout (a setting of the connection: reading it touches no file) and its journal mode (its file's header).
  const saySettings = (db: object, n: Named): void => {
    n.said = true;
    let busy = "unread";
    try {
      const st = origPrepare.call(db, "PRAGMA busy_timeout") as { get(): unknown; finalize?(): void };
      const row = st.get();
      st.finalize?.();
      const v = row !== null && typeof row === "object" ? Object.values(row)[0] : undefined;
      if (typeof v === "number") busy = `${v} ms`;
    } catch { /* closed or not readable: said as unread */ }
    const line = `[loop] database ${n.kind}: busy_timeout ${busy}, journal ${journalOf((db as { filename?: unknown }).filename, o.header)}`;
    if (said.has(line) || said.size >= 64) return;
    said.add(line);
    note(line);
  };
  const clockStatement = (st: Record<string, unknown>, n: Named): void => {
    // A cached statement (`query`) comes back on every call: one look, then nothing.
    if ((st as Record<symbol, unknown>)[CLOCKED] === true) return;
    try { Object.defineProperty(st, CLOCKED, { value: true }); } catch { /* frozen: its calls are checked one by one */ }
    for (const call of STATEMENT_CALLS) {
      const orig = st[call] as Fn | undefined;
      if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) continue;
      const [label, tallyName] = labelOf(n, `Statement.${call}`);
      const timed = function (this: unknown): unknown {
        // eslint-disable-next-line prefer-rest-params
        const out = runTimed(label, tallyName, orig, this, arguments, sink, now, true);
        // `iterate` steps the statement in each `next`: each step is timed.
        if (call === "iterate" && out !== null && typeof out === "object" && typeof (out as { next?: unknown }).next === "function") {
          const it = out as { next: Fn };
          const step = it.next;
          const [stepLabel, stepTally] = labelOf(n, "Statement.iterate.next");
          it.next = function (this: unknown): unknown {
            // eslint-disable-next-line prefer-rest-params
            return runTimed(stepLabel, stepTally, step, this, arguments, sink, now, true);
          };
        }
        return out;
      };
      Object.defineProperty(timed, CLOCKED, { value: true });
      st[call] = timed;
    }
  };
  for (const call of DATABASE_CALLS) {
    const orig = proto[call] as Fn | undefined;
    if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) continue;
    const handsStatement = call === "query" || call === "prepare";
    const timed = function (this: object, sql: unknown): unknown {
      const n = nameOf(this);
      if (!n.said && typeof sql === "string" && !PRAGMA.test(sql)) saySettings(this, n);
      const [label, tallyName] = labelOf(n, call);
      // eslint-disable-next-line prefer-rest-params
      const out = runTimed(label, tallyName, orig, this, arguments, sink, now, true);
      if (handsStatement && out !== null && typeof out === "object") clockStatement(out as Record<string, unknown>, n);
      return out;
    };
    Object.defineProperty(timed, CLOCKED, { value: true });
    Object.defineProperty(timed, "name", { value: orig.name });
    proto[call] = timed;
  }
  const transaction = proto.transaction as Fn | undefined;
  if (typeof transaction === "function" && (transaction as unknown as Record<symbol, unknown>)[CLOCKED] !== true) {
    const timed = function (this: object): unknown {
      // eslint-disable-next-line prefer-rest-params
      const holder: Record<string, unknown> = { tx: transaction.apply(this, arguments as unknown as unknown[]) };
      const label = labelOf(nameOf(this), "transaction")[0];
      clockFunction(holder, "tx", label, { sink, now, noPath: true });
      const tx = holder.tx as Record<string, unknown>;
      for (const k of ["deferred", "immediate", "exclusive"]) clockFunction(tx, k, `${label}.${k}`, { sink, now, noPath: true });
      return tx;
    };
    Object.defineProperty(timed, CLOCKED, { value: true });
    Object.defineProperty(timed, "name", { value: transaction.name });
    proto.transaction = timed;
  }
}

/** `bun:ffi`'s `dlopen` handing out its symbols timed, each as `ffi <symbol>`. */
export function clockFfi(ffi: Record<string, unknown>, o: ClockOptions = {}): void {
  const orig = ffi.dlopen as Fn | undefined;
  if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) return;
  const timed = function (this: unknown): unknown {
    // eslint-disable-next-line prefer-rest-params
    const lib = runTimed("dlopen", "sync dlopen", orig, this, arguments, o.sink ?? toWatch, o.now ?? perfNow, true) as { symbols?: Record<string, unknown> } | undefined;
    const symbols = lib?.symbols;
    if (symbols !== undefined && symbols !== null) for (const k of Object.keys(symbols)) clockFunction(symbols, k, `ffi ${k}`, { ...o, noPath: true });
    return lib;
  };
  Object.defineProperty(timed, CLOCKED, { value: true });
  Object.defineProperty(timed, "name", { value: orig.name });
  ffi.dlopen = timed;
}

/** Each import a module resolves, handed to the watch (`MODULE_SINK`) by the importing module's package. Bun calls no plugin
 *  for a bare package name or a built-in, only for a path (`./x`, `/x`): a package's own modules are seen by their imports
 *  of each other. A compiled core resolves none at run time (its modules are in its bundle). */
function watchModules(): void {
  const plugin = (Bun as unknown as { plugin?: (p: unknown) => unknown }).plugin;
  if (typeof plugin !== "function") return;
  Bun.plugin({
    name: "moss-sync-clock-modules",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const sink = g[MODULE_SINK] as ModuleSink | undefined;
        if (sink !== undefined) sink(packageOf(args.importer), coreFileOf(args.importer));
        return undefined;
      });
    },
  });
}

/** What `node:os` asks the system for, each a call that can wait. */
export const OS_CALLS = ["hostname", "userInfo", "networkInterfaces", "cpus", "homedir", "version", "release", "uptime", "totalmem", "freemem", "loadavg"] as const;

/** Installs the clock once per thread; true when this call installed it. `beforeTheProgram`: called before the program's
 *  modules loaded (sync-clock-preload.ts), so every call is timed and a block with none in it can say so. */
export function installSyncClock(o: { beforeTheProgram?: boolean } = {}): boolean {
  const state = syncClockState();
  if (state.installed) return false;
  state.installed = true;
  state.complete = o.beforeTheProgram === true;
  const req = createRequire(import.meta.url);
  const fs = req("node:fs") as Record<string, unknown>;
  // The database header's reader, from the untimed functions (taken before they are replaced).
  const [openSync, readSync, closeSync] = [fs.openSync, fs.readSync, fs.closeSync] as [Fn, Fn, Fn];
  const header: HeaderReader = (file) => {
    let fd: unknown;
    try {
      fd = openSync(file, "r");
      const buf = new Uint8Array(20);
      const n = readSync(fd, buf, 0, 20, 0) as number;
      return buf.subarray(0, n);
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ }
    }
  };
  for (const k of Object.keys(fs)) if (k.endsWith("Sync") && typeof fs[k] === "function") clockFunction(fs, k, k);
  if (process.platform === "win32") {
    // Time only the synchronous handoff to the file worker, never the
    // promise's lifetime. Keep paths, buffers and options out of the samples.
    const files = req("node:fs/promises") as Record<string, unknown>;
    for (const k of ["open", "stat", "lstat", "realpath", "readdir", "readFile", "writeFile", "mkdir", "mkdtemp", "rm", "rename"]) {
      if (Object.getOwnPropertyDescriptor(files, k)?.writable) clockFunction(files, k, `queue fs.${k}`, { noPath: true });
    }
  }
  const cp = req("node:child_process") as Record<string, unknown>;
  for (const k of ["execSync", "execFileSync", "spawnSync"]) clockFunction(cp, k, k);
  // A start's synchronous part, up to the call's return (the child's own run is not on this thread): the program found,
  // the process made, its pipes set up.
  for (const k of ["spawn", "execFile", "exec", "fork"]) clockFunction(cp, k, k);
  // Bun's own object, passed as it is (never bound to another name: the macros pin, registry/tests/build-macros.test.ts).
  clockFunction(Bun as unknown as Record<string, unknown>, "spawnSync", "Bun.spawnSync");
  clockFunction(Bun as unknown as Record<string, unknown>, "sleepSync", "Bun.sleepSync");
  clockFunction(Bun as unknown as Record<string, unknown>, "spawn", "Bun.spawn", { noPath: true });
  clockFunction(Bun as unknown as Record<string, unknown>, "which", "Bun.which", { noPath: true });
  const os = req("node:os") as Record<string, unknown>;
  for (const k of OS_CALLS) clockFunction(os, k, `os.${k}`, { noPath: true });
  if (typeof (globalThis as { Worker?: unknown }).Worker === "function") clockConstructor(globalThis as unknown as Record<string, unknown>, "Worker", "new Worker");
  clockFunction(Atomics as unknown as Record<string, unknown>, "wait", "Atomics.wait", { noPath: true });
  try { clockSqlite(req("bun:sqlite") as Parameters<typeof clockSqlite>[0], { header }); } catch { /* no bun:sqlite here */ }
  try { clockFfi(req("bun:ffi") as Record<string, unknown>); } catch { /* no bun:ffi here */ }
  try { watchModules(); } catch { /* no plugins here */ }
  return true;
}

/** Whether the clock is installed in this thread. */
export const syncClockOn = (): boolean => syncClockState().installed;

/** The line an engine says of its clock at its watch's start and stop: the acceptance verdict fails a unit whose engine
 *  says "(late)" (it would miss every call of a function imported by name). */
export function syncClockLine(): string {
  const s = syncClockState();
  return `[loop] sync clock: ${!s.installed ? "off" : s.complete ? "installed before the program (complete)" : "installed after the program loaded (late)"}`;
}

/** Installs the clock first, unless MOSS_SYNC_CLOCK=0 (the preloads' one line). */
export function preloadSyncClock(): void {
  if (process.env.MOSS_SYNC_CLOCK !== "0") installSyncClock({ beforeTheProgram: true });
}
