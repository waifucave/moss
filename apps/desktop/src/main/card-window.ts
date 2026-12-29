// The app's own card window (index.ts `showFallbackCard`) between its page's load and its first sight: the page is asked how tall it is, the
// window is made that tall and shown. While the page is asked the card can be put away again (its buttons came back into sight in the window).
import type { BrowserWindow } from "electron";

/** Whether the window can still be shown. */
export const showable = (win: Pick<BrowserWindow, "isDestroyed" | "webContents">): boolean => !win.isDestroyed();

/** Asks the page its height, then fits and shows the window, if it is still the card's (`ours`) and can be. Whether it was. */
export async function readThenShow(win: BrowserWindow, d: { ours(): boolean; fit(height: number): void; show(): void }): Promise<boolean> {
  const tall: unknown = await win.webContents.executeJavaScript("document.documentElement.scrollHeight").catch(() => undefined);
  if (!showable(win)) return false;
  if (typeof tall === "number" && Number.isFinite(tall) && tall > 0) d.fit(Math.ceil(tall));
  if (!showable(win)) return false;
  d.show();
  return true;
}
