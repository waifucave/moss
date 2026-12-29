// The person's input to a tab the host runs, forwarded from MOSS Code's browser panel (`host.tab.input`, spec revision 19
// §12.1, item 111; lane HS): the protocol's `TabInputEvent`s turned into Electron's own input events for the tab's page
// (`sendInputEvent`), or an IME's text (`insertText`). Pure: no Electron import (test/host-program.test.ts).
import type { TabInputEvent } from "@waifucave/moss-protocol";

export type ElectronInput =
  | { type: "mouseDown" | "mouseUp" | "mouseMove" | "mouseEnter" | "mouseLeave"; x: number; y: number; button?: "left" | "middle" | "right"; clickCount?: number; modifiers?: string[] }
  | { type: "mouseWheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "keyDown" | "keyUp" | "char"; keyCode: string; modifiers?: string[] }
  | { type: "insertText"; text: string };

const MOUSE = { down: "mouseDown", up: "mouseUp", move: "mouseMove", enter: "mouseEnter", leave: "mouseLeave" } as const;
const KEY = { down: "keyDown", up: "keyUp", char: "char" } as const;
const MODIFIERS = new Set(["shift", "control", "ctrl", "alt", "meta", "cmd", "command", "isautorepeat", "capslock", "numlock", "left", "right"]);

/** A batch of forwarded events as the input events a page takes: `electronInput`'s for each, and after an Enter key going down the
 *  `char` of its carriage return when the sender sent none right after it (another device sends Enter as a down and an up alone;
 *  one that sends its own `char` is not doubled), which a form's submit and a text area's new line wait for. Backspace needs no
 *  char: its down deletes. */
export function electronInputs(events: readonly TabInputEvent[]): ElectronInput[] {
  const out: ElectronInput[] = [];
  events.forEach((ev, i) => {
    // No text at all: the person takes the tab ("Take over") and nothing on the page changes (an empty insert would delete what is selected there).
    if (ev.kind === "ime" && ev.text === "") return;
    const e = electronInput(ev);
    out.push(e);
    if (ev.kind !== "key" || ev.type !== "down" || ev.key !== "Enter") return;
    const next = events[i + 1];
    const owns = next !== undefined && next.kind === "key" && next.type === "char" && (next.key === "Enter" || next.key === "\r" || next.key === "\n");
    if (!owns) out.push({ type: "char", keyCode: "\r", ...("modifiers" in e && e.modifiers !== undefined ? { modifiers: e.modifiers } : {}) });
  });
  return out;
}

/** One forwarded event as Electron's, its modifiers limited to the names Electron knows. */
export function electronInput(ev: TabInputEvent): ElectronInput {
  const mods = (m: readonly string[] | undefined) => (m === undefined ? undefined : m.map((x) => x.toLowerCase()).filter((x) => MODIFIERS.has(x)));
  switch (ev.kind) {
    case "mouse": {
      const m = mods(ev.modifiers);
      return { type: MOUSE[ev.type], x: Math.round(ev.x), y: Math.round(ev.y), ...(ev.button !== undefined ? { button: ev.button } : {}), ...(ev.clicks !== undefined ? { clickCount: ev.clicks } : {}), ...(m !== undefined ? { modifiers: m } : {}) };
    }
    case "wheel":
      return { type: "mouseWheel", x: Math.round(ev.x), y: Math.round(ev.y), deltaX: ev.dx, deltaY: ev.dy };
    case "key": {
      const m = mods(ev.modifiers);
      return { type: KEY[ev.type], keyCode: ev.key, ...(m !== undefined ? { modifiers: m } : {}) };
    }
    case "ime":
      return { type: "insertText", text: ev.text };
  }
}

/** Whether one forwarded event means the person is using the tab: a press, a wheel turn, a key going down or a typed
 *  character, an IME's text. A move, a release, a key coming up and the pointer entering or leaving do not: they follow
 *  a press that took the tab, and after the person gave the tab back they must not take it again (the first hover over
 *  the view after "Give back" would). Mirrors `Viewport`'s `TAKING` for the tab the host runs. */
export function takesTab(ev: TabInputEvent): boolean {
  switch (ev.kind) {
    case "mouse": return ev.type === "down";
    case "wheel": return true;
    case "key": return ev.type === "down" || ev.type === "char";
    case "ime": return true;
  }
}
