// The same shapes, text layout and arrows for the live surface, SVG and the agent's PNG.
import { bounds, center, edge, type Arrow, type Board, type Color, type Item, type Point } from "./board";

export const paints: Record<Color, string> = {
  paper: "#ffffff", lemon: "#ffe9a1", mint: "#bfe9d4", rose: "#ffcfc9", lilac: "#dfd6fb", apricot: "#ffd6ad",
};
type Shape = "rect" | "ellipse" | "polygon" | "polyline" | "line" | "text" | "image";
interface Part { tag: Shape; attrs: Record<string, string | number>; content?: string }
export interface Drawing { id: string; label: string; parts: Part[]; arrow?: true }
const pairs = (points: Point[]) => points.map(p => p.x + "," + p.y).join(" ");
const text = (x: number, y: number, content: string, fontSize: number, fill: string, anchor = "middle", weight = 500): Part => ({
  tag: "text", content, attrs: { x, y, fontSize, fontWeight: weight, fill, textAnchor: anchor, fontFamily: "Arial, Helvetica, sans-serif" },
});

function wrap(s: string, width: number, size: number): string[] {
  return s.split("\n").flatMap(row => {
    const lines: string[] = [];
    let line = "", used = 0;
    for (const word of row.split(/(\s+)/)) {
      const advance = (c: string) => size * (/[il.,! ']/.test(c) ? .29 : /[^\u0000-\u024f]|[MW@]/.test(c) ? 1 : .59);
      if (used && used + [...word].reduce((n, c) => n + advance(c), 0) > width) {
        lines.push(line.trimEnd());
        line = ""; used = 0;
      }
      for (const c of word) {
        if (!line && c === " ") continue;
        if (used && used + advance(c) > width) { lines.push(line); line = ""; used = 0; }
        line += c; used += advance(c);
      }
    }
    return [...lines, line];
  });
}
function itemParts(i: Item, dark: boolean): Part[] {
  const { x, y, w: width, h: height, kind, color = "paper" } = i;
  const { x: cx, y: cy } = center(i);
  const ink = dark ? "#e8e8e8" : "#262626";
  const fill = dark && color === "paper" ? "#323232" : paints[color];
  const outline = { fill, stroke: ink, strokeWidth: 1.65 };
  const rect = { x, y, width, height };
  if (kind === "image") return [{ tag: "image", attrs: { ...rect, href: i.image!, preserveAspectRatio: "xMidYMid meet" } }];
  if (kind === "pen") return [{ tag: "polyline", attrs: { points: pairs(i.points!.map(p => ({ x: x + p.x, y: y + p.y }))), fill: "none", stroke: ink, strokeWidth: 3, strokeLinecap: "round", strokeLinejoin: "round" } }];
  const parts: Part[] = [];
  if (kind === "frame") {
    parts.push({ tag: "rect", attrs: { ...rect, rx: 12, stroke: ink, opacity: .48, strokeWidth: 1.4, strokeDasharray: "6 5", fill: "none" } });
    if (i.text) parts.push(text(x + 4, y - 10, i.text, 14, ink, "start", 600));
    return parts;
  }
  if (kind === "ellipse") parts.push({ tag: "ellipse", attrs: { ...outline, cx, cy, rx: width / 2, ry: height / 2 } });
  if (kind === "diamond") parts.push({ tag: "polygon", attrs: { ...outline, strokeLinejoin: "round", points: pairs([{ x, y: cy }, { x: cx, y }, { x: x + width, y: cy }, { x: cx, y: y + height }]) } });
  if (kind === "rect") parts.push({ tag: "rect", attrs: { ...rect, ...outline, rx: 12 } });
  if (kind === "note") {
    parts.push({ tag: "rect", attrs: { ...rect, y: y + 3, fill: "#101010", opacity: .09, rx: 4 } });
    parts.push({ tag: "rect", attrs: { ...rect, fill, rx: 4, stroke: "#000000", strokeOpacity: .07 } });
  }
  if (i.text) {
    const w = Math.max(10, width * (kind === "diamond" ? .55 : kind === "ellipse" ? .76 : 1) - 22);
    const h = Math.max(8, height * (kind === "diamond" ? .62 : kind === "ellipse" ? .8 : 1) - 14);
    let size = kind === "text" ? 22 : kind === "note" ? 17 : 16;
    let lines = wrap(i.text, w, size);
    while (size > 5 && lines.length * size * 1.24 > h) lines = wrap(i.text, w, --size);
    const step = Math.min(size * 1.24, h / lines.length);
    lines.forEach((s, n) => parts.push(text(cx, cy + (n - (lines.length - 1) / 2) * step + size * .34, s, Math.min(size, step), kind === "text" || color === "paper" ? ink : "#25221f", "middle", kind === "text" ? 600 : 500)));
  }
  return parts;
}

function arrowParts(a: Arrow, from: Item, to: Item, dark: boolean): Part[] {
  const start = edge(from, center(to)), end = edge(to, center(from));
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const back = (off: number) => ({ x: end.x - 12 * Math.cos(angle + off), y: end.y - 12 * Math.sin(angle + off) });
  const stroke = dark ? "#dadada" : "#474747";
  const outline = { stroke, strokeWidth: 2, strokeLinecap: "round" };
  const parts: Part[] = [
    { tag: "line", attrs: { ...outline, x1: start.x, y1: start.y, x2: end.x, y2: end.y } },
    { tag: "polyline", attrs: { ...outline, points: pairs([back(.48), end, back(-.48)]), strokeLinejoin: "round", fill: "none" } },
  ];
  if (a.text) parts.push(text((start.x + end.x) / 2 + (Math.abs(Math.cos(angle)) < .5 ? 20 : 0), (start.y + end.y) / 2 - 7, a.text, 13, stroke));
  return parts;
}

export function drawings(b: Board, dark = false): Drawing[] {
  const items = new Map(b.items.map(i => [i.id, i]));
  const draw = (i: Item): Drawing => ({ id: i.id, label: i.text || i.kind, parts: itemParts(i, dark) });
  return [
    ...b.items.filter(i => i.kind === "frame").map(draw),
    ...b.arrows.map(a => ({ id: a.id, arrow: true as const, label: a.text || (items.get(a.from)?.text || a.from) + " → " + (items.get(a.to)?.text || a.to), parts: arrowParts(a, items.get(a.from)!, items.get(a.to)!, dark) })),
    ...b.items.filter(i => i.kind !== "frame").map(draw),
  ];
}

const escape = (v: string | number) => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export function svg(b: Board): string {
  const { x, y, w, h } = bounds(b.items, 40);
  const body = drawings(b).flatMap(d => d.parts.map(({ tag, attrs, content }) => {
    const fields = Object.entries(attrs).map(([k, v]) => `${k === "href" ? "xlink:href" : k.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}="${escape(v)}"`);
    return `<${tag} ${fields.join(" ")}>${escape(content ?? "")}</${tag}>`;
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${Math.ceil(w)}" height="${Math.ceil(h)}" viewBox="${x} ${y} ${w} ${h}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="white"/>${body.join("\n")}</svg>`;
}
