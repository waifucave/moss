import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { LocaleSchema, placeholdersOf } from "@waifucave/moss-plugin-sdk";
import type { LocaleValue } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS } from "../src/main/ui/core-strings";

const root = join(import.meta.dir, "../../..");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const read = (file: string) => LocaleSchema.parse(json(file));
const params = (v: LocaleValue) =>
  [...new Set((typeof v === "string" ? [v] : Object.values(v)).flatMap(placeholdersOf))].sort();

function pluginFolders() {
  const result: string[] = [];
  for (const dir of ["plugins/moss/plugins", "plugins"]) {
    for (const d of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (d.isDirectory() && ts.sys.fileExists(join(root, dir, d.name, "moss.json"))) result.push(join(dir, d.name));
    }
  }
  return result;
}

const tables = [
  { scope: "moss", en: CORE_STRINGS.en!, ja: CORE_STRINGS.ja! },
  ...["apps/moss/src/window", "packages/app-release/src"].map(folder => ({
    scope: "moss",
    en: read(join(root, folder, "locales/en.json")).strings,
    ja: read(join(root, folder, "locales/ja.json")).strings,
  })),
];
const clients = pluginFolders();
for (const plugin of clients) {
  const dir = join(root, plugin);
  if (!ts.sys.fileExists(join(dir, "locales/en.json"))) continue;
  const manifest = json(join(dir, "moss.json"));
  const en = read(join(dir, "locales/en.json")), ja = read(join(dir, "locales/ja.json"));
  tables.push({ scope: plugin.startsWith(join("plugins", "moss", "plugins")) ? "moss" : manifest.id, en: en.strings, ja: ja.strings });
}
const known = new Set(tables.flatMap(t => Object.keys(t.en)));

test("shipped tables have all the English keys and keep the values in each sentence", () => {
  const keys = new Set<string>();
  for (const { scope, en, ja } of tables) {
    expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
    for (const [k, v] of Object.entries(en)) {
      expect(k.startsWith(scope + ".") && !keys.has(k), k).toBe(true);
      keys.add(k);
      const word = ja[k]!;
      expect({ k, params: params(word) }).toEqual({ k, params: params(v) });
      expect(typeof word === "string" ? word.length > 0 : word.other.length > 0).toBe(true);
    }
  }
  for (const plugin of clients) {
    const dir = join(root, plugin);
    const entries = json(join(dir, "moss.json")).contributes?.locales;
    if (entries === undefined && !ts.sys.fileExists(join(dir, "locales/en.json"))) continue;
    for (const lang of ["en", "ja"]) {
      expect(entries, plugin).toContainEqual({ lang, file: `locales/${lang}.json` });
      expect(read(join(dir, "locales", lang + ".json")).lang).toBe(lang);
    }
  }
  expect(keys.has("moss.settings.chooseLanguage")).toBe(true);
});

// Check the UI source, never model instructions, example screens or test data.
// Follow the displayed branches of a conditional, not the value it compares.
const textProps = new Set(["aria-label", "aria-description", "aria-valuetext", "title", "placeholder", "alt", "label", "detail", "description", "help", "closeLabel", "backLabel", "tooltip", "emptyText"]);
// Printed key names, application names, required map attribution and input examples keep their spelling.
const fixed = new Set(["Ctrl", "Ctrl+", "Esc", "esc", "MOSS Code", "MOSS", "© OpenStreetMap contributors", "~/Private", "#rrggbb"]);
const properNames: Record<string, readonly string[]> = {
  // Sample session and environment names in the shard placement preview.
  "packages/plugin-sdk/src/ui/shards/ShardCreator.tsx": ["Garden", "Field notes", "First light", "· Studio"],
  // These names must agree with the model's outfit marks and its server's manifest.
  "plugins/alpha/client/outfits.ts": ["Lilac dress", "Navy uniform", "Yellow raincoat"],
  "plugins/alpha/client/controls.tsx": ["Alpha"], // The bot's name on its toolbar.
};
function hardCoded(path: string, raw: string): string[] {
  const source = ts.createSourceFile(path, raw, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const names = properNames[path.replaceAll("\\", "/")] ?? [];
  function visible(n: ts.Node): void {
    if (ts.isJsxExpression(n)) { if (n.expression) visible(n.expression); return; }
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) return visible(n.expression);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { visible(n.left); visible(n.right); return; }
    if (ts.isConditionalExpression(n)) { visible(n.whenTrue); visible(n.whenFalse); return; }
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(n.operatorToken.kind)) return visible(n.right);
    if (ts.isTemplateExpression(n)) {
      const words = [n.head.text, ...n.templateSpans.map(s => s.literal.text)].join(" ");
      if (/[a-zA-Z]{2}/.test(words)) hits.push(`${path}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${words}`);
      return;
    }
    if (!ts.isJsxText(n) && !ts.isStringLiteralLike(n)) return;
    const value = n.text.trim();
    if (/[a-zA-Z]{2}/.test(value) && !fixed.has(value) && !names.includes(value) && !/^https?:\/\//.test(value)) {
      hits.push(`${path}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${value}`);
    }
  }
  function visit(n: ts.Node) {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ["windowText", "kitText", "roomText", "editorText", "viewText", "t"].includes(n.expression.text)) {
      const arg = n.arguments[0];
      if (arg && ts.isStringLiteralLike(arg) && /^(?:moss|whiteboard|alpha|preview)\./.test(arg.text) && !known.has(arg.text)) {
        hits.push(`${path}:${source.getLineAndCharacterOfPosition(arg.getStart()).line + 1} missing key ${arg.text}`);
      }
    }
    if (ts.isJsxElement(n) && ["style", "script"].includes(n.openingElement.tagName.getText())) return; // CSS and source code
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)
        && ["textContent", "innerText", "title", "placeholder", "alt", "ariaLabel"].includes(n.left.name.text)) visible(n.right);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "setAttribute") {
      const [attr, value] = n.arguments;
      if (attr && value && ts.isStringLiteral(attr) && textProps.has(attr.text)) visible(value);
    }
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
  expect(hardCoded("example.ts", 'node.textContent = "Check your files"; node.setAttribute("aria-label", "Upload");')).toHaveLength(2);
  expect(hardCoded("example.tsx", '<button onClick={() => ask("Ask the bot")}>{enabled ? words.yes : words.no}</button>')).toEqual([]);
  expect(hardCoded("example.tsx", '<p>{windowText("moss.absent.phrase")}</p>')).toHaveLength(1);
  const folders = ["apps/moss/src/window", "apps/desktop/src/core", "apps/desktop/src/layer", "packages/plugin-sdk/src/ui",
    ...clients.map(folder => join(folder, "client"))];
  for (const folder of folders) {
    const cwd = join(root, folder);
    if (!ts.sys.directoryExists(cwd)) continue;
    for (const path of new Bun.Glob("**/*.{tsx,ts}").scanSync({ cwd })) {
      // The menu preview contains example document content for the picture probe only.
      if (path === "MenuPreview.tsx" && folder === "apps/moss/src/window") continue;
      const raw = readFileSync(join(cwd, path), "utf8");
      hits.push(...hardCoded(join(folder, path), raw));
    }
  }
  expect(hits).toEqual([]);
});
