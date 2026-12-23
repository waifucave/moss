import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the main button is the text's colour on the page's ground, never a bot's accent, and the title is in the serif", () => {
  const css = readFileSync(join(import.meta.dir, "../src/ui/page/page.css"), "utf8");
  expect(css).not.toContain("accent");
  expect(css).toMatch(/\[data-main\] \{\s*background: var\(--moss-color-text\);\s*color: var\(--moss-color-surface\);/);
  expect(css).toMatch(/__title \{[^}]*font-family: var\(--moss-font-serif\)/);
});
