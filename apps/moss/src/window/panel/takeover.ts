// Taking a bot's browser tab over from MOSS's side panel (the owner's ruling of 2026-12-10, "take over the browser the
// agent is controlling"): what the panel needs from MOSS's main process, and the person's mouse, wheel, keys and IME as the
// protocol's `TabInputEvent`s in the tab's own pixels (the same events MOSS Code's browser view sends).
//
// The port is OPTIONAL on the bridge: a main process that doesn't serve it leaves the screen watch only, as before. Main
// owns everything the window cannot: finding the bot's tab behind a picture, opening its view on the engine (`browser.view.open`),
// forwarding the input (`browser.view.input`, only for input it saw come from the hardware) and giving the tab back
// (`browser.hold` with `held: false`). Pure: no DOM and no React, so a test drives it directly.
import type { TabInputEvent } from "@waifucave/moss-protocol";

/** The bot's browser tab as a picture shows it. */
export interface TakeOverTab {
  /** The tab's id. */
  tab: string;
  title: string;
  /** Whether the person holds it now: the bot's commands on it wait. */
  held: boolean;
}

/** What MOSS's main process gives the panel for a picture that is a bot's browser tab. */
export interface TabTakeOver {
  /** The tab behind a picture, or undefined when the picture is not a browser tab (a screen, another tool): those stay watch only. */
  tab(pictureId: string): Promise<TakeOverTab | undefined>;
  /** The tab's hold changed (the person's input took it, a give-back, the view letting it go). Returns the way to stop listening. */
  onHeld(fn: (tab: string, held: boolean) => void): () => void;
  /** The person's input, in the tab's own pixels. Fire and forget: main refuses what isn't the person's own. */
  input(tab: string, events: readonly TabInputEvent[]): void;
  /** The person's "Give back": true when the engine let the tab go. */
  giveBack(tab: string): Promise<boolean>;
}

/** The bridge's take-over port, if main serves one. */
export function takeOverPort(bridge: object): TabTakeOver | undefined {
  const port = (bridge as { takeOver?: TabTakeOver }).takeOver;
  return port !== undefined && typeof port.tab === "function" && typeof port.input === "function" ? port : undefined;
}

/** The drawn box of the picture on the page and the picture's own size (the tab's pixels). */
export interface Frame {
  rect: { left: number; top: number; width: number; height: number };
  width: number;
  height: number;
}

/** A point on the page as a point in the tab's pixels, clamped to the tab. A box with no size has no point. */
export function pointInTab(frame: Frame, clientX: number, clientY: number): { x: number; y: number } | undefined {
  const { rect } = frame;
  if (!(rect.width > 0) || !(rect.height > 0) || !(frame.width > 0) || !(frame.height > 0)) return undefined;
  const x = ((clientX - rect.left) / rect.width) * frame.width;
  const y = ((clientY - rect.top) / rect.height) * frame.height;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, v));
  return { x: Math.round(clamp(x, frame.width) * 100) / 100, y: Math.round(clamp(y, frame.height) * 100) / 100 };
}

interface Mods { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }
const modifiers = (e: Mods): string[] | undefined => {
  const m: string[] = [];
  if (e.shiftKey) m.push("shift");
  if (e.ctrlKey) m.push("control");
  if (e.altKey) m.push("alt");
  if (e.metaKey) m.push("meta");
  return m.length > 0 ? m : undefined;
};
const BUTTONS = ["left", "middle", "right"] as const;

export interface PointerLike extends Mods { clientX: number; clientY: number; button: number; detail: number }

/** A press, a release, a move, or the pointer leaving, as the tab's mouse event. Undefined where the point is outside any box. */
export function mouseEvent(frame: Frame, type: "down" | "up" | "move" | "leave", e: PointerLike): TabInputEvent | undefined {
  const at = pointInTab(frame, e.clientX, e.clientY);
  if (at === undefined) return undefined;
  const mods = modifiers(e);
  const press = type === "down" || type === "up";
  return {
    kind: "mouse", type, ...at,
    ...(press ? { button: BUTTONS[e.button] ?? "left", clicks: Math.max(1, Math.min(3, Math.round(e.detail) || 1)) } : {}),
    ...(mods !== undefined ? { modifiers: mods } : {}),
  };
}

export interface WheelLike { clientX: number; clientY: number; deltaX: number; deltaY: number; deltaMode: number }

/** A wheel turn. The DOM's positive deltaY scrolls down; the tab's (Chromium's) wheel event scrolls up, as the MOSS Code view sends it. */
export function wheelEvent(frame: Frame, e: WheelLike): TabInputEvent | undefined {
  const at = pointInTab(frame, e.clientX, e.clientY);
  if (at === undefined) return undefined;
  const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  return { kind: "wheel", ...at, dx: 0 - e.deltaX * k, dy: 0 - e.deltaY * k };
}

/** DOM key names as the tab's key codes (Electron's accelerator names), the table MOSS Code's view uses. */
const KEYS: Record<string, string> = {
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", " ": "Space", Escape: "Escape", Enter: "Enter",
  Backspace: "Backspace", Delete: "Delete", Tab: "Tab", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
};

export interface KeyLike extends Mods { key: string; isComposing?: boolean; keyCode?: number }

/** A key going down or up; a printable key going down also types its character (unless Control or Command is held, which is a shortcut).
 *  Nothing while an IME composes: its text comes as `imeEvent`. */
export function keyEvents(type: "down" | "up", e: KeyLike): TabInputEvent[] {
  if (e.isComposing === true || e.keyCode === 229 || e.key === "Process" || e.key === "Dead" || e.key === "Unidentified") return [];
  const mods = modifiers(e);
  const key = (KEYS[e.key] ?? e.key).slice(0, 32);
  if (key.length === 0) return [];
  const out: TabInputEvent[] = [{ kind: "key", type, key, ...(mods !== undefined ? { modifiers: mods } : {}) }];
  if (type === "down" && e.key.length === 1 && !e.ctrlKey && !e.metaKey) out.push({ kind: "key", type: "char", key: e.key, ...(mods !== undefined ? { modifiers: mods } : {}) });
  return out;
}

/** What an IME committed, or text that arrived without keys (dictation, an emoji picker). */
export function imeEvent(text: string): TabInputEvent | undefined {
  return text.length === 0 ? undefined : { kind: "ime", text: text.slice(0, 1024) };
}

/** Whether an event means the person is using the tab (and so takes it): a press, the wheel, a key or text. A move or a release does not. */
export function takes(ev: TabInputEvent): boolean {
  return ev.kind === "wheel" || ev.kind === "ime" || (ev.kind === "mouse" && ev.type === "down") || (ev.kind === "key" && ev.type !== "up");
}
