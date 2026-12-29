// MOSS Code's own window on a GitHub Mac's screen, moved and sized by the system as a person's drag does it. macOS lists a window for that
// (System Events, the accessibility list) a moment after it is drawn: a probe that asked at once was told "Can't get window 1 … Invalid
// index", went on with the window at its first size, and failed there. So the list is read until the window is in it, and every other fault is an error.
import { spawnSync } from "node:child_process";

export interface Place { x: number; y: number; w: number; h: number }
export interface Ran { status: number | null; out: string }

const osascript = (script: string): Ran => {
  const r = spawnSync("osascript", ["-e", script], { encoding: "utf8", timeout: 30_000 });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error !== undefined ? ` ${r.error.message}` : ""}`.trim() };
};

const LISTED = `tell application "System Events" to count windows of (every process whose name is "Electron")`;

/** Puts the window at a place and a size, once macOS lists it. Returns what the system says of it after. `largest`: the app's small windows (the message
 *  pill, the island) may be listed before it. */
export async function placeWindow(to: Place, o: { largest?: boolean; ms?: number; run?: (script: string) => Ran; wait?: (ms: number) => Promise<unknown>; now?: () => number } = {}): Promise<string> {
  const run = o.run ?? osascript, now = o.now ?? Date.now, wait = o.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), ms = o.ms ?? 60_000;
  for (const end = now() + ms; ;) {
    const listed = run(LISTED);
    if (listed.status === 0 && Number(listed.out) > 0) break;
    if (now() > end) throw new Error(`macOS lists no window of MOSS Code after ${ms / 1000} s (${listed.out.slice(0, 200)})`);
    await wait(300);
  }
  const n = o.largest === true ? "best" : "1";
  const placed = run(`tell application "System Events" to tell (first process whose name is "Electron")
    set frontmost to true
${o.largest === true ? `    set best to 1
    repeat with i from 1 to (number of windows)
      if (item 1 of (get size of window i)) > (item 1 of (get size of window best)) then set best to i
    end repeat
` : ""}    set position of window ${n} to {${to.x}, ${to.y}}
    set size of window ${n} to {${to.w}, ${to.h}}
    return (name of every window) & (position of window ${n}) & (size of window ${n})
  end tell`);
  if (placed.status !== 0) throw new Error(`the window couldn't be placed: ${placed.out.slice(0, 300)}`);
  return placed.out;
}
