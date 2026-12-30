// The sealed pages' look lives in one module that the app's pages and the test layer both draw from. It moved out of the app's
// sealed-pages.ts without a change: these digests are those of the text as it stood there (taken from the file before the move).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { CUT_LOOK, PAGE_CSS, ROWS_STYLE, SIZE_SCRIPT, TITLED_STYLE, commandInOneLineHtml, commandLineHtml, commandLinesHtml, esc, sealedEscape, sealedPage, shellLinesHtml, tokenCss } from "../src/sealed-look";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the sealed pages' look", () => {
  test("the stylesheet and the field's size script are the app's, byte for byte", () => {
    // The page's root keeps one colour scheme, its frame's, and the look is the body's (sealed-scheme.test.ts); with the rules it had before, the text is what it was.
    const scheme = PAGE_CSS.slice(PAGE_CSS.indexOf("/* The root's own scheme is one word"), PAGE_CSS.indexOf(':root[data-scheme="dark"] { --seal-surface'));
    expect(scheme.split("\n")).toHaveLength(5);
    // The body keeps its words' margins inside its own height (apps/desktop/test/sealed-layout.test.ts); without that rule too, the text is what it was.
    const flow = PAGE_CSS.slice(PAGE_CSS.indexOf("  /* The words' own margins count"), PAGE_CSS.indexOf("}\n.text { margin: 0 }"));
    expect(flow.trimEnd().endsWith("display: flow-root;")).toBe(true);
    // A whole card page placed in MOSS Code's window is the inside of the card that holds it: three lines, for a page that says so of itself.
    const framed = PAGE_CSS.slice(PAGE_CSS.indexOf("/* Placed in MOSS Code's window"), PAGE_CSS.indexOf(".own-head { display: flex"));
    expect(framed.trimEnd().split("\n").slice(1).every((l) => l.startsWith(".seal-own[data-framed] "))).toBe(true);
    // A card ends at its answers: what a press is told stands in their row, and the line with a plugin's id that stood under them is gone.
    const foot = PAGE_CSS.slice(PAGE_CSS.indexOf("/* What a press is told stands beside the answers"), PAGE_CSS.indexOf(".own .review { margin"));
    expect(foot.trimEnd().split("\n").slice(1).every((l) => l.startsWith(".own-foot[data-row]"))).toBe(true);
    const before = PAGE_CSS.replace(foot, ".own .who { margin: 6px 0 0; font-size: 0.85em; color: var(--seal-muted) }\n").replace(framed, "").replace(flow, "").replace(scheme, ':root[data-scheme="dark"] { color-scheme: dark }\n:root[data-scheme="light"] { color-scheme: light }\n').replace("\n  color-scheme: light;\n", "\n  color-scheme: light dark;\n");
    expect(before.length).toBe(14748);
    expect(digest(before)).toBe("e49ab463c2d1aefe92fb9ea5d6b1632fc6c876eb63fe72cf451361c5f35b0ee9");
    // One rule came with the text size, for a screen where a point isn't whole pixels; everywhere else the text is what it was before it.
    const own = PAGE_CSS.slice(PAGE_CSS.indexOf("/* Where a point isn't a whole number"), PAGE_CSS.indexOf('[data-code="keyword"]'));
    expect(own.trimEnd().endsWith("@media not ((resolution: 1dppx) or (resolution: 2dppx) or (resolution: 3dppx)) { .codeblock { margin-inline-end: 1px } }")).toBe(true);
    expect(digest(before.replace(own, ""))).toBe("ef9d038f39ffb9f55f7d5cfc1f430e0aa82a92f03b34efef674322b39ca931c6");
    expect(SIZE_SCRIPT.length).toBe(389);
    expect(digest(SIZE_SCRIPT)).toBe("2bc73c78f491c1bd3c4760735aa2518421e4c9963109b772fd7401bf73589d36");
  });

  test("a page is its frame around the body: the card's tokens, the stylesheet, the size script", () => {
    const page = sealedPage({ cardId: "c", token: "t<1>", tokens: { "card.text": "#222222", "plugin.moss.scrim": "x" } }, "<p class=\"text\">words</p>", "seal-title", true, SIZE_SCRIPT);
    expect(page.startsWith('<!doctype html>\n<html lang="en" class="seal-title">')).toBe(true);
    expect(page).toContain("--moss-card-text: #222222;");
    expect(page).not.toContain("scrim");
    expect(page).toContain(`<style>${PAGE_CSS}</style>`);
    expect(page).toContain(`<script>${SIZE_SCRIPT}</script>`);
    expect(page).toContain('<body data-token="t&lt;1&gt;">\n<p class="text">words</p>\n</body>');
    expect(sealedPage({ cardId: "c", token: "t" }, "", "x")).not.toContain("<script>");
  });

  test("labelled rows start at the question's own edge; a list keeps the inset its marks stand in", () => {
    expect(ROWS_STYLE).toMatch(/dl\.rows \{[^}]*margin: 0; padding: 0 \}/);
    expect(PAGE_CSS).toContain(".list, .rows { margin: 0; padding-inline-start: 1.2em }");
  });

  test("rows, the question and the sentence look the same on every card: a quiet label, a value and a question in the text's colour, regular weight, one size", () => {
    expect(ROWS_STYLE).toContain("body:has(> dl.rows) { font-size: var(--moss-card-font-size, 14px); font-weight: 400; color: var(--moss-card-text, var(--seal-text)) }");
    expect(ROWS_STYLE).toContain("dl.rows dt { color: var(--moss-card-muted, var(--seal-muted)) }");
    expect(TITLED_STYLE).toContain(".seal-title body { font-size: var(--moss-card-font-size, 14px); font-weight: 400; color: var(--moss-card-text, var(--seal-text)) }");
    expect(TITLED_STYLE).not.toContain("seal-what");
  });

  test("a token that is not a plain value never lands, and a text is escaped once", () => {
    expect(tokenCss({ "card.text": "red; background: url(x)", "card.font.size": "8px" })).toBe("");
    expect(esc(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  });
});

