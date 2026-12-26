// Where a menu of the box opens (measured from the owner's pictures of 2026-12-22, 116 to 123): over the word that opened it, its foot just above
// that word, so it lies partly over the box. It stays inside the column the box is in; the panel beside may show a page of its own over ours.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

interface Box { left: number; right: number; top: number; bottom: number }
export interface MenuSpot {
  /** From the composer's own edges, in px. */
  left: number;
  right: number;
  bottom: number;
  /** What the menu may be tall. */
  room: number;
  /** A row's own menu opens at the right. */
  onward: boolean;
}

/** The least distance to the column's edge. */
const EDGE = 8;
/** What stands in the row under the box is 28 high; from a lower one (the level's box, the gauge) the menu keeps the same distance. */
const ROW = 28;
/** The room a row's own menu needs beside the first: 320 for one with a sentence or a field over its rows, and the 2 between them. */
const SECOND = 322;

/** `side`: the edge of the word the menu lines up with. `width`: the menu's own. */
export function menuSpot({ word, composer, column, width, side, gap }: { word: Box; composer: Box; column: Box; width: number; side: "start" | "end"; gap: number }): MenuSpot {
  const least = column.left + EDGE, most = column.right - EDGE;
  const left = Math.max(least, Math.min(side === "start" ? word.left : word.right - width, most - width));
  const top = Math.min(word.top, (word.top + word.bottom - ROW) / 2);
  const onward = side === "start" || most - (left + width) >= SECOND;
  return {
    left: (onward ? left : least) - composer.left,
    right: composer.right - (onward ? most : Math.min(most, left + width)),
    bottom: composer.bottom - top + gap,
    room: top - gap - column.top - EDGE,
    onward,
  };
}

const same = (a: MenuSpot | undefined, b: MenuSpot) => a !== undefined && (Object.keys(b) as (keyof MenuSpot)[]).every((k) => a[k] === b[k]);

export function MenuPlace({ opener, side, gap = 4, children }: { opener: () => HTMLElement | null; side: "start" | "end"; gap?: number; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<MenuSpot | undefined>(undefined);
  const [, measure] = useState(0);
  useLayoutEffect(() => {
    const el = place.current, word = opener(), composer = el?.closest(".cl-composer");
    const menu = el?.querySelector(".cl-menu, [role=dialog]");
    if (!el || !word || !composer || !menu) return;
    // (A part drawn alone, without a window: as much room as the page has.)
    const column = el.closest(".cl-window__main, .cl-window__panel")?.getBoundingClientRect() ?? { left: 0, right: window.innerWidth, top: -Infinity, bottom: window.innerHeight };
    const next = menuSpot({ word: word.getBoundingClientRect(), composer: composer.getBoundingClientRect(), column, width: menu.getBoundingClientRect().width, side, gap });
    if (!same(at, next)) setAt(next);
  });
  useLayoutEffect(() => {
    const again = () => measure((n) => n + 1);
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  return (
    <div ref={place} className="cl-composer__menu-place" data-onward={at?.onward || undefined}
      style={at === undefined ? undefined : { left: at.left, right: at.right, bottom: at.bottom, ...(at.room < Infinity ? { "--cl-menu-room": `${Math.max(120, at.room)}px` } : {}) } as CSSProperties}>
      {children}
    </div>
  );
}
