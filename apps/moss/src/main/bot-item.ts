import { makeBot } from "../../../../packages/plugin-sdk/src/ui/faces/living-bots";
import type { BotRow } from "../shared/view";

export function currentBot(bots: BotRow[], selected?: string) {
  return bots.find(b => b.id === selected) ?? bots.find(b => b.default) ?? bots[0];
}

export function needsAttention(bots: BotRow[], pending: boolean) {
  return pending || bots.some(b => b.unread);
}

// Coordinates in the 18 pt status item. The same coverage mask drives the tray and runner sheet.
export const gazes = {
  A: [7.75, 7.5, 12, 7.5],
  B: [8.25, 7.25, 12.25, 7.25],
  C: [5.75, 7.5, 10, 7],
} as const;
export const defaultGaze: keyof typeof gazes = "B";

export function botPixels(filled: boolean, white: boolean, scale: 1 | 2, gaze = defaultGaze) {
  const size = 18 * scale;
  const pixels = new Uint8Array(size * size * 4);
  const [left, ly, right, ry] = gazes[gaze];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let count = 0;
    for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
      const u = (x + (i + .5) / 6) / scale;
      const v = (y + (j + .5) / 6) / scale;
      const radius = Math.hypot(u - 9, v - 9);
      const eye = (cx: number, cy: number) => Math.hypot(u - cx, Math.max(0, Math.abs(v - cy) - .55)) <= 1.03;
      const eyes = eye(left, ly) || eye(right, ry);
      if (radius <= 8 && (filled ? !eyes : radius >= 6.5 || eyes)) count++;
    }
    const alpha = Math.round(255 * count / 36);
    const ink = white ? alpha : 0;
    pixels.set([ink, ink, ink, alpha], (y * size + x) * 4);
  }
  return pixels;
}