describe("a command on a card", () => {
  const plain = (html: string) => html.replace(/<\/?span[^>]*>/g, "");
  test("its colours change no letter: without them the line is the escaped line", () => {
    for (const line of [
      "git push origin main --force-with-lease",
      `find ~/p -name '*.orig' -print0 | xargs -0 rm -v && echo "done: $HOME" # tidy`,
      `echo <img src=x> & cat "a&b"`,
      "rm \u3164-rf ~/x\u202e",
      "  if true; then ls; fi",
      "",
    ]) expect(plain(commandLineHtml(line))).toBe(esc(sealedEscape(line)));
  });
  test("the lines of one command are read together, and say the same letters as each alone", () => {
    const lines = ["git commit -m 'one", "", "<b>\u202etwo' && ls"];
    expect(commandLinesHtml(lines).map(plain)).toEqual(lines.map((l) => plain(commandLineHtml(l))));
    expect(commandLinesHtml(lines)[2]).toStartWith('<span data-code="string">&lt;b&gt;');
    // A shown command draws them the same: one row to a line, the prompt's mark on the first only.
    const rows = shellLinesHtml(lines);
    expect(rows.split('<div class="line">').length - 1).toBe(lines.length);
    for (const l of commandLinesHtml(lines)) expect(rows).toContain(`<span class="text">${l}</span>`);
    expect(rows.split(">$</span>").length - 1).toBe(1);
    expect(commandLinesHtml(["a\nb", "c"])).toEqual([commandLineHtml("a\nb"), commandLineHtml("c")]);
  });
  test("several lines on one: where a line ends is drawn, never a letter whose font a computer may have to fetch first", () => {
    const html = commandInOneLineHtml("cd app\nbun test");
    expect(html.match(/<svg /g)).toHaveLength(1);
    expect(html).toContain('aria-label="new line"');
    expect(plain(html.replace(/<svg.*?<\/svg>/g, "|"))).toBe("cd app|bun test");
    expect(commandInOneLineHtml("ls")).toBe(commandLineHtml("ls"));
    expect(html + CUT_LOOK).not.toMatch(/[\u2190-\u23ff]|\\2[13]/i);
  });

  test("a command's word, a string and a variable are told apart", () => {
    const html = commandLineHtml(`git commit -m "one" $NAME`);
    expect(html).toContain('<span data-code="call">git</span>');
    expect(html).toContain('<span data-code="string">&quot;one&quot;</span>');
    expect(html).toContain('<span data-code="type">$NAME</span>');
  });
  test("they are the conversation's own code colours, light and dark", () => {
    const themes = JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins/base-theme/tokens.resolved.json"), "utf8")) as Record<string, unknown>;
    const all = JSON.stringify(themes);
    for (const kind of ["keyword", "string", "number", "call", "type"]) {
      const used = [...new Set([...PAGE_CSS.matchAll(new RegExp(`--seal-code-${kind}: (#[0-9A-F]{6})`, "g"))].map((m) => m[1]))];
      expect(used).toEqual([...all.matchAll(new RegExp(`"plugin\\.moss\\.code\\.${kind}":"(#[0-9A-F]{6})"`, "g"))].map((m) => m[1]!));
    }
  });
});
