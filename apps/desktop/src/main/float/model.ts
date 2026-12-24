// What the side panel shows live, in a small window of its own above the other apps (the owner's list of features, row 48): what may float,
// where the small window goes and how large it is, and what a press in it means. Pure (no Electron), so rows decide every rule; `controller.ts`
// runs it and `window.ts` draws it.

/** A display of another environment, as the panel's part names it. */
export interface FloatDisplay { id: number; width: number; height: number; os?: "macos" | "windows" | "linux" }

/** What floats: a tab of the MOSS Browser, or another environment's screen. */
export type FloatOf = { kind: "page"; tab: string } | { kind: "screen"; computer: string; display: FloatDisplay };

/** What floats, and the session whose panel it came from. */
export interface Floating { session: string; of: FloatOf }

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const size = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 32_768;

/** What a window's shell names, checked field by field; anything else is nothing to float. */
export function cleanFloatOf(v: unknown): FloatOf | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (o.kind === "page") return text(o.tab, 128) ? { kind: "page", tab: o.tab } : undefined;
  if (o.kind !== "screen" || !text(o.computer, 200) || typeof o.display !== "object" || o.display === null) return undefined;
  const d = o.display as Record<string, unknown>;
  if (!Number.isInteger(d.id) || (d.id as number) < 0 || (d.id as number) > 2 ** 32 - 1 || !size(d.width) || !size(d.height)) return undefined;
  const os = d.os === "macos" || d.os === "windows" || d.os === "linux" ? d.os : undefined;
  return { kind: "screen", computer: o.computer, display: { id: d.id as number, width: d.width, height: d.height, ...(os === undefined ? {} : { os }) } };
}

export const sameFloating = (a: Floating | undefined, b: Floating | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && a.session === b.session && a.of.kind === b.of.kind
    && (a.of.kind === "page" ? a.of.tab === (b.of as { tab: string }).tab : a.of.computer === (b.of as { computer: string }).computer && a.of.display.id === (b.of as { display: FloatDisplay }).display.id));

/** Whether this system keeps a window of ours above the others, and why not where it doesn't. */
export function canFloat(i: { platform: NodeJS.Platform; wayland: boolean }): { can: true } | { can: false; why: string } {
  if (i.wayland) return { can: false, why: "Wayland keeps no window above the others, so this can't float here." };
  return { can: true };
}

export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }

/** The small window's first size, as an area, so a wide page and a tall one take the same room. */
export const FIRST_AREA = 380 * 238;
/** Its smallest side, and the most of the display it may take either way. */
export const LEAST_SIDE = 120;
export const MOST_SHARE = 0.7;
/** Its distance from the display's edges at first. */
export const MARGIN = 16;

/** The size of a picture of this shape (width over height) for an area, whole on the display. */
export function sizeFor(aspect: number, area: number, work: Size): Size {
  const shape = Number.isFinite(aspect) && aspect > 0 ? Math.min(6, Math.max(1 / 6, aspect)) : 16 / 10;
  let width = Math.sqrt(area * shape);
  // Never smaller than its least side, never more than its share of the display; the shape holds throughout.
  width *= Math.max(1, LEAST_SIDE / Math.min(width, width / shape));
  width *= Math.min(1, (work.width * MOST_SHARE) / width, (work.height * MOST_SHARE) / (width / shape));
  return { width: Math.round(width), height: Math.round(width / shape) };
}

/** Where it opens: the bottom right corner of the display MOSS Code is on. */
export const firstPlace = (s: Size, work: Rect): Rect => ({ x: work.x + work.width - s.width - MARGIN, y: work.y + work.height - s.height - MARGIN, ...s });

/** A place moved to lie whole inside the display's free area. */
export function within(r: Rect, work: Rect): Rect {
  const x = Math.min(Math.max(r.x, work.x), work.x + Math.max(0, work.width - r.width));
  const y = Math.min(Math.max(r.y, work.y), work.y + Math.max(0, work.height - r.height));
  return { x: Math.round(x), y: Math.round(y), width: r.width, height: r.height };
}

/** Its place at another size: the corner nearest the display's own corner stays where it is. */
export function resizedAt(now: Rect, s: Size, work: Rect): Rect {
  const right = now.x + now.width / 2 > work.x + work.width / 2;
  const low = now.y + now.height / 2 > work.y + work.height / 2;
  return within({ x: right ? now.x + now.width - s.width : now.x, y: low ? now.y + now.height - s.height : now.y, ...s }, work);
}

/** How far the pointer may go between a press and its release for it to be a press, not a move. */
export const PRESS_SLACK = 4;

/** A hand on the small window: moving it, or drawing it larger by its corner. The main process reads the pointer itself. */
export class Hand {
  #at: { how: "move" | "size"; cursor: { x: number; y: number }; from: Rect; far: boolean } | undefined;

  down(how: "move" | "size", cursor: { x: number; y: number }, from: Rect): void {
    this.#at = { how, cursor, from, far: false };
  }

  /** The window's place now; undefined while it is still only a press. */
  move(cursor: { x: number; y: number }, i: { aspect: number; work: Rect }): Rect | undefined {
    const h = this.#at;
    if (h === undefined) return undefined;
    const dx = cursor.x - h.cursor.x, dy = cursor.y - h.cursor.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return undefined;
    if (!h.far && Math.hypot(dx, dy) < PRESS_SLACK) return undefined;
    h.far = true;
    if (h.how === "move") return { x: Math.round(h.from.x + dx), y: Math.round(h.from.y + dy), width: h.from.width, height: h.from.height };
    const width = Math.max(1, h.from.width + Math.max(dx, dy * i.aspect));
    const s = sizeFor(i.aspect, (width * width) / i.aspect, i.work);
    return { x: h.from.x, y: h.from.y, ...s };
  }

  /** Let go: "press" when it never moved. */
  up(): "press" | "moved" | undefined {
    const h = this.#at;
    this.#at = undefined;
    return h === undefined ? undefined : h.far ? "moved" : h.how === "move" ? "press" : "moved";
  }

  get active(): boolean {
    return this.#at !== undefined;
  }
}
