// The speak button under a reply is drawn like the copy button beside it: the muted text colour of the base theme, in light and
// dark, never an accent or a blue. (Its picture is an `<img>`, so the colour lives in the SVG; it follows the appearance by
// `prefers-color-scheme`, which the app sets from the Theme choice.)
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const svg = readFileSync(join(root, "assets", "speak.svg"), "utf8");
const theme = JSON.parse(readFileSync(join(root, "..", "base-theme", "theme.json"), "utf8")) as { tokens: Record<string, string>; dark: { tokens?: Record<string, string> } & Record<string, unknown> };
const darkTokens = (theme.dark.tokens ?? theme.dark) as Record<string, string>;

const hue = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max - min; // chroma: a neutral grey has none.
};

describe("the speak icon", () => {
  test("is the muted text colour in light, as the copy button is", () => {
    const light = /<style>\s*path\{stroke:(#[0-9A-Fa-f]{6})\}/.exec(svg)?.[1];
    expect(light?.toUpperCase()).toBe(theme.tokens["color.text.muted"]!.toUpperCase());
  });
  test("is the muted text colour in dark", () => {
    const dark = /prefers-color-scheme:dark\)\{path\{stroke:(#[0-9A-Fa-f]{6})\}/.exec(svg)?.[1];
    expect(dark?.toUpperCase()).toBe(darkTokens["color.text.muted"]!.toUpperCase());
  });
  test("draws no blue or violet: every colour in it is a neutral grey", () => {
    const colours = [...svg.matchAll(/#[0-9A-Fa-f]{6}/g)].map((m) => m[0]);
    expect(colours.length).toBe(2);
    for (const c of colours) expect(hue(c)).toBe(0);
  });
});
