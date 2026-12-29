import fs from "node:fs";
import { basename, dirname } from "node:path";
import type { Settings } from "./settings";

/** Error → message without assuming the thrown value is an Error (a `throw "str"` must not
 *  become `undefined`). Used for both the load-throw and apply-throw log lines. */
const msg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface SettingsWatcherDeps<T = Settings> {
  path: string; // dirs.settingsPath
  load: (path: string) => T; // loadSettings (throws on parse failure)
  // The atomic swap + feature-flag diff (T4 wires the real one). MAY be async: T4's makeApply
  // returns Promise<void> (its drain gate awaits — e.g. a CU-disable drain up to 10s). The
  // watcher awaits it, so a rejection is caught and prevSnapshot advances only after it resolves.
  apply: (prev: T | null, next: T) => void | Promise<void>;
  /** Invalidate authority synchronously before debounce coalesces revoke-and-restore edits. */
  onChangeObserved?: () => void;
  debounceMs?: number; // default 150
  watch?: (path: string, cb: () => void) => { close(): void }; // injectable fs.watch seam for tests
  /** How often the file's stat is compared, for a change whose event is late or never comes. Default
   *  `SETTINGS_POLL_MS` with the real fs.watch; none with an injected `watch` unless given; 0 turns it off. */
  pollMs?: number;
  log?: (msg: string) => void;
}

/** The stat look's interval. macOS delivers an fs.watch event on settings.json seconds after the write when much else
 *  is watched (the plugin registry's folders: measured 3.7 s, 9 s and past 16 s with the bundled model plugins, past
 *  30 s on 14f's acceptance), so a change to the reviewer role or any setting waited that long; the stat look bounds
 *  it. It was one stat a second; five seconds bounds the notice just as surely against those measured latencies (the
 *  event itself usually arrives first) and costs an idle engine a fifth of the wakeups. */
export const SETTINGS_POLL_MS = 5_000;

/** When `start` re-reads the file after arming its watch: the next tick, then after FSEvents' arming latency. */
const CATCH_UP_AFTER_MS = [0, 1_000] as const;

/** Same settings, by their JSON (both sides come from the same loader). */
function sameContent(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

/**
 * Watches settings.json for changes, debounces bursts, reloads with keep-last-good on a torn
 * file, and calls the injected `apply(prev, next)` exactly once per settled good change. Owns
 * only the prev-snapshot used for diffing — the actual reference swap lives in `apply` (T4).
 */
export class SettingsWatcher<T = Settings> {
  private readonly path: string;
  private readonly load: (path: string) => T;
  private readonly apply: (prev: T | null, next: T) => void | Promise<void>;
  private readonly debounceMs: number;
  private readonly onChangeObserved?: () => void;
  private readonly watchFn: (path: string, cb: () => void) => { close(): void };
  private readonly log: (msg: string) => void;
  private readonly pollMs: number;
  private poller: ReturnType<typeof setInterval> | null = null;
  /** The file's stat as last looked at (mtime, size, inode). */
  private statKey: string | undefined;

  private prevSnapshot: T | null = null;
  private watcher: { close(): void } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private catchUps: ReturnType<typeof setTimeout>[] = [];
  /** An event has come since `start`: the watch is armed, and the catch-up has nothing to add. */
  private eventSeen = false;
  private stopped = false;
  // Single-flight guard: at most one apply in flight (an apply may await a multi-second drain).
  // Changes arriving during an in-flight apply set `pendingReload`, which the runner's loop picks
  // up once — so N overlapping changes collapse to exactly ONE follow-up apply of the LATEST file.
  private applying = false;
  private pendingReload = false;

  constructor(deps: SettingsWatcherDeps<T>) {
    this.path = deps.path;
    this.load = deps.load;
    this.apply = deps.apply;
    this.debounceMs = deps.debounceMs ?? 150;
    this.onChangeObserved = deps.onChangeObserved;
    this.watchFn = deps.watch ?? watchSettingsFile;
    this.log = deps.log ?? (() => {});
    this.pollMs = deps.pollMs ?? (deps.watch === undefined ? SETTINGS_POLL_MS : 0);
  }

  private statOf(): string | undefined {
    try {
      const st = fs.statSync(this.path);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      return undefined;
    }
  }

  /** The stat look: a file whose stat changed since the last look goes through the same path as an fs event. */
  private poll(): void {
    if (this.stopped) return;
    const now = this.statOf();
    if (now === this.statKey) return;
    this.statKey = now;
    this.onFsEvent();
  }

  start(prev: T | null): void {
    // Idempotent re-arm: if already watching (double start), close the old fs.watch handle and
    // clear any pending timer first so the previous watcher can't also drive an apply (no leak).
    this.teardown();
    this.prevSnapshot = prev;
    this.stopped = false;
    this.eventSeen = false;
    this.watcher = this.watchFn(this.path, () => this.onFsEvent());
    if (this.pollMs > 0) {
      this.statKey = this.statOf();
      this.poller = setInterval(() => this.poll(), this.pollMs);
      this.poller.unref?.();
    }
    // fs.watch arms its stream asynchronously (macOS FSEvents especially), so an edit made just after `start` can
    // raise no event, and the daemon would run on stale settings until the next edit. Catch up by re-reading the
    // file on the next tick, and once more after the stream has surely armed: a file that differs from what
    // `start` was given goes through the normal reload, and one that doesn't costs a parse.
    for (const ms of CATCH_UP_AFTER_MS) {
      const t = setTimeout(() => this.catchUp(), ms);
      t.unref?.();
      this.catchUps.push(t);
    }
  }

  private catchUp(): void {
    if (this.stopped || this.eventSeen) return;
    let now: T;
    try { now = this.load(this.path); } catch { return; } // torn or missing: the watcher's own path handles it
    if (sameContent(now, this.prevSnapshot)) return;
    this.onChangeObserved?.();
    void this.runReload();
  }

  stop(): void {
    this.stopped = true;
    this.teardown();
  }

  /** Close the watch handle and cancel any queued debounce timer. Shared by stop() and start()'s
   *  re-arm guard; safe to call when nothing is armed. Does NOT touch the `stopped` flag —
   *  callers set that per their own semantics (stop() sets it, start() clears it after). */
  private teardown(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.poller !== null) clearInterval(this.poller);
    this.poller = null;
    for (const t of this.catchUps) clearTimeout(t);
    this.catchUps = [];
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private onFsEvent(): void {
    if (this.stopped) return;
    // The stat this change left: the next look doesn't take the same change again.
    if (this.pollMs > 0) this.statKey = this.statOf();
    this.eventSeen = true;
    this.onChangeObserved?.();
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onDebounced(), this.debounceMs);
    this.timer.unref?.();
  }

  private onDebounced(): void {
    this.timer = null;
    if (this.stopped) return;
    // Floating is safe: runReload catches everything internally and never rejects.
    void this.runReload();
  }

  /**
   * Single-flight reload runner. If an apply is already in flight, just flag a pending reload and
   * return — the in-flight cycle's loop will pick it up (coalescing a burst of changes during a
   * long apply into ONE follow-up apply reading the LATEST file). Otherwise, drain the load→apply
   * cycle until no reload is pending. Catches both a torn-file load throw and a sync-throw OR
   * async-reject from apply; advances `prevSnapshot` only after a SUCCESSFUL awaited apply.
   */
  private async runReload(): Promise<void> {
    if (this.applying) {
      // An apply (e.g. a 10s CU-disable drain) is in flight → coalesce; let it pick this up.
      this.pendingReload = true;
      return;
    }
    this.applying = true;
    try {
      do {
        this.pendingReload = false;
        if (this.stopped) break; // stop() mid-drain: don't start a new cycle (in-flight one finishes)
        let next: T;
        try {
          next = this.load(this.path);
        } catch (err) {
          // torn file — keep last-known-good, do NOT call apply, do NOT advance prevSnapshot.
          // Stays in the loop only if another change set pendingReload while we were here.
          this.log(`settings reload failed, keeping previous: ${msg(err)}`);
          continue;
        }
        try {
          await this.apply(this.prevSnapshot, next);
          // Advance ONLY after a SUCCESSFUL awaited apply — so a failed apply leaves prevSnapshot
          // at last-known-good and the NEXT good change re-diffs against it (daemon re-converges).
          this.prevSnapshot = next;
        } catch (err) {
          // A sync throw OR an async rejection both land here; must NEVER escape (an uncaught
          // rejection off a timer tick would crash the daemon). prevSnapshot NOT advanced.
          this.log(`settings apply failed, keeping previous: ${msg(err)}`);
        }
      } while (this.pendingReload);
    } finally {
      this.applying = false;
    }
  }
}

