// The shape of what a canvas shows, as cells: which of them something is drawn in. A figure on the person's screen says it (the avatar
// plugin's `shape`), so clicks go through to what is under it wherever it draws nothing. It reads the part's own canvas alone.
import type { SurfaceMask } from "./bridge";

/** The cells along the longer side. */
export const SHAPE_CELLS = 64;
/** Pixels read for each cell's side: a hair thinner than a cell still counts. */
const FINE = 3;
/** The least a pixel must be drawn to count, of 255. */
const DRAWN = 40;

/** How many cells a frame of that size is cut in, near square ones. */
export function shapeGrid(width: number, height: number): { columns: number; rows: number } {
  const long = Math.max(width, height, 1);
  const side = (v: number) => Math.min(SHAPE_CELLS, Math.max(1, Math.round((v / long) * SHAPE_CELLS)));
  return { columns: side(width), rows: side(height) };
}

/** The cells from a picture `columns * fine` by `rows * fine` (RGBA): one counts when anything in it is drawn. */
export function cellsOf(rgba: ArrayLike<number>, columns: number, rows: number, fine: number): string {
  const wide = columns * fine;
  let out = "";
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    let drawn = false;
    for (let y = 0; y < fine && !drawn; y++) for (let x = 0; x < fine && !drawn; x++) drawn = rgba[((r * fine + y) * wide + c * fine + x) * 4 + 3]! >= DRAWN;
    out += drawn ? "1" : "0";
  }
  return out;
}

/** Cells that may stand apart with nothing said of it: a drop of water, a leaf in the air. */
const LOOSE = 3;

/** Whether a figure still stands as `said` says: what is drawn now lies within a cell of it, and it within a cell of what is drawn, but for `LOOSE` cells. A
 *  figure that breathes moves the cells along its edge all the time; that is nothing to say again. */
export function shapeHolds(said: SurfaceMask | undefined, now: SurfaceMask): boolean {
  if (said === undefined || said.columns !== now.columns || said.rows !== now.rows || said.cells.length !== now.cells.length) return false;
  if (said.cells === now.cells) return true;
  const { columns, rows } = now;
  const near = (cells: string, c: number, r: number): boolean => {
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(columns - 1, c + 1); x++) if (cells[y * columns + x] === "1") return true;
    return false;
  };
  let loose = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const a = said.cells[r * columns + c] === "1", b = now.cells[r * columns + c] === "1";
    if (a !== b && !near(a ? now.cells : said.cells, c, r) && ++loose > LOOSE) return false;
  }
  return true;
}

let scratch: CanvasRenderingContext2D | null | undefined;

/** The shape of what `canvas` shows now, in the cells of `frame` (the element it stands in). Asked in the same task as the drawing: a
 *  WebGL canvas is empty afterwards. Undefined where it can't be read. */
export function drawnShape(canvas: HTMLCanvasElement, frame: Element = canvas): SurfaceMask | undefined {
  const f = frame.getBoundingClientRect(), c = canvas.getBoundingClientRect();
  if (!(f.width > 0 && f.height > 0 && c.width > 0 && c.height > 0)) return undefined;
  scratch ??= canvas.ownerDocument.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (scratch === null) return undefined;
  const { columns, rows } = shapeGrid(f.width, f.height);
  const w = columns * FINE, h = rows * FINE;
  if (scratch.canvas.width !== w) scratch.canvas.width = w;
  if (scratch.canvas.height !== h) scratch.canvas.height = h;
  const kx = w / f.width, ky = h / f.height;
  try {
    scratch.clearRect(0, 0, w, h);
    scratch.drawImage(canvas, (c.left - f.left) * kx, (c.top - f.top) * ky, c.width * kx, c.height * ky);
    return { columns, rows, cells: cellsOf(scratch.getImageData(0, 0, w, h).data, columns, rows, FINE) };
  } catch {
    return undefined;
  }
}

/** What `canvas` shows now as a square picture of `side` pixels, small enough to be kept as a setting (`max` characters), with nothing behind it.
 *  Asked in the same task as the drawing, as `drawnShape`. Undefined where it can't be read or shows nothing. */
export function drawnPicture(canvas: HTMLCanvasElement, side: number, max = 16_000): string | undefined {
  const to = canvas.ownerDocument.createElement("canvas"), ctx = to.getContext("2d", { willReadFrequently: true });
  const cut = Math.min(canvas.width, canvas.height);
  if (ctx === null || cut < 1) return undefined;
  try {
    for (const size of [side, Math.round(side * 0.8), Math.round(side * 0.6)]) {
      to.width = to.height = size;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(canvas, (canvas.width - cut) / 2, (canvas.height - cut) / 2, cut, cut, 0, 0, size, size);
      if (!ctx.getImageData(0, 0, size, size).data.some((v, i) => i % 4 === 3 && v >= DRAWN)) return undefined;
      for (const quality of [0.92, 0.85, 0.75, 0.65, 0.55, 0.45]) {
        const url = to.toDataURL("image/webp", quality);
        if (url.startsWith("data:image/webp;base64,") && url.length <= max) return url;
      }
    }
  } catch { /* a canvas that can't be read */ }
  return undefined;
}
