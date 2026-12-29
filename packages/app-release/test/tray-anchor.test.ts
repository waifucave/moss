import { expect, test } from "bun:test";
import { trayAnchor } from "../src/menu-motion";

test("the keyboard shortcut works without a tray and Wayland needs no global pointer", () => {
  const screen = {
    getPrimaryDisplay: () => ({ workArea: { x: -1200, y: 30, width: 1200, height: 800 } }),
    getCursorScreenPoint: () => { throw new Error("no global pointer"); },
  };
  const tray = { getBounds: () => { throw new Error("no tray bounds"); } };
  expect(trayAnchor(tray, screen, "wayland")).toEqual({ x: -610, y: 30, width: 20, height: 20 });
  const pointer = { ...screen, getCursorScreenPoint: () => ({ x: 700, y: 80 }) };
  const clicked = { x: 690, y: 70, width: 20, height: 20 };
  expect(trayAnchor(tray, pointer, "x11")).toEqual(clicked);
  expect(trayAnchor(undefined, pointer, "win32")).toEqual(clicked);
  const item = { x: 10, y: 30, width: 24, height: 24 };
  expect(trayAnchor({ getBounds: () => item }, screen, "win32")).toEqual(item);
});
