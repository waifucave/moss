// The layers over a scrolling list (docs/brand.md, "Layers over a scrolling list"): the top bar's backing is the content plane's token at 85%
// over a heavy blur, so what scrolls under it is a soft patch and no line of it can be read, and a pinned card's edge is a fade in the same plane's token.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { THEME_FILE } from "../scripts/resolve";

const theme = JSON.parse(readFileSync(THEME_FILE, "utf8")) as { tokens: Record<string, string>; dark: { tokens: Record<string, string> } };
const light = theme.tokens;
const dark = { ...theme.tokens, ...theme.dark.tokens };

describe("the bar's backing", () => {
  for (const [name, set] of [["light", light], ["dark", dark]] as const) {
    test(`${name}: the content plane (color.surface) at about 85%: what lies under comes through at a seventh`, () => {
      const tint = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(set["plugin.moss.bar.tint"] ?? "");
      expect(tint, "plugin.moss.bar.tint is #rrggbbaa").not.toBeNull();
      expect(`#${tint![1]}`.toLowerCase()).toBe(set["color.surface"]!.toLowerCase());
      expect(Math.abs(parseInt(tint![2]!, 16) / 255 - 0.85)).toBeLessThan(0.02);
    });
    test(`${name}: the bar's words read 4.5:1 over the brightest and the darkest thing that can lie under it`, () => {
      const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const lum = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i]!, 0);
      for (const under of [0, 255]) {
        const ground = lum(rgb(set["color.surface"]!).map((v) => v * 0.85 + under * 0.15));
        for (const ink of ["color.text", "color.text.secondary", "state.selected.text"]) {
          const l = lum(rgb(set[ink]!));
          expect((Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05), `${ink} over ${under}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
    test(`${name}: the blur is at least 20px`, () => {
      expect(Number.parseInt(set["plugin.moss.bar.blur"] ?? "0", 10)).toBeGreaterThanOrEqual(20);
    });
  }
});

describe("the conversation's stack of waiting cards", () => {
  const css = readFileSync(join(import.meta.dir, "../../conversation/client/styles.css"), "utf8");
  const rule = (selector: string): string => {
    const at = css.indexOf(`\n${selector} {`);
    return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
  };
  test("the fade over it is a shadow in the surface token, its ground and the band over its first card are the surface token, from tokens only", () => {
    const r = rule(".cl-conv__stack");
    expect(r).toMatch(/box-shadow: [^;]*var\(--moss-color-surface\)/);
    expect(r).toContain("background: var(--moss-color-surface)");
    expect(r).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb/);
  });
  test("its height has a maximum, and a card's words scroll between its title row and its buttons", () => {
    expect(rule(".cl-conv__stack")).toMatch(/max-height: calc\(100cqh /);
    expect(rule(".cl-conv__unit[data-pending] .cl-conv-approval__body")).toContain("overflow-y: auto");
  });
});
