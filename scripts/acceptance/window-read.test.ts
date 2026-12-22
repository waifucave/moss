import { expect, test } from "bun:test";
import type { Cdp } from "./cdp";
import { mainWindowLine, mainWindowRead, seamReadAfter, seamReads } from "./window-read";

const SEAM = "shown no, minimized no, focused no, offscreen yes, painting no, frame rate 60, throttled no, bounds 236,77 1032x775, display 1512x982 at 0,0 scale 2";
const PAGE = JSON.stringify({ vis: "visible", focus: false, at: [236, 77, 1032, 775], inner: [1032, 747], dpr: 2, screen: [0, 0, 1512, 982], frames: 0, timerMs: 1004 });

test("the page's view and Electron's in one line: an offscreen window that draws no frame says so", () => {
  expect(mainWindowLine(PAGE, SEAM, true, 3_000)).toBe(
    "the main window: its page says visible, not focused, at (236, 77) 1032x775 (inside 1032x747), on a display of 1512x982 at (0, 0) scale 2, "
    + `0 frame(s) drawn in its first second (its 1 s timer took 1004 ms); Electron says ${SEAM}`);
});

test("a view that can't be read says why: a page that didn't answer, a seam that said nothing, a run with no seam", () => {
  expect(mainWindowLine("its page did not answer in 5 s", undefined, true, 3_000)).toBe("the main window: its page did not answer in 5 s; the window seam said nothing in 3 s");
  expect(mainWindowLine("no page of the main window is attached", undefined, false, 3_000)).toBe(
    "the main window: no page of the main window is attached; Electron's view not asked (this run's app has no window seam)");
});

test("the seam's line is the newest after the ones already in the log (the app's output and its file both carry it)", () => {
  const old = `2026-12-12T16:00:00.000Z window: the test seam reads the main window: none\n`;
  const fresh = `2026-12-12T16:14:40.000Z window: the test seam reads the main window: ${SEAM}\n`;
  expect(seamReads(old)).toBe(1);
  expect(seamReadAfter(old, 1)).toBeUndefined();
  expect(seamReadAfter(`${old}${fresh}${fresh}`, 1)).toBe(SEAM);
});

test("a read asks the seam, reads the main page, and waits for the seam's own new line", async () => {
  let log = "window: the test seam reads the main window: none\n";
  let asked = 0;
  const cdp = { mainPage: () => "S1", evaluate: async (s: string) => { expect(s).toBe("S1"); return PAGE; } } as unknown as Cdp;
  const line = await mainWindowRead(cdp, { appLog: () => log, ask: () => { asked++; setTimeout(() => { log += `window: the test seam reads the main window: ${SEAM}\n`; }, 200); }, waitMs: 2_000 });
  expect(asked).toBe(1);
  expect(line).toContain("0 frame(s) drawn in its first second");
  expect(line.endsWith(`Electron says ${SEAM}`)).toBe(true);
  // No main page attached, no seam: both said, no wait.
  const none = await mainWindowRead({ mainPage: () => undefined } as unknown as Cdp, { appLog: () => "" });
  expect(none).toBe("the main window: no page of the main window is attached; Electron's view not asked (this run's app has no window seam)");
});
