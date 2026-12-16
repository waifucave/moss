// MOSS Editor's look: the layer tokens (light, dark) become colour customizations and a few settings; neutral, MOSS's focus and fonts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COLOR_KEYS, lookOf, schemeOf, type Tokens } from "../shared/look";

const light: Tokens = { appearance: "light", "state.hover.background": "#EFEFEF", "state.selected.background": "#DFDFDF", "focus.ring.color": "#0A0A0A", "color.canvas": "#F5F5F5", "color.surface": "#FFFFFF", "color.text": "#1F1F1F", "color.focus": "#0A0A0A", "color.accent.fill": "#0A0A0A", "color.accent.contrast": "#FFFFFF", "font.mono": "ui-monospace, Menlo, monospace" };
const dark: Tokens = { ...light, appearance: "dark", "state.hover.background": "#2A2A2A", "focus.ring.color": "#F2F2F2", "color.canvas": "#161616", "color.surface": "#1E1E1E", "color.text": "#EDEDED", "color.focus": "#EDEDED" };

describe("the editor's look", () => {
  test("the scheme is the canvas's brightness, light when there is none", () => {
    expect(schemeOf(light)).toBe("light");
    expect(schemeOf(dark)).toBe("dark");
    expect(schemeOf({})).toBe("light");
    expect(schemeOf({ "color.canvas": "#111" })).toBe("dark");
    // The app's own word wins over the canvas's brightness.
    expect(schemeOf({ appearance: "dark", "color.canvas": "#FFFFFF" })).toBe("dark");
  });

  test("each scheme picks its built-in theme and puts MOSS's colours over it, the focus ring MOSS's own", () => {
    const l = lookOf(light);
    expect(l.settings["workbench.colorTheme"]).toBe("Default Light Modern");
    expect(lookOf(dark).settings["workbench.colorTheme"]).toBe("Default Dark Modern");
    const c = l.settings["workbench.colorCustomizations"] as Record<string, string>;
    expect(c["editor.background"]).toBe("#FFFFFF");
    expect(c["sideBar.background"]).toBe("#F5F5F5");
    expect(c["focusBorder"]).toBe("#0A0A0A");
    expect((lookOf(dark).settings["workbench.colorCustomizations"] as Record<string, string>)["focusBorder"]).toBe("#F2F2F2");
    expect(c["list.hoverBackground"]).toBe("#EFEFEF");
    expect(c["editor.selectionBackground"]).toBe("#DFDFDF");
    expect(l.settings["editor.fontFamily"]).toBe("ui-monospace, Menlo, monospace");
  });

  test("a token that is missing or not a hex colour leaves its key out, and no colour of the map is blue", () => {
    const c = lookOf({ "color.canvas": "rgb(0,0,0)", "color.surface": "#FFFFFF" }).settings["workbench.colorCustomizations"] as Record<string, string>;
    expect(c["sideBar.background"]).toBeUndefined();
    expect(c["editor.background"]).toBe("#FFFFFF");
    // The link colour is the text colour: nothing in the map names an accent hue.
    expect(COLOR_KEYS["textLink.foreground"]).toBe("color.text");
    expect(Object.values(COLOR_KEYS).some((t) => /blue|info/.test(t))).toBe(false);
  });

  test("the editor's own welcome, tips, command centre, menu bar and telemetry are off", () => {
    const s = lookOf(light).settings;
    expect(s).toMatchObject({ "workbench.startupEditor": "none", "workbench.tips.enabled": false, "window.commandCenter": false, "window.menuBarVisibility": "hidden", "telemetry.telemetryLevel": "off" });
  });

  test("with MOSS's own tokens, light and dark, no colour the editor gets is bluish, and the theme's blue marks are all covered", () => {
    const resolved = JSON.parse(readFileSync(join(import.meta.dir, "../../moss/plugins/base-theme/tokens.resolved.json"), "utf8")) as Record<"light" | "dark", Tokens>;
    const bluish = (v: string): boolean => {
      const h = v.slice(1);
      const full = h.length <= 4 ? [...h.slice(0, 3)].map((ch) => ch + ch).join("") : h.slice(0, 6);
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
      return b > r + 4 && b > g + 4;
    };
    for (const scheme of ["light", "dark"] as const) {
      const c = lookOf({ ...resolved[scheme], appearance: scheme }).settings["workbench.colorCustomizations"] as Record<string, string>;
      expect(Object.entries(c).filter(([, v]) => bluish(v))).toEqual([]);
      // The selected bar icon and the Restricted Mode badge, blue in the built-in themes, are drawn from MOSS's tokens.
      for (const key of ["activityBar.activeBackground", "statusBarItem.prominentBackground", "inputOption.activeBackground", "button.hoverBackground", "list.highlightForeground"]) expect(c[key]).toBeDefined();
    }
    expect(bluish("#E4E6F1")).toBe(true);
    expect(bluish("#C1C4C9")).toBe(true);
    expect(bluish("#3D3D3D")).toBe(false);
  });

  test("the editor's second side bar starts hidden and its chat is off", () => {
    expect(lookOf(light).settings).toMatchObject({ "workbench.secondarySideBar.defaultVisibility": "hidden", "chat.disableAIFeatures": true });
  });
});
