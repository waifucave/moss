// The menu and the moving canvas share the kit's paths, scale and pen.
import { iconArt, MossIcon, type MossIconName, type MossIconProps } from "@waifucave/moss-plugin-sdk/ui";
import { toolIconNames, type ToolIconName } from "@waifucave/moss-plugin-sdk/ui/tool-icon";
import type { ToolGlyph } from "../model/plume";

export type PillGlyphName =
  | "stop"
  | "arrowUp"
  | "mic"
  | "ellipsis"
  | "expand"
  | "hand"
  | "question"
  | "link"
  | "warning"
  | "check"
  | "xmark"
  | "chevronLeft"
  | "chevronDown"
  | "open"
  | "spinner"
  | ToolGlyph;

const glyphs = {
  ...Object.fromEntries(toolIconNames.map(name => [name, name])) as Record<ToolIconName, ToolIconName>,
  stop: "stop", arrowUp: "arrow-up", mic: "microphone", ellipsis: "more", expand: "expand",
  hand: "hand", question: "question", link: "link", warning: "warning", check: "check", xmark: "close",
  chevronLeft: "chevron-left", chevronDown: "chevron-down", open: "open", spinner: "spinner",
  doc: "file-text", pencil: "pencil", search: "search", globe: "browser",
  people: "people", box: "cube", sparkle: "spark",
} as const satisfies Record<PillGlyphName, MossIconName>;

interface Shape { d: string; stroke: number }
export const GLYPHS: Readonly<Record<PillGlyphName, readonly Shape[]>> = Object.fromEntries(
  Object.entries(glyphs).map(([name, id]) => {
    const drawing = iconArt(id);
    return [name, [{ d: drawing.path, stroke: drawing.strokeWidth }]];
  }),
) as Record<PillGlyphName, Shape[]>;

export interface GlyphProps extends Omit<MossIconProps, "name"> { name: PillGlyphName }

export function Glyph({ name, size = "1em", ...rest }: GlyphProps) {
  return <MossIcon {...rest} data-glyph={name} name={glyphs[name]} size={size} selected={name === "stop"} />;
}

/** The 2D drawing calls a glyph needs: a real canvas context, or a test's recorder. */
export interface GlyphCanvas {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  fill(path: Path2D): void;
  stroke(path: Path2D): void;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
}

/** The final argument is retained for existing callers. The outlines show the ground through their gaps. */
export function drawGlyph(ctx: GlyphCanvas, name: PillGlyphName, x: number, y: number, side: number, color: string, _under: string): void {
  if (typeof Path2D === "undefined") return;
  const drawing = iconArt(glyphs[name]);
  const path = new Path2D(drawing.path);
  ctx.save();
  ctx.translate(x - side / 2, y - side / 2);
  ctx.scale(side / drawing.grid, side / drawing.grid);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (name === "stop") {
    ctx.fillStyle = color;
    ctx.fill(path);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = drawing.strokeWidth;
  ctx.stroke(path);
  ctx.restore();
}
