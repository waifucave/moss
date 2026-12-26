// Document coordinates are independent of the window. A line keeps its ends by id, never a cached intersection.
export interface Point { x: number; y: number }
export interface Box extends Point { w: number; h: number }
export const kinds = ["note", "rect", "ellipse", "diamond", "text", "frame", "image", "pen"] as const;
export type Kind = typeof kinds[number];
export const colors = ["paper", "lemon", "rose", "mint", "lilac", "apricot"] as const;
export type Color = typeof colors[number];
export interface Item extends Box {
  id: string;
  kind: Kind;
  text?: string;
  color?: Color;
  group?: string;
  image?: string;
  points?: Point[]; // relative to the box's top left
}
export interface Arrow { id: string; from: string; to: string; text?: string }
export interface Board { version: 1; items: Item[]; arrows: Arrow[] }
export const emptyBoard = (): Board => ({ version: 1, items: [], arrows: [] });
export const uid = () => crypto.randomUUID();
export const center = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const overlap = (a: Box, b: Box, gap = 0) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
export function bounds(items: readonly Box[], margin = 0): Box {
  if (!items.length) return { x: -180, y: -120, w: 360, h: 240 };
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const i of items) {
    x = Math.min(x, i.x);
    y = Math.min(y, i.y);
    right = Math.max(right, i.x + i.w);
    bottom = Math.max(bottom, i.y + i.h);
  }
  return { x: x - margin, y: y - margin, w: right - x + 2 * margin, h: bottom - y + 2 * margin };
}

const str = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const point = (p: Point) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
export function board(value: unknown): Board {
  const b = value as Board;
  if (b?.version !== 1 || !Array.isArray(b.items) || !Array.isArray(b.arrows)) throw new Error("Expected a version 1 whiteboard.");
  const ids = new Set<string>();
  for (const i of b.items) {
    if (!point(i) || !str(i.id) || ids.has(i.id) || !kinds.includes(i.kind) ||
      !Number.isFinite(i.w) || !Number.isFinite(i.h) || i.w <= 0 || i.h <= 0 ||
      (i.color !== undefined && !colors.includes(i.color)) || (i.group !== undefined && !str(i.group)) ||
      (i.text !== undefined && typeof i.text !== "string") ||
      (i.kind === "image" && (!str(i.image) || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(i.image!))) ||
      (i.kind === "pen" && (!Array.isArray(i.points) || !i.points.length || !i.points.every(point)))) throw new Error("Check each object's type, unique id, content and size.");
    ids.add(i.id);
  }
  const lines = new Set<string>();
  for (const a of b.arrows) {
    if (!str(a?.id) || ids.has(a.id) || lines.has(a.id) || !ids.has(a.from) || !ids.has(a.to) || a.from === a.to ||
      (a.text !== undefined && typeof a.text !== "string")) throw new Error("An arrow needs a unique id and two different objects.");
    lines.add(a.id);
  }
  return b;
}

export function make(kind: Kind, p: Point, text?: string): Item {
  const [w, h] = kind === "frame" ? [440, 290] : kind === "note" ? [154, 138] : kind === "text" ? [190, 48] : kind === "diamond" ? [170, 114] : [162, 80];
  return { kind, id: uid(), x: p.x - w! / 2, y: p.y - h! / 2, w: w!, h: h!, text, color: kind === "note" ? "lemon" : "paper" };
}

export function stroke(points: Point[]): Item {
  const b = bounds(points.map(p => ({ ...p, w: 1, h: 1 })), 2);
  return { kind: "pen", id: uid(), ...b, points: points.map(p => ({ x: p.x - b.x, y: p.y - b.y })) };
}

/** Intersection of the ray towards the opposite object and this shape's edge. */
export function edge(i: Item, toward: Point): Point {
  const c = center(i), dx = toward.x - c.x, dy = toward.y - c.y;
  const x = Math.abs(dx * 2 / i.w), y = Math.abs(dy * 2 / i.h);
  const k = i.kind === "ellipse" ? Math.hypot(x, y) : i.kind === "diamond" ? x + y : Math.max(x, y);
  return k === 0 ? c : { x: c.x + dx / k, y: c.y + dy / k };
}

