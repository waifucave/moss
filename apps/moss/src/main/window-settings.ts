// The settings MOSS's window keeps itself, as MOSS's settings tools read them (`app.windowSettings`): the names Settings gives them.
import type { WindowSetting, WindowSettingId } from "@waifucave/moss-protocol";
import { S } from "../../../../plugins/moss/plugins/settings/client/strings";
import type { MenuPreferences } from "../shared/view";
import { APP_ICON_CHOICES, type AppIconChoice } from "./app-icon";

export function windowSettings(menu: Pick<MenuPreferences, "enabled" | "shortcut"> | undefined, icon: AppIconChoice): WindowSetting[] {
  return [
    ...(menu === undefined ? [] : [
      { id: "window.menuBar" as const, title: "Show bot in menu bar", kind: "toggle" as const, value: menu.enabled },
      { id: "window.menuBarShortcut" as const, title: `Menu bar shortcut (${menu.shortcut.slice(0, -2)} and a letter)`, kind: "choice" as const, value: menu.shortcut.slice(-1),
        choices: Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (l) => ({ value: l, title: l })) },
    ]),
    { id: "window.appIcon", title: S.appIcon, kind: "choice", value: icon, choices: APP_ICON_CHOICES.map((c) => ({ value: c, title: S.appIcons[c] })) },
  ];
}

/** The menu bar's bot and the app's icon, as this window holds them. */
export interface WindowOwn {
  menu(): Pick<MenuPreferences, "enabled" | "shortcut"> | undefined;
  setMenu(enabled: boolean, shortcut: string): void;
  icon(): AppIconChoice;
  setIcon(choice: AppIconChoice): void;
}

/** `app.windowSettings`: one of them set first, when the engine asks for that, then all of them as they are now. A value that isn't one
 *  of a setting's own changes nothing. */
export function answerWindowSettings(own: WindowOwn, params: unknown): { settings: WindowSetting[] } {
  const set = (params as { set?: { id: WindowSettingId; value: unknown } } | undefined)?.set;
  const menu = own.menu();
  if (menu !== undefined && set?.id === "window.menuBar" && typeof set.value === "boolean") own.setMenu(set.value, menu.shortcut);
  if (menu !== undefined && set?.id === "window.menuBarShortcut" && typeof set.value === "string" && /^[A-Z]$/.test(set.value)) own.setMenu(menu.enabled, menu.shortcut.slice(0, -1) + set.value);
  if (set?.id === "window.appIcon" && (APP_ICON_CHOICES as readonly unknown[]).includes(set.value)) own.setIcon(set.value as AppIconChoice);
  return { settings: windowSettings(own.menu(), own.icon()) };
}
