// Every frame the apps make has a name for a screen reader, in the person's words. It is never a `title`: that comes up as a tooltip
// wherever the pointer rests in the frame, which for the window's own frame is everywhere.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");

/** The files of the apps, the SDK and the plugins that ship. */
function sources(): string[] {
  const found = ["apps/*/src", "packages/plugin-sdk/src", "plugins/*/client", "plugins/*/src", "plugins/*/plugins/*/client", "plugins/*/plugins/*/src"]
    .flatMap((dir) => [...new Bun.Glob(`${dir}/**/*.{ts,tsx,js,mjs,html}`).scanSync({ cwd: ROOT, onlyFiles: true })]);
  // Windows names them with backslashes.
  return [...new Set(found.map((f) => f.replaceAll("\\", "/")))].filter((f) => !/node_modules|\/dist\/|\/tests?\/|\/gallery\/|\.min\./.test(f)).sort();
}

/** The `<iframe …>` tags of a text, each to its own end (a `>` inside braces or quotes is not one). */
function frameTags(text: string): string[] {
  const out: string[] = [];
  for (let at = text.indexOf("<iframe"); at >= 0; at = text.indexOf("<iframe", at + 1)) {
    let depth = 0, end = at;
    for (; end < text.length; end++) {
      const c = text[end];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    out.push(text.slice(at, end + 1));
  }
  return out;
}

const code = (text: string) => text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");

describe("the frames the apps make", () => {
  const files = sources().map((file) => ({ file, text: code(readFileSync(join(ROOT, file), "utf8")) }));

  test("a frame written as a tag has a name of its own and no title", () => {
    const tags = files.flatMap(({ file, text }) => frameTags(text).map((tag) => ({ file, tag })));
    expect(new Set(tags.map((t) => t.file)).size).toBeGreaterThanOrEqual(4);
    expect(tags.filter(({ tag }) => /\stitle=/.test(tag))).toEqual([]);
    expect(tags.filter(({ tag }) => !/\saria-(label|hidden)=/.test(tag))).toEqual([]);
  });

  test("a frame made by a script is named the same way, and nothing gives one a title", () => {
    const made = files.filter(({ text }) => /createElement\((["'`])iframe\1\)/.test(text));
    expect(made.map((m) => m.file)).toContain("apps/desktop/src/core/root.ts");
    expect(made.filter(({ text }) => !/\.setAttribute\("aria-label"/.test(text)).map((m) => m.file)).toEqual([]);
    expect(made.filter(({ text }) => /\b(frame|iframe)\.title\s*=|\b(frame|iframe)\.setAttribute\("title"/.test(text)).map((m) => m.file)).toEqual([]);
  });

  test("no name is an internal one: a part's address in the app never reaches a label", () => {
    const labels = files.flatMap(({ file, text }) => [...frameTags(text), ...text.split("\n").filter((l) => /frame\.setAttribute\("aria-label"/.test(l))].map((l) => ({ file, l })));
    expect(labels.filter(({ l }) => /aria-label[^\n]*(\.ref\b|entryId|pluginId|\$\{name\})/.test(l))).toEqual([]);
  });
});
