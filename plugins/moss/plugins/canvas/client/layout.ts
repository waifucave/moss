// The canvas's automatic layout: stable, so a new block never makes another move (spec revision 20, §9.5). Pure.
//
// Blocks sit in a grid of slots. A slot, once given, is never taken back or changed: placing only ever adds. So nothing
// on the canvas jumps when a session starts, ends, or is folded away (an ended block's slot stays reserved).
// * A block with a parent (a child session, a subagent, a bot's session) goes one column to its parent's right, in the
//   first free row at or below its parent's (a grandchild reaches into the next group's columns, below what is there).
// * A block with none (a session the person started, a bot) starts a band below everything in its group: a group is
//   `GROUP_COLS` columns wide (a session and its children) and takes up to `GROUP_ROWS` rows of bands; the next band
//   then opens a new group to the right. Thirty sessions are four groups side by side, not one column thirty tall.
// * A block the person dragged sits where they put it (`moved`); its slot stays reserved, and nothing new is placed
//   over where it now is. Dropped on another block it goes to the nearest free place beside it (`nearestFree`): a block
//   that lies under another can't be pressed.
import type { BlockType } from "./model";

export const SIZE: Readonly<Record<BlockType, { w: number; h: number }>> = {
  main: { w: 252, h: 86 },
  sub: { w: 212, h: 68 },
  bot: { w: 176, h: 64 },
};
export const COL_W = 372;
export const ROW_H = 140;
export const PAD = 48;
export const GROUP_ROWS = 8;
export const GROUP_COLS = 2;
/** Space kept clear around a new block. */
const GAP = 12;

export interface Slot { col: number; row: number }
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export interface Layout {
  /** Every block's slot, never changed once given. */
  readonly slots: Readonly<Record<string, Slot>>;
  /** The group the next band opens in. */
  readonly group: number;
}

export const EMPTY_LAYOUT: Layout = { slots: {}, group: 0 };

export interface LayoutBlock {
  id: string;
  type: BlockType;
  parent?: string;
  startedAt: number;
}

/** Where a slot puts a block of `type` (a smaller block sits centred on the row). */
export function slotRect(slot: Slot, type: BlockType): Rect {
  const { w, h } = SIZE[type];
  return { x: PAD + slot.col * COL_W, y: PAD + slot.row * ROW_H + Math.round((SIZE.main.h - h) / 2), w, h };
}

/** Where a block is now: where the person put it, else its slot. */
export function rectOf(layout: Layout, id: string, type: BlockType, moved: Readonly<Record<string, Point>>): Rect | undefined {
  const at = moved[id];
  const slot = layout.slots[id];
  if (at !== undefined) return { x: at.x, y: at.y, ...SIZE[type] };
  return slot === undefined ? undefined : slotRect(slot, type);
}

export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}

/** `prev` with a slot for every block in `blocks` that has none. Existing slots are copied as they are. `types` gives
 *  the type of a block placed earlier that `blocks` no longer lists (still reserved). */
