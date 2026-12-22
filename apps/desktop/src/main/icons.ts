// Which of the app's own icons (out/main/icons/, drawn by scripts/brand-icons.ts from assets/brand/moss-code/; see
// docs/moss-brand.md) the tray and MOSS Code Dev wear. Pure, so the choice is tested without Electron.
import { iconArt } from "@waifucave/moss-plugin-sdk/ui/icon-art";
import type { AppProfile } from "./identity";

/** The tray's image: macOS's menu-bar template (the bar draws it in its own colour), else the shape in white on a
 *  dark taskbar and in dark on a light one. Electron picks up each file's `@2x` beside it. */
export function trayIconFile(platform: NodeJS.Platform, darkTaskbar: boolean): string {
  if (platform === "darwin") return "trayTemplate.png";
  return darkTaskbar ? "tray-on-dark.png" : "tray-on-light.png";
}

/** MOSS Code Dev's own icon, the kit's paper tile, so it never looks like the release app: unpackaged it would otherwise wear
 *  Electron's. The release app's comes from its package (electron-builder's `icon` keys). */
export function devAppIcon(input: { profile: AppProfile; packaged: boolean; platform: NodeJS.Platform }): { dock?: string; window?: string } {
  if (input.profile !== "dev" || input.packaged) return {};
  return input.platform === "darwin" ? { dock: "dev-dock.png" } : { window: "dev-window.png" };
}

/** Electron takes premultiplied pixels for the open tray. Flatten just the rounded tip of the kit's
 *  down chevron. Both apps and the offscreen menu preview use the same 18 pt drawing. */
export function chevronPixels(white: boolean, scale: 1 | 2): Uint8Array {
  const { grid, path, strokeWidth } = iconArt("chevron-down");
  const side = 18 * scale;
  const ratio = side / grid;
  if (path.replace(/[^A-Z]/g, "") !== "MLQL") throw new Error("The menu chevron needs two strokes and a rounded tip");
  const values = path.split(/[MLQ ]+/).filter(Boolean).map(n => Number(n) * ratio);
  const x = (i: number) => values[2 * i]!;
  const y = (i: number) => values[2 * i + 1]!;
  const points = [[x(0), y(0)], [x(1), y(1)]];
  for (let i = 1; i < 4; i++) {
    const t = i / 4, u = 1 - t;
    const curve = (at: typeof x) => u * u * at(1) + 2 * t * u * at(2) + t * t * at(3);
    points.push([curve(x), curve(y)]);
  }
  points.push([x(3), y(3)], [x(4), y(4)]);
  const data = new Uint8Array(side * side * 4);
  for (let row = 0; row < side; row++) for (let col = 0; col < side; col++) {
    let distance = Infinity;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
      const px = col + 0.5 - a[0]!, py = row + 0.5 - a[1]!;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
      distance = Math.min(distance, Math.hypot(px - t * dx, py - t * dy));
    }
    const alpha = Math.round(255 * Math.max(0, Math.min(1, 0.5 + strokeWidth * ratio / 2 - distance)));
    const ink = white ? alpha : 0;
    data.set([ink, ink, ink, alpha], (row * side + col) * 4);
  }
  return data;
}
