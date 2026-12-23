// Whether the person is moving through the window with keys. Only then does it draw where the focus is (`data-keys` on the window; the
// stylesheets' rings and field edges follow it): Tab or an arrow key turns it on, a press or typing in a field turns it off, and a
// modifier alone, or a shortcut such as the system's own for a picture of the screen, changes nothing.
const MOVES = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const TEXT = 'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="reset"], [type="file"], [type="color"], [type="image"])';

export function markKeyMoves(win: HTMLElement): () => void {
  const doc = win.ownerDocument;
  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = e.target instanceof Element && e.target.closest(TEXT) !== null;
    // An arrow in a field moves the caret, not the focus.
    if (MOVES.has(e.key) && !(typing && e.key !== "Tab")) win.setAttribute("data-keys", "");
    else if (typing && (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete")) win.removeAttribute("data-keys");
  };
  const press = () => win.removeAttribute("data-keys");
  doc.addEventListener("keydown", key, true);
  doc.addEventListener("pointerdown", press, true);
  return () => { doc.removeEventListener("keydown", key, true); doc.removeEventListener("pointerdown", press, true); };
}
