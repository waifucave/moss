// MOSS and MOSS Code running, for what shows only with them: with their windows closed too, and until the person quits them.
import { expect, test } from "bun:test";
import { AppsRun } from "../apps-run";
import { fillsScreen, screenFilled } from "../full-screen";

test("on macOS it follows the apps themselves", () => {
  let live: string[] = [];
  const a = new AppsRun("darwin", () => live);
  expect(a.now()).toBe(false);
  live = ["1"];
  expect(a.now()).toBe(true);
  a.quits("1", false);
  expect(a.now()).toBe(false);
});

test("on Windows and Linux closing the last window ends MOSS and changes nothing; the person's Quit does", () => {
  for (const os of ["win32", "linux"] as const) {
    let live = ["1"];
    const a = new AppsRun(os, () => live);
    a.quits("1", true);
    live = [];
    expect(a.now()).toBe(true);
    // Opened again and quit, while MOSS Code still runs: it stays for that one.
    live = ["2", "3"];
    expect(a.now()).toBe(true);
    a.quits("2", false);
    live = ["3"];
    expect(a.now()).toBe(true);
    a.quits("3", false);
    expect(a.now()).toBe(false);
    live = [];
    expect(a.now()).toBe(false);
    live = ["4"];
    expect(a.now()).toBe(true);
  }
});

test("Windows says when something fills the screen; elsewhere the engine doesn't know", () => {
  expect([1, 2, 3, 4, 5, 6, 7].map(fillsScreen)).toEqual([false, true, true, true, false, false, false]);
  expect([screenFilled("darwin"), screenFilled("linux")]).toEqual([false, false]);
  if (process.platform === "win32") expect(typeof screenFilled()).toBe("boolean");
});
