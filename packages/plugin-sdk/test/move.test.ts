// The page that moves a session lies over the whole window, in its own box, and is not drawn while a request waits there: nothing else of it is positioned.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("only the page's own ground is positioned", () => {
  const css = readFileSync(join(import.meta.dir, "..", "src", "ui", "move", "move.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  expect(rules.filter(([, , body]) => /position:|z-index:/.test(body!)).map(([, name]) => name!.trim())).toEqual([".cl-move"]);
});
