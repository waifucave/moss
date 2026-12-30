import { describe, expect, test } from "bun:test";
import { appIsRegular, mainWindowFront, afterTap, afterTray, surfaceShown, trayShows, type FrontRule, type MainWindowState, type PutAway } from "../src/main/front-rules";

// What the pill's manifest says: it steps aside; another plugin's surface says its own, or stays.
const PILL: FrontRule = { stepsAside: true };
const STAYS: FrontRule = { stepsAside: false };

const FRONT: MainWindowState = { exists: true, visible: true, minimized: false, focused: true };

describe("the pill steps aside while MOSS's own window is in front", () => {
  test("the background host has no window of its own and follows the engine's focus report", () => {
    const none = { exists: false, visible: false, minimized: false, focused: false };
    const rule = { ...PILL, hostFront: true };
    expect(surfaceShown(rule, true, none)).toBe(false);
    expect(afterTap("auto", rule, true, none)).toBe("summoned");
    expect(surfaceShown(rule, true, none, "summoned")).toBe(true);
    expect(surfaceShown({ ...rule, hostFront: false }, true, none)).toBe(true);
    expect(surfaceShown({ ...STAYS, hostFront: true }, true, none)).toBe(true);
  });
  test("window focused and visible: the pill is hidden, a surface that doesn't step aside stays", () => {
    expect(mainWindowFront(FRONT)).toBe(true);
    expect(surfaceShown(PILL, true, FRONT)).toBe(false);
    expect(surfaceShown(STAYS, true, FRONT)).toBe(true);
  });
  test("each way the window stops being in front brings the pill back", () => {
    expect(surfaceShown(PILL, true, { ...FRONT, focused: false })).toBe(true); // another app (or window) in front
    expect(surfaceShown(PILL, true, { ...FRONT, minimized: true })).toBe(true);
    expect(surfaceShown(PILL, true, { ...FRONT, visible: false })).toBe(true); // hidden or closed to the tray
    expect(surfaceShown(PILL, true, { exists: false, visible: false, minimized: false, focused: false })).toBe(true); // closed
  });
  test("a surface that asked to be hidden stays hidden whatever is in front", () => {
    expect(surfaceShown(PILL, false, { ...FRONT, focused: false })).toBe(false);
    expect(surfaceShown(STAYS, false, FRONT)).toBe(false);
  });
  test("one that waits (no MOSS app runs, or another app fills its display) isn't shown, summoned or not", () => {
    const away = { ...FRONT, focused: false };
    expect(surfaceShown({ ...ISLAND, waits: true }, true, away)).toBe(false);
    expect(surfaceShown({ ...ISLAND, waits: true }, true, away, "summoned")).toBe(false);
    expect(surfaceShown({ ...ISLAND, waits: false }, true, away)).toBe(true);
  });
  test("a surface that doesn't say steps-aside is not touched", () => {
    expect(surfaceShown({ stepsAside: false }, true, FRONT)).toBe(true);
  });
});

describe("a surface that rests off the screen until the person calls it", () => {
  const RESTS: FrontRule = { stepsAside: true, rests: true };
  const behind = { ...FRONT, focused: false };
  test("nothing but their call shows it, whatever is in front and whatever its part asks", () => {
    for (const main of [FRONT, behind]) for (const hostFront of [undefined, true, false]) {
      expect(surfaceShown({ ...RESTS, hostFront }, true, main)).toBe(false);
      expect(surfaceShown({ ...RESTS, hostFront }, true, main, "summoned")).toBe(true);
    }
    expect(surfaceShown(RESTS, false, behind, "summoned")).toBe(false);
  });
  test("the tap calls it and puts it back to rest, over MOSS's own window as over another app", () => {
    for (const main of [FRONT, behind]) {
      expect(afterTap("auto", RESTS, true, main)).toBe("summoned");
      expect(afterTap("summoned", RESTS, true, main)).toBe("auto");
      // One put away for good before it rested: the tap calls it too.
      expect(afterTap("hidden", RESTS, true, main)).toBe("summoned");
    }
  });
  test("its line in the menu bar or tray does the same, and says Show while it rests", () => {
    expect([afterTray("auto", true), afterTray("hidden", true), afterTray("summoned", true)]).toEqual(["summoned", "summoned", "auto"]);
    expect([trayShows("auto", true), trayShows("hidden", true), trayShows("summoned", true)]).toEqual([true, true, false]);
    // One that stands on the screen says Hide until it is put away.
    expect([trayShows("auto"), trayShows("summoned"), trayShows("hidden")]).toEqual([false, false, true]);
  });
});

