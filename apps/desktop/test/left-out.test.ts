// A window of MOSS's that stays out of pictures of the screen says on a Mac when it comes, goes or changes its mind (src/main/left-out.ts).
import { describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BaseWindow } from "electron";

mock.module("electron", () => ({ systemPreferences: {}, powerSaveBlocker: {}, BaseWindow: class {} }));
const { leaveOut, WINDOWS_WORD } = await import("../src/main/left-out");

function fakeWindow() {
  const on = new Map<string, (() => void)[]>(), out: boolean[] = [];
  const win = { setContentProtection: (v: boolean) => { out.push(v); }, on: (e: string, fn: () => void) => { on.set(e, [...(on.get(e) ?? []), fn]); return win; } };
  return { win: win as unknown as BaseWindow, out, fire: (e: string) => { for (const fn of on.get(e) ?? []) fn(); } };
}

describe("a window left out of pictures", () => {
  test("on a Mac each coming, going and change of mind is said once", () => {
    const w = fakeWindow();
    let said = 0;
    const say = (): void => { said++; };
    leaveOut(w.win, true, "darwin", say);
    expect([w.out, said]).toEqual([[true], 1]);
    w.fire("show"); w.fire("hide");
    expect(said).toBe(3);
    leaveOut(w.win, false, "darwin", say);
    expect([w.out, said]).toEqual([[true, false], 4]);
    w.fire("closed");
    expect(said).toBe(5);
  });

  test("Windows leaves it out by itself: nothing is said", () => {
    const w = fakeWindow();
    let said = 0;
    leaveOut(w.win, true, "win32", () => { said++; });
    w.fire("show");
    expect([w.out, said]).toEqual([[true], 0]);
  });

  test("MOSS Screen listens for that word", () => {
    expect(readFileSync(join(import.meta.dir, "../../../native/screen/macos/Sources/ScreenCore/LeftOut.swift"), "utf8")).toContain(`Notification.Name("${WINDOWS_WORD}")`);
  });

  test("no window of this app is left out without it", () => {
    const main = join(import.meta.dir, "../src/main");
    const direct = readdirSync(main, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && f !== "left-out.ts" && readFileSync(join(main, f), "utf8").includes("setContentProtection("));
    expect(direct).toEqual([]);
  });
});
