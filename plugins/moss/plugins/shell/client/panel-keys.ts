// The keys that open a panel (the look reference of 2026-12-22), and how each is written: on a Mac with its signs, elsewhere with the keys'
// names. The same press again puts the panel away.
export interface PanelKey {
  letter: string;
  shift: boolean;
  /** The key's place, for a sign some keyboards only have with Shift. */
  code?: string;
}

export const PANEL_KEYS: Readonly<Record<string, PanelKey>> = {
  diff: { letter: "D", shift: true },
  browser: { letter: "B", shift: true },
  files: { letter: "F", shift: true },
  terminal: { letter: "J", shift: false },
  "side-chat": { letter: ";", shift: false, code: "Semicolon" },
};

export const onMac = (): boolean => typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

export function writtenKey(id: string, mac = onMac()): string | undefined {
  const k = PANEL_KEYS[id];
  if (k === undefined) return undefined;
  return mac ? `${k.shift ? "\u21e7" : ""}\u2318${k.letter}` : `Ctrl+${k.shift ? "Shift+" : ""}${k.letter}`;
}

/** The panel a press asks for. Ctrl+J is a terminal's own key where Ctrl is the app's: typed in one it stays there. */
export function panelOfKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & { code?: string }, inTerminal: boolean, mac = onMac()): string | undefined {
  if (e.altKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || (inTerminal && !mac)) return undefined;
  return Object.keys(PANEL_KEYS).find((id) => (PANEL_KEYS[id]!.letter === e.key.toUpperCase() || (PANEL_KEYS[id]!.code !== undefined && PANEL_KEYS[id]!.code === e.code)) && PANEL_KEYS[id]!.shift === e.shiftKey);
}
