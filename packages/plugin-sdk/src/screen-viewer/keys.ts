// Keys as the remote computer's virtual key codes (macOS: Carbon's `kVK_*`), from the DOM's `KeyboardEvent.code`, which names the
// physical key and so doesn't change with the viewer's own layout: the computer's layout turns the position into a character.
// A key this table doesn't have is not sent.

export const MAC_KEY_CODES: Readonly<Record<string, number>> = {
  KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8, KeyV: 9, IntlBackslash: 10, KeyB: 11, KeyQ: 12, KeyW: 13,
  KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17, Digit1: 18, Digit2: 19, Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Equal: 24, Digit9: 25,
  Digit7: 26, Minus: 27, Digit8: 28, Digit0: 29, BracketRight: 30, KeyO: 31, KeyU: 32, BracketLeft: 33, KeyI: 34, KeyP: 35, Enter: 36,
  KeyL: 37, KeyJ: 38, Quote: 39, KeyK: 40, Semicolon: 41, Backslash: 42, Comma: 43, Slash: 44, KeyN: 45, KeyM: 46, Period: 47, Tab: 48,
  Space: 49, Backquote: 50, Backspace: 51, Escape: 53, MetaRight: 54, MetaLeft: 55, ShiftLeft: 56, CapsLock: 57, AltLeft: 58, ControlLeft: 59,
  ShiftRight: 60, AltRight: 61, ControlRight: 62, Fn: 63, F17: 64, NumpadDecimal: 65, NumpadMultiply: 67, NumpadAdd: 69, NumLock: 71,
  AudioVolumeUp: 72, AudioVolumeDown: 73, AudioVolumeMute: 74, NumpadDivide: 75, NumpadEnter: 76, NumpadSubtract: 78, F18: 79, F19: 80,
  NumpadEqual: 81, Numpad0: 82, Numpad1: 83, Numpad2: 84, Numpad3: 85, Numpad4: 86, Numpad5: 87, Numpad6: 88, Numpad7: 89, F20: 90,
  Numpad8: 91, Numpad9: 92, IntlYen: 93, IntlRo: 94, NumpadComma: 95, F5: 96, F6: 97, F7: 98, F3: 99, F8: 100, F9: 101, Lang2: 102,
  F11: 103, Lang1: 104, F13: 105, F16: 106, F14: 107, F10: 109, ContextMenu: 110, F12: 111, F15: 113, Help: 114, Insert: 114, Home: 115,
  PageUp: 116, Delete: 117, F4: 118, End: 119, F2: 120, PageDown: 121, F1: 122, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126,
};

/** The virtual key code for a `KeyboardEvent.code`, or undefined for a key with none. */
export function macKeyCode(code: string): number | undefined {
  return MAC_KEY_CODES[code];
}

export type Modifier = "shift" | "control" | "option" | "command";

/** Which kind of computer is watched (`os` on `screen.displays`): a computer that doesn't say is a Mac. */
export type ScreenOs = "macos" | "windows" | "linux";

/** Whether the watched computer is a Windows or Linux one, whose keys are not a Mac's. */
export function isPcOs(os: ScreenOs | undefined): boolean {
  return os === "windows" || os === "linux";
}

/** The names of the four modifier keys on the watched computer: Ctrl, Alt, Win (Windows) or Super (Linux) and Shift there, ⌃ ⌥ ⌘ ⇧ on a Mac
 *  (and on a computer that doesn't say). */
export function modifierLabels(os?: ScreenOs): Readonly<Record<Modifier, string>> {
  if (os === "windows") return { shift: "Shift", control: "Ctrl", option: "Alt", command: "Win" };
  if (os === "linux") return { shift: "Shift", control: "Ctrl", option: "Alt", command: "Super" };
  return { shift: "⇧", control: "⌃", option: "⌥", command: "⌘" };
}

const KV_COMMAND_LEFT = 55;
const KV_COMMAND_RIGHT = 54;
const KV_CONTROL_LEFT = 59;
const KV_CONTROL_RIGHT = 62;

/** The virtual key code to send for a `KeyboardEvent.code` to a computer of kind `os`. The codes stay `kVK_*` whatever the computer is (its
 *  helper maps them); only the Command keys are Ctrl on a Windows or Linux computer (the viewer's ⌘ is that computer's Ctrl, so ⌘C copies there). */
export function keyCodeFor(code: string, os?: ScreenOs): number | undefined {
  const vk = macKeyCode(code);
  if (vk === undefined || !isPcOs(os)) return vk;
  if (vk === KV_COMMAND_LEFT) return KV_CONTROL_LEFT;
  if (vk === KV_COMMAND_RIGHT) return KV_CONTROL_RIGHT;
  return vk;
}

/** The modifier state of an event as the input's `flags`: held shift, control, alt (option) and meta (command), in that order. For a Windows or
 *  Linux computer a held ⌘ is sent as `control` (once, even with the real Ctrl also down). */
export function modifierFlags(e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }, os?: ScreenOs): Modifier[] | undefined {
  const pc = isPcOs(os);
  const flags: Modifier[] = [];
  if (e.shiftKey) flags.push("shift");
  if (e.ctrlKey || (pc && e.metaKey)) flags.push("control");
  if (e.altKey) flags.push("option");
  if (e.metaKey && !pc) flags.push("command");
  return flags.length > 0 ? flags : undefined;
}
