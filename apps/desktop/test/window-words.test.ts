import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { LocaleSchema, placeholdersOf } from "@waifucave/moss-plugin-sdk";
import type { LocaleValue } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS } from "../src/main/ui/core-strings";

const root = join(import.meta.dir, "../../..");
const plugins = join(root, "plugins/moss/plugins");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const read = (file: string) => LocaleSchema.parse(json(file));
const params = (v: LocaleValue) =>
  [...new Set((typeof v === "string" ? [v] : Object.values(v)).flatMap(placeholdersOf))].sort();

test("shipped tables have all the English keys and keep the values in each sentence", () => {
  const keys = new Set<string>();
  const check = (en: Readonly<Record<string, LocaleValue>>, ja: Readonly<Record<string, LocaleValue>>) => {
    expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      expect(k.startsWith("moss.") && !keys.has(k)).toBe(true);
      keys.add(k);
      const word = ja[k]!;
      expect({ k, params: params(word) }).toEqual({ k, params: params(v) });
      expect(typeof word === "string" ? word.length > 0 : word.other.length > 0).toBe(true);
    }
  };
  check(CORE_STRINGS.en!, CORE_STRINGS.ja!);
  for (const path of ["apps/moss/src/window", "packages/app-release/src"]) {
    check(read(join(root, path, "locales/en.json")).strings, read(join(root, path, "locales/ja.json")).strings);
  }
  for (const path of new Bun.Glob("*/locales/en.json").scanSync({ cwd: plugins })) {
    const name = path.split(/[\\/]/)[0]!;
    const folder = join(plugins, name);
    const entries = json(join(folder, "moss.json")).contributes.locales;
    for (const lang of ["en", "ja"]) expect(entries).toContainEqual({ lang, file: `locales/${lang}.json` });
    const en = read(join(folder, "locales/en.json")), ja = read(join(folder, "locales/ja.json"));
    expect([en.lang, ja.lang]).toEqual(["en", "ja"]);
    check(en.strings, ja.strings);
  }
  expect(keys.has("moss.settings.chooseLanguage")).toBe(true);
});

// Check the UI source, never model instructions, example screens or test data.
// Follow the displayed branches of a conditional, not the value it compares.
const textProps = new Set(["aria-label", "aria-description", "aria-valuetext", "title", "placeholder", "alt", "label", "detail", "description", "help", "closeLabel", "backLabel", "tooltip", "emptyText"]);
const fixed = new Set(["Ctrl", "Ctrl+", "Esc", "esc", "MOSS Code", "© OpenStreetMap contributors", "~/Private", "#rrggbb"]);
function hardCoded(path: string, raw: string): string[] {
  const source = ts.createSourceFile(path, raw, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  function visible(n: ts.Node): void {
    if (ts.isJsxExpression(n)) { if (n.expression) visible(n.expression); return; }
    if (ts.isParenthesizedExpression(n)) return visible(n.expression);
    if (ts.isConditionalExpression(n)) { visible(n.whenTrue); visible(n.whenFalse); return; }
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(n.operatorToken.kind)) return visible(n.right);
    if (ts.isTemplateExpression(n)) {
      const words = [n.head.text, ...n.templateSpans.map(s => s.literal.text)].join(" ");
      if (/[a-zA-Z]{2}/.test(words)) hits.push(`${path}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${words}`);
      return;
    }
    if (!ts.isJsxText(n) && !ts.isStringLiteralLike(n)) return;
    const value = n.text.trim();
    if (/[a-zA-Z]{2}/.test(value) && !fixed.has(value) && !/^https?:\/\//.test(value)) {
      hits.push(`${path}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${value}`);
    }
  }
  function visit(n: ts.Node) {
    if (ts.isJsxText(n) || (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent))) visible(n);
    if (ts.isJsxAttribute(n) && n.initializer && textProps.has(n.name.getText())) visible(n.initializer);
    if (ts.isPropertyAssignment(n) && textProps.has(n.name.getText())) {
      const owner = n.parent.parent;
      // OpenUI component descriptions are instructions supplied to the model.
      const schema = n.name.getText() === "description" && ts.isCallExpression(owner) && owner.expression.getText() === "defineComponent";
      if (!schema) visible(n.initializer);
    }
    ts.forEachChild(n, visit);
  }
  visit(source);
  return hits;
}

test("a new literal in a control, its tooltip or its accessible name is reported", () => {
  expect(hardCoded("example.tsx", '<button title="Open" aria-label={yes ? "Save" : t(key)}>Close</button>')).toHaveLength(3);
  expect(hardCoded("example.tsx", '<button title={`Open ${name}`}>{t(key)}</button>')).toHaveLength(1);
  const hits: string[] = [];
  const folders = ["apps/moss/src/window", ...readdirSync(plugins, { withFileTypes: true })
    .filter(d => d.isDirectory()).map(d => `plugins/moss/plugins/${d.name}/client`)];
  for (const folder of folders) {
    const cwd = join(root, folder);
    if (!ts.sys.directoryExists(cwd)) continue;
    for (const path of new Bun.Glob("**/*.{tsx,ts}").scanSync({ cwd })) {
      if (path === "MenuPreview.tsx") continue; // drawing samples for the picture probe
      const raw = readFileSync(join(cwd, path), "utf8");
      if (!path.endsWith(".tsx") && !/\b(?:title|label|help|detail|description):/.test(raw)) continue;
      hits.push(...hardCoded(join(folder, path), raw));
    }
  }
  expect(hits).toEqual([]);
});
