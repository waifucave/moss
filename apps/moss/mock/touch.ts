// The iPad has no pointer: a mouse here is a finger. Nothing hovers (no card beside a face, no lit button), a press that rests opens
// what a second mouse button opens on the desktop, and the pointer never changes its shape (ipad.css).
const REST_MS = 500;
const SLACK = 8;

export function startTouch(): void {
  const still = (e: Event): void => { if ((e as MouseEvent).buttons === 0) e.stopImmediatePropagation(); };
  for (const kind of ["pointermove", "pointerover", "pointerout", "pointerenter", "pointerleave", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave"]) window.addEventListener(kind, still, true);

  let rest: ReturnType<typeof setTimeout> | undefined;
  let from = { x: 0, y: 0 };
  let opened = false;
  window.addEventListener("pointerdown", (e) => {
    opened = false;
    from = { x: e.clientX, y: e.clientY };
    const on = e.target;
    clearTimeout(rest);
    if (e.button !== 0 || !(on instanceof Element) || on.closest("input, textarea") !== null) return;
    rest = setTimeout(() => {
      opened = !on.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: from.x, clientY: from.y, button: 2 }));
    }, REST_MS);
  }, true);
  window.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLACK) clearTimeout(rest); }, true);
  window.addEventListener("pointerup", () => clearTimeout(rest), true);
  // The press that opened a menu is not also a tap.
  window.addEventListener("click", (e) => { if (opened) { opened = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
}
