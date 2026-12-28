// MOSS's thin scroll bars (scroll-bars.ts): one rule, on where the OS draws classic bars (Linux, Windows) and never on macOS, held word
// for word by every stylesheet that carries it, and by the sealed pages when main turns them on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { PAGE_CSS, sealedPage, SYSTEM_BAR_CSS } from "../src/sealed-look";
import { THIN_BARS_ATTRIBUTE, THIN_BAR_INKS, THIN_BAR_PX, markThinBars, thinBarsCss, thinBarsInPage, thinBarsOn } from "../src/scroll-bars";

const repo = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

/** Every stylesheet that holds the rule, with the text colour its thumb is mixed from. */
const SHEETS: readonly [string, keyof typeof THIN_BAR_INKS][] = [
  ["apps/desktop/src/layer/layer.css", "layer"],
  ["apps/desktop/src/core/root.css", "layer"],
  ["apps/moss/src/window/window.css", "moss"],
  ["plugins/moss/plugins/shell/gallery/theme.css", "gallery"],
];

describe("MOSS's thin scroll bars", () => {
  test("on every OS but macOS, by Node's name and by a page's navigator.platform", () => {
    expect(thinBarsOn("darwin")).toBe(false);
    for (const p of ["linux", "win32", "freebsd"]) expect(thinBarsOn(p)).toBe(true);
    expect(thinBarsInPage("MacIntel")).toBe(false);
    for (const p of ["Linux x86_64", "Linux aarch64", "Win32"]) expect(thinBarsInPage(p)).toBe(true);
  });

  test("a page's boot marks its root only off macOS", () => {
    const marks = (platform: string) => {
      const set: [string, string][] = [];
      markThinBars({ setAttribute: (n, v) => void set.push([n, v]) }, platform);
      return set;
    };
    expect(marks("MacIntel")).toEqual([]);
    expect(marks("Linux x86_64")).toEqual([[THIN_BARS_ATTRIBUTE, "thin"]]);
  });

  test("the rule: thin, no arrow buttons, a clear track, a thumb from the page's text colour that is stronger under the pointer and dragged", () => {
    const css = thinBarsCss("var(--ink)");
    expect(css).toContain(`::-webkit-scrollbar { width: ${THIN_BAR_PX}px; height: ${THIN_BAR_PX}px; background: transparent; }`);
    expect(css).toContain("::-webkit-scrollbar-button { display: none; width: 0; height: 0; }");
    expect(css).toMatch(/::-webkit-scrollbar-track, [^{]*::-webkit-scrollbar-corner \{ background: transparent; \}/);
    const share = (pseudo: string) => Number(new RegExp(`\\*${pseudo.replace(/[:-]/g, (c) => `\\${c}`)} \\{[^}]*var\\(--ink\\) (\\d+)%`).exec(css)?.[1]);
    expect(share("::-webkit-scrollbar-thumb")).toBeLessThan(share("::-webkit-scrollbar-thumb:hover"));
    expect(share("::-webkit-scrollbar-thumb:hover")).toBeLessThan(share("::-webkit-scrollbar-thumb:active"));
    // Zero specificity, gated on the root's mark, the root element itself included (a viewport's bar takes the root's or the body's style).
    for (const line of css.split("\n")) for (const sel of line.slice(0, line.indexOf("{")).split(",")) expect(sel.trim()).toMatch(/^:where\(:root\[data-moss-bars="thin"\]\)( \*)?::-webkit-scrollbar/);
    // Never the standard pair: where either is set Chromium ignores the rule above for that element.
    expect(css).not.toMatch(/scrollbar-(width|color)/);
  });

  test("its colours are the page's own text colour, never the accent or the focus colour (they follow the OS's, blue on Windows)", () => {
    for (const ink of Object.values(THIN_BAR_INKS)) {
      expect(ink).not.toMatch(/accent|focus|primary|#|rgb|hsl/i);
      expect(ink).toMatch(/text/);
    }
  });

  for (const [path, ink] of SHEETS) {
    test(`${path} holds the rule word for word (thinBarsCss(THIN_BAR_INKS.${ink}))`, () => {
      const sheet = read(path);
      expect(sheet).toContain(thinBarsCss(THIN_BAR_INKS[ink]));
      // Once, and no other scroll bar rule beside it that could take its place.
      const count = (text: string) => text.split("::-webkit-scrollbar").length - 1;
      expect(count(sheet)).toBe(count(thinBarsCss(THIN_BAR_INKS[ink])));
      expect(sheet).not.toMatch(/scrollbar-(width|color)/);
    });
  }

  test("a sealed page carries the mark and the rule only when main turns them on; off, it is byte for byte what it was", () => {
    const input = { cardId: "c", token: "t" };
    const off = sealedPage(input, "<p>x</p>", "seal-title", true, "");
    expect(off).not.toContain(THIN_BARS_ATTRIBUTE);
    expect(sealedPage({ ...input, bars: false }, "<p>x</p>", "seal-title", true, "")).toBe(off);
    const on = sealedPage({ ...input, bars: true }, "<p>x</p>", "seal-title", true, "");
    expect(on.startsWith(`<!doctype html>\n<html lang="en" class="seal-title" ${THIN_BARS_ATTRIBUTE}="thin">`)).toBe(true);
    expect(on).toContain(`<style>${PAGE_CSS}</style>\n<style>${thinBarsCss(THIN_BAR_INKS.sealed)}</style>`);
    // Without them the system's own bar has the card's ink on a clear track, whatever look its frame declares; never both.
    expect(off).toContain(`<style>${SYSTEM_BAR_CSS}</style>`);
    expect(on).not.toContain("scrollbar-color");
    // The buttons' and the own card's pages keep their bars hidden (`scrollbar-width: none`, which the thin rule never overrides).
    expect(PAGE_CSS).toContain(".seal-approve, .seal-deny { overflow: hidden; scrollbar-width: none }");
    expect(PAGE_CSS).toContain(".seal-own { scrollbar-width: none; overflow-x: hidden }");
  });
});
