import { makeBot } from "../../../../packages/plugin-sdk/src/ui/faces/living-bots";
import type { BotRow } from "../shared/view";

export function currentBot(bots: BotRow[], selected?: string) {
  return bots.find(b => b.id === selected) ?? bots.find(b => b.default) ?? bots[0];
}

export function needsAttention(bots: BotRow[], pending: boolean) {
  return pending || bots.some(b => b.unread);
}

// Electron takes premultiplied BGRA on macOS. Sample the kit's convex outline at 2x.
export function botPixels(row: BotRow | undefined, lit: boolean, dark: boolean) {
  const bot = makeBot(row?.name ?? "MOSS", row?.face as Parameters<typeof makeBot>[1]);
  const pixels = Buffer.alloc(48 * 36 * 4);
  const ink = (lit || process.platform !== "darwin") && dark ? 255 : 0;
  const rgb = parseInt(bot.color.slice(1), 16);
  const unit = 1000 / 36;
  const { r, tall, apart, rest } = bot.eye;
  const eyeX = bot.widthAt(bot.face.y) * Math.sin(apart);
  const eyeWidth = Math.min(eyeX * .65, r * .8);
  const eyeHeight = r * tall * rest;
  const coverage = (distance: number) => Math.min(1, Math.max(0, .5 - distance));
  for (let y = 0; y < 36; y++) {
    const v = (y + .5) * unit;
    const half = bot.widthAt(v);
    for (let x = 0; x < 48; x++) {
      const u = Math.abs(x + .5 - 18) * unit;
      const body = coverage(Math.max(bot.top - v, v - bot.foot, u - half) / unit);
      const eye = coverage((Math.hypot((u - eyeX) / eyeWidth, (v - bot.face.y) / eyeHeight) - 1) * eyeWidth / unit);
      const dot = lit ? coverage(Math.hypot(x - 41, y - 17) - 5) : 0;
      const a = dot || body * (1 - eye);
      if (!a) continue;
      const pixel = (48 * y + x) * 4;
      for (let i = 0; i < 3; i++) pixels[pixel + i] = Math.round(a * (dot ? (rgb >> (8 * i)) & 255 : ink));
      pixels[pixel + 3] = Math.round(a * 255);
    }
  }
  return pixels;
}
