// The characters an editor uses as a control's picture (▲ on a reorder button, ✓ before a menu's choice), drawn from the
// kit. egui asks a priority GlyphRasterizer about each cluster before any font, so one hook in the editor's web shell
// covers every button and menu, at the text's own size and in its own colour. Only the interface's font families are
// answered: a cell's, a page's or a photo's text keeps its own faces. `prepare.ts` writes the module beside the shell.
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import symbols from "../../vendor/craft/symbols.json" with { type: "json" };
import { rustContours } from "./ui-icons";

/** The first of the private characters, one for each of symbols.json's `private` drawings in order. */
export const PRIVATE = 0xf5000;
const everyDrawing = (): Record<string, readonly string[]> => {
  const table: Record<string, string[]> = structuredClone(symbols.drawings);
  for (const [i, name] of symbols.private.entries()) (table[name] ??= []).push(String.fromCodePoint(PRIVATE + i));
  return table;
};

/** Each character and the drawing it shows; a character named twice throws. */
export function symbolDrawings(table = everyDrawing()): Map<string, string> {
  const out = new Map<string, string>();
  for (const [drawing, chars] of Object.entries(table)) for (const c of chars) {
    if ([...c].length !== 1 || out.has(c)) throw new Error(`Bad or duplicate symbol: ${c}`);
    out.set(c, drawing);
  }
  return out;
}

/** `moss_symbols.rs` of an editor's web shell: `install(&ctx)` adds the hook once. */
export function symbolModule(): string {
  const arms = Object.entries(everyDrawing()).map(([drawing, chars]) =>
    `        ${chars.map((c) => `'\\u{${c.codePointAt(0)!.toString(16)}}'`).join(" | ")} => &[ // ${drawing}${chars.filter((c) => c.codePointAt(0)! < PRIVATE).map((c) => " " + c).join("")}\n${rustContours(drawing, "            ")}\n        ],`);
  return `// MOSS controls written as a character. Generated from the UI kit by scripts/craft/ui-symbols.ts.
use egui::epaint::text::{FontPriority, GlyphBitmap, GlyphRasterizer, GlyphRasterizerRequest, RasterizedGlyph};
use egui::{Color32, ColorImage, Context, FontFamily, vec2};

type Contour = (u8, &'static [(f32, f32)]);

fn contours(symbol: char) -> &'static [Contour] {
    match symbol {
${arms.join("\n")}
        _ => &[],
    }
}

/// The interface's families. A document's text is laid out in others.
fn interface(family: &FontFamily) -> bool {
    match family {
        FontFamily::Proportional => true,
        FontFamily::Name(name) => matches!(&**name, ${symbols.families.map((f) => JSON.stringify(f)).join(" | ")}),
        FontFamily::Monospace => false,
    }
}

/// How far \`p\` is from the segment \`a\` to \`b\`.
fn distance(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let length = dx * dx + dy * dy;
    let t = if length > 0.0 { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / length).clamp(0.0, 1.0) } else { 0.0 };
    (p.0 - a.0 - t * dx).hypot(p.1 - a.1 - t * dy)
}

fn inside(p: (f32, f32), line: &[(f32, f32)]) -> bool {
    let mut inside = false;
    for (i, &a) in line.iter().enumerate() {
        let b = line[(i + 1) % line.len()];
        if (a.1 > p.1) != (b.1 > p.1) && p.0 < (b.0 - a.0) * (p.1 - a.1) / (b.1 - a.1) + a.0 {
            inside = !inside;
        }
    }
    inside
}

fn draw(request: &GlyphRasterizerRequest<'_>) -> Option<RasterizedGlyph> {
    // U+FE0E asks for the character itself: a bullet or a symbol a person picks for the document.
    let mut chars = request.cluster.chars().filter(|c| *c != '\\u{fe0f}');
    let (Some(symbol), None) = (chars.next(), chars.next()) else { return None };
    if symbol.is_ascii() || !interface(request.family) { return None; }
    let art = contours(symbol);
    let size = request.font_size_px;
    if art.is_empty() || !size.is_finite() || !(1.0..=256.0).contains(&size) { return None; }
    // The kit's square is as tall as the text. Its middle is the middle of a capital letter.
    let k = size / ${art.grid.toFixed(4)};
    let half = (${(art.stroke / 2).toFixed(4)} * k).max(0.5);
    let side = size.ceil() as usize + 2;
    let top = -(0.36 * size + side as f32 * 0.5).round();
    let shift = (side as f32 - size) * 0.5;
    let mut image = ColorImage::filled([side, side], Color32::TRANSPARENT);
    for y in 0..side {
        for x in 0..side {
            let p = (x as f32 + 0.5 - shift - request.subpixel_offset_px, y as f32 + 0.5 - shift);
            let mut ink: f32 = 0.0;
            for &(kind, line) in art {
                let at = |i: usize| (line[i % line.len()].0 * k, line[i % line.len()].1 * k);
                let ends = if kind == 0 { line.len() - 1 } else { line.len() };
                let near = (0..ends).map(|i| distance(p, at(i), at(i + 1))).fold(f32::MAX, f32::min);
                ink = ink.max((half + 0.5 - near).clamp(0.0, 1.0));
                if kind == 2 && inside((p.0 / k, p.1 / k), line) { ink = 1.0; }
            }
            image[(x, y)] = Color32::from_white_alpha((ink * 255.0).round() as u8);
        }
    }
    Some(RasterizedGlyph {
        bitmap: GlyphBitmap { image, offset_px: vec2(-shift, top), is_color: false },
        advance_px: size,
    })
}

pub(crate) fn install(ctx: &Context) {
    ctx.add_glyph_rasterizer(GlyphRasterizer::new("moss::symbols", draw).with_priority(FontPriority::Highest));
}
`;
}
