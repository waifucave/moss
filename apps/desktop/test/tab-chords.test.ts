// The app's tab chords: new tab, close tab, next and previous tab, and what the close chord does with the window.
import { describe, expect, test } from "bun:test";
import { closeChordGoes, tabChord } from "../src/main/shortcuts";

const key = (k: string, mods: { control?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) => ({ type: "keyDown", key: k, control: false, meta: false, alt: false, shift: false, ...mods });

describe("the tab chords", () => {
  test("⌘T and ⌘W on macOS, Ctrl+T and Ctrl+W elsewhere; Ctrl+Tab and Ctrl+Shift+Tab on every system", () => {
    expect(tabChord(key("t", { meta: true }), "darwin")).toBe("new");
    expect(tabChord(key("W", { meta: true }), "darwin")).toBe("close");
    expect(tabChord(key("t", { control: true }), "linux")).toBe("new");
    expect(tabChord(key("w", { control: true }), "win32")).toBe("close");
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(tabChord(key("Tab", { control: true }), platform)).toBe("next");
      expect(tabChord(key("Tab", { control: true, shift: true }), platform)).toBe("prev");
    }
  });

  test("no other press is a tab chord: a bare key, the other system's modifier, Alt or Shift on T and W, a key release, Cmd+Tab", () => {
    expect(tabChord(key("t"), "darwin")).toBeUndefined();
    expect(tabChord(key("t", { control: true }), "darwin")).toBeUndefined();
    expect(tabChord(key("t", { meta: true }), "linux")).toBeUndefined();
    expect(tabChord(key("t", { meta: true, alt: true }), "darwin")).toBeUndefined();
    expect(tabChord(key("t", { meta: true, shift: true }), "darwin")).toBeUndefined();
    expect(tabChord({ ...key("t", { meta: true }), type: "keyUp" }, "darwin")).toBeUndefined();
    expect(tabChord(key("Tab", { meta: true }), "darwin")).toBeUndefined();
    expect(tabChord(key("Tab"), "linux")).toBeUndefined();
  });
});

describe("the close chord", () => {
  test("a tab closes while the window's shell has one; the window closes only when none is left (or the shell never said)", () => {
    expect(closeChordGoes({ panel: 2, sessions: 0 })).toBe("tab");
    expect(closeChordGoes({ panel: 0, sessions: 3 })).toBe("tab");
    expect(closeChordGoes({ panel: 0, sessions: 0 })).toBe("window");
    expect(closeChordGoes(undefined)).toBe("window");
  });
});
