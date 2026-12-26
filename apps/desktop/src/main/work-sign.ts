// The menu bar's sign (packages/app-release/src/menu-work.ts) on Electron, for both apps' items: it rests while the screen is
// locked, the computer sleeps or another account is in front, and stands still with the system's reduced motion. On Linux it
// always does: there every picture is sent to the desktop's panel, and many panels redraw the whole tray for one.
import { powerMonitor, systemPreferences } from "electron";
import { WorkSign } from "../../../../packages/app-release/src/menu-work";

function still(): boolean {
  if (process.platform === "linux") return true;
  try { return systemPreferences.getAnimationSettings().prefersReducedMotion; } catch { return true; }
}

export function workSign(paint: () => void): WorkSign {
  const sign = new WorkSign(paint, still), why = new Set<string>();
  const rests = (reason: string, on: boolean) => () => { if (on) why.add(reason); else why.delete(reason); sign.rest(why.size > 0); };
  powerMonitor.on("suspend", rests("asleep", true));
  powerMonitor.on("resume", rests("asleep", false));
  powerMonitor.on("lock-screen", rests("locked", true));
  powerMonitor.on("unlock-screen", rests("locked", false));
  if (process.platform === "darwin") {
    powerMonitor.on("user-did-resign-active", rests("away", true));
    powerMonitor.on("user-did-become-active", rests("away", false));
  }
  return sign;
}
