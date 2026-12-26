// The order of the overview's sections, as the person left it: one for all their sessions, kept in the plugin's own account
// setting (`sections`), so it is the same on each of their environments. Pure: what is kept is a line of names, and what a
// newer or older MOSS wrote there stays readable.

/** The sections, in the order they stand in until the person moves one. The names are kept: never change one. */
export const SECTIONS = ["environment", "agents", "connectors", "outputs", "changes", "pins", "tasks"] as const;
export type SectionId = (typeof SECTIONS)[number];

const NAME = /^[a-z][a-z-]{0,31}$/;
const KEPT_MAX = 32;

/** The whole order out of what is kept. A section it doesn't name stands after the one it stands after by itself; a name this
 *  MOSS doesn't know (a newer one's section) keeps its place. */
export function orderOf(kept: unknown): string[] {
  const out = [...new Set((typeof kept === "string" ? kept.split(",") : []).map((n) => n.trim()).filter((n) => NAME.test(n)))].slice(0, KEPT_MAX);
  SECTIONS.forEach((id, i) => {
    if (out.includes(id)) return;
    const after = SECTIONS.slice(0, i).findLast((s) => out.includes(s));
    out.splice(after === undefined ? 0 : out.indexOf(after) + 1, 0, id);
  });
  return out;
}

/** What to keep for an order; nothing while it is the one they stand in by themselves. */
export const keptOf = (order: readonly string[]): string | undefined => (order.join() === SECTIONS.join() ? undefined : order.join());

/** The order with `id` at place `at` among the sections in sight. Those out of sight stay beside the ones they stood beside. */
export function moved(order: readonly string[], shown: readonly string[], id: string, at: number): string[] {
  const others = shown.filter((s) => s !== id);
  const place = Math.max(0, Math.min(others.length, at));
  if (!shown.includes(id) || others.length === 0 || shown.indexOf(id) === place) return [...order];
  const out = order.filter((s) => s !== id);
  const next = others[place];
  out.splice(next !== undefined ? out.indexOf(next) : out.indexOf(others.at(-1)!) + 1, 0, id);
  return out;
}

export interface Slot { top: number; height: number }

/** Where the section at `from`, moved by `dy`, would stand among the others: it passes one once its leading edge is over that one's middle,
 *  so a tall section needn't be dragged by its whole height. */
export function landing(slots: readonly Slot[], from: number, dy: number): number {
  const own = slots[from]!;
  const top = own.top + dy, bottom = top + own.height;
  let at = from;
  while (dy > 0 && at < slots.length - 1 && bottom > slots[at + 1]!.top + slots[at + 1]!.height / 2) at++;
  while (dy < 0 && at > 0 && top < slots[at - 1]!.top + slots[at - 1]!.height / 2) at--;
  return at;
}

/** How far the section at `i` stands from its place while the one at `from` is held over `at`. */
export function room(i: number, from: number, at: number, height: number): number {
  if (i > from && i <= at) return -height;
  if (i < from && i >= at) return height;
  return 0;
}

/** How far the held one goes to stand in its new place. */
export const settled = (slots: readonly Slot[], from: number, at: number): number =>
  at > from ? slots[at]!.top + slots[at]!.height - slots[from]!.top - slots[from]!.height : slots[at]!.top - slots[from]!.top;

/** How fast what holds the sections scrolls, in pixels a second, with the pointer near its edge. */
export function edgeScroll(y: number, top: number, bottom: number, reach = 44): number {
  if (y < top + reach) return -Math.min(1, (top + reach - y) / reach) * 540;
  if (y > bottom - reach) return Math.min(1, (y - bottom + reach) / reach) * 540;
  return 0;
}
