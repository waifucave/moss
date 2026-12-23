import { expect, test } from "bun:test";
import { CODE_FONT, CODE_THEMES, codeLookTokens } from "../src/code-look";

const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

test("every colour reads on a code block, light and dark, a changed line's wash included", () => {
  const low = Object.entries(CODE_THEMES).flatMap(([id, t]) => Object.entries(t.colours ?? {}).flatMap(([part, [light, dark]]) => [
    ...["#FFFFFF", "#F4F4F4", "#E6F4EA"].map((on) => [id, part, on, ratio(light, on)] as const), ...["#1A1A1A", "#262626", "#1D3324"].map((on) => [id, part, on, ratio(dark, on)] as const),
  ])).filter(([, , , r]) => r < 4.5);
  expect(low).toEqual([]);
});

test("the theme's own look sets nothing; a pick sets the five colours, a font goes before the app's own", () => {
  expect([codeLookTokens({}, false, () => "x"), codeLookTokens({ codeTheme: "theme", codeFont: "" }, true, () => "x")]).toEqual([{}, {}]);
  expect(Object.keys(codeLookTokens({ codeTheme: "warm" }, true, () => "x"))).toHaveLength(5);
  expect(new Set(Object.values(codeLookTokens({ codeTheme: "plain" }, true, () => "#EEEEEE")))).toEqual(new Set(["#EEEEEE"]));
  expect(codeLookTokens({ codeFont: "Fira Code" }, false, () => "x")["font.mono"]).toStartWith('"Fira Code", ui-monospace');
  expect(["Fira Code", "Iosevka-Term", "", 'a"; b', "x{", "url(x)"].map((f) => CODE_FONT.test(f))).toEqual([true, true, true, false, false, false]);
});
