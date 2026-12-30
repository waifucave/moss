// Spec revision 19 (§3.5, ruling A; lane RT): a surface steps aside only for a FOCUSED window of the product (the presence
// this program reports to the engine: a window that is visible but not focused moves nothing).
// Which surfaces stand aside while MOSS's own window is the one in front, by what each surface's manifest says (`window.front`).
// The Dispatch pill is a second place to type to a bot; with the window's composer in front it only covers the window's own
// composer and picker, so it says `steps-aside` and comes back when the window is closed, hidden, minimised, or another app is in
// front. A surface may rest off the screen altogether until the person calls it (`rests`, the pill's own choice). Pure, so each transition is tested; the main process feeds it
// the window's state on every focus, blur, show, hide, minimise, restore and close.

export interface MainWindowState {
  /** The window exists (not closed). */
  exists: boolean;
  visible: boolean;
  minimized: boolean;
  /** The window has the keyboard focus, which another app being in front takes away. */
  focused: boolean;
}

/** MOSS's main window is the frontmost window: focused, visible and not minimised. */
export function mainWindowFront(s: MainWindowState): boolean {
  return s.exists && s.visible && !s.minimized && s.focused;
}

/** What the user has done to a surface that can be put away (a tray item that toggles it, a tap that summons it). `auto`: it
 *  shows when its part asks, and steps aside for the window in front if its manifest says `front: "steps-aside"`. `hidden`:
 *  put away (kept across restarts). `summoned`: brought up by a four-finger tap, over MOSS's own window too, until the next
 *  tap (not kept: a restart is `auto` again). */
export type PutAway = "auto" | "hidden" | "summoned";

/** What a surface's manifest says about the main window in front (`window.front`). */
export interface FrontRule {
  /** The background host has no app windows. The engine tells it when one is in front. */
  hostFront?: boolean;
  /** `front: "steps-aside"`: the surface leaves the screen while the main window is in front. */
  stepsAside: boolean;
  /** It rests off the screen until the person calls it (`rests`, said by its part): nothing but their call shows it. */
  rests?: boolean;
  /** Something keeps it off the screen for now: no MOSS app runs (`window.with`), or another app fills the display it stands on. */
  waits?: boolean;
}

/** Whether a surface may be shown right now: what it asked for, unless it steps aside for the window in front (it does not once
 *  summoned) or the user put it away. Nothing here names a plugin: a surface says what it does in its manifest. */
export function surfaceShown(rule: FrontRule, wantsVisible: boolean, main: MainWindowState, mode: PutAway = "auto"): boolean {
  if (mode === "hidden" || rule.waits === true) return false;
  if (mode === "summoned") return wantsVisible;
  if (rule.rests === true) return false;
  return wantsVisible && !(rule.stepsAside && (rule.hostFront ?? mainWindowFront(main)));
}

/** A four-finger tap toggles what the person sees: a surface on screen is put away, one that is not (put away, or stepped aside
 *  for the window in front) is summoned. */
export function afterTap(mode: PutAway, rule: FrontRule, wantsVisible: boolean, main: MainWindowState): PutAway {
  return surfaceShown(rule, wantsVisible, main, mode) ? (rule.rests === true ? "auto" : "hidden") : "summoned";
}

/** The tray item: Hide while the surface is not put away, Show while it is. Show gives the surface back its usual behaviour (it
 *  still steps aside for the window in front if it does); a tap is what summons it over the window. One that rests off the screen
 *  is called and put to rest again. */
export function afterTray(mode: PutAway, rests = false): PutAway {
  if (rests) return mode === "summoned" ? "auto" : "summoned";
  return mode === "hidden" ? "auto" : "hidden";
}

/** Whether the tray item says Show: the surface is put away, or rests and wasn't called. */
export function trayShows(mode: PutAway, rests = false): boolean {
  return rests ? mode !== "summoned" : mode === "hidden";
}

/** Whether the app has a Dock icon (macOS "regular") rather than being an accessory: only while an ordinary window shows. The
 *  floating surfaces (the pill, a plugin's) don't count: with only them up the app stays an accessory, so a press on one never makes
 *  MOSS the active app and they can stand over another app's full-screen Space. */
export function appIsRegular(windows: readonly { visible: boolean; surface: boolean }[]): boolean {
  return windows.some((w) => w.visible && !w.surface);
}
