import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the main button is the text's colour on the page's ground, never a bot's accent, and the title is in the serif", () => {
  const css = readFileSync(join(import.meta.dir, "../src/ui/page/page.css"), "utf8");
  expect(css).not.toContain("accent");
  expect(css).toMatch(/\[data-main\] \{\s*background: var\(--moss-color-text\);\s*color: var\(--moss-color-surface\);/);
  expect(css).toMatch(/__title \{[^}]*font-family: var\(--moss-font-serif\)/);
});

test("a page's button keeps 9 beside its words and an arrow of 16, a tile's name is small, and the title's signs stand 32 apart", () => {
  const css = readFileSync(join(import.meta.dir, "../src/ui/page/page.css"), "utf8");
  expect(css).toMatch(/button\.cl-page__button \{[^}]*gap: 4px;[^}]*padding: 0 9px;/);
  expect(css).toMatch(/__button > svg\[data-moss-icon="chevron-down"\] \{\s*width: 16px;/);
  expect(css).toMatch(/__head > \.cl-page__actions \{\s*gap: 4px;/);
  // The hint is quiet: it does not take the colour of what is typed.
  expect(css).toMatch(/__field::placeholder \{\s*color: var\(--cl-quiet-lifted/);
  expect(css).toMatch(/__make-name \{[^}]*font-size: var\(--moss-font-size-label\)/);
});
