// The person's input from another device (`browser.take`, `BROWSER_INPUT_LABEL`) as DevTools input, for a tab no program of
// ours draws input into: the headless shell's tabs (and any tab whose pages' owner has no `host.tab.input`). The events are the
// protocol's `TabInputEvent`s (host.ts), in the tab's own CSS pixels; the commands are `Input.dispatchMouseEvent`,
// `Input.dispatchKeyEvent` and `Input.insertText`, which the browser API's DevTools allow list passes (the `Input` domain).
// Pure: no browser and no link, so a test reads it as a table.
import type { TabInputEvent } from "@waifucave/moss-protocol";

export interface CdpCommand {
  method: "Input.dispatchMouseEvent" | "Input.dispatchTouchEvent" | "Input.dispatchKeyEvent" | "Input.insertText";
  params: Record<string, unknown>;
}

/** The modifier names an event may carry as DevTools' bit mask (alt 1, control 2, meta 4, shift 8). */
function modifierBits(names: readonly string[] | undefined): number {
  let bits = 0;
  for (const n of names ?? []) {
    switch (n.toLowerCase()) {
      case "alt": bits |= 1; break;
      case "control": case "ctrl": bits |= 2; break;
      case "meta": case "cmd": case "command": bits |= 4; break;
      case "shift": bits |= 8; break;
    }
  }
  return bits;
}

/** The key names MOSS's views send (Electron's accelerator names) as DevTools' `key`, and the keys' Windows codes. */
const KEY_NAMES: Record<string, { key: string; code: number; dom: string }> = {
  Up: { key: "ArrowUp", code: 38, dom: "ArrowUp" }, Down: { key: "ArrowDown", code: 40, dom: "ArrowDown" }, Left: { key: "ArrowLeft", code: 37, dom: "ArrowLeft" },
  Right: { key: "ArrowRight", code: 39, dom: "ArrowRight" }, Space: { key: " ", code: 32, dom: "Space" }, Escape: { key: "Escape", code: 27, dom: "Escape" },
  Enter: { key: "Enter", code: 13, dom: "Enter" }, Backspace: { key: "Backspace", code: 8, dom: "Backspace" }, Delete: { key: "Delete", code: 46, dom: "Delete" },
  Tab: { key: "Tab", code: 9, dom: "Tab" }, Home: { key: "Home", code: 36, dom: "Home" }, End: { key: "End", code: 35, dom: "End" },
  PageUp: { key: "PageUp", code: 33, dom: "PageUp" }, PageDown: { key: "PageDown", code: 34, dom: "PageDown" },
};

const coord = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.round(n * 100) / 100) : 0);

/** One event as the DevTools commands that carry it (none for an event with nothing to send, such as a pointer leaving). */
export function tabInputToCdp(ev: TabInputEvent): CdpCommand[] {
  switch (ev.kind) {
    case "mouse": {
      if (ev.type === "leave" || ev.type === "enter") return [];
      const type = ev.type === "down" ? "mousePressed" : ev.type === "up" ? "mouseReleased" : "mouseMoved";
      const press = ev.type === "down" || ev.type === "up";
      return [{
        method: "Input.dispatchMouseEvent",
        params: { type, x: coord(ev.x), y: coord(ev.y), button: press ? (ev.button ?? "left") : "none", ...(press ? { clickCount: Math.max(1, ev.clicks ?? 1) } : {}), modifiers: modifierBits(ev.modifiers) },
      }];
    }
    case "wheel":
      // The events carry MOSS Code's view's sign (negative `dy` scrolls the page down); DevTools' wheel is the other way round.
      return [{ method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: coord(ev.x), y: coord(ev.y), deltaX: 0 - ev.dx, deltaY: 0 - ev.dy, modifiers: 0 } }];
    case "key": {
      const named = KEY_NAMES[ev.key];
      const key = named?.key ?? ev.key;
      const modifiers = modifierBits(ev.modifiers);
      if (ev.type === "char") return [{ method: "Input.dispatchKeyEvent", params: { type: "char", key, text: key, unmodifiedText: key, modifiers } }];
      const code = named?.code ?? (ev.key.length === 1 ? ev.key.toUpperCase().charCodeAt(0) : 0);
      const dom = named === undefined ? {} : { code: named.dom };
      if (ev.type === "up") return [{ method: "Input.dispatchKeyEvent", params: { type: "keyUp", key, ...dom, windowsVirtualKeyCode: code, modifiers } }];
      // Enter comes as a down and an up alone (no `char`): its down also carries the carriage return, which a form's submit and a
      // text area's new line wait for. Backspace deletes on its raw key down.
      return [{ method: "Input.dispatchKeyEvent", params: ev.key === "Enter" ? { type: "keyDown", key, ...dom, text: "\r", windowsVirtualKeyCode: code, modifiers } : { type: "rawKeyDown", key, ...dom, windowsVirtualKeyCode: code, modifiers } }];
    }
    case "ime":
      return ev.text.length === 0 ? [] : [{ method: "Input.insertText", params: { text: ev.text } }];
  }
}

/** A batch of events as the commands, in order. */
export function tabInputsToCdp(events: readonly TabInputEvent[]): CdpCommand[] {
  return events.flatMap(tabInputToCdp);
}
