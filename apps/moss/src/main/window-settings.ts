// The settings MOSS's window keeps itself, as MOSS's settings tools read them (`app.windowSettings`): the names Settings gives them.
import type { WindowSetting } from "@waifucave/moss-protocol";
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
