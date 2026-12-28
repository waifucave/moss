// Where the search window lies: over the whole window with its scrim, or, while a card waits in the window, only over the free part above or below it. A
// card's own buttons take a press only while nothing covers them, and one that is covered is shown in a window of its own: so the search never lies
// over one where there is room beside it, and the person can answer with the search open.
import { useDims } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

/** Between the search and the card under it. */
const GAP = 12;
/** Under this the search is no use: then it lies over the card, which comes up in its own window. */
export const LEAST_ROOM = 220;

/** The tallest part of the window between `top` and `bottom` that no card stands in (a card stands above the box, or is pinned under the bar with the
 *  room below it): undefined with no card in view, or with no part tall enough. */
export function freeRoom(root: Element, top: number, bottom: number): { top: number; height: number } | undefined {
  const cards = [...root.querySelectorAll("iframe[data-moss-sealed]")].map((f) => ({ own: f.getBoundingClientRect(), all: (f.closest("[data-pending]") ?? f).getBoundingClientRect() }))
    .filter(({ own }) => own.width > 0 && own.height > 0 && own.bottom > top && own.top < bottom).map((c) => c.all).sort((a, b) => a.top - b.top);
  if (cards.length === 0) return undefined;
  let from = top, best = { top, height: 0 };
  for (const next of [...cards.map((c) => ({ top: c.top - GAP, bottom: c.bottom + GAP })), { top: bottom, bottom }]) {
    if (next.top - from > best.height) best = { top: from, height: Math.floor(next.top - from) };
    from = Math.max(from, next.bottom);
  }
  return best.height >= LEAST_ROOM ? best : undefined;
}

/** `children` is told whether there is room beside the search: not while it stands beside a card. */
export function SearchLayer({ cards, onClose, children }: { cards: boolean; onClose: () => void; children: (beside: boolean) => ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ top: number; height: number } | undefined>(undefined);
  // The focus goes back to what had it, unless a press here took the person somewhere: what opened then has it.
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = layer.current;
    return () => { if (before?.isConnected === true && (document.activeElement === null || document.activeElement === document.body || el?.contains(document.activeElement) === true)) before.focus(); };
  }, []);
  useLayoutEffect(() => {
    if (!cards) { setRoom(undefined); return; }
    // The card may grow, scroll or be answered under an open search.
    const measure = () => {
      const root = layer.current?.closest(".cl-window");
      if (root == null) return;
      const all = root.getBoundingClientRect();
      const free = freeRoom(root, (root.querySelector(".cl-window__bar")?.getBoundingClientRect().bottom ?? all.top) + 8, all.bottom - 8);
      const next = free && { top: Math.round(free.top - all.top), height: free.height };
      setRoom((now) => (now?.top === next?.top && now?.height === next?.height ? now : next));
    };
    measure();
    const t = setInterval(measure, 250);
    return () => clearInterval(t);
  }, [cards]);
  useDims(room === undefined);
  // Without the scrim a press beside the search closes it too; one on the card is the card's.
  useLayoutEffect(() => {
    if (room === undefined) return;
    const away = (e: PointerEvent) => { const root = layer.current?.closest(".cl-window"); if (e.target instanceof Node && root?.contains(e.target) === true && layer.current?.contains(e.target) !== true) onClose(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [room === undefined, onClose]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // A new session's box has fields of its own to go through; the search's Tab is its own.
    if (e.key !== "Tab" || e.defaultPrevented) return;
    const items = [...(layer.current?.querySelectorAll<HTMLElement>("input:not([hidden]), textarea, button:not([disabled], [tabindex=\"-1\"])") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={layer} className="cl-window__search" data-room={room !== undefined || undefined} style={room === undefined ? undefined : ({ top: room.top, "--cl-search-room": `${room.height}px` } as CSSProperties)}
      onKeyDown={onKeyDown} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children(room === undefined)}
    </div>
  );
}