/**
 * Does a parent-directory event name the watched file? Its own name, a TEMP spelling of it (its name plus
 * any suffix — `settings.json.tmp`, `settings.json.<pid>.<hex>.tmp`, an editor's `settings.json~`), or no
 * name at all (a platform event without one).
 *
 * Round 6 (measured on macOS, in a busy process): after an atomic replace — a temp file renamed over the
 * target, which is how `updateSdkSettings` and most editors save — the directory event carried the TEMP
 * file's name only (`rename settings.json.tmp`), never the target's. Filtering on the exact name alone
 * missed every such save; a stale event from an earlier write sometimes hid that. A spurious reload costs a
 * JSON parse: the watcher keeps the last good value and applies only what loads.
 */
export function namesWatchedFile(filename: string | Buffer | null | undefined, name: string): boolean {
  if (filename === null || filename === undefined) return true;
  const f = String(filename);
  return f === name || f.startsWith(`${name}.`) || f.startsWith(`${name}~`);
}

/**
 * WS-21: a `watch` seam for a file that may not exist yet and is replaced by atomic rename (both are
 * true of `sdk/settings.json` and `sdk/.moss.json`): watch its PARENT directory and fire on events
 * naming the file or a temp spelling of it (`namesWatchedFile`). A file watch would fail on a missing
 * file and, on some platforms, go deaf after the first rename replaces the inode it holds.
 */
export function watchViaParentDir(path: string, cb: () => void): { close(): void } {
  const name = basename(path);
  const w = fs.watch(dirname(path), (_event, filename) => {
    if (namesWatchedFile(filename, name)) cb();
  });
  return { close: () => w.close() };
}

/** `settings.json`: a save replaces it on macOS and Windows (`saveJsonFile`), as the person's editor may anywhere, after which a watch on
 *  the file itself can be deaf, so its folder is watched; where the person linked it elsewhere, the folder of the file it leads to as well. */
export function watchSettingsFile(path: string, cb: () => void): { close(): void } {
  const watches = [watchViaParentDir(path, cb)];
  try {
    if (fs.lstatSync(path).isSymbolicLink()) watches.push(watchViaParentDir(fs.realpathSync(path), cb));
  } catch { /* not there yet: the folder's watch names it when it comes */ }
  return { close: () => { for (const w of watches) w.close(); } };
}
