// Where a dragged bot would land (BotList.tsx): pure geometry over the rows as they stood when the drag began.

export interface Slot { top: number; height: number }

/** The bot at `from` is held with its middle at `centre`; `pinned` of the rows are pinned, and `line` is the height of the line
 *  under them (absent when either group is empty). Answers the row's place without itself, and in which group that is. */
export function landing(rows: readonly Slot[], from: number, centre: number, pinned: number, line?: number): { at: number; to: { pinned: boolean; index: number } } {
  let at = 0;
  rows.forEach((r, i) => { if (i !== from && centre > r.top + r.height / 2) at++; });
  const above = pinned - (from < pinned ? 1 : 0);
  // Right at the border the line itself decides: above it is pinned. With nothing pinned there is no line, and nothing to join.
  const inPinned = at < above || (at === above && (line !== undefined ? centre < line : pinned > 0 && from < pinned));
  return { at, to: { pinned: inPinned, index: inPinned ? at : at - above } };
}

/** How far the row at `i` makes room while the one at `from` is on its way to `at`. */
export function room(i: number, from: number, at: number, height: number): number {
  if (i > from && i <= at) return -height;
  if (i < from && i >= at) return height;
  return 0;
}

/** How fast the list scrolls, in pixels a second, with the pointer at `y` between `top` and `bottom`: faster towards the edge. */
export function edgeScroll(y: number, top: number, bottom: number, reach = 44): number {
  if (y < top + reach) return -Math.min(1, (top + reach - y) / reach) * 540;
  if (y > bottom - reach) return Math.min(1, (y - bottom + reach) / reach) * 540;
  return 0;
}
