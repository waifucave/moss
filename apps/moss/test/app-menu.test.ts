// MOSS's application menu (src/main/app-menu.ts): none on Windows and Linux; on macOS Quit and Settings, no reload or dev tools.
import { expect, test } from "bun:test";
import type { MenuItemConstructorOptions } from "electron";
import { appMenuTemplate } from "../src/main/app-menu";

const calls: string[] = [];
const make = (platform: NodeJS.Platform) => appMenuTemplate({ platform, productName: "MOSS", openSettings: () => calls.push("settings"), quit: () => calls.push("quit") });
const flat = (items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flat(i.submenu) : [])]);

test("Windows and Linux have no application menu", () => {
  expect(make("win32")).toBeNull();
  expect(make("linux")).toBeNull();
});

test("the macOS menu has About, Settings and Quit, Edit and Window, and no reload, force reload or dev tools", () => {
  const t = make("darwin")!;
  const items = flat(t);
  const roles = items.map((i) => i.role);
  for (const bad of ["reload", "forceReload", "toggleDevTools", "viewMenu"]) expect(roles).not.toContain(bad as never);
  expect(roles).toEqual(expect.arrayContaining(["about", "hide", "hideOthers", "unhide", "editMenu", "windowMenu"]));
  const settings = items.find((i) => i.label === "Settings…")!;
  expect(settings.accelerator).toBe("Command+,");
  const quit = items.find((i) => i.label === "Quit MOSS")!;
  expect(quit.accelerator).toBe("Command+Q");
  settings.click?.(undefined as never, undefined, undefined as never);
  quit.click?.(undefined as never, undefined, undefined as never);
  expect(calls).toEqual(["settings", "quit"]);
});
