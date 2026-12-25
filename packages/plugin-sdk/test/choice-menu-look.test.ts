// The menu of choices as measured in the look reference: one size of words in every menu, whatever rule a window has for its buttons.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dir, "../src/ui/choice-menu/choice-menu.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string) => { const at = css.indexOf(`\n${selector} {`); return at < 0 ? "" : css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)); };

test("a menu's names are 14, what stands beside and under them 13, a tag 11 in a pill of 18", () => {
  expect(rule(".cl-menu__words")).toContain("font-size: var(--moss-font-size-control)");
  for (const quiet of [".cl-menu__detail", ".cl-menu__value"]) expect(rule(quiet)).toContain("font-size: var(--moss-font-size-label)");
  expect(rule(".cl-menu__tag")).toContain("font-size: var(--moss-plugin-moss-size-meta, 11px)");
  expect(rule(".cl-menu__tag")).toContain("line-height: 18px");
});

test("a line between two parts of a menu has 4 over and under it", () => {
  expect(rule(".cl-menu__section + .cl-menu__section")).toContain("margin-top: 4px");
  expect(rule(".cl-menu__section + .cl-menu__section::before")).toContain("margin: 0 10px 4px");
});

test("the row whose own menu is open is half as strong as the one under the pointer", () => {
  expect(rule('.cl-menu__item[aria-expanded="true"]:not(:hover, :focus-visible)')).toContain("7.5%");
});

test("a row with nothing at its end keeps no room for it, so a menu is as wide as its words", () => {
  expect(rule(".cl-menu__end:empty")).toContain("display: none");
});

test("a menu's keys name the Windows font that has their signs, so none has to be looked for", () => {
  expect(css).toMatch(/\n\.cl-menu__end \{[^}]*font-family: var\(--moss-font-sans[^;]*"Segoe UI Symbol";/);
});
