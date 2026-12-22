// MOSS Editor's look: the layer tokens (light, dark) become colour customizations and a few settings; neutral, MOSS's focus and fonts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COLOR_KEYS, LOOK_KEYS, NARROW_PANEL_PX, foldedAt, lookOf, machineSettings, parseSettings, schemeOf, themeId, type Tokens } from "../shared/look";

const light: Tokens = { appearance: "light", "state.hover.background": "#EFEFEF", "state.selected.background": "#DFDFDF", "focus.ring.color": "#0A0A0A", "color.canvas": "#F5F5F5", "color.surface": "#FFFFFF", "color.text": "#1F1F1F", "color.focus": "#0A0A0A", "color.accent.fill": "#0A0A0A", "color.accent.contrast": "#FFFFFF", "font.mono": "ui-monospace, Menlo, monospace" };
const dark: Tokens = { ...light, appearance: "dark", "state.hover.background": "#2A2A2A", "focus.ring.color": "#F2F2F2", "color.canvas": "#161616", "color.surface": "#1E1E1E", "color.text": "#EDEDED", "color.focus": "#EDEDED" };

type Scheme = "light" | "dark";
/** MOSS's own resolved tokens, light and dark (the base theme's file): every colour a string. */
const resolved = JSON.parse(readFileSync(join(import.meta.dir, "../../moss/plugins/base-theme/tokens.resolved.json"), "utf8")) as Record<Scheme, Record<string, string>>;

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

  test("the two built-in icon themes are independent defaults in either appearance", () => {
    for (const scheme of ["light", "dark"] as const) {
      const { settings } = lookOf({ appearance: scheme });
      expect(settings["workbench.productIconTheme"]).toBe("moss-controls");
      expect(settings["workbench.iconTheme"]).toBe("moss-files");
      for (const key of ["workbench.productIconTheme", "workbench.iconTheme"]) {
        const machine = machineSettings(settings, { [key]: null }, { [key]: "moss-old" });
        expect(Object.hasOwn(machine, key)).toBe(false);
        const other = key === "workbench.iconTheme" ? "workbench.productIconTheme" : "workbench.iconTheme";
        expect(machine[other]).toBe(settings[other]);
      }
    }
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
      const theirBlue = [
        "activityBar.activeBackground", "statusBarItem.prominentBackground", "inputOption.activeBackground", "button.hoverBackground", "list.highlightForeground",
        // Icons, info marks and links: the Restricted Mode banner's shield above all.
        "banner.iconForeground", "textLink.foreground", "textLink.activeForeground", "notificationsInfoIcon.foreground", "editorInfo.foreground", "problemsInfoIcon.foreground",
        "editorOverviewRuler.infoForeground", "symbolIcon.variableForeground", "extensionButton.prominentBackground", "progressBar.background", "focusBorder",
      ];
      expect(theirBlue.filter((key) => c[key] === undefined)).toEqual([]);
    }
    expect(bluish("#E4E6F1")).toBe(true);
    expect(bluish("#C1C4C9")).toBe(true);
    expect(bluish("#3D3D3D")).toBe(false);
  });

  test("marks with a meaning keep it in MOSS's colour; git's modified keeps the theme's; a focused row's line is soft; the light banner is a quiet notice", () => {
    const t = (s: Scheme, name: string): string | undefined => resolved[s][name];
    for (const s of ["light", "dark"] as const) {
      const c = lookOf({ ...resolved[s], appearance: s }).settings["workbench.colorCustomizations"] as Record<string, string>;
      expect(c["editorError.foreground"]).toBe(t(s, "color.danger"));
      expect(c["editorWarning.foreground"]).toBe(t(s, "color.attention"));
      expect(c["editorGutter.addedBackground"]).toBe(t(s, "color.diff.added"));
      expect(c["editorGutter.deletedBackground"]).toBe(t(s, "color.diff.removed"));
      expect(c["gitDecoration.addedResourceForeground"]).toBe(t(s, "color.diff.added"));
      expect(c["editorGutter.modifiedBackground"]).toBeUndefined();
      expect(c["gitDecoration.modifiedResourceForeground"]).toBeUndefined();
      // The selected file: no hard ring, the soft raised hairline; controls keep MOSS's focus ring.
      for (const key of ["list.focusOutline", "list.focusAndSelectionOutline", "list.inactiveFocusOutline"]) expect(c[key]).toBe(t(s, "color.hairline.raised"));
      expect(c["focusBorder"]).toBe(t(s, "focus.ring.color"));
      // The Restricted Mode banner: MOSS's raised surface and normal text in light; the dark theme's own in dark.
      expect(c["banner.background"]).toBe(s === "light" ? t(s, "color.raised") : undefined);
      expect(c["banner.foreground"]).toBe(s === "light" ? t(s, "color.text") : undefined);
      expect(c["banner.iconForeground"]).toBe(t(s, "color.text.secondary"));
    }
  });

  test("the editor's second side bar starts hidden and its chat is off", () => {
    expect(lookOf(light).settings).toMatchObject({ "workbench.secondarySideBar.defaultVisibility": "hidden", "chat.disableAIFeatures": true });
  });

  test("every key the look writes, with every token, is a look key the host half owns", () => {
    for (const scheme of ["light", "dark"] as const) {
      expect(Object.keys(lookOf({ ...resolved[scheme], appearance: scheme, "font.mono": "Menlo" }).settings).filter((k) => !LOOK_KEYS.includes(k))).toEqual([]);
      expect(Object.keys(lookOf({ ...resolved[scheme], appearance: scheme, "font.mono": "Menlo" }, true).settings).filter((k) => !LOOK_KEYS.includes(k))).toEqual([]);
    }
  });

  test("a narrow panel folds its bars whole: the primary side bar starts folded and the breadcrumbs are off; a wide one keeps them", () => {
    expect(foldedAt(460)).toBe(true);
    expect(foldedAt(NARROW_PANEL_PX)).toBe(false);
    expect(foldedAt(0)).toBe(false);
    const narrowLook = lookOf(light, true).settings;
    expect(narrowLook).toMatchObject({ "workbench.primarySideBar.defaultVisibility": "hidden", "breadcrumbs.enabled": false });
    const wideLook = lookOf(light).settings;
    expect(wideLook["workbench.primarySideBar.defaultVisibility"]).toBeUndefined();
    expect(wideLook["breadcrumbs.enabled"]).toBeUndefined();
    // Widening again takes the fold back out of the machine settings (the look's keys are replaced whole).
    const narrowed = machineSettings(narrowLook, {});
    expect(narrowed["workbench.primarySideBar.defaultVisibility"]).toBe("hidden");
    const widened = machineSettings(wideLook, {}, narrowed);
    expect(widened["workbench.primarySideBar.defaultVisibility"]).toBeUndefined();
    expect(widened["breadcrumbs.enabled"]).toBeUndefined();
  });
});

