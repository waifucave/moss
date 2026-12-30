import { describe, expect, test } from "bun:test";
import { frameAllow } from "../src/core/frame-allow";
import { CLIPBOARD_WRITE, clipboardWriteAllowed, COPY_PRESS_MS, CopyPresses } from "../src/main/ui/clipboard";

const SCHEME = "moss-plugin";
function at(over: { permission?: string; requestingUrl?: string | undefined; windowId?: number | undefined; after?: number; pressed?: boolean } = {}): boolean {
  let now = 1_000;
  const presses = new CopyPresses(() => now);
  if (over.pressed !== false) presses.input(1);
  now += over.after ?? 0;
  return clipboardWriteAllowed({
    permission: over.permission ?? CLIPBOARD_WRITE,
    requestingUrl: "requestingUrl" in over ? over.requestingUrl : "moss-plugin://moss/conversation/index.html",
    windowId: "windowId" in over ? over.windowId : 1,
  }, SCHEME, presses);
}

describe("writing to the clipboard from the window's frames", () => {
  test("a part of the app's own layer writes at a person's press", () => {
    expect(at()).toBe(true);
    expect(at({ after: COPY_PRESS_MS })).toBe(true);
  });
  test("a plugin's own layer is refused", () => {
    expect(at({ requestingUrl: "moss-plugin://acme/notes/index.html" })).toBe(false);
  });
  test("a sealed frame, the window's own page and an app's page are refused", () => {
    for (const requestingUrl of ["moss-sealed://card/1", "moss-core://app/index.html", "moss-app://moss/page", "https://example.com/", undefined]) expect(at({ requestingUrl })).toBe(false);
  });
  test("reading is refused, as every other permission", () => {
    expect(at({ permission: "clipboard-read" })).toBe(false);
    expect(at({ permission: "notifications" })).toBe(false);
  });
  test("with no press, a press long ago, another window's press or no window it is refused", () => {
    expect(at({ pressed: false })).toBe(false);
    expect(at({ after: COPY_PRESS_MS + 1 })).toBe(false);
    expect(at({ windowId: 2 })).toBe(false);
    expect(at({ windowId: undefined })).toBe(false);
  });
});

describe("what a plugin frame's `allow` carries", () => {
  test("the app's own layer is handed the clipboard write, a plugin's own layer is not", () => {
    expect(frameAllow({ layer: "moss" }).split("; ")).toContain("clipboard-write");
    expect(frameAllow({ layer: "acme" })).toBe("");
    expect(frameAllow({ layer: "acme", microphone: true, autoplay: true, isolated: true })).toBe("cross-origin-isolated; microphone; autoplay");
  });
  test("no frame is handed a clipboard read", () => {
    expect(frameAllow({ layer: "moss", microphone: true, autoplay: true, isolated: true })).not.toContain("clipboard-read");
  });
});