export function place(prev: Layout, blocks: readonly LayoutBlock[], moved: Readonly<Record<string, Point>> = {}, types: ReadonlyMap<string, BlockType> = new Map()): Layout {
  const fresh = blocks.filter((b) => prev.slots[b.id] === undefined);
  if (fresh.length === 0) return prev;
  const slots: Record<string, Slot> = { ...prev.slots };
  let group = prev.group;
  const typeOf = new Map(types);
  for (const b of blocks) typeOf.set(b.id, b.type);
  const taken = new Set(Object.values(slots).map((s) => `${s.col}:${s.row}`));
  const rects: Rect[] = [];
  for (const id of Object.keys(slots)) {
    const r = rectOf({ slots, group }, id, typeOf.get(id) ?? "main", moved);
    if (r !== undefined) rects.push(r);
  }
  for (const [id, at] of Object.entries(moved)) if (slots[id] === undefined && typeOf.has(id)) rects.push({ ...at, ...SIZE[typeOf.get(id)!] });

  const free = (slot: Slot, type: BlockType) => {
    if (taken.has(`${slot.col}:${slot.row}`)) return false;
    const r = slotRect(slot, type);
    return !rects.some((o) => overlaps(r, o, GAP));
  };
  const give = (id: string, slot: Slot, type: BlockType) => {
    slots[id] = slot;
    taken.add(`${slot.col}:${slot.row}`);
    rects.push(slotRect(slot, type));
  };
  const firstFree = (col: number, row: number, type: BlockType): Slot => {
    let r = row;
    while (!free({ col, row: r }, type)) r++;
    return { col, row: r };
  };
  const bandRow = (g: number) => {
    let bottom = -1;
    for (const s of Object.values(slots)) if (s.col >= g * GROUP_COLS && s.col < (g + 1) * GROUP_COLS) bottom = Math.max(bottom, s.row);
    return bottom + 1;
  };

  // Parents before their children; otherwise oldest first. A parent not on the canvas makes a block a root.
  const ids = new Set(blocks.map((b) => b.id));
  const pending = [...fresh].sort((x, y) => x.startedAt - y.startedAt || x.id.localeCompare(y.id));
  while (pending.length > 0) {
    const i = pending.findIndex((b) => b.parent === undefined || !ids.has(b.parent) || slots[b.parent] !== undefined);
    // A cycle (two environments that each put one session under the other, for a moment) is broken by placing the oldest as a root.
    const b = pending.splice(i < 0 ? 0 : i, 1)[0]!;
    const parentSlot = b.parent !== undefined && i >= 0 ? slots[b.parent] : undefined;
    if (parentSlot !== undefined) {
      give(b.id, firstFree(parentSlot.col + 1, parentSlot.row, b.type), b.type);
      continue;
    }
    let row = bandRow(group);
    if (row >= GROUP_ROWS) {
      group += 1;
      row = bandRow(group);
    }
    give(b.id, firstFree(group * GROUP_COLS, row, b.type), b.type);
  }
  return { slots, group };
}

