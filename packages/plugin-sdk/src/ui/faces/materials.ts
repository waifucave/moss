import { COLORS, FRAME, botSVG, type StillOptions, poseOf, render, type Bot, type Life, type View } from "./living-bots";
import type { BotFace } from "@waifucave/moss-protocol";

export type Material = NonNullable<BotFace["material"]>;
type Stops = readonly [string, string, string];

const ICON = ["#DF8210", "#F6A217", "#FFCF55"] as const;
const hex = (rgb: number[]) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();

// The kit dims sleeping bodies into rgb(r,g,b). Shade that already dimmed colour too.
export function glowStops(fill: string): Stops {
  if (fill.toUpperCase() === ICON[1]) return ICON;
  const rgb = channels(fill);
  const chroma = Math.max(...rgb) - Math.min(...rgb);
  const core = rgb.map((v, i) => v * 0.88 + (i === 0 ? chroma * 0.04 : 0));
  const rim = rgb.map((v) => v + (255 - v) * 0.35);
  return [hex(core), fill, hex(rim)];
}

const channels = (fill: string) => fill.startsWith("#")
    ? [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16))
    : fill.slice(4, -1).split(",").map(Number);

type Band = readonly [offset: number, color: string];
type Paint = (
  | { kind: "radial"; x: number; y: number; radius: number; stops: Band[] }
  | { kind: "linear"; stops: Band[] }
  | { kind: "fold"; light: string; shade: string }
) & { rim?: string };

export function tones(fill: string) {
  const rgb = channels(fill);
  return (amount: number, alpha = 1) => {
    const color = hex(rgb.map(v => amount < 0 ? v * (1 + amount) : v + (255 - v) * amount));
    return alpha === 1 ? color : color + Math.round(255 * alpha).toString(16).padStart(2, "0");
  };
}

const recipes: Record<Exclude<Material, "flat">, (fill: string) => Paint> = {
  glow(fill) {
    const [core, body, rim] = glowStops(fill);
    return { kind: "radial", x: 0.57, y: 0.38, radius: 0.61, stops: [[0, core], [0.58, body], [1, rim]] };
  },
  clay(fill) {
    const tint = tones(fill);
    return { kind: "radial", x: 0.34, y: 0.23, radius: 0.84, rim: tint(-0.45, 0.26),
      stops: [[0, tint(0.39)], [0.48, fill], [0.78, tint(-0.17)], [1, tint(-0.43)]] };
  },
  glass(fill) {
    const tint = tones(fill);
    return { kind: "linear", rim: tint(0.82, 0.94), stops: [
      [0, tint(-0.24)], [0.08, tint(0.06)], [0.18, tint(0.68, 0.95)], [0.29, tint(0.10, 0.89)],
      [0.52, tint(0.27, 0.74)], [0.69, tint(-0.04, 0.86)], [0.79, tint(0.49, 0.91)],
      [0.87, tint(-0.14, 0.96)], [1, tint(-0.36)],
    ] };
  },
  fold(fill) {
    const tint = tones(fill);
    return { kind: "fold", light: tint(0.12), shade: tint(-0.27) };
  },
};

export const MATERIALS: readonly Material[] = ["flat", ...Object.keys(recipes) as (keyof typeof recipes)[]];

function resolve(bot: Bot, material: Material) {
  return material === "glow" && bot.colorName === "gold" ? { ...bot, color: ICON[1] } : bot;
}

