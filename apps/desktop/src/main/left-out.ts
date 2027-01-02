// A window of MOSS's that stays out of pictures and recordings of the screen (macOS and Windows; Linux has no such word). On a Mac MOSS Screen, which pictures
// it all the same unless it leaves it out itself, hears at once when such a window comes, goes or changes its mind (`native/screen/macos`, LeftOut.swift).
// The word carries nothing: MOSS Screen looks at the windows itself, and does so once a second without it.
import * as electron from "electron";
import type { BaseWindow } from "electron";

/** `LeftOut.word` in MOSS Screen. */
export const WINDOWS_WORD = "com.waifucave.moss.windows";

const said = new WeakSet<object>();
const sayIt = (): void => electron.systemPreferences.postNotification(WINDOWS_WORD, {}, true);

export function leaveOut(win: BaseWindow, out: boolean, platform: NodeJS.Platform = process.platform, say: () => void = sayIt): void {
  win.setContentProtection(out);
  if (platform !== "darwin") return;
  if (!said.has(win)) {
    said.add(win);
    win.on("show", say);
    win.on("hide", say);
    win.on("closed", say);
  }
  say();
}
