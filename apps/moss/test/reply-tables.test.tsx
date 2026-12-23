// A table in a bot's answer (replyTables.ts): how it is read, its columns, one that is still being written, and that it stays a
// table for whoever copies it or has it read out. The cases are the ones the phones are read against (bubble-cases.json).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { MarkdownText } = await import("../../../plugins/moss/plugins/conversation/client/Markdown");
const { replyPieces } = await import("../src/window/conversation/replyPieces");
const { wholeTable } = await import("../src/window/conversation/replyTables");

const cases = JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins/conversation/bubble-cases.json"), "utf8")) as {
  tables: { name: string; text: string; head: string[]; rows: string[][]; align: string[] }[];
  writing: { text: string; words: string; head: string[] | null; rows: string[][] }[];
};
const PIECES = [replyPieces];

/** The answer as it is drawn: each bubble's words, and its tables. */
function drawn(text: string) {
  const r = render(h(MarkdownText, { text: wholeTable(text), rehypePlugins: PIECES }));
  r.container.querySelectorAll("[data-link-host]").forEach((host) => host.remove());
  const cells = (row: Element) => [...row.children].map((c) => c.textContent!.trim());
  const tables = [...r.container.querySelectorAll<HTMLElement>(".bubble--table")].map((bubble) => ({
    head: cells(bubble.querySelector("thead tr")!), rows: [...bubble.querySelectorAll("tbody tr")].map(cells),
    align: [...bubble.querySelectorAll<HTMLElement>("thead th")].map((th) => th.hasAttribute("data-number") || th.style.textAlign === "right" ? "end" : th.style.textAlign || "start"),
  }));
  const words = [...r.container.querySelectorAll(".bubble:not(.bubble--table)")].map((b) => b.textContent!.trim());
  const html = r.container.innerHTML;
  r.unmount();
  return { words, tables, html };
}

describe("a table in a bot's answer", () => {
  for (const c of cases.tables) test(c.name, () => expect(drawn(c.text).tables).toEqual([{ head: c.head, rows: c.rows, align: c.align }]));

  for (const c of cases.writing) {
    test(`being written: ${JSON.stringify(c.text.slice(-14))}`, () => {
      const { words, tables } = drawn(c.text);
      expect(words.join("\n")).toBe(c.words);
      expect(tables.map(({ head, rows }) => ({ head, rows }))).toEqual(c.head === null ? [] : [{ head: c.head, rows: c.rows }]);
    });
  }

  test("letter by letter, its bars and dashes are never seen and the words above it stay as they are", () => {
    const lead = "Three trains go there.\n\nAll of them are direct:\n\n";
    const text = `${lead}| Train | Leaves | Price |\n|:------|---:|---|\n| **Early** | 8:05 | €24 |\n| Late | 12:05 | €19 |`;
    for (let n = lead.length; n <= text.length; n++) {
      const { words, tables } = drawn(text.slice(0, n));
      expect(words).toEqual(["Three trains go there.", "All of them are direct:"]);
      expect(tables.length).toBeLessThanOrEqual(1);
      expect(JSON.stringify(tables)).not.toMatch(/\||--/);
    }
  });

  test("what is no table, and one in code, stays as it was written", () => {
    for (const text of ["Say `a | b`.", "| one line |\n\nand more", "```\n| a | b |", "```\n| a | b |\n|---|---|\n```", "a\n---", "x | y", ""]) expect(wholeTable(text)).toBe(text);
  });

  test("it is a table to a screen reader and to whoever pastes it: heads for its columns, and the first cell for its row", () => {
    const { html } = drawn(cases.tables[0]!.text);
    expect(html).toContain("<table>");
    expect(html.match(/<th scope="col"/g)).toHaveLength(3);
    expect(html.match(/role="rowheader"/g)).toHaveLength(2);
  });

  test("a column of words keeps room for its longest word and for a long text, a number's none of its own", () => {
    const long = "a sentence that would be a tower of very short lines if its column were as narrow as its longest word allows it to be, and nobody reads those";
    const { html } = drawn(`| Name | Note | Size |\n|---|---|---|\n| Internationalisation | ${long} | 4 |`);
    expect([...html.matchAll(/<th[^>]*style="min-width: calc\(([\d.]+) /g)].map((m) => Number(m[1]))).toEqual([20, long.length / 5].map((n) => Number(n.toFixed(1))));
    expect(html).toMatch(/<td data-number="">4</);
  });
});

describe("its look", () => {
  const css = readFileSync(join(import.meta.dir, "../src/window/parts.css"), "utf8"), theme = readFileSync(join(import.meta.dir, "../src/window/window.css"), "utf8");
  test("the heads hold 4.5 to 1 on the bubble's grey, light and dark", () => {
    const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0.05);
    const values = (name: string) => [...theme.matchAll(new RegExp(`^ +--${name}: (#[0-9A-F]{6});`, "gm"))].map((m) => m[1]!);
    const [muted, ground] = [values("muted"), values("bot-bg")];
    expect(ground).toHaveLength(2);
    ground.forEach((g, i) => {
      const [a, b] = [light(muted[i]!), light(g)];
      expect(Math.max(a, b) / Math.min(a, b)).toBeGreaterThanOrEqual(4.5);
    });
  });
  test("it moves inside its own bubble and never moves the conversation", () => {
    expect(css).toMatch(/\.bubble--bot\.bubble--table \{[^}]*max-width: 100%;[^}]*overflow: clip;/);
    expect(css).toMatch(/:is\(\.cl-conv-md__table, \.cl-conv-ui__table\) \{[^}]*overflow-x: auto;/);
  });
});
