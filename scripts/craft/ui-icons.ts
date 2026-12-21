// Compile the original UI kit's absolute SVG paths into egui polylines once, on the build runner.
// The editors receive only the paths they use. The Rust match is exhaustive so an added command in a
// new editor pin needs a drawing before its web build can ship.
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import mappings from "../../vendor/craft/icons.json" with { type: "json" };

type Point = [number, number];
export interface Contour { points: Point[]; closed: boolean }

export function outline(d: string): Contour[] {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g) ?? [];
  if (tokens.join("") !== d.replace(/[ ,]/g, "")) throw new Error("Unrecognised icon path syntax");
  let i = 0;
  let points: Point[] = [];
  let pen: Point = [0, 0];
  const contours: Contour[] = [];
  const number = () => {
    const n = Number(tokens[i++]);
    if (!Number.isFinite(n)) throw new Error("Missing icon coordinate");
    return n;
  };
  const pair = (): Point => [number(), number()];
  const add = (p: Point) => {
    if (!points.length || p[0] !== pen[0] || p[1] !== pen[1]) points.push(p);
    pen = p;
  };
  function finish(close: boolean) {
    if (!points.length) return;
    const start = points[0]!;
    if (close && pen[0] === start[0] && pen[1] === start[1]) points.pop();
    if (points.length < (close ? 3 : 2)) throw new Error("Empty icon contour");
    contours.push({ points, closed: close });
    if (close) pen = start;
    points = [];
  }
  function curve(control: Point, end: Point, second?: Point) {
    const [x, y] = pen;
    const at = (axis: 0 | 1, start: number, t: number) => {
      const u = 1 - t;
      return second
        ? u ** 3 * start + 3 * t * u * u * control[axis] + 3 * t * t * u * second[axis] + t ** 3 * end[axis]
        : u * u * start + 2 * t * u * control[axis] + t * t * end[axis];
    };
    for (let k = 1; k < 16; k++) add([at(0, x, k / 16), at(1, y, k / 16)]);
    add(end);
  }
  function arc() {
    // All the kit's A commands are circles. Choose the centre from the signed normal to the chord.
    const rx = number(), ry = number(), angle = number(), large = number(), sweep = number();
    const [x, y] = pen, end = pair();
    const dx = end[0] - x, dy = end[1] - y, chord = Math.hypot(dx, dy);
    if (rx <= 0 || rx !== ry || angle !== 0 || ![0, 1].includes(large) || ![0, 1].includes(sweep) || !chord)
      throw new Error("Expected a circular icon arc");
    const r = Math.max(rx, chord / 2);
    const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, r * r - chord * chord / 4)) / chord;
    const cx = x + dx / 2 - dy * offset, cy = y + dy / 2 + dx * offset;
    const a = Math.atan2(y - cy, x - cx);
    let delta = Math.atan2(end[1] - cy, end[0] - cx) - a;
    if (sweep && delta < 0) delta += Math.PI * 2;
    if (!sweep && delta > 0) delta -= Math.PI * 2;
    const n = Math.ceil(Math.abs(delta) * 8);
    for (let k = 1; k < n; k++) {
      const t = a + delta * k / n;
      add([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
    }
    add(end);
  }
  while (i < tokens.length) {
    const op = tokens[i++];
    switch (op) {
      case "M": finish(false); add(pair()); break;
      case "L": add(pair()); break;
      case "H": add([number(), pen[1]]); break;
      case "V": add([pen[0], number()]); break;
      case "Q": curve(pair(), pair()); break;
      case "C": {
        const first = pair(), second = pair();
        curve(first, pair(), second);
        break;
      }
      case "A": arc(); break;
      case "Z": finish(true); break;
      default: throw new Error(`Unsupported icon path command: ${op}`);
    }
  }
  finish(false);
  if (!contours.length) throw new Error("Missing icon geometry");
  return contours;
}

const float = (n: number) => n.toFixed(4);
const paths: Record<string, string> = art.paths;

export function editorIcons(id: string): string {
  if (id !== "figcraft" && id !== "gridcraft") throw new Error(`Unknown editor: ${id}`);
  const patterns = new Map<string, string[]>();
  function map(variant: string, name: string) {
    if (!Object.hasOwn(paths, name)) throw new Error(`Missing MOSS drawing: ${name}`);
    const keys = patterns.get(name) ?? [];
    keys.push(variant);
    patterns.set(name, keys);
  }
  const table: Record<string, string | Record<string, string>> = mappings[id];
  for (const [variant, target] of Object.entries(table)) {
    if (!/^[A-Z][A-Za-z0-9_]*$/.test(variant)) throw new Error(`Bad icon name: ${variant}`);
    if (typeof target === "string") map(`Icon::${variant}`, target);
    else for (const [kind, name] of Object.entries(target)) {
      if (!/^[A-Z][A-Za-z0-9_]*$/.test(kind)) throw new Error(`Bad function icon: ${kind}`);
      map(`Icon::${variant}(super::FnGlyph::${kind})`, name);
    }
  }
  const arms = [...patterns.entries()].map(([name, keys]) => {
    const contours = outline(paths[name]!).map(({ points, closed }) => {
      const coordinates = points.map(([x, y]) => `(${float(x)}, ${float(y)})`).join(", ");
      return `            (${closed}, &[${coordinates}]),`;
    });
    return `        ${keys.join(" | ")} => &[ // ${name}\n${contours.join("\n")}\n        ],`;
  });
  return `// MOSS controls. Generated from the UI kit by scripts/craft/ui-icons.ts.
use super::Icon;
use egui::{Color32, Painter, Pos2, Rect, Shape, Stroke};

type Contour = (bool, &'static [(f32, f32)]);

fn contours(icon: Icon) -> &'static [Contour] {
    match icon {
${arms.join("\n")}
    }
}

pub(super) fn paint(p: &Painter, rect: Rect, icon: Icon, ink: Color32) {
    if !p.is_visible() || !p.clip_rect().intersects(rect) { return; }
    let side = rect.width().min(rect.height());
    if side <= 0.0 { return; }
    let k = side / ${float(art.grid)};
    let start = rect.center() - egui::vec2(side, side) * 0.5;
    let pen = Stroke::new(${float(art.stroke)} * k, ink);
    for &(closed, line) in contours(icon) {
        let points: Vec<Pos2> = line.iter().map(|&(x, y)| start + egui::vec2(x, y) * k).collect();
        if closed {
            p.add(Shape::closed_line(points, pen));
        } else {
            // Round caps on open ends, including the kit's short dash used as a dot.
            p.circle_filled(points[0], pen.width * 0.5, ink);
            p.circle_filled(points[points.len() - 1], pen.width * 0.5, ink);
            p.add(Shape::line(points, pen));
        }
    }
}
`;
}
