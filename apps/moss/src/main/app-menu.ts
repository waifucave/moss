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
        { label: "Settings…", accelerator: "Command+,", click: () => o.openSettings() },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: `Quit ${o.productName}`, accelerator: "Command+Q", click: () => o.quit() },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
}