export function family(b: Board, ids: string[]): string[] {
  const groups = new Set(b.items.flatMap(i => i.group && ids.includes(i.id) ? [i.group] : []));
  return [...new Set([...ids, ...b.items.filter(i => i.group && groups.has(i.group)).map(i => i.id)])];
}
export function move(b: Board, ids: string[], dx: number, dy: number): Board {
  const selected = new Set(family(b, ids));
  // A frame carries the objects entirely inside it, leaving the ones it only crosses in place.
  for (const f of b.items.filter(i => i.kind === "frame" && selected.has(i.id))) {
    for (const i of b.items) if (f.x <= i.x && f.y <= i.y && f.x + f.w >= i.x + i.w && f.y + f.h >= i.y + i.h) selected.add(i.id);
  }
  return { ...b, items: b.items.map(i => selected.has(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i) };
}
export function remove(b: Board, ids: string[]): Board {
  const gone = new Set(family(b, ids));
  return { ...b, items: b.items.filter(i => !gone.has(i.id)), arrows: b.arrows.filter(a => !gone.has(a.id) && !gone.has(a.from) && !gone.has(a.to)) };
}
export function group(b: Board, ids: string[], grouped: boolean): Board {
  const group = grouped ? uid() : undefined;
  return { ...b, items: b.items.map(i => ids.includes(i.id) ? { ...i, group } : i) };
}

export const alignments = ["left", "center", "right", "top", "middle", "bottom", "grid"] as const;
export type Align = typeof alignments[number];
export function align(b: Board, ids: string[], how: Align): Board {
  const selected = b.items.filter(i => ids.includes(i.id));
  const box = bounds(selected);
  if (!alignments.includes(how)) throw new Error("Choose an alignment.");
  if (how === "grid") {
    const fixed = b.items.filter(i => !ids.includes(i.id));
    const across = Math.ceil(Math.sqrt(selected.length));
    const width = Math.max(...selected.map(i => i.w)) + 36, height = Math.max(...selected.map(i => i.h)) + 36;
    const placed = selected.map((i, n) => ({ ...i, x: box.x + n % across * width, y: box.y + Math.floor(n / across) * height }));
    return place({ ...b, items: fixed }, placed);
  }
  return { ...b, items: b.items.map(i => {
    if (!ids.includes(i.id)) return i;
    if (how === "top" || how === "middle" || how === "bottom") return { ...i, y: box.y + (box.h - i.h) * (how === "top" ? 0 : how === "middle" ? 0.5 : 1) };
    return { ...i, x: box.x + (box.w - i.w) * (how === "left" ? 0 : how === "center" ? 0.5 : 1) };
  }) };
}

/** Leave an existing drawing intact. Shift a whole requested diagram together so the edges still line up. */
function place(b: Board, items: Item[]): Board {
  const box = bounds(items);
  let dy = 0;
  for (const old of [...b.items].sort((a, b) => a.y - b.y)) {
    if (overlap(old, { ...box, y: box.y + dy }, 24)) dy = old.y + old.h + 36 - box.y;
  }
  return { ...b, items: [...b.items, ...items.map(i => ({ ...i, y: i.y + dy }))] };
}

export type Addition = Pick<Item, "kind"> & Partial<Item> & { imagePath?: string };
export interface Change {
  add?: Addition[];
  connect?: (Omit<Arrow, "id"> & { id?: string })[];
  update?: (Partial<Item> & { id: string })[];
  remove?: string[];
  arrange?: { ids: string[]; how: Align };
  diagram?: string[];
}

/** One tool call is one edit. With no coordinates each new object goes in a free place. */
export function change(b: Board, c: Change): Board {
  let next = remove(b, c.remove ?? []);
  for (const u of c.update ?? []) {
    if (!next.items.some(i => i.id === u.id)) throw new Error("No such object: " + u.id);
    next = { ...next, items: next.items.map(i => i.id === u.id ? { ...i, ...u } : i) };
  }
  for (const input of c.add ?? []) {
    const { imagePath: _, ...fields } = input;
    const item = { ...make(input.kind, { x: 0, y: 0 }), ...fields };
    if (input.x === undefined || input.y === undefined) next = place(next, [item]);
    else next.items.push(item);
  }
  const nodes = new Map<string, Item>();
  const arrows: Arrow[] = [];
  for (const path of c.diagram ?? []) {
    const labels = path.split(/\s*(?:->|→)\s*/).map(s => s.trim());
    if (labels.length < 2 || labels.includes("")) throw new Error("Use a path like Start -> Review -> Done.");
    let prior: Item | undefined;
    for (const [level, text] of labels.entries()) {
      let node = nodes.get(text);
      if (!node) {
        const col = [...nodes.values()].filter(i => i.y === level * 142).length;
        node = { ...make("rect", { x: 0, y: 0 }, text), x: col * 212, y: level * 142 };
        nodes.set(text, node);
      }
      if (prior && !arrows.some(a => a.from === prior!.id && a.to === node.id)) arrows.push({ id: uid(), from: prior.id, to: node.id });
      prior = node;
    }
  }
  if (nodes.size) next = place(next, [...nodes.values()]);
  next.arrows.push(...arrows, ...(c.connect ?? []).map(a => ({ ...a, id: a.id ?? uid() })));
  if (c.arrange) next = align(next, c.arrange.ids, c.arrange.how);
  return board(next);
}
