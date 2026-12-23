// Where the search window lies: over the whole window with its scrim, or, while a card waits in the window, only over the free part above it. A
// card's own buttons take a press only while nothing covers them, and one that is covered is shown in a window of its own: so the search never lies
// over one where there is room beside it, and the person can answer with the search open.
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

/** Between the search and the card under it. */
const GAP = 12;
/** Under this the search is no use: then it lies over the card, which comes up in its own window. */
export const LEAST_ROOM = 220;

/** How far down the search may reach: the top of the highest card's part in the window's main area, from the layer's own top. */
export function roomAbove(root: Element, top: number): number | undefined {
  const tops = [...root.querySelectorAll("iframe[data-moss-sealed]")].map((f) => f.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0 && r.bottom > top).map((r) => r.top);
  if (tops.length === 0) return undefined;
  const room = Math.floor(Math.min(...tops) - top - GAP);
  return room >= LEAST_ROOM ? room : undefined;
}

export function SearchLayer({ cards, onClose, children }: { cards: boolean; onClose: () => void; children: ReactNode }) {
  const layer = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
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
      const bar = root?.querySelector(".cl-window__bar")?.getBoundingClientRect();
      setRoom(root == null ? undefined : roomAbove(root, (bar?.bottom ?? root.getBoundingClientRect().top) + 8));
    };
    measure();
    const t = setInterval(measure, 250);
    return () => clearInterval(t);
  }, [cards]);
  // Without the scrim a press beside the search closes it too; one on the card is the card's.
  useLayoutEffect(() => {
    if (room === undefined) return;
    const away = (e: PointerEvent) => { if (e.target instanceof Node && layer.current?.contains(e.target) !== true) onClose(); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [room === undefined, onClose]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || e.defaultPrevented) return;
    const items = [...(layer.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={layer} className="cl-window__search" data-room={room !== undefined || undefined} style={room === undefined ? undefined : ({ "--cl-search-room": `${room}px` } as CSSProperties)}
      onKeyDown={onKeyDown} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children}
    </div>
  );
}
