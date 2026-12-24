// MOSS's look for Sheets' editor (client/craft-theme.ts): the layer's tokens turned into a craft-design-theme file. Each
// pin comes from the MOSS token that means the same, both appearances are read right, nothing blue is sent, and the file
// for MOSS's own theme is the committed fixture, the one craft-build runs through craft-theme's own check.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appearanceOf, colorsOf, editorTheme, hexColor, isBlue } from "../client/craft-theme";

const ROOT = join(import.meta.dir, "..");
// What a layer's tokens message carries for MOSS's own theme: the plain copy of it (docs/brand.md, rule 11).
const resolved = JSON.parse(readFileSync(join(ROOT, "..", "moss", "plugins", "base-theme", "tokens.resolved.json"), "utf8")) as { light: Record<string, string | number>; dark: Record<string, string | number> };
const LIGHT = resolved.light;
const DARK = resolved.dark;
const fixture = (a: string) => JSON.parse(readFileSync(join(ROOT, "test", "fixtures", `moss-theme-${a}.json`), "utf8")) as unknown;

describe("MOSS's tokens as a Craft theme", () => {
  test("the appearance: the tokens' own appearance token", () => {
    expect(appearanceOf(LIGHT)).toBe("light");
    expect(appearanceOf(DARK)).toBe("dark");
    expect(appearanceOf({ "color.canvas": "#FAFAFA", appearance: "dark" })).toBe("dark");
    expect(appearanceOf({ "color.canvas": "#101010" })).toBe("light");
  });

  test("the state fills and the focus ring come from MOSS's state.* and focus.ring.* tokens", () => {
    const { theme } = editorTheme({ ...LIGHT, "state.hover.background": "#E1E1E1", "state.selected.background": "#D2D2D2", "focus.ring.color": "#111111" });
    expect([theme.light["state.hover"], theme.light["state.selected"], theme.light["line.focus"]]).toEqual(["#E1E1E1", "#D2D2D2", "#111111"]);
  });

  test("light: each pin from its MOSS token, surfaces opaque, MOSS's radii", () => {
    const { theme, appearance } = editorTheme(LIGHT);
    expect(appearance).toBe("light");
    expect(theme).toMatchObject({ schema: "craft-design-theme", schema_version: 1, id: "moss.host", variants: "both" });
    expect(theme.light).toMatchObject({
      "surface.background": "#F5F5F5", "surface.panel": "#FFFFFF", "surface.chrome": "#F7F7F7", "surface.control": "#F0F0F0",
      "line.border": "#E8E8E8", "line.control_edge": "#DCDCDC", "line.focus": "#7A7A7A",
      "text.normal": "#1F1F1F", "text.muted": "#6B6B6B", "accent.solid": "#0A0A0A", "accent.soft": "#00000012",
      "text.on_accent": "#FFFFFF", "state.hover": "#EFEFEF", "state.selected": "#DFDFDF", "status.bad.fg": "#C93C3C",
    });
    expect(theme.dark).toEqual({});
    expect(theme.shape?.radius).toEqual({ control: 8, surface: 8, window: 12, panel: 8, button: 8 });
    expect(theme.seeds).toEqual({ neutral: "#6B6B6B", accent: "#0A0A0A", status: { good: "#1E7F47", warn: "#C27C00", bad: "#C93C3C", info: "#6B6B6B" } });
  });

  test("dark: the dark pins in full; the light map holds only the sheet's selection and focus, in an ink that reads on the white sheet", () => {
    const { theme, appearance } = editorTheme(DARK);
    expect(appearance).toBe("dark");
    expect(theme.dark).toMatchObject({ "surface.background": "#202020", "surface.panel": "#191919", "text.normal": "#F2F2F2", "accent.solid": "#F2F2F2", "line.focus": "#8C8C8C" });
    expect(theme.light).toEqual({ "accent.solid": "#191919", "accent.soft": "#1919191F", "line.focus": "#191919" });
  });

  test("a notice lies on the same card as the bar of tools, in either appearance", () => {
    for (const [tokens, side, card] of [[LIGHT, "light", "surface.panel"], [DARK, "dark", "surface.chrome"]] as const) {
      const pins = editorTheme(tokens).theme[side];
      expect([pins["surface.inverse"], pins["text.on_inverse"]]).toEqual([pins[card], pins["text.normal"]]);
    }
  });

  test("a translucent surface is sent opaque; a value that isn't a colour is left out", () => {
    const { theme } = editorTheme({ ...LIGHT, "color.surface": "#FFFFFF80", "state.hover.background": "rgb(1, 2, 3)", "color.hover": "rgb(1, 2, 3)" });
    expect(theme.light["surface.panel"]).toBe("#FFFFFF");
    expect(theme.light["state.hover"]).toBeUndefined();
    expect(hexColor("#abc")).toBe("#AABBCC");
    expect(hexColor("#112233ff")).toBe("#112233");
    expect(hexColor(4)).toBeUndefined();
  });

  test("nothing blue is sent, in either appearance", () => {
    expect(isBlue("#2F6FED")).toBe(true);
    expect(isBlue("#0A0A0A")).toBe(false);
    for (const tokens of [LIGHT, DARK]) {
      const blue = colorsOf(editorTheme(tokens).theme).filter(([, c]) => isBlue(c));
      expect(blue).toEqual([]);
    }
  });

  test("the file for MOSS's own theme is the committed fixture craft-build checks with craft-theme", () => {
    expect(editorTheme(LIGHT).theme as unknown).toEqual(fixture("light"));
    expect(editorTheme(DARK).theme as unknown).toEqual(fixture("dark"));
  });
});