describe("the pill: put away, summoned, stepping aside", () => {
  const IN_FRONT: MainWindowState = { exists: true, visible: true, minimized: false, focused: true };
  const BEHIND: MainWindowState = { exists: true, visible: true, minimized: false, focused: false };
  const shown = (mode: PutAway, main: MainWindowState, wants = true) => surfaceShown(PILL, wants, main, mode);

  test("auto: the pill shows when its part asks and steps aside for the window in front; one that doesn't say so never does", () => {
    expect(shown("auto", BEHIND)).toBe(true);
    expect(shown("auto", IN_FRONT)).toBe(false);
    expect(shown("auto", BEHIND, false)).toBe(false);
    expect(surfaceShown(STAYS, true, IN_FRONT)).toBe(true);
    expect(surfaceShown(STAYS, true, IN_FRONT, "hidden")).toBe(false); // a surface put away is away, whoever it is
  });
  test("hidden stays away whatever the part asks; summoned shows over the window in front, while its part asks", () => {
    expect(shown("hidden", BEHIND)).toBe(false);
    expect(shown("summoned", IN_FRONT)).toBe(true);
    expect(shown("summoned", BEHIND)).toBe(true);
    expect(shown("summoned", IN_FRONT, false)).toBe(false);
  });
  test("a tap with MOSS's window in front summons the pill over it; the next tap puts it away", () => {
    const first = afterTap("auto", PILL, true, IN_FRONT);
    expect(first).toBe("summoned");
    expect(shown(first, IN_FRONT)).toBe(true);
    const second = afterTap(first, PILL, true, IN_FRONT);
    expect(second).toBe("hidden");
    expect(shown(second, IN_FRONT)).toBe(false);
    expect(afterTap(second, PILL, true, IN_FRONT)).toBe("summoned");
  });
  test("a tap with another app in front: a pill on screen is put away, a put-away pill is summoned", () => {
    expect(afterTap("auto", PILL, true, BEHIND)).toBe("hidden");
    expect(afterTap("hidden", PILL, true, BEHIND)).toBe("summoned");
    expect(afterTap("summoned", PILL, true, BEHIND)).toBe("hidden");
  });
  test("a pill whose part has nothing to show is not on screen, so a tap summons it", () => {
    expect(afterTap("auto", PILL, false, BEHIND)).toBe("summoned");
  });
  test("the tray item: hide from anywhere but hidden, show from hidden back to the usual behaviour (it steps aside again)", () => {
    expect(afterTray("auto")).toBe("hidden");
    expect(afterTray("summoned")).toBe("hidden");
    expect(afterTray("hidden")).toBe("auto");
    expect(shown(afterTray("hidden"), IN_FRONT)).toBe(false);
    expect(shown(afterTray("hidden"), BEHIND)).toBe(true);
  });
});

describe("a press on an overlay surface leaves the app and its main window alone", () => {
  test("the Dock icon (regular) follows ordinary windows only: floating surfaces showing keep the app an accessory", () => {
    expect(appIsRegular([{ visible: true, surface: true }, { visible: true, surface: true }])).toBe(false);
    expect(appIsRegular([{ visible: false, surface: false }, { visible: true, surface: true }])).toBe(false);
    expect(appIsRegular([{ visible: true, surface: false }, { visible: true, surface: true }])).toBe(true);
    expect(appIsRegular([])).toBe(false);
  });
  test("the surfaces' own visibility never reads the main window's: a surface press changes no window's state", () => {
    const behind: MainWindowState = { exists: true, visible: true, minimized: false, focused: false };
    for (const mode of ["auto", "summoned", "hidden"] as const) {
      expect(mainWindowFront(behind)).toBe(false);
      void surfaceShown(STAYS, true, behind, mode);
      void surfaceShown(PILL, true, behind, mode);
      expect(mainWindowFront(behind)).toBe(false);
    }
  });
});
