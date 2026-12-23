// The keys that open a panel (the look reference of 2026-12-22), and how each is written: on a Mac with its signs, elsewhere with the keys'
// names. The same press again puts the panel away.
export interface PanelKey {
  letter: string;
  shift: boolean;
}

export const PANEL_KEYS: Readonly<Record<string, PanelKey>> = {
  diff: { letter: "D", shift: true },
  browser: { letter: "B", shift: true },
  files: { letter: "F", shift: true },
  terminal: { letter: "J", shift: false },
};

export const onMac = (): boolean => typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

export function writtenKey(id: string, mac = onMac()): string | undefined {
  const k = PANEL_KEYS[id];
  if (k === undefined) return undefined;
  return mac ? `${k.shift ? "\u21e7" : ""}\u2318${k.letter}` : `Ctrl+${k.shift ? "Shift+" : ""}${k.letter}`;
}

/** The panel a press asks for. Ctrl+J is a terminal's own key where Ctrl is the app's: typed in one it stays there. */
export function panelOfKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, inTerminal: boolean, mac = onMac()): string | undefined {
  if (e.altKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || (inTerminal && !mac)) return undefined;
  return Object.keys(PANEL_KEYS).find((id) => PANEL_KEYS[id]!.letter === e.key.toUpperCase() && PANEL_KEYS[id]!.shift === e.shiftKey);
}

/** The window's own keys: the search, and the places before and after the one shown. */
export type WindowKey = "search" | "back" | "forward";
const WINDOW_KEYS: Readonly<Record<WindowKey, string>> = { search: "K", back: "[", forward: "]" };
export const writtenWindowKey = (id: WindowKey, mac = onMac()): string => (mac ? `\u2318${WINDOW_KEYS[id]}` : `Ctrl+${WINDOW_KEYS[id]}`);

/** What a press asks of the window. Where Ctrl is the app's key, a terminal keeps Ctrl+K and Ctrl+[ for itself. A layout that writes no bracket has them by
 *  their place on the keyboard. */
export function windowKeyOf(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, inTerminal: boolean, mac = onMac()): WindowKey | undefined {
  if (e.altKey || e.shiftKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || (inTerminal && !mac)) return undefined;
  if (e.key.toLowerCase() === "k") return "search";
  const placed = !/^[\x20-\x7e]$/.test(e.key);
  return e.key === "[" || (placed && e.code === "BracketLeft") ? "back" : e.key === "]" || (placed && e.code === "BracketRight") ? "forward" : undefined;
}
