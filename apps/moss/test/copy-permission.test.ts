import { describe, expect, test } from "bun:test";
import { CLIPBOARD_WRITE, COPY_PRESS_MS, copyAllowed, PressRecord } from "../src/main/press";

const own = { permission: CLIPBOARD_WRITE, isMainFrame: true, requestingUrl: "moss-app://app/index.html", pressed: true };

describe("MOSS's window and the clipboard", () => {
  test("the window's own page writes at a person's press", () => {
    expect(copyAllowed(own, "moss-app")).toBe(true);
  });
  test("with no press, from a frame in the window or from another page it is refused, and so is reading", () => {
    expect(copyAllowed({ ...own, pressed: false }, "moss-app")).toBe(false);
    expect(copyAllowed({ ...own, isMainFrame: false, requestingUrl: "moss-sealed://card/1" }, "moss-app")).toBe(false);
    expect(copyAllowed({ ...own, requestingUrl: "moss-app://elsewhere/index.html" }, "moss-app")).toBe(false);
    expect(copyAllowed({ ...own, requestingUrl: undefined }, "moss-app")).toBe(false);
    expect(copyAllowed({ ...own, permission: "clipboard-read" }, "moss-app")).toBe(false);
  });
  test("a press is a mouse down or a key down just now, in that window, and reading it spends nothing", () => {
    let now = 10_000;
    const presses = new PressRecord(() => now);
    expect(presses.pressedWithin(1, COPY_PRESS_MS)).toBe(false);
    presses.mouseDown(1);
    expect(presses.pressedWithin(1, COPY_PRESS_MS)).toBe(true);
    expect(presses.pressedWithin(1, COPY_PRESS_MS)).toBe(true);
    expect(presses.pressedWithin(2, COPY_PRESS_MS)).toBe(false);
    now += COPY_PRESS_MS + 1;
    expect(presses.pressedWithin(1, COPY_PRESS_MS)).toBe(false);
    presses.keyDown(1, "4:2");
    expect(presses.pressedWithin(1, COPY_PRESS_MS)).toBe(true);
  });
});