describe("MOSS's look is a default: the person's own settings win", () => {
  const look = lookOf({ ...resolved.light, appearance: "light", "font.mono": "Menlo" }).settings;
  const colors = look["workbench.colorCustomizations"] as Record<string, string>;

  test("with nothing set by the person, the machine settings hold the whole look, its colours scoped to MOSS's theme", () => {
    const m = machineSettings(look, {});
    expect(m["editor.minimap.enabled"]).toBe(false);
    expect(m["workbench.colorTheme"]).toBe("Default Light Modern");
    expect(m["editor.fontFamily"]).toBe("Menlo");
    expect(m["workbench.colorCustomizations"]).toEqual({ "[Light Modern][Default Light Modern]": colors });
    expect(Object.keys(m).sort()).toEqual(Object.keys(look).sort());
  });

  test("a key the person set is left out, so their value wins; a key they didn't set keeps MOSS's value", () => {
    const m = machineSettings(look, { "editor.minimap.enabled": true, "workbench.colorTheme": "Solarized Dark" });
    expect(Object.hasOwn(m, "editor.minimap.enabled")).toBe(false);
    expect(Object.hasOwn(m, "workbench.colorTheme")).toBe(false);
    expect(m["workbench.startupEditor"]).toBe("none");
    expect(m["editor.fontFamily"]).toBe("Menlo");
    // MOSS's colours stay scoped to MOSS's theme: the person's own theme is drawn in its own colours.
    expect(Object.keys(m["workbench.colorCustomizations"] as object)).toEqual(["[Light Modern][Default Light Modern]"]);
  });

  test("a colour the person customized, for every theme or for MOSS's, is theirs; MOSS's other colours stay", () => {
    const m = machineSettings(look, { "workbench.colorCustomizations": { "editor.background": "#123456", "[Light Modern]": { "sideBar.background": "#654321" }, "[Default Light Modern]": { "focusBorder": "#111111" } } });
    const scoped = (m["workbench.colorCustomizations"] as Record<string, Record<string, string>>)["[Light Modern][Default Light Modern]"]!;
    expect(scoped["editor.background"]).toBeUndefined();
    expect(scoped["sideBar.background"]).toBeUndefined();
    expect(scoped["focusBorder"]).toBeUndefined();
    expect(scoped["activityBar.background"]).toBe(colors["activityBar.background"]!);
  });

  test("the machine settings' old look keys are replaced and every other key there is kept", () => {
    const m = machineSettings(look, { "editor.minimap.enabled": true }, { "editor.minimap.enabled": false, "workbench.colorCustomizations": { "editor.background": "#000000" }, "remote.someMachineSetting": 3 });
    expect(Object.hasOwn(m, "editor.minimap.enabled")).toBe(false);
    expect(m["remote.someMachineSetting"]).toBe(3);
    expect(m["workbench.colorCustomizations"]).toEqual({ "[Light Modern][Default Light Modern]": colors });
  });

  test("a built-in theme's old name is read as its id now (the editor's own migration): MOSS's scope names both", () => {
    expect(themeId("Default Dark Modern")).toBe("Dark Modern");
    expect(themeId("Default Light+")).toBe("Light+");
    expect(themeId("Solarized Dark")).toBe("Solarized Dark");
    const dark = machineSettings(lookOf({ ...resolved.dark, appearance: "dark" }).settings, {});
    expect(Object.keys(dark["workbench.colorCustomizations"] as object)).toEqual(["[Dark Modern][Default Dark Modern]"]);
  });

  test("the person's settings file reads as the editor reads it: comments, trailing commas, an empty file; a broken one is no answer", () => {
    expect(parseSettings(`// mine\n{\n  "editor.minimap.enabled": true, // on\n  /* the theme */ "workbench.colorTheme": "a // not a comment",\n  "x": [1, 2,],\n}\n`)).toEqual({ "editor.minimap.enabled": true, "workbench.colorTheme": "a // not a comment", x: [1, 2] });
    expect(parseSettings('{ "a": "quote \\" , }" }')).toEqual({ a: 'quote " , }' });
    expect(parseSettings("")).toEqual({});
    expect(parseSettings('{ "editor.minimap.enabled": tru')).toBeUndefined();
    expect(parseSettings("[1]")).toBeUndefined();
    expect(parseSettings('{ "a": 1 /* open')).toBeUndefined();
  });
});
