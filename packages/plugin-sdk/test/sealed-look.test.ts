// The sealed pages' look lives in one module that the app's pages and the test layer both draw from. It moved out of the app's
// sealed-pages.ts without a change: these digests are those of the text as it stood there (taken from the file before the move).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { PAGE_CSS, SIZE_SCRIPT, commandLineHtml, commandLinesHtml, esc, sealedEscape, sealedPage, tokenCss } from "../src/sealed-look";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the sealed pages' look", () => {
  test("the stylesheet and the field's size script are the app's, byte for byte", () => {
    expect(PAGE_CSS.length).toBe(12281);
    expect(digest(PAGE_CSS)).toBe("c3431a997f81ae364d06cdcc9043de32e44e2152135f12188c60b16549849de2");
    expect(SIZE_SCRIPT.length).toBe(334);
    expect(digest(SIZE_SCRIPT)).toBe("50df9e7ff0db51c60c0de523e24d57a3037add3b68ca7010751acebabf7580d8");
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
    expect(commandLinesHtml(["a\nb", "c"])).toEqual([commandLineHtml("a\nb"), commandLineHtml("c")]);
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
