// What the stroke row (creative-step.ts) draws by hand, and whether a file holds that stroke and nothing else.
/** The way every stroke is given, from the middle of the canvas: 180 to the right and 60 down. */
export const STROKE = { dx: 180, dy: 60 };

/** Whether the points are the way the stroke was given, whatever the scale and whichever way up: said in words when they aren't. */
export function strayFrom(points: readonly (readonly [number, number])[], way = STROKE): string | undefined {
  const [a, b] = [points[0], points[points.length - 1]];
  if (a === undefined || b === undefined || points.length < 2) return `only ${points.length} point(s)`;
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const long = Math.hypot(dx, dy);
  if (long === 0) return "it ends where it began";
  const slope = Math.abs(dy / dx);
  if (Math.abs(slope - way.dy / way.dx) > 0.06) return `it goes ${slope.toFixed(2)} down for each step across, not ${(way.dy / way.dx).toFixed(2)}`;
  const off = points.map(([x, y]) => Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / long / long);
  const worst = Math.max(...off);
  return worst > 0.03 ? `a point lies ${(worst * 100).toFixed(0)}% of its length beside it: ${points[off.indexOf(worst)]!.map((n) => n.toFixed(1)).join(", ")}` : undefined;
}

/** The strokes of a PDF's freehand marks (`/InkList`). */
export function inkOf(pdf: Uint8Array): [number, number][] {
  const list = /\/InkList\s*\[\s*\[([^\]]+)\]/.exec(new TextDecoder("latin1").decode(pdf))?.[1]?.trim().split(/\s+/).map(Number) ?? [];
  return Array.from({ length: Math.floor(list.length / 2) }, (_, i) => [list[2 * i]!, list[2 * i + 1]!]);
}
