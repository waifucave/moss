// Shared main-process window/system pause tracker for MOSS and MOSS Code (Node only; no Electron import).
//
// Tracks whether each BrowserWindow is currently hidden from the user so renderer animations (living bot faces,
// session shards) stop drawing frames when nobody is looking:
//   - Window state (all OSes): `hide` / `show` (includes macOS Cmd+H), `minimize` / `restore`
//   - System power & lock state: `powerMonitor` `suspend` / `resume` (macOS, Windows, Linux),
//     `lock-screen` / `unlock-screen` (macOS, Windows), `user-did-resign-active` / `user-did-become-active` (macOS).
//   - Renderer-side `document.visibilityState` complements this with native full-cover / Space occlusion on macOS
//     (and minimized/hidden/native-occlusion states where Chromium reports them on Windows/Linux).
//
// Beside that a window rests (`setFront`, `setAway`): it can be seen, but it isn't in front and nobody has touched the computer for some minutes. What moves
// there by itself (the bots' faces, the sessions' marks) is held where it stands, and goes on from there when the person is back.
//
// Headless/offscreen test windows start with `shown: true` so render/smoke harnesses draw normally while still
// honoring explicit `hide`/`show`, `minimize`/`restore`, and system power events.

/** IPC channel pushed from main to every frame of a window whenever its paused state changes (boolean). */
export const WINDOW_PAUSED_CHANNEL = "moss:window-paused";

/** Sync IPC channel preload calls before first paint to read its window's initial paused state (boolean). */
export const WINDOW_PAUSED_SYNC_CHANNEL = "moss:window-paused-now";

/** Root document attribute set by preload while the window is paused (shared across contextIsolation worlds). */
export const WINDOW_PAUSED_ATTR = "data-moss-paused";

/** IPC channel pushed to every frame of a window whenever it comes to rest or goes on (boolean), and the root attribute preload sets for it. */
export const WINDOW_RESTING_CHANNEL = "moss:window-resting";
export const WINDOW_RESTING_ATTR = "data-moss-resting";

/** How long nobody touches the computer before a window that isn't in front rests. */
export const AWAY_AFTER_S = 5 * 60;

/** Asks the system now and then how long nobody touched the computer (`idle`, in seconds), and says when they are away and when they are back: seldom while
 *  somebody is there, twice a second while nobody is, so all goes on as soon as they come. */
export function watchAway(o: { idle(): number; away(on: boolean): void; after?: number; wait?: (fn: () => void, ms: number) => unknown }): void {
  const after = o.after ?? AWAY_AFTER_S, wait = o.wait ?? ((fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); });
  let away = false;
  const look = () => {
    const idle = o.idle(), now = idle >= after;
    if (now !== away) o.away((away = now));
    wait(look, away ? 500 : Math.min(20_000, Math.max(1_000, (after - idle) * 1_000)));
  };
  look();
}

/** Document event dispatched by preload whenever `WINDOW_PAUSED_ATTR` toggles. */
export const WINDOW_VISIBILITY_EVENT = "moss:visibilitychange";

export interface TrackedWindowInit {
  /** Whether the window is initially considered shown (false for real `show: false` windows until `show`; true for headless/offscreen). */
  shown: boolean;
  minimized: boolean;
  /** Called whenever this window's effective paused state changes. */
  push: (paused: boolean) => void;
  /** Whether it is in front now (it has the person's keys). */
  front?: boolean;
  /** Called whenever this window comes to rest or goes on. */
  rest?: (resting: boolean) => void;
}

interface Entry {
  shown: boolean;
  minimized: boolean;
  front: boolean;
  resting: boolean;
  rest: ((resting: boolean) => void) | undefined;
  lastSent: boolean | undefined;
  push: (paused: boolean) => void;
}

export class WindowPauseTracker {
  private suspended = false;
  private screenLocked = false;
  private userInactive = false;
  private away = false;
  private readonly windows = new Map<number, Entry>();

  /** Register a BrowserWindow by id; returns its initial paused state. */
  register(id: number, init: TrackedWindowInit): boolean {
    const entry: Entry = { shown: init.shown, minimized: init.minimized, front: init.front === true, resting: false, rest: init.rest, lastSent: undefined, push: init.push };
    this.windows.set(id, entry);
    entry.resting = this.away && !entry.front;
    const paused = this.compute(entry);
    entry.lastSent = paused;
    return paused;
  }

  /** Stop tracking a closed window. */
  unregister(id: number): void {
    this.windows.delete(id);
  }

  /** Whether a window is currently paused (unknown windows read as not paused). */
  isPaused(id: number): boolean {
    const entry = this.windows.get(id);
    return entry === undefined ? false : this.compute(entry);
  }

  /** Whether a window that can be seen rests now. */
  isResting(id: number): boolean {
    return this.windows.get(id)?.resting === true;
  }

  setFront(id: number, front: boolean): void {
    const entry = this.windows.get(id);
    if (entry === undefined || entry.front === front) return;
    entry.front = front;
    this.settle(entry);
  }

  /** Nobody has touched the computer for some minutes, or somebody has again (`watchAway`). */
  setAway(away: boolean): void {
    if (this.away === away) return;
    this.away = away;
    for (const entry of this.windows.values()) this.settle(entry);
  }

  private settle(entry: Entry): void {
    const resting = this.away && !entry.front;
    if (resting === entry.resting) return;
    entry.resting = resting;
    entry.rest?.(resting);
  }

  setShown(id: number, shown: boolean): void {
    const entry = this.windows.get(id);
    if (entry === undefined || entry.shown === shown) return;
    entry.shown = shown;
    this.syncOne(entry);
  }

  setMinimized(id: number, minimized: boolean): void {
    const entry = this.windows.get(id);
    if (entry === undefined || entry.minimized === minimized) return;
    entry.minimized = minimized;
    this.syncOne(entry);
  }

  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    this.syncAll();
  }

  setScreenLocked(locked: boolean): void {
    if (this.screenLocked === locked) return;
    this.screenLocked = locked;
    this.syncAll();
  }

  setUserInactive(inactive: boolean): void {
    if (this.userInactive === inactive) return;
    this.userInactive = inactive;
    this.syncAll();
  }

  private compute(entry: Entry): boolean {
    return this.suspended || this.screenLocked || this.userInactive || !entry.shown || entry.minimized;
  }

  private syncOne(entry: Entry): void {
    const paused = this.compute(entry);
    if (paused === entry.lastSent) return;
    entry.lastSent = paused;
    entry.push(paused);
  }

  private syncAll(): void {
    for (const entry of this.windows.values()) this.syncOne(entry);
  }
}
