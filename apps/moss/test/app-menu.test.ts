// MOSS's application menu (src/main/app-menu.ts): none on Windows and Linux; on macOS Quit and Settings, no reload or dev tools.
import { expect, test } from "bun:test";
import type { MenuItemConstructorOptions } from "electron";
import { appMenuTemplate, appShortcut, closesMenuPanel, runAppShortcut } from "../src/main/app-menu";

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

const key = (k: string, mods: Partial<{ control: boolean; meta: boolean; alt: boolean; shift: boolean }> = {}) => ({ type: "keyDown", key: k, control: false, meta: false, alt: false, shift: false, ...mods });

test("Ctrl+Q, Ctrl+W and Ctrl+, are the app's on Windows and Linux (Cmd on macOS), as in MOSS Code", () => {
  for (const platform of ["win32", "linux"] as const) {
    expect(appShortcut(key("q", { control: true }), platform)).toBe("quit");
    expect(appShortcut(key("W", { control: true }), platform)).toBe("close-window");
    expect(appShortcut(key(",", { control: true }), platform)).toBe("settings");
    expect(appShortcut(key("q", { meta: true }), platform)).toBeUndefined();
  }
  expect(appShortcut(key("q", { meta: true }), "darwin")).toBe("quit");
  expect(appShortcut(key(",", { meta: true }), "darwin")).toBe("settings");
  expect(appShortcut(key("q", { control: true }), "darwin")).toBeUndefined();
  expect(appShortcut(key("q", { control: true, shift: true }), "linux")).toBeUndefined();
  expect(appShortcut(key("q", { control: true, alt: true }), "linux")).toBeUndefined();
  expect(appShortcut({ ...key("q", { control: true }), type: "keyUp" }, "linux")).toBeUndefined();
});

test("no chord reloads the page or opens the developer tools: those presses are not the app's", () => {
  for (const platform of ["win32", "linux", "darwin"] as const) {
    const mod = platform === "darwin" ? { meta: true } : { control: true };
    for (const k of ["r", "R", "F12", "i", "0", "=", "-"]) expect(appShortcut(key(k, mod), platform)).toBeUndefined();
    expect(appShortcut(key("r", { ...mod, shift: true }), platform)).toBeUndefined();
    expect(appShortcut(key("i", { ...mod, shift: true }), platform)).toBeUndefined();
    expect(appShortcut(key("F5"), platform)).toBeUndefined();
  }
});

test("a chord runs its action and says it was the app's; any other press runs nothing", () => {
  const ran: string[] = [];
  const actions = { quit: () => ran.push("quit"), closeWindow: () => ran.push("close"), settings: () => ran.push("settings") };
  expect(runAppShortcut(key("q", { control: true }), "linux", actions)).toBe(true);
  expect(runAppShortcut(key("w", { control: true }), "win32", actions)).toBe(true);
  expect(runAppShortcut(key(",", { control: true }), "linux", actions)).toBe(true);
  expect(runAppShortcut(key("r", { control: true }), "linux", actions)).toBe(false);
  expect(ran).toEqual(["quit", "close", "settings"]);
});

test("Escape closes the menu bar's panel; the Escape that only cancels a conversion does not", () => {
  const escape = { type: "keyDown", key: "Escape", control: false, meta: false, alt: false, shift: false };
  expect(closesMenuPanel(escape)).toBe(true);
  expect(closesMenuPanel({ ...escape, isComposing: true })).toBe(false);
  expect(closesMenuPanel({ ...escape, type: "keyUp" })).toBe(false);
});