// The animated SVG preview shares the canvas palette and unit-box coordinates.
export function materialSVG(bot: Bot, options: StillOptions & { life: Life }, material: Material, id: string) {
  const body = resolve(bot, material);
  const svg = botSVG(body, options);
  if (material === "flat" || !Object.hasOwn(recipes, material)) return svg;
  const paint = recipes[material](poseOf(body, options.life, options.size, options).fill);
  return svg.replace(/<path fill="[^"]+" d="([^"]+)"\/>/, (_, d) => {
    const clip = `<clipPath id="${id}-clip"><path fill="black" d="${d}"/></clipPath>`;
    if (paint.kind === "fold") {
      const x = 500 - bot.ax, y = bot.top;
      return `<defs>${clip}</defs><path fill="${paint.light}" d="${d}"/><g clip-path="url(#${id}-clip)"><path fill="${paint.shade}" transform="translate(${x} ${y}) scale(${2 * bot.ax} ${2 * bot.ay})" d="M.2 1L1 .2V1Z"/></g>`;
    }
    const stops = paint.stops.map(([at, color]) => `<stop offset="${at}" stop-color="${color}"/>`).join("");
    const gradient = paint.kind === "radial"
      ? `<radialGradient id="${id}" cx="${paint.x}" cy="${paint.y}" r="${paint.radius}">${stops}</radialGradient>`
      : `<linearGradient id="${id}" x2="0" y2="1">${stops}</linearGradient>`;
    const edge = paint.rim ? `<path fill="none" stroke="${paint.rim}" stroke-width="${bot.ax * 0.10}" clip-path="url(#${id}-clip)" d="${d}"/>` : "";
    return `<defs>${gradient}${edge ? clip : ""}</defs><path fill="url(#${id})" d="${d}"/>${edge}`;
  });
}

/** Use the kit's exact pose, including its tiny-size eye rules. The path is fixed before switching
 * to unit-box coordinates for the fill, so the gradient stretches and rolls with the body. */
export function renderFace(ctx: CanvasRenderingContext2D, bot: Bot, life: Life, view: View, material?: Material) {
  if (!material || material === "flat" || !Object.hasOwn(recipes, material)) return render(ctx, bot, life, view);
  renderPaint(ctx, resolve(bot, material), life, view, recipes[material]);
}

// Animated poses change every frame, but their resolved colour usually stays fixed.
// Keep only a small working set, including intermediate colours during a sleep fade.
const paints = new WeakMap<(fill: string) => Paint, Map<string, Paint>>();
function paintFor(recipe: (fill: string) => Paint, fill: string) {
  let palette = paints.get(recipe);
  if (!palette) paints.set(recipe, palette = new Map());
  const cached = palette.get(fill);
  if (cached) return cached;
  if (palette.size >= 128) palette.clear();
  const paint = recipe(fill);
  palette.set(fill, paint);
  return paint;
}

export function renderPaint(ctx: CanvasRenderingContext2D, bot: Bot, life: Life, view: View, recipe: (fill: string) => Paint) {
  const p = poseOf(bot, life, view.px || view.size, view);
  const paint = paintFor(recipe, p.fill);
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
  if (paint.kind === "fold") {
    ctx.fillStyle = paint.light;
    ctx.fill();
    ctx.restore();
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(500 - 0.6 * bot.ax, bot.foot);
    ctx.lineTo(500 + bot.ax, bot.top + 0.4 * bot.ay);
    ctx.lineTo(500 + bot.ax, bot.foot);
    ctx.closePath();
    ctx.fillStyle = paint.shade;
    ctx.fill();
  } else {
    const brush = paint.kind === "radial"
      ? ctx.createRadialGradient(paint.x, paint.y, 0, paint.x, paint.y, paint.radius)
      : ctx.createLinearGradient(0, 0, 0, 1);
    for (const [at, color] of paint.stops) brush.addColorStop(at, color);
    ctx.fillStyle = brush;
    ctx.fill();
    ctx.restore();
    ctx.clip();
    if (paint.rim) {
      ctx.strokeStyle = paint.rim;
      ctx.lineWidth = bot.ax * 0.10;
      ctx.stroke();
    }
  }
  ctx.fillStyle = view.eye || COLORS.ink;
  for (const eye of p.eyes) {
    ctx.beginPath();
    for (let i = 0; i < eye.length; i += 2) ctx.lineTo(eye[i]!, eye[i + 1]!);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}
