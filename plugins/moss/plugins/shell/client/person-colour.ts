// The person's own colour in this window: their shard's, the one they made for MOSS Code at set-up (`appearance.shard`; without a
// choice, the shard MOSS Code comes with). A shard has one colour of its own, its seam. What this look accents wears it; everything
// else stays neutral. These are variables of the window's own, never the theme's accent, which stays ink on paper (docs/brand.md rule 3).
import { faceAccentPaint, shardBot, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui";

/** The window's variables for a shard:
 *  - `--cl-person`: the colour itself, for a filled button; `--cl-person-ink` words on it (4.5:1), `--cl-person-mark` a mark on it (3:1);
 *  - `--cl-person-line`: the same hue for what is thin or small on the window's ground (dots, focus lines, switches), darker in light and
 *    lighter in dark only as far as 3:1 asks; `--cl-person-line-mark` a mark on it. */
export function personColour(design: ShardDesign): Record<string, string> {
  const color = shardBot(design).seam;
  const paint = faceAccentPaint(color);
  if (paint === undefined) return {};
  const mark = (on: string) => (whiteReads(on) ? "#FFFFFF" : "#000000");
  return {
    "--cl-person": color,
    "--cl-person-ink": paint.ink,
    "--cl-person-mark": mark(color),
    "--cl-person-line": `light-dark(${paint.rimLight}, ${paint.rimDark})`,
    "--cl-person-line-mark": `light-dark(${mark(paint.rimLight)}, ${mark(paint.rimDark)})`,
  };
}

/** Whether a white mark reads on a colour (3:1). */
function whiteReads(color: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 3;
}
