// The app's own card window (index.ts `showFallbackCard`) between its page's load and its first sight: the page is asked how tall it is, the
// window is made that tall and shown. While the page is asked the card can be put away again (its buttons came back into sight in the window).
import type { BrowserWindow } from "electron";

/** Whether the window and its contents are both still there. A window that was closed says for a while that it isn't destroyed, and one shown in that time can
 *  end the whole app (Electron 45, seen on macOS and Linux). This alone does not tell every such window: the app has died showing one whose contents still
 *  said they were there. Only who closed it knows, so `readThenShow` asks `ours` as well. */
export function showable(win: Pick<BrowserWindow, "isDestroyed" | "webContents">): boolean {
  if (win.isDestroyed()) return false;
  const contents = win.webContents as Electron.WebContents | null | undefined;
  return contents !== null && contents !== undefined && !contents.isDestroyed();
}

/** Asks the page its height, then fits and shows the window, if it is still the card's (`ours`: the net forgets a window the moment it puts it away) and
 *  can be. Whether it was shown. A window that was put away is left alone: its card is in sight elsewhere, or the net's timer runs for it again. */
export async function readThenShow(win: BrowserWindow, d: { ours(): boolean; fit(height: number): void; show(): void }): Promise<boolean> {
  const may = (): boolean => d.ours() && showable(win);
  if (!may()) return false;
  const tall: unknown = await win.webContents.executeJavaScript("document.documentElement.scrollHeight").catch(() => undefined);
  if (!may()) return false;
  if (typeof tall === "number" && Number.isFinite(tall) && tall > 0) d.fit(Math.ceil(tall));
  if (!may()) return false;
  d.show();
  return true;
}
