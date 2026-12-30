// A surface the person moves (`window.moves` in its manifest entry): where it stands, kept for each display with its size, and
// the shape it takes clicks in. It knows no plugin. Pure (test/surface-places.test.ts); index.ts reads the displays and moves
// the window.
//
// A place is kept as the middle of the window's lower edge, from the display's own top left corner: a surface made larger or
// smaller grows from where it stands, and a display that moved in the arrangement keeps it.
import type { OsWindow } from "./overlap";
import type { Rect } from "./ui/brokers";

export interface KeptPlace { x: number; y: number; zoom: number }
/** One surface's places by display (`displayKey`), and the display it was left on. */
export interface KeptPlaces { last?: string; at: Record<string, KeptPlace> }
export interface Display { id: number; bounds: Rect; workArea: Rect }

export const ZOOM = { least: 0.4, most: 3 } as const;
/** The displays one surface keeps a place for: the oldest goes first. */
export const DISPLAYS_KEPT = 16;

export const displayKey = (d: Pick<Display, "id">): string => String(d.id);
export const zoomOf = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(ZOOM.most, Math.max(ZOOM.least, v)) : 1);

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e5;

/** The places as the app's own file holds them; anything else in it is left out. */
export function readPlaces(raw: unknown): Record<string, KeptPlaces> {
  const out: Record<string, KeptPlaces> = {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [ref, v] of Object.entries(raw as Record<string, unknown>).slice(0, 64)) {
    const o = v as { last?: unknown; at?: unknown } | null;
    if (o === null || typeof o !== "object" || o.at === null || typeof o.at !== "object") continue;
    const at: Record<string, KeptPlace> = {};
    for (const [key, p] of Object.entries(o.at as Record<string, { x?: unknown; y?: unknown; zoom?: unknown } | null>).slice(-DISPLAYS_KEPT)) if (p !== null && num(p.x) && num(p.y)) at[key] = { x: p.x, y: p.y, zoom: zoomOf(p.zoom) };
    out[ref] = { ...(typeof o.last === "string" ? { last: o.last } : {}), at };
  }
  return out;
}

/** The display it stands on: the one it was left on while that is there, else the main one. */
export function displayFor<D extends Display>(kept: KeptPlaces | undefined, displays: readonly D[], primary: D): D {
  return displays.find((d) => displayKey(d) === kept?.last) ?? primary;
}

/** The line a surface stands on when it stands on the display's lower edge (`SurfaceRequest.stands`). A taskbar or a panel runs along the
 *  whole edge: it stands on that. macOS's Dock is a shorter bar with the desktop at both its sides and lies over ordinary windows: there it
 *  stands on the display's own edge, behind the Dock, so nothing of it ever ends in the air. */
export function standLine(display: Pick<Display, "bounds" | "workArea">, platform: string): number {
  const at = platform === "darwin" ? display.bounds : display.workArea;
  return at.y + at.height;
}

/** Where the person's drag takes one that stands: along the lower edge of the display the cursor is on, its middle never past the edge's ends. */
export function slideTo(to: { x: number; y: number }, size: { width: number; height: number }, display: Display, platform: string): { x: number; y: number } {
  const b = display.bounds, middle = Math.min(b.x + b.width, Math.max(b.x, to.x + size.width / 2));
  return { x: Math.round(middle - size.width / 2), y: Math.round(standLine(display, platform) - size.height) };
}

/** The window's place on `display` for a surface that asked for `size`: where the person left it there, else by its manifest's
 *  `placement` (`bottom-right`, `bottom-left`, `bottom`, `top`…), on the lower edge. Its middle never leaves the display. `line`: it
 *  stands there (`standLine`), at whatever height it was left. */
