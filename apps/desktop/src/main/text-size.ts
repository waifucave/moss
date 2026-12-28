// Settings, Appearance, "Text size": one factor on MOSS Code's windows. A window's page is drawn at the factor (Chromium's page zoom, set by the
// preload for that window alone), and so is every frame in it: the shell, each part, a card's sealed frame. What the pages say in their own pixels
// and what the system says in the window's points meet only here: page = points / factor, points = page * factor. At Default the factor is 1 and
// nothing is set at all. The island, the pill and the floating picture are no windows of MOSS Code's and keep their size.
// Pure: no Electron import (test/text-size.test.ts).

export const TEXT_SIZES = ["small", "default", "large"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

/** Large keeps a window 1024 wide on the wide side of the shell's 900 px rule (1024 / 1.125 = 910). */
export const TEXT_FACTORS: Readonly<Record<TextSize, number>> = { small: 0.9, default: 1, large: 1.125 };

/** The preload asks its window's factor before the page is drawn, and hears each later one. */
export const TEXT_FACTOR_NOW = "moss:text-factor-now";
export const TEXT_FACTOR = "moss:text-factor";
/** The page has taken the new factor. */
export const TEXT_FACTOR_TAKEN = "moss:text-factor-taken";

/** The plugin that holds the choice, and its key there. */
export const TEXT_SIZE_PLUGIN = "moss/settings";
export const TEXT_SIZE_KEY = "appearance.textSize";

export const textSizeOf = (value: unknown): TextSize => (value === "small" || value === "large" ? value : "default");

/** The choice in that plugin's settings, as the engine lists them. */
export const textSizeIn = (settings: readonly { key: string; value?: unknown }[] | undefined): TextSize => textSizeOf(settings?.find((s) => s.key === TEXT_SIZE_KEY)?.value);

interface Point { x: number; y: number }
interface Rect extends Point { width: number; height: number }

/** A place in a page's own pixels, in its window's points. */
export const rectInWindow = (r: Rect, factor: number): Rect => (factor === 1 ? r : { x: r.x * factor, y: r.y * factor, width: r.width * factor, height: r.height * factor });
export const pointInWindow = (p: Point, factor: number): Point => (factor === 1 ? p : { x: Math.round(p.x * factor), y: Math.round(p.y * factor) });

/** The Mac's three buttons: as far from the window's edge as ever, in the middle of a title bar that is higher or lower. */
export const trafficLights = (barHeight: number, factor: number): Point => ({ x: 17, y: 15 + Math.round((barHeight * factor - barHeight) / 2) });

/** The room those buttons take of the page's first row, in the page's own pixels: a whole number, since the app's own bell and the one the window draws
 *  in its place both stand by it, and one of them would round it. */
export const buttonsRoom = (factor: number): number => Math.round(80 / factor);

/** A window's least size: with larger text its page needs as many of its own pixels as before. */
export const leastSize = (least: { width: number; height: number }, factor: number): { width: number; height: number } => {
  const f = Math.max(1, factor);
  return { width: Math.round(least.width * f), height: Math.round(least.height * f) };
};
