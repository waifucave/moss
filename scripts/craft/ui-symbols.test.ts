// The characters used as a control's picture: one drawing each, the interface's families only, and every editor whose
// patch installs the hook gets the generated module.
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import symbols from "../../vendor/craft/symbols.json" with { type: "json" };
import { patchDir, readPins, ROOT } from "./prepare";
import { rustContours } from "./ui-icons";
import { PRIVATE, symbolDrawings, symbolModule } from "./ui-symbols";
import { publishedBuild } from "./published-build";

test("each character has one drawing from the kit, and up, down, left and right point where they say", () => {
  const drawn = symbolDrawings();
  for (const [c, name] of [["▲", "chevron-up"], ["▼", "chevron-down"], ["◀", "chevron-left"], ["▶", "chevron-right"], ["⬆", "arrow-up"], ["⬇", "arrow-down"], ["✓", "check"], ["★", "star:filled"], ["☆", "star"]] as const) expect(drawn.get(c)).toBe(name);
  for (const name of drawn.values()) expect(rustContours(name, "")).toContain("&[(");
  expect(() => symbolDrawings({ check: ["✓"], star: ["✓"] })).toThrow("duplicate symbol");
  expect(() => symbolDrawings({ check: ["ok"] })).toThrow("Bad or duplicate");
});

test("letters, key names and a document's own families are left to their fonts", () => {
  const drawn = symbolDrawings();
  for (const c of ["A", "→", "⌘", "⇧", "×", "•"]) expect(drawn.has(c)).toBe(false);
  const rust = symbolModule();
  for (const family of symbols.families) expect(rust).toContain(JSON.stringify(family));
  expect(rust).not.toContain('"cell');
  expect(rust).toContain("FontFamily::Monospace => false");
  // A picker's character with U+FE0E is the font's: the hook takes one character, and only U+FE0F beside it.
  expect(rust).toContain("filter(|c| *c != '\\u{fe0f}')");
  expect(rust).toContain("with_priority(FontPriority::Highest)");
});

test("a private character has its own drawing, and the patches write only known ones", () => {
  const drawn = symbolDrawings();
  symbols.private.forEach((name, i) => expect(drawn.get(String.fromCodePoint(PRIVATE + i))).toBe(name));
  for (const id of Object.keys(readPins().editors)) for (const f of readdirSync(patchDir(id)))
    for (const m of readFileSync(join(patchDir(id), f), "utf8").matchAll(/\\u\{(f5[0-9a-f]{3})\}/g)) expect(drawn.has(String.fromCodePoint(parseInt(m[1]!, 16))), `${id}/${f} ${m[1]}`).toBe(true);
});

test("every editor MOSS builds installs the hook in its web shell", () => {
  for (const id of Object.keys(readPins().editors)) {
    const text = readdirSync(patchDir(id)).map((f) => readFileSync(join(patchDir(id), f), "utf8")).join("\n");
    expect(text, id).toContain("+mod moss_symbols;");
    expect(text, id).toMatch(/^\+\s+(crate::)?moss_symbols::install\(/m);
  }
});

test("the before pictures come from the file the plugin pins", () => {
  for (const id of ["gridcraft", "figcraft", "vectorcraft", "pdfcraft", "lightcraft", "wordcraft", "deckcraft", "filmcraft", "effectcraft"]) {
    const pin = publishedBuild(id);
    expect(pin.url).toStartWith("https://github.com/");
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
  }
  expect(() => publishedBuild("paintcraft")).toThrow("No plugin");
  expect(existsSync(join(ROOT, "vendor/craft/scenes.json"))).toBe(true);
});
