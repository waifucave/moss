// A one-line row that runs out of room drops its least important part whole before its main words are cut (docs/brand.md, the room
// rules): the part marked `data-drop-order="1"` hides while any of the row's `cut` texts would otherwise be cut; past that, those texts
// fade. Measured on the drawn row (its client rects), again when its size changes and once the faces have loaded.
import { useLayoutEffect, type RefObject } from "react";

export function useDropWhole(row: RefObject<HTMLElement | null>, cut: string, key: string): void {
  useLayoutEffect(() => {
    const el = row.current;
    if (!el || el.querySelector("[data-drop-order]") === null) return;
    const fit = () => {
      el.dataset.drop = "0";
      // Cut: one of the main words is, or the row itself is wider than its room (a dropped part alone can be wider than the row).
      const isCut = el.scrollWidth > el.clientWidth + 1 || [...el.querySelectorAll<HTMLElement>(cut)].some((t) => t.getClientRects().length > 0 && t.scrollWidth > t.clientWidth + 1);
      if (isCut) el.dataset.drop = "1";
    };
    fit();
    // Again whenever a face finishes loading (a word's width changes with it), and whenever the row, its parent (an inline row keeps
    // its size while its parent narrows) or one of its parts changes size.
    let live = true;
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const onFonts = () => { if (live) fit(); };
    void fonts?.ready.then(onFonts);
    fonts?.addEventListener?.("loadingdone", onFonts);
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    if (watch) for (const part of [el, ...(el.parentElement ? [el.parentElement] : []), ...el.children]) watch.observe(part);
    return () => { live = false; fonts?.removeEventListener?.("loadingdone", onFonts); watch?.disconnect(); };
  }, [row, cut, key]);
}
