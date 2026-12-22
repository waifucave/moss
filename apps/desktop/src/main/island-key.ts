// The island's key focus off macOS (lead L3, ISLAND-KEY): a focusable island takes key when pressed or typed in; when its card
// closes it shrinks but stays shown and keeps key, and the next keystrokes go nowhere. This decides when to give key back and does
// the hand-back through a structural window (no Electron import: test/island-key.test.ts). Never the pill, never macOS.

/** No hand-back within this long of a key event in the island's window (the person may be typing there). */
export const ISLAND_KEY_QUIET_MS = 300;

export interface IslandKeyFacts {
  platform: string;
  /** The surface that draws cards (the island), not the pill. */
  isIsland: boolean;
  focused: boolean;
  /** A card is pending for this window or the island holds one. */
  pendingHere: boolean;
  /** The surface's bounds got smaller in this request. */
  shrank: boolean;
  /** Time since the last key event in this window (Infinity when there was none). */
  msSinceKey: number;
}

export function handBack(f: IslandKeyFacts): "none" | "act" {
  return f.platform !== "darwin" && f.isIsland && f.focused && !f.pendingHere && f.shrank && f.msSinceKey >= ISLAND_KEY_QUIET_MS ? "act" : "none";
}

/** Smaller in either dimension. */
export function shrank(before: { width: number; height: number }, after: { width: number; height: number }): boolean {
  return after.width < before.width || after.height < before.height;
}

/** The slice of a BrowserWindow this touches. */
export interface KeyWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  focus(): void;
  hide(): void;
  showInactive(): void;
}

/** Hands key back: to `ours` (the window of ours it came from) when it is there to take it, else hide and show the island
 *  inactive so the OS gives key to the window under it. The island stays shown either way. */
export function giveKeyBack(island: KeyWindow, ours: KeyWindow | null | undefined, ref: string, log: (line: string) => void): void {
  if (ours !== null && ours !== undefined && !ours.isDestroyed() && ours.isVisible()) {
    ours.focus();
    log(`focus: ${ref} shrank while key with no card: key handed back (to our window)`);
    return;
  }
  island.hide();
  island.showInactive();
  log(`focus: ${ref} shrank while key with no card: key handed back (to the window under it)`);
}