/** The box around `rects`, for the fit control and the world's size. */
export function bounds(rects: readonly Rect[]): Rect {
  if (rects.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

/** The canvas's pan and zoom: where the world's corner is in the canvas's box, and its scale. */
export interface View { x: number; y: number; k: number }
/** What of the canvas's box is seen: its size, and how far the window's bar covers its top. */
export interface Room { w: number; h: number; inset: number }

const inBox = (r: Rect, v: View): Rect => ({ x: v.x + r.x * v.k, y: v.y + r.y * v.k, w: r.w * v.k, h: r.h * v.k });

/** Whether any of `rects` shows: enough of one to be seen and pressed. */
export function anyInView(rects: readonly Rect[], v: View, room: Room): boolean {
  return rects.some((r) => {
    const b = inBox(r, v);
    return Math.min(b.x + b.w, room.w) - Math.max(b.x, 0) >= Math.min(24, b.w * 0.3)
      && Math.min(b.y + b.h, room.h) - Math.max(b.y, room.inset) >= Math.min(24, b.h * 0.3);
  });
}

/** `v` moved as little as puts all of `box` in view, `margin` clear of the edges; of one larger than the room, its top left. */
export function reveal(box: Rect, v: View, room: Room, margin = 16): View {
  const b = inBox(box, v);
  const by = (from: number, size: number, lo: number, hi: number) => (from < lo || size > hi - lo ? lo - from : from + size > hi ? hi - from - size : 0);
  return { x: Math.round(v.x + by(b.x, b.w, margin, room.w - margin)), y: Math.round(v.y + by(b.y, b.h, room.inset + margin, room.h - margin)), k: v.k };
}

/** The view that shows the nearest of `rects`. */
export function backTo(rects: readonly Rect[], v: View, room: Room): View {
  let best = v;
  let least = Infinity;
  for (const r of rects) {
    const to = reveal(r, v, room, 40);
    const far = Math.hypot(to.x - v.x, to.y - v.y);
    if (far < least) { best = to; least = far; }
  }
  return best;
}

/** How much wider an open block is than its closed size (its card grows to the right). */
export const OPEN_GROW: Readonly<Record<BlockType, number>> = { main: 70, sub: 70, bot: 40 };

/** The free room an open block's card has, in world pixels: `down` below its closed box, `up` above its top, each up to the
 *  nearest other block in its columns (less a gap), and `grow`, how far it may widen to the right (at most the open width
 *  asked for) before it would reach a block beside it; no block there is room without end. */
export interface OpenRoom { down: number; up: number; grow: number }

/** Where an open card may reach. `closed` is the block's closed box, `width` its open width, `others` every other shown block's box.
 *  A block below is one whose middle is lower than this block's. Nothing here moves a block: the card only fits the room that is.
 *  The grid's columns are COL_W apart, more than any open width and a gap, so on the grid `grow` is never cut; a block the person put
 *  beside it can cut it. */
export function openRoom(closed: Rect, width: number, others: readonly Rect[], gap = GAP): OpenRoom {
  let grow = width - closed.w;
  for (const o of others) {
    // Beside it, to its right, across its height: the widening stops short of it.
    if (o.y < closed.y + closed.h && closed.y < o.y + o.h && o.x >= closed.x + closed.w) grow = Math.min(grow, Math.max(0, o.x - gap - (closed.x + closed.w)));
  }
  const reach = closed.w + grow;
  let down = Infinity;
  let up = Infinity;
  const mid = closed.y + closed.h / 2;
  for (const o of others) {
    if (o.y < closed.y + closed.h && closed.y < o.y + o.h) continue; // beside it: not above or below
    if (!(o.x < closed.x + reach + gap && closed.x < o.x + o.w + gap)) continue;
    if (o.y + o.h / 2 > mid) down = Math.min(down, Math.max(0, o.y - gap - (closed.y + closed.h)));
    else up = Math.min(up, Math.max(0, closed.y - gap - (o.y + o.h)));
  }
  return { down, up, grow };
}

/** How a card of `natural` height (what its content takes, uncapped) fits `room` around a closed height of `closedH`: it grows down
 *  into the room below; when that is not enough it also rises over the free room above (`shift`, its top moving up by that much);
 *  when both together are not enough its height is capped (`maxH`) and the card's transcript scrolls inside it. */
export function fitOpenCard(natural: number, closedH: number, room: Pick<OpenRoom, "down" | "up">): { shift: number; maxH: number } {
  const below = closedH + room.down;
  if (natural <= below) return { shift: 0, maxH: Math.max(natural, closedH) };
  const shift = Math.min(natural - below, room.up);
  return { shift, maxH: Math.max(closedH, below + shift) };
}

/** The place nearest to `want` where it lies on none of `others`: its own when it is free, else a gap past an edge of one of them. */
export function nearestFree(want: Rect, others: readonly Rect[], gap = GAP): Point {
  if (!others.some((o) => overlaps(want, o))) return { x: want.x, y: want.y };
  const xs = [want.x, ...others.flatMap((o) => [o.x - gap - want.w, o.x + o.w + gap])];
  const ys = [want.y, ...others.flatMap((o) => [o.y - gap - want.h, o.y + o.h + gap])];
  let best: Point | undefined;
  let least = Infinity;
  for (const x of xs) {
    for (const y of ys) {
      const far = Math.hypot(x - want.x, y - want.y);
      if (far >= least || others.some((o) => overlaps({ ...want, x, y }, o, gap))) continue;
      best = { x, y };
      least = far;
    }
  }
  // Past the outermost edge there is always room.
  return best!;
}

/** `rects` with no block on another: one the person placed (`placed`) that lies on another gives way to the nearest free place, in the
 *  order given; the slots stay. A place is chosen free as a block is dropped, so this is for one that stopped being free since (a
 *  session that came back, a place from before). */
export function settle(rects: ReadonlyMap<string, Rect>, placed: ReadonlySet<string>): Map<string, Rect> {
  const out = new Map(rects);
  const firm = [...rects].filter(([id]) => !placed.has(id)).map(([, r]) => r);
  for (const [id, r] of rects) {
    if (!placed.has(id)) continue;
    const at = { ...r, ...nearestFree(r, firm) };
    out.set(id, at);
    firm.push(at);
  }
  return out;
}
