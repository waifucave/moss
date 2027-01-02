import { windowText } from "../shared/window-words";
// MOSS's application menu as a pure function of the platform and what its items do (MOSS Code's `setMenu` is the model,
// apps/desktop/src/main/index.ts). Windows and Linux have no menu at all (no File/Edit/View bar under the title, no Ctrl+R
// reload); macOS has the app menu, Edit and Window, and no View menu, so no reload or dev-tools role anywhere.
import type { MenuItemConstructorOptions } from "electron";

/** The template for the platform; `null` means no application menu (Windows, Linux). */
export function appMenuTemplate(o: { platform: NodeJS.Platform; productName: string; openSettings: () => void; quit: () => void }): MenuItemConstructorOptions[] | null {
  if (o.platform !== "darwin") return null;
  return [
    {
      label: o.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: windowText("moss.bots.menu.settings"), accelerator: "Command+,", click: () => o.openSettings() },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: windowText("moss.bots.menu.quit", { app: o.productName }), accelerator: "Command+Q", click: () => o.quit() },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
}

/** The keys the app takes ahead of every page, the same chords as MOSS Code's (apps/desktop/src/main/shortcuts.ts): Cmd on
 *  macOS, Ctrl elsewhere, with no menu on Windows and Linux to carry them. Quit, close the window (a file in front of the chat first), Settings. No chord
 *  reloads the page or opens the developer tools. */
export type AppShortcut = "quit" | "close-window" | "settings";

export interface KeyInput { type: string; key: string; control: boolean; meta: boolean; alt: boolean; shift: boolean; isComposing?: boolean }

/** The Escape that puts the menu bar's panel away: not the one that only cancels a word's conversion. */
export const closesMenuPanel = (input: KeyInput): boolean => input.type === "keyDown" && input.key === "Escape" && input.isComposing !== true;

export function appShortcut(input: KeyInput, platform: NodeJS.Platform): AppShortcut | undefined {
  if (input.type !== "keyDown" || input.alt) return undefined;
  const primary = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
  if (!primary) return undefined;
  const key = input.key.toLowerCase();
  if (key === "q" && !input.shift) return "quit";
  if (key === "w" && !input.shift) return "close-window";
  if (key === ",") return "settings";
  return undefined;
}

/** Runs the chord's action; true when the press was the app's (the caller then keeps it from the page). */
export function runAppShortcut(input: KeyInput, platform: NodeJS.Platform, actions: { quit: () => void; closeWindow: () => void; settings: () => void }): boolean {
  const which = appShortcut(input, platform);
  if (which === undefined) return false;
  if (which === "quit") actions.quit();
  else if (which === "close-window") actions.closeWindow();
  else actions.settings();
  return true;
}
