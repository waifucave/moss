// A web page's view at its window's text size (Settings, Appearance). The view's place is in the window's points; the page in it has the size its panel
// measured, in the panel's own pixels, and at Large or Small those are larger or smaller than points. The view's own page is drawn at the same factor, so
// the picture fills its place, and a press in it still lands where the page has it.
import type { WebContents } from "electron";

export interface Scaled { /** The window's text size as a factor; none is 1. */ scale?: number }

/** A size in the window's points, in the page's own pixels. */
export const pageSize = (at: { width: number; height: number }, scale = 1): { width: number; height: number } => ({ width: Math.round(at.width / scale), height: Math.round(at.height / scale) });

/** Draws a view's page at the factor it is told last, from its first load on (Chromium keeps a zoom by the page's address, which a view has only then). */
export function atScale(wc: Pick<WebContents, "on" | "isDestroyed" | "getZoomFactor" | "setZoomFactor">): (scale?: number) => void {
  let now = 1;
  const fit = (): void => { if (!wc.isDestroyed() && Math.abs(wc.getZoomFactor() - now) > 0.001) wc.setZoomFactor(now); };
  wc.on("did-navigate", fit);
  return (scale = 1) => { now = scale; fit(); };
}
