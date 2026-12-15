// MOSS Editor's look: the layer tokens (light, dark) become colour customizations and a few settings; neutral, MOSS's focus and fonts.
import { describe, expect, test } from "bun:test";
import { COLOR_KEYS, lookOf, schemeOf, type Tokens } from "../shared/look";

const light: Tokens = { "color.canvas": "#F5F5F5", "color.surface": "#FFFFFF", "color.text": "#1F1F1F", "color.focus": "#0A0A0A", "color.accent.fill": "#0A0A0A", "color.accent.contrast": "#FFFFFF", "font.mono": "ui-monospace, Menlo, monospace" };
const dark: Tokens = { ...light, "color.canvas": "#161616", "color.surface": "#1E1E1E", "color.text": "#EDEDED", "color.focus": "#EDEDED" };

describe("the editor's look", () => {
  test("the scheme is the canvas's brightness, light when there is none", () => {
    expect(schemeOf(light)).toBe("light");
    expect(schemeOf(dark)).toBe("dark");
    expect(schemeOf({})).toBe("light");
    expect(schemeOf({ "color.canvas": "#111" })).toBe("dark");
  });

  test("each scheme picks its built-in theme and puts MOSS's colours over it, the focus ring MOSS's own", () => {
    const l = lookOf(light);
    expect(l.settings["workbench.colorTheme"]).toBe("Default Light Modern");
    expect(lookOf(dark).settings["workbench.colorTheme"]).toBe("Default Dark Modern");
    const c = l.settings["workbench.colorCustomizations"] as Record<string, string>;
    expect(c["editor.background"]).toBe("#FFFFFF");
    expect(c["sideBar.background"]).toBe("#F5F5F5");
    expect(c["focusBorder"]).toBe("#0A0A0A");
    expect((lookOf(dark).settings["workbench.colorCustomizations"] as Record<string, string>)["focusBorder"]).toBe("#EDEDED");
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
});
