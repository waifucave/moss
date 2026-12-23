// Which box of the window scrolls now: it carries `data-scrolling` while it moves and a moment after, and its thin bar is drawn only
// then (styles.css, "Scroll bars"). One listener for the window; a box is marked once when it starts and cleared once when it rests.

/** How long a bar stays after the last movement. */
export const BAR_STAYS_MS = 900;

export function markScrolling(root: HTMLElement): () => void {
  const last = new Map<HTMLElement, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    timer = undefined;
    const now = Date.now();
    let next = Infinity;
    for (const [el, at] of last) {
      const left = at + BAR_STAYS_MS - now;
      if (left > 0) { next = Math.min(next, left); continue; }
      el.removeAttribute("data-scrolling");
      last.delete(el);
    }
    if (next < Infinity) timer = setTimeout(rest, next);
  };
  const onScroll = (e: Event) => {
    const el = e.target;
    // The transcript draws no bar at all: nothing to mark while a reply streams into it.
    if (!(el instanceof HTMLElement) || el.hasAttribute("data-moss-transcript")) return;
    if (!last.has(el)) el.setAttribute("data-scrolling", "");
    last.set(el, Date.now());
    timer ??= setTimeout(rest, BAR_STAYS_MS);
  };
  root.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    root.removeEventListener("scroll", onScroll, { capture: true });
    clearTimeout(timer);
    for (const el of last.keys()) el.removeAttribute("data-scrolling");
  };
}
