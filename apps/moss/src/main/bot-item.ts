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
  const ink = lit && dark ? 255 : 0;
  const rgb = parseInt(bot.color.slice(1), 16);
  for (let y = 0; y < 36; y++) {
    const v = (y + .5) * 1000 / 36;
    for (let x = 0; x < 48; x++) {
      const u = Math.abs(x + .5 - 18) * 1000 / 36;
      const body = v >= bot.top && v <= bot.foot && u < bot.widthAt(v);
      const eye = Math.hypot(u - 105, Math.max(0, Math.abs(v - bot.face.y) - 42)) < 46;
      const dot = lit && Math.hypot(x - 41, y - 17) < 5;
      if (dot || (body && !eye)) pixels.set(dot ? [rgb & 255, (rgb >> 8) & 255, rgb >> 16, 255] : [ink, ink, ink, 255], (48 * y + x) * 4);
    }
  }
  return pixels;
}
