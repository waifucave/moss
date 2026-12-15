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
import { createRequire } from "node:module";

const CLOCKED = Symbol.for("moss.syncClock");
/** Where the engine's loop watch takes a timed call (loop-watch.ts registers it). */
export const SYNC_SINK = Symbol.for("moss.syncClock.sink");
const STATE = Symbol.for("moss.syncClock.state");

/** A timed call: its tally name, its name, its first argument (the watch keeps only its path's kind), how long it took,
 *  and for a slow one (200 ms or more) where it was called from (`callerFrames`). */
export type SyncSink = (tallyName: string, name: string, arg: unknown, ms: number, where?: string) => void;

/** A call this long or longer is kept with where it came from (the loop watch's NOTE_MS). */
export const SLOW_SYNC_MS = 200;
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
}

const g = globalThis as unknown as Record<symbol, unknown>;
/** This thread's clock state, shared by every copy of this file in it. */
export function syncClockState(): SyncClockState {
  let s = g[STATE] as SyncClockState | undefined;
  if (s === undefined) {
    s = { installed: false, complete: false, inFlight: { name: undefined, at: 0 } };
    g[STATE] = s;
  }
  return s;
}
/** The sync call running now, if any. */
export const inFlight = syncClockState().inFlight;

type Fn = (...args: unknown[]) => unknown;

/** Where a timed call goes and the clock it is read on (the engine's watch through `SYNC_SINK` and `performance`; a test's own). */
export interface ClockOptions {
  sink?: SyncSink;
  now?: () => number;
}

const toWatch: SyncSink = (tallyName, name, arg, ms, where) => {
  const sink = g[SYNC_SINK] as SyncSink | undefined;
  if (sink !== undefined) sink(tallyName, name, arg, ms, where);
};

/** `owner[key]` timed as `label`, its own properties (`realpathSync.native`) carried over and timed too. */
export function clockFunction(owner: Record<string, unknown>, key: string, label: string, o: ClockOptions = {}): void {
  const orig = owner[key] as Fn | undefined;
  if (typeof orig !== "function" || (orig as unknown as Record<symbol, unknown>)[CLOCKED] === true) return;
  const tallyName = `sync ${label}`;
  const sink = o.sink ?? toWatch;
  const now = o.now ?? (() => performance.now());
  const flight = syncClockState().inFlight;
  const timed = function (this: unknown): unknown {
    const t0 = now();
    flight.name = label;
    flight.at = t0;
    try {
      // eslint-disable-next-line prefer-rest-params
      return orig.apply(this, arguments as unknown as unknown[]);
    } finally {
      const ms = now() - t0;
      flight.name = undefined;
      // Where a slow call came from: read only for one of 200 ms or more, so a quick call pays nothing for it.
      const where = ms >= SLOW_SYNC_MS ? callerFrames(new Error().stack) : undefined;
      // eslint-disable-next-line prefer-rest-params
      sink(tallyName, label, arguments[0], ms, where);
    }
  };
  for (const k of Object.keys(orig)) (timed as unknown as Record<string, unknown>)[k] = (orig as unknown as Record<string, unknown>)[k];
  Object.defineProperty(timed, CLOCKED, { value: true });
  Object.defineProperty(timed, "name", { value: orig.name });
  if (typeof (orig as unknown as { native?: unknown }).native === "function") clockFunction(timed as unknown as Record<string, unknown>, "native", `${label}.native`, o);
  owner[key] = timed;
}

/** Installs the clock once per thread; true when this call installed it. `beforeTheProgram`: called before the program's
 *  modules loaded (sync-clock-preload.ts), so every call is timed and a block with none in it can say so. */
export function installSyncClock(o: { beforeTheProgram?: boolean } = {}): boolean {
  const state = syncClockState();
  if (state.installed) return false;
  state.installed = true;
  state.complete = o.beforeTheProgram === true;
  const req = createRequire(import.meta.url);
  const fs = req("node:fs") as Record<string, unknown>;
  for (const k of Object.keys(fs)) if (k.endsWith("Sync") && typeof fs[k] === "function") clockFunction(fs, k, k);
  const cp = req("node:child_process") as Record<string, unknown>;
  for (const k of ["execSync", "execFileSync", "spawnSync"]) clockFunction(cp, k, k);
  // Bun's own object, passed as it is (never bound to another name: the macros pin, registry/tests/build-macros.test.ts).
  clockFunction(Bun as unknown as Record<string, unknown>, "spawnSync", "Bun.spawnSync");
  clockFunction(Bun as unknown as Record<string, unknown>, "sleepSync", "Bun.sleepSync");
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
