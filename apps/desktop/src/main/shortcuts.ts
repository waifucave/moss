// The app's own shortcuts (S9: the host owns them through `before-input-event`, ahead of every layer, so a focused
// layer can't take them): ⌘Q, ⌘W and ⌘, on macOS, Ctrl+Q, Ctrl+W and Ctrl+, elsewhere. On macOS the menu's
// accelerators stay too, for when no page has the focus. Pure, so it is unit-tested.
export type AppShortcut = "quit" | "close-window" | "settings";

// The smoke run's real input (E-M3's end-to-end): CDP-dispatched presses travel the browser's real input path
// into out-of-process sealed frames, where sendInputEvent's mouse path stops at the main frame. Test-only on every
// axis: an unpackaged, headless run alone. A packaged app started with the smoke's env vars must never attach
// webContents.debugger or dispatch CDP input (B1's gate), so both click paths ask first. Pure, so it is unit-tested
// (packaged mode ignores the smoke's presses). A test-marked build takes them packaged too in a headless run, folded
// at each call site (index.ts's `testBuildPress`), so a real build has no such path.
export function sealedInputAllowed(input: { packaged: boolean; headless: boolean }): boolean {
  return input.packaged !== true && input.headless === true;
}

export interface KeyInput {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export function appShortcut(input: KeyInput, platform: NodeJS.Platform): AppShortcut | undefined {
  if (input.type !== "keyDown" || input.alt) return undefined;
  const mac = platform === "darwin";
  const primary = mac ? input.meta && !input.control : input.control && !input.meta;
  if (!primary) return undefined;
  const key = input.key.toLowerCase();
  if (key === "q" && !input.shift) return "quit";
  if (key === "w" && !input.shift) return "close-window";
  if (key === ",") return "settings";
  return undefined;
}

/** The tab chords: new tab (⌘T, Ctrl+T), close tab (⌘W, Ctrl+W: `appShortcut` calls the same press "close-window" and the app asks the shell first), and
 *  next and previous tab (Ctrl+Tab, Ctrl+Shift+Tab, on every system). Which row a chord acts on (the panel's or the session strip's) is the shell's to
 *  say, from where the focus is; a browser page's own chord comes with `where: "panel"`. */
export type TabChord = "new" | "close" | "next" | "prev";

export function tabChord(input: KeyInput, platform: NodeJS.Platform): TabChord | undefined {
  if (input.type !== "keyDown" || input.alt) return undefined;
  if (input.key === "Tab" && input.control && !input.meta) return input.shift ? "prev" : "next";
  const primary = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  if (!primary || input.shift) return undefined;
  const key = input.key.toLowerCase();
  return key === "t" ? "new" : key === "w" ? "close" : undefined;
}

/** Cmd+N (Ctrl+N elsewhere): the page of a new session. */
export function newSessionPress(input: KeyInput, platform: NodeJS.Platform): boolean {
  const primary = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  return input.type === "keyDown" && primary && !input.alt && !input.shift && input.key.toLowerCase() === "n";
}

/** What the app does with the close chord: the shell closes a tab while it has one to close; the window closes only when none is left. */
export function closeChordGoes(tabs: { panel: number; sessions: number } | undefined): "tab" | "window" {
  return tabs !== undefined && tabs.panel + tabs.sessions > 0 ? "tab" : "window";
}

/** Whether the app's own fallback card window may show. A headless run never shows a window on the owner's screen, except the
 *  sealed smoke run that asks for it (`MOSS_SMOKE_SEALED_FALLBACK=1`, an unpackaged or test-marked run) because it has to press
 *  the card's button; that one logs that it showed a window while headless. */
export function fallbackMayShow(input: { headless: boolean; smokeFallback: boolean; testInput: boolean }): boolean {
  return !input.headless || (input.smokeFallback && input.testInput);
}

/** What one sealed button frame's visibility report does to its card's fallback timer (§5.5: the app's own fallback card
 *  shows only when no plugin has both buttons visible within 2 s). A report that leaves both buttons visible somewhere
 *  disarms it; a frame that stops showing starts it again only while no surface still has both buttons visible and the
 *  fallback isn't already up. */
export function fallbackOnVisibility(input: { visible: boolean; bothVisible: boolean; fallbackOpen: boolean; answering?: boolean }): "disarm" | "arm" | "keep" {
  if (input.visible) return input.bothVisible ? "disarm" : "keep";
  // A card whose answer is on its way to the core: its buttons stop showing because it was answered (the island folds the
  // card as the press goes), not because no part drew them, and a card window must not come up for a card the person just
  // answered (a slow answer, a plugin's approve that installs it, took 3 s on a runner while the 2 s timer ran).
  if (input.answering === true) return "keep";
  return input.bothVisible || input.fallbackOpen ? "keep" : "arm";
}
