// How an app leaves when a signal ends it.
//
// Linux ends every process of an app together at a logout or a shutdown: the app's own and Chromium's helpers, the one that draws among them. Chromium then starts
// that one again, fails at once (what starts its helpers is gone as well), and after a few tries, some milliseconds, gives up with "GPU process isn't usable.
// Goodbye." and crashes the app: a crash report for a plain logout. An ordinary exit takes longer than that. So the main thread stands still for a moment, which
// keeps Chromium from starting anything more, and looks at the helpers: when one ended with the signal, the app ends itself on the spot (nothing is left to close: the
// windows' processes and their storage are gone too). When none did (a plain `kill` of the app alone) it leaves the ordinary way.
// On a busy machine Chromium can be through its tries before the signal's turn comes on the main thread: gpu-guard.ts sees that at the first try.
//
// Pure but for its defaults, so it runs under a test with no Electron.
import { readFileSync } from "node:fs";

/** How long the helpers are looked at. */
export const HELPERS_LOOK_MS = 100;
const STEP_MS = 10;

/** The processes this one started and hasn't collected, by `/proc`: Chromium's two starters of helpers among them, which it never starts again, so they stay to be seen
 *  as ended. (Its own list of helpers doesn't do for that: one that ended may be off it and its successor on it by the time a signal is handled.) */
export function childrenByProc(read: (path: string) => string = (p) => readFileSync(p, "utf8"), pid = process.pid): number[] {
  try { return read(`/proc/${pid}/task/${pid}/children`).split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number); } catch { return []; }
}

/** Whether process `pid` has ended (gone, or a zombie its parent hasn't collected), by `/proc`. */
export function endedByProc(pid: number, read: (path: string) => string = (p) => readFileSync(p, "utf8")): boolean {
  let text: string;
  try { text = read(`/proc/${pid}/stat`); } catch { return true; }
  // `pid (name) state …`: the name may hold anything, a bracket too.
  return /^[ZX]/.test(text.slice(text.lastIndexOf(")") + 2));
}

export interface SignalLeave {
  platform: NodeJS.Platform;
  /** The pids of the app's helper processes as Chromium lists them (`app.getAppMetrics()` but for the main one), looked at beside `children`. */
  helpers: readonly number[];
  children?(): readonly number[];
  /** The ordinary exit. */
  exit(): void;
  /** Ends this process on the spot (default: a SIGKILL to itself, which leaves no crash report). */
  end?(): void;
  ended?(pid: number): boolean;
  /** Stands still (default: blocks the thread). */
  still?(ms: number): void;
}

/** Whether one of `pids` has ended or ends within `HELPERS_LOOK_MS`, the thread standing still between two looks. */
export function endsSoon(pids: () => readonly number[], ended = (pid: number): boolean => endedByProc(pid), still = standStill): boolean {
  for (let waited = 0; waited <= HELPERS_LOOK_MS; waited += STEP_MS) {
    if (pids().some(ended)) return true;
    still(STEP_MS);
  }
  return false;
}

function standStill(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

/** Ends this process on the spot: a SIGKILL to itself, which leaves no crash report. */
export function endOnTheSpot(): void { process.kill(process.pid, "SIGKILL"); }

/** Leaves after a signal; answers how. The caller has told whoever is to hear of it. */
export function leaveAtSignal(o: SignalLeave): "with its helpers" | "alone" {
  const children = o.children ?? (() => childrenByProc());
  if (o.platform === "linux" && endsSoon(() => [...o.helpers, ...children()], o.ended, o.still)) { (o.end ?? endOnTheSpot)(); return "with its helpers"; }
  o.exit();
  return "alone";
}
