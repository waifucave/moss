// MOSS's glass (the owner, 2026-11-22): the top bars look as MOSS Code's do. The strip of bots is the iPhone's plain ground. Three things
// are held here: the window asks for a material only where there is one (a real visible macOS window), the page's styles
// go see-through only when the page was told it has one, and the tint and the blur are MOSS Code's numbers (the base
// theme's sidebar and the SDK catalog's blur), which MOSS's own token block must never drift from.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tokenInfo } from "@waifucave/moss-plugin-sdk";
import { CLEAR_BACKING, materialOf, materialOptions, titleBar } from "../src/main/window-plan";

const here = import.meta.dir;
const css = readFileSync(join(here, "..", "src", "window", "window.css"), "utf8");
const material = readFileSync(join(here, "../../../packages/plugin-sdk/src/ui/ultra-thin-material.css"), "utf8");
const pages = readFileSync(join(here, "..", "src", "window", "pages.css"), "utf8");

/** The value of a custom property in the light block (`:root {`) or the dark one (the `prefers-color-scheme: dark` block). */
function token(scheme: "light" | "dark", name: string): string | undefined {
  const dark = css.indexOf("@media (prefers-color-scheme: dark)");
  const block = scheme === "light" ? css.slice(css.indexOf(":root {"), dark) : css.slice(dark, css.indexOf("* { box-sizing"));
  return new RegExp(`${name}:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}
/** The same colour as a lower-case `#rrggbbaa`, however it is written. */
const norm = (v: string | undefined): string | undefined => (v === undefined ? undefined : v.toLowerCase());

describe("the window's material", () => {
  test("native buttons keep the bar's height and colours, and Wayland keeps the compositor's frame", () => {
    const base = { wayland: false, material: "none", dark: false } as const;
    for (const platform of ["win32", "linux"] as const) {
      expect(titleBar({ ...base, platform })).toEqual({ titleBarStyle: "hidden", titleBarOverlay: { height: 44, color: token("light", "--list-bg"), symbolColor: "#111111" } });
      expect(titleBar({ ...base, platform, dark: true }).titleBarOverlay).toEqual({ height: 44, color: token("dark", "--list-bg"), symbolColor: "#F2F2F2" });
    }
    const windows = { ...base, platform: "win32", material: "acrylic" } as const;
    expect(titleBar(windows).titleBarOverlay).toMatchObject({ color: "#00000000" });
    expect(titleBar({ ...windows, contrast: { solid: "#000000", symbol: "#FFFF00" } }).titleBarOverlay).toEqual({ height: 44, color: "#000000", symbolColor: "#FFFF00" });
    expect(titleBar({ ...base, platform: "linux", wayland: true })).toEqual({ frame: true });
    expect(titleBar({ ...base, platform: "darwin" })).toEqual({ titleBarStyle: "hiddenInset", trafficLightPosition: { x: 9, y: 13 } });
  });
  const real = { platform: "darwin" as const, headless: false, offscreen: false };
  test("only a visible macOS or supported Windows window has one", () => {
    expect(materialOf(real)).toBe("vibrancy");
    expect(materialOf({ ...real, headless: true })).toBe("none");
    expect(materialOf({ ...real, offscreen: true })).toBe("none");
    expect(materialOf({ ...real, headless: true, offscreen: true })).toBe("none");
    // A missing build is not evidence that acrylic is available.
    const windows = { ...real, platform: "win32" as const, release: "10.0.22621" };
    expect(materialOf(windows)).toBe("acrylic");
    expect(materialOf({ ...windows, release: "10.0.22000" })).toBe("none");
    expect(materialOf({ ...windows, offscreen: true })).toBe("none");
    expect(materialOf({ ...windows, headless: true })).toBe("none");
    expect(materialOptions("acrylic", "#FFFFFF")).toEqual({ backgroundColor: CLEAR_BACKING, backgroundMaterial: "acrylic" });
    expect(materialOf({ ...real, platform: "win32" })).toBe("none");
    expect(materialOf({ ...real, platform: "linux" })).toBe("none");
  });
  test("it asks for MOSS Code's material and a clear backing; without one, today's solid colour", () => {
    expect(materialOptions("vibrancy", "#FFFFFF")).toEqual({ backgroundColor: CLEAR_BACKING, vibrancy: "sidebar", visualEffectState: "followWindow" });
    expect(CLEAR_BACKING).toBe("#00000000");
    expect(materialOptions("none", "#121212")).toEqual({ backgroundColor: "#121212" });
    expect("vibrancy" in materialOptions("none", "#121212")).toBe(false);
  });
});

describe("the glass blur is MOSS Code's, one source of numbers", () => {
  test("the blur is the catalog's title bar blur", () => {
    expect(token("light", "--glass-blur")).toBe(String(tokenInfo("titlebar.blur")!.default));
  });
  test("the bars float over the column and back themselves with the content plane at a high alpha under a heavy blur, so a line scrolled under one is not readable", () => {
    const rule = /\.conversation__head, \.page__head, \.panel__head \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("position: absolute");
    expect(rule).toContain("--cl-tint: var(--bar-tint)");
    expect(rule).toContain("--cl-radius: var(--bar-blur)");
    expect(rule).toContain("background: var(--cl-material-fill)");
    expect(rule).toContain("backdrop-filter: var(--cl-material-filter)");
    expect(material).toContain("--cl-material-fill: var(--cl-title-fill, var(--cl-tint))");
    expect(material).toContain("blur(var(--cl-bar-softness, var(--cl-radius)))");
    for (const scheme of ["light", "dark"] as const) {
      const tint = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(token(scheme, "--bar-tint") ?? "");
      expect(tint, `${scheme} bar tint`).not.toBeNull();
      // The plane the bar floats over (`--bg`), at 90% or more.
      expect(tint![1]!.toLowerCase()).toBe((token(scheme, "--bg") ?? "").replace("#", "").toLowerCase());
      expect(parseInt(tint![2]!, 16) / 255).toBeGreaterThanOrEqual(0.9);
    }
    expect(Number.parseInt(token("light", "--bar-blur") ?? "0", 10)).toBeGreaterThanOrEqual(20);
  });
});

describe("the page goes see-through only where it has a material", () => {
  test("nothing under the columns paints, and each brings its own solid ground: the strip's and the page's are the iPhone's", () => {
    expect(css).toMatch(/:root\[data-translucent\] body \{ background: transparent; \}/);
    expect(css).toMatch(/\.list \{[^}]*background: var\(--list-bg\)/);
    expect(css).toMatch(/\.middle \{[^}]*background: var\(--bg\)/);
    expect(css).toMatch(/\.panel \{[^}]*background: var\(--panel-bg\)/);
    const theme = readFileSync(join(here, "../../ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/Theme.swift"), "utf8");
    const pair = (name: string) => new RegExp(`static let ${name} = .*?\\.dark \\? UIColor\\(white: ([\\d.]+), alpha: ([\\d.]+)\\) : UIColor\\(white: ([\\d.]+), alpha: ([\\d.]+)\\)`).exec(theme)!.slice(1).map(Number);
    const [dark, , light] = pair("drawer");
    const grey = (white: number) => `#${Math.round(white * 255).toString(16).padStart(2, "0").repeat(3)}`.toUpperCase();
    expect([token("light", "--list-bg"), token("dark", "--list-bg")]).toEqual([grey(light!), grey(dark!)]);
    const rim = pair("drawerRim");
    expect(token("light", "--page-rim")).toBe(`rgba(0, 0, 0, ${rim[3]!.toFixed(2)})`);
    expect(token("dark", "--page-rim")).toBe(`rgba(255, 255, 255, ${rim[1]!.toFixed(2)})`);
    expect([token("light", "--bg"), token("dark", "--bg")]).toEqual(["#FFFFFF", "#000000"]);
  });
  test("the chosen bot's bar wears the card palette's colours, value for value", () => {
    const palette = readFileSync(join(here, "../../../plugins/moss/plugins/conversation/client/styles.css"), "utf8");
    const names = [...palette.matchAll(/\.cl-conv-ui\[data-accent="([a-z]+)"\],\n[^{]+\{\n\s*--cl-conv-ui-accent: (light-dark\([^)]+\));/g)];
    expect(names.length).toBe(11);
    for (const [, name, value] of names) expect([name, token("light", `--bot-${name}`)]).toEqual([name, value]);
  });
  test("no colour is written outside the token block: the glass rules use tokens only", () => {
    const outside = css.slice(css.indexOf("* { box-sizing")) + pages;
    expect(outside.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});

describe("drawn without graphics (the preload's data-opaque) a blur lets the sharp page through", () => {
  test("so every surface that blurs what is under it has a ground of its own then, and no blur", () => {
    const parts = readFileSync(join(here, "..", "src", "window", "parts.css"), "utf8");
    const opaque = [...css.matchAll(/:root\[data-opaque\] ([^{]+)\{([^}]*)\}/g)].filter((m) => m[2]!.includes("backdrop-filter: none")).map((m) => m[1]!).join(" ");
    for (const surface of [".conversation__head", ".page__head", ".panel__head", ".conversation__capsule", ".round-button", ".jump", ".composer__box)", ".composer__box[data-asking]::before", ".soft-edge > i", ".thread__ground", ".held__bar", ".held__menu"]) expect(opaque).toContain(surface);
    // A new one that blurs is seen here: these are all there are in the parts' sheet.
    const blurs = [...parts.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^}]*backdrop-filter: blur/g)].map((m) => m[1]!.trim());
    expect(blurs).toEqual([".thread__ground", ".held__bar, .held__menu"]);
  });
});

describe("nothing is born hidden under a bar", () => {
  test("the scrolling areas start below the bar (their top padding holds it), unless a card waits", () => {
    expect(css).toMatch(/\.messages \{[^}]*padding: calc\(var\(--under\) \+ 18px\) 22px 28px/);
    expect(css).toMatch(/\.page__body \{[^}]*padding: calc\(var\(--under\) \+ 18px\) 22px 28px/);
    expect(pages).toMatch(/\.ma2-settings__nav \{[^}]*padding: calc\(var\(--under\) \+ 14px\)/);
    expect(css).toMatch(/--under: var\(--bar-h\)/);
    expect(css).toMatch(/\.conversation:has\(\.card\), \.page:has\(\.card\) \{ --under: 0px; \}/);
  });
  test("while a card waits the bar is docked in the column's flow: nothing may lie over a sealed card's frame", () => {
    expect(css).toMatch(/\.conversation:has\(\.card\) > \.conversation__head, \.page:has\(\.card\) > \.page__head \{ position: static; z-index: auto; flex: none; background: none; -webkit-backdrop-filter: none; backdrop-filter: none; \}/);
    expect(css).toMatch(/\.conversation:has\(\.card\), \.page:has\(\.card\) \{ position: static; \}/);
    // The floating rule is the only one that puts a bar over its column.
    expect([...css.matchAll(/position: absolute; top: 0; left: 0; right: 0/g)].length).toBe(1);
  });
  test("the bars are as tall as the room the columns keep for them", () => {
    expect(css).toMatch(/\.conversation__head, \.page__head \{[^}]*height: var\(--bar-h\)/);
    expect(css).toMatch(/\.panel__head \{[^}]*height: var\(--bar-h\)/);
    expect(css).toMatch(/\.panel \{[^}]*padding-top: var\(--bar-h\)/);
  });
  test("the bars still drag the window and their buttons still press", () => {
    expect(css).toMatch(/\.conversation__head, \.page__head \{[^}]*-webkit-app-region: drag/);
    expect(css).toMatch(/\.panel__head \{[^}]*-webkit-app-region: drag/);
    expect(css).toContain(".conversation__head > *, .page__head > * { -webkit-app-region: no-drag; }");
    expect(css).toContain(".panel__head > * { -webkit-app-region: no-drag; }");
  });
});

describe("links", () => {
  test("a link is drawn in the text colour with an underline, in light and dark, never blue", () => {
    for (const scheme of ["light", "dark"] as const) expect(token(scheme, "--link")).toBe("var(--text)");
    expect(css).not.toMatch(/#0B63C5|#6CAEFF/i);
    expect(/^a \{[^}]*color: var\(--link\);[^}]*text-decoration: underline;/m.test(css)).toBe(true);
  });
});
