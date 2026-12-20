// MOSS's app-icon family (src/main/app-icon.ts): the automatic pick never repeats, a chosen face stays,
// and the stored setting reads back as written (anything unreadable is automatic).
import { describe, expect, test } from "bun:test";
import { APP_ICON_CHOICES, APP_ICON_COUNT, APP_ICON_ROTATE_MS, appIconFile, nextAppIcon, parseAppIconChoice, parseAppIconSetting, serializeAppIconSetting, shownAppIcon, systemAppIcon } from "../src/main/app-icon";

describe("the app icon family", () => {
  test("six faces, and the automatic change waits hours, never less than one", () => {
    expect(APP_ICON_COUNT).toBe(6);
    expect(APP_ICON_CHOICES).toEqual(["auto", "1", "2", "3", "4", "5", "6"]);
    expect(APP_ICON_ROTATE_MS).toBeGreaterThanOrEqual(60 * 60 * 1000);
  });

  test("the next automatic face is never the one showing, for every current face and draw", () => {
    for (let current = 1; current <= 6; current++) {
      for (const draw of [0, 0.19, 0.2, 0.5, 0.79, 0.8, 0.99, 1]) {
        const next = nextAppIcon(current, () => draw);
        expect([current, next]).not.toEqual([current, current]);
        expect(next).toBeGreaterThanOrEqual(1);
        expect(next).toBeLessThanOrEqual(6);
      }
    }
    expect(nextAppIcon(undefined, () => 0)).toBe(1);
    expect(nextAppIcon(undefined, () => 0.99)).toBe(6);
  });

  test("auto keeps the current pick until it rotates; a chosen number always shows itself", () => {
    expect(shownAppIcon("auto", 4, () => 0)).toBe(4);
    expect(shownAppIcon("auto", undefined, () => 0)).toBe(1);
    for (const n of ["1", "2", "3", "4", "5", "6"] as const) expect(shownAppIcon(n, 2, () => 0)).toBe(Number(n));
  });

  test("the setting round-trips, and unreadable text is automatic", () => {
    for (const choice of APP_ICON_CHOICES) expect(parseAppIconSetting(serializeAppIconSetting(choice))).toBe(choice);
    expect(parseAppIconSetting(undefined)).toBe("auto");
    expect(parseAppIconSetting("not json")).toBe("auto");
    expect(parseAppIconSetting("{}")).toBe("auto");
    expect(parseAppIconSetting('{"appIcon":"9"}')).toBe("auto");
    expect(parseAppIconChoice(3)).toBe("auto");
    expect(parseAppIconChoice("3")).toBe("3");
  });

  test("the packaged Mac uses its system catalogue until a family choice is saved", () => {
    expect(systemAppIcon(true, "26.0", false)).toBe(true);
    expect(systemAppIcon(true, "27.1", true)).toBe(false);
    expect(systemAppIcon(false, "27.1", false)).toBe(false);
    expect(systemAppIcon(true, "15.6", false)).toBe(false);
  });

  test("eyes follow the appearance: light and dark files for each face", () => {
    expect(appIconFile(1, false)).toBe("icon-1-light.png");
    expect(appIconFile(6, true)).toBe("icon-6-dark.png");
  });
});
