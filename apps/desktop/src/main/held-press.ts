// Whether the person holds something in a document with the mouse, a pen or a finger: from the press to its end, a drag of the browser's own
// included (its pointer is cancelled as it begins, and `dragend` is where it ends). Each frame of a window and the browser's view tell it to the
// main process (their preloads), which tells the window's shell, so nothing the shell lays out by itself moves what is held (MOSS Code's `held.ts`).
export const HELD_CHANNEL = "moss:held";

type Listens = Pick<EventTarget, "addEventListener">;

/** Tells `say` at each beginning and end, as the browser's own events have them; a page's made-up ones count for nothing. */
export function tellHeld(target: Listens, say: (held: boolean) => void): void {
  let held = false, dragging = false;
  const set = (on: boolean): void => {
    if (held === on) return;
    held = on;
    say(on);
  };
  const on = (type: string, fn: (e: { buttons?: number }) => void): void =>
    target.addEventListener(type, (e) => { if (e.isTrusted) fn(e as { buttons?: number }); }, { capture: true, passive: true });
  on("pointerdown", () => { dragging = false; set(true); });
  on("dragstart", () => { dragging = true; });
  on("pointercancel", () => { if (!dragging) set(false); });
  on("pointerup", () => set(false));
  on("dragend", () => set(false));
  // An end this document never heard of (what was dragged is gone from the page): the pointer moves with nothing held.
  on("pointermove", (e) => { if (e.buttons === 0) set(false); });
  on("pagehide", () => set(false));
}
