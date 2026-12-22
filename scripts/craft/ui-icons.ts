// Compile the original UI kit's absolute SVG paths into egui polylines once, on the build runner.
// The editors receive only the paths they use. The Rust match is exhaustive so an added command in a
// new editor pin needs a drawing before its web build can ship.
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import mappings from "../../vendor/craft/icons.json" with { type: "json" };
import shared from "../../vendor/craft/common-icons.json" with { type: "json" };
import { outline } from "../icon-contours";

const float = (n: number) => n.toFixed(4);
const paths: Record<string, string> = art.paths;

/** A drawing whose name ends in `:filled` is the kit's own closed outline with its inside painted: a rating star that is
 *  set. Every other drawing is its strokes alone. */
const FILLED = ":filled";
export const drawnPath = (name: string): string => paths[name.endsWith(FILLED) ? name.slice(0, -FILLED.length) : name] ?? "";

/** The kit's contours of one drawing as Rust: how each is drawn (0 a line, 1 a closed line, 2 closed and filled) and its points. */
export function rustContours(name: string, indent: string): string {
  if (drawnPath(name) === "") throw new Error(`Missing MOSS drawing: ${name}`);
  return outline(drawnPath(name)).map(({ points, closed }) => {
    if (name.endsWith(FILLED) && !closed) throw new Error(`An open line cannot be filled: ${name}`);
    return `${indent}(${closed ? (name.endsWith(FILLED) ? 2 : 1) : 0}, &[${points.map(([x, y]) => `(${float(x)}, ${float(y)})`).join(", ")}]),`;
  }).join("\n");
}

/** Read control keys only. A new command in a pinned library must have a MOSS drawing. */
export function commonControls(manifest: string) {
  const rows = (Bun.TOML.parse(manifest) as { icon?: unknown }).icon;
  if (!Array.isArray(rows) || !rows.length) throw new Error("Missing editor control names");
  const controls = new Map<string, string>();
  for (const row of rows) {
    const name: unknown = row?.name;
    if (typeof name !== "string" || !Object.hasOwn(shared, name) || controls.has(name)) {
      throw new Error(`Unknown or duplicate editor control: ${String(name)}`);
    }
    const drawing = shared[name as keyof typeof shared];
    if (!drawnPath(drawing)) throw new Error(`Missing MOSS drawing: ${drawing}`);
    controls.set(name, drawing);
  }
  return controls;
}

export function editorIcons(id: string): string {
  if (id !== "figcraft" && id !== "gridcraft") throw new Error(`Unknown editor: ${id}`);
  return enumPainter(mappings[id]);
}

export function enumPainter(table: Record<string, string | Record<string, string>>, turned = false): string {
  return painter(table, turned ? "turn" : "enum");
}

/** Named toolbar entries share the same contours. An unknown name can still belong to a document or extension. */
export function namedPainter(table: ReadonlyMap<string, string>): string {
  return painter(Object.fromEntries(table), "name");
}

/** Menu, combo box and split-button arrows use the same path as an expanding row. */
export function disclosurePainter() {
  return painter({ dropdown: "chevron-right" }, "disclosure");
}

function painter(table: Record<string, string | Record<string, string>>, kind: "name" | "turn" | "enum" | "disclosure"): string {
  const named = kind === "name" || kind === "disclosure";
  const patterns = new Map<string, string[]>();
  function map(variant: string, name: string) {
    if (!drawnPath(name)) throw new Error(`Missing MOSS drawing: ${name}`);
    const keys = patterns.get(name) ?? [];
    keys.push(variant);
    patterns.set(name, keys);
  }
  for (const [variant, target] of Object.entries(table)) {
    if (named) {
      if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(variant) || typeof target !== "string") throw new Error(`Bad control: ${variant}`);
      map(JSON.stringify(variant), target);
      continue;
    }
    if (!/^[A-Z][A-Za-z0-9_]*$/.test(variant)) throw new Error(`Bad icon name: ${variant}`);
    if (typeof target === "string") map(`Icon::${variant}`, target);
    else for (const [kind, name] of Object.entries(target)) {
      if (!/^[A-Z][A-Za-z0-9_]*$/.test(kind)) throw new Error(`Bad function icon: ${kind}`);
      map(`Icon::${variant}(super::FnGlyph::${kind})`, name);
    }
  }
  const arms = [...patterns.entries()].map(([name, keys]) => {
    return `        ${keys.join(" | ")} => &[ // ${name}\n${rustContours(name, "            ")}\n        ],`;
  });
  if (named) arms.push("        _ => &[],");
  const source = named ? "&str" : "Icon";
  const placement = kind === "disclosure"
    ? `let (sin, cos) = (open.clamp(-1.0, 1.0) * std::f32::consts::FRAC_PI_2).sin_cos();
    let place = |&(x, y): &(f32, f32)| {
        let v = start + egui::vec2(x, y) * k - rect.center();
        let dx = cos * v.x - sin * v.y;
        rect.center() + egui::vec2(if mirrored { -dx } else { dx }, sin * v.x + cos * v.y)
    };`
    : kind === "turn"
    ? `let (cos, sin) = turn.unwrap_or((1.0, 0.0));
    let place = |&(x, y): &(f32, f32)| {
        let v = start + egui::vec2(x, y) * k - rect.center();
        rect.center() + egui::vec2(cos * v.x - sin * v.y, sin * v.x + cos * v.y)
    };`
    : `let place = |&(x, y): &(f32, f32)| start + egui::vec2(${kind === "name" ? "if mirrored { " + float(art.grid) + " - x } else { x }" : "x"}, y) * k;`;
  return `// MOSS controls. Generated from the UI kit by scripts/craft/ui-icons.ts.
${named ? "" : "use super::Icon;\n"}use egui::{Color32, Painter, Pos2, Rect, Shape, Stroke};

// How it is drawn (0 a line, 1 a closed line, 2 closed and filled) and its points.
type Contour = (u8, &'static [(f32, f32)]);

fn contours(icon: ${source}) -> &'static [Contour] {
    match icon {
${arms.join("\n")}
    }
}

${kind === "name" ? "pub(super) fn known(name: &str) -> bool { !contours(name).is_empty() }\n\n" : ""}pub(super) fn paint(p: &Painter, rect: Rect, icon: ${source}, ink: Color32${kind === "disclosure" ? ", mirrored: bool, open: f32" : kind === "name" ? ", mirrored: bool" : kind === "turn" ? ", turn: Option<(f32, f32)>" : ""}) {
    if !p.is_visible() || !p.clip_rect().intersects(rect) { return; }
    let side = rect.width().min(rect.height());
    if side <= 0.0 { return; }
    let k = side / ${float(art.grid)};
    let start = rect.center() - egui::vec2(side, side) * 0.5;
    let pen = Stroke::new(${float(art.stroke)} * k, ink);
    ${placement}
    for &(kind, line) in contours(icon) {
        let points: Vec<Pos2> = line.iter().map(place).collect();
        if kind == 2 {
            // Every filled drawing is seen whole from its centre (a star, a circle), so a fan of triangles covers it.
            let sum = points.iter().fold(egui::Vec2::ZERO, |sum, p| sum + p.to_vec2());
            let mut inside = egui::Mesh::default();
            inside.colored_vertex((sum / points.len() as f32).to_pos2(), ink);
            for &point in &points { inside.colored_vertex(point, ink); }
            let n = points.len() as u32;
            for i in 0..n { inside.add_triangle(0, 1 + i, 1 + (i + 1) % n); }
            p.add(Shape::mesh(inside));
        }
        if kind > 0 {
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