export function placeOn(display: Display, kept: KeptPlace | undefined, size: { width: number; height: number }, placement = "bottom-right", line?: number): Rect {
  const zoom = kept?.zoom ?? 1;
  const w = display.workArea;
  // Never larger than the display's free area, and never cut to another shape.
  const fit = Math.min(1, w.width / (size.width * zoom), ((line ?? w.y + w.height) - w.y) / (size.height * zoom));
  const width = Math.max(40, Math.round(size.width * zoom * fit)), height = Math.max(24, Math.round(size.height * zoom * fit));
  if (kept === undefined) {
    const x = placement.endsWith("right") ? w.x + w.width - width - 16 : placement.endsWith("left") ? w.x + 16 : w.x + (w.width - width) / 2;
    const y = line !== undefined ? line - height : placement.startsWith("top") ? w.y : placement.startsWith("bottom") ? w.y + w.height - height : w.y + (w.height - height) / 2;
    return { x: Math.round(x), y: Math.round(y), width, height };
  }
  const b = display.bounds;
  const middle = Math.min(b.x + b.width, Math.max(b.x, b.x + kept.x));
  const foot = line ?? Math.min(b.y + b.height + height / 2, Math.max(w.y + height / 2, b.y + kept.y));
  return { x: Math.round(middle - width / 2), y: Math.round(foot - height), width, height };
}

/** The places with the window's place now noted for the display it is on. */
export function notePlace(kept: KeptPlaces | undefined, display: Display, bounds: Rect, zoom: number): KeptPlaces {
  const key = displayKey(display);
  const { [key]: _was, ...others } = kept?.at ?? {};
  const older = Object.entries(others).slice(-(DISPLAYS_KEPT - 1));
  return { last: key, at: { ...Object.fromEntries(older), [key]: { x: Math.round(bounds.x + bounds.width / 2 - display.bounds.x), y: Math.round(bounds.y + bounds.height - display.bounds.y), zoom: zoomOf(zoom) } } };
}

// ---- The shape it takes clicks in ----

export interface Mask { columns: number; rows: number; cells: string }
export const MASK_SIDE_MAX = 128;

/** A mask as a part sent it, or undefined for anything else. */
export function checkMask(raw: unknown): Mask | undefined {
  const m = raw as Record<string, unknown> | null;
  if (m === null || typeof m !== "object") return undefined;
  const side = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MASK_SIDE_MAX;
  if (!side(m.columns) || !side(m.rows) || typeof m.cells !== "string" || m.cells.length !== m.columns * m.rows || !/^[01]+$/.test(m.cells)) return undefined;
  return { columns: m.columns, rows: m.rows, cells: m.cells };
}

/** Whether a point in the window is on the shape. */
export function inMask(point: { x: number; y: number }, mask: Mask, size: { width: number; height: number }): boolean {
  const c = Math.floor((point.x / size.width) * mask.columns), r = Math.floor((point.y / size.height) * mask.rows);
  return c >= 0 && r >= 0 && c < mask.columns && r < mask.rows && mask.cells[r * mask.columns + c] === "1";
}

/** The shape as rects in the window, one for each run of cells in a row (what the overlap check of a sealed press reads). */
export function maskRects(mask: Mask, size: { width: number; height: number }): Rect[] {
  const out: Rect[] = [];
  const cw = size.width / mask.columns, ch = size.height / mask.rows;
  for (let r = 0; r < mask.rows; r++) {
    for (const run of mask.cells.slice(r * mask.columns, (r + 1) * mask.columns).matchAll(/1+/g)) out.push({ x: run.index * cw, y: r * ch, width: run[0].length * cw, height: ch });
  }
  return out;
}

// ---- Another app's full screen ----

/** Whether an app fills `display`: an ordinary window of another program from edge to edge, down to the lower edge, starting at the
 *  top or right under the camera housing (`housing`: its height). A window that only fills the free area starts under the menu bar. */
export function appFills(display: Pick<Display, "bounds">, windows: readonly OsWindow[], housing: number, ours: (pid: number) => boolean): boolean {
  const d = display.bounds;
  return windows.some((w) => w.layer === 0 && w.alpha > 0 && w.x <= d.x + 0.5 && w.x + w.width >= d.x + d.width - 0.5 && w.y <= d.y + housing + 0.5 && w.y + w.height >= d.y + d.height - 0.5 && w.y < d.y + d.height && w.x < d.x + d.width && !ours(w.pid));
}
