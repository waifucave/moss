import { COLORS, FRAME, poseOf, render, type Bot, type Life, type View } from "./living-bots";
import type { BotFace } from "@waifucave/moss-protocol";

type Material = NonNullable<BotFace["material"]>;
type Stops = readonly [string, string, string];

const ICON = ["#DF8210", "#F6A217", "#FFCF55"] as const;
const hex = (rgb: number[]) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();

// The kit dims sleeping bodies into rgb(r,g,b). Shade that already dimmed colour too.
export function glowStops(fill: string): Stops {
  if (fill.toUpperCase() === ICON[1]) return ICON;
  const rgb = fill.startsWith("#")
    ? [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16))
    : fill.slice(4, -1).split(",").map(Number);
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  const core = rgb.map((v, i) => v * 0.88 + (i === 0 ? chroma * 0.04 : 0));
  const rim = rgb.map((v) => v + (255 - v) * 0.35);
  return [hex(core), fill, hex(rim)];
}

interface Recipe {
  /** Optional palette adjustment before the kit's sleep fade. */
  base?: (bot: Bot) => string;
  /** One brush in the body's unit box. The renderer owns the outline, pose and eyes. */
  brush(ctx: CanvasRenderingContext2D, fill: string): CanvasGradient | string;
}

const recipes: Record<Exclude<Material, "flat">, Recipe> = {
  glow: {
    base: (bot) => bot.colorName === "gold" ? ICON[1] : bot.color,
    brush(ctx, fill) {
      const gradient = ctx.createRadialGradient(0.57, 0.38, 0, 0.57, 0.38, 0.61);
      const [core, body, rim] = glowStops(fill);
      gradient.addColorStop(0, core);
      gradient.addColorStop(0.58, body);
      gradient.addColorStop(1, rim);
      return gradient;
    },
  },
};

export const MATERIALS: readonly Material[] = ["flat", ...Object.keys(recipes) as (keyof typeof recipes)[]];

/** Use the kit's exact pose, including its tiny-size eye rules. The path is fixed before switching
 * to unit-box coordinates for the fill, so the gradient stretches and rolls with the body. */
export function renderFace(ctx: CanvasRenderingContext2D, bot: Bot, life: Life, view: View, material?: Material) {
  if (!material || material === "flat" || !Object.hasOwn(recipes, material)) return render(ctx, bot, life, view);
  const recipe = recipes[material];
  const color = recipe.base?.(bot) ?? bot.color;
  const bodyBot = color === bot.color ? bot : { ...bot, color };
  const p = poseOf(bodyBot, life, view.px || view.size, view);
  const k = view.size * FRAME / 1000;
  ctx.save();
  ctx.translate((view.x ?? 0) + view.size / 2, (view.y ?? 0) + view.size / 2);
  ctx.scale(k, k);
  ctx.translate(p.x - 500, p.y - 500);
  ctx.rotate(p.roll);
  ctx.scale(p.sx, p.sy);
  ctx.translate(-500, -p.foot);
  ctx.beginPath();
  for (const [x, y] of p.outline) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.save();
  ctx.translate(500 - bot.ax, bot.top);
  ctx.scale(2 * bot.ax, 2 * bot.ay);
  ctx.fillStyle = recipe.brush(ctx, p.fill);
  ctx.fill();
  ctx.restore();
  ctx.clip();
  ctx.fillStyle = view.eye || COLORS.ink;
  for (const eye of p.eyes) {
    ctx.beginPath();
    for (let i = 0; i < eye.length; i += 2) ctx.lineTo(eye[i]!, eye[i + 1]!);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}
