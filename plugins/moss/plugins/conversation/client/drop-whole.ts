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
      const isCut = [...el.querySelectorAll<HTMLElement>(cut)].some((t) => t.getClientRects().length > 0 && t.scrollWidth > t.clientWidth + 1);
      if (isCut) el.dataset.drop = "1";
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    if (typeof ResizeObserver === "undefined") return () => { live = false; };
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    // The row's own box may keep its size while its parent narrows (an inline row): watch the parent too.
    if (el.parentElement) watch.observe(el.parentElement);
    return () => { live = false; watch.disconnect(); };
  }, [row, cut, key]);
}
