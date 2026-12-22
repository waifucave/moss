// The sealed pages' look lives in one module that the app's pages and the test layer both draw from. It moved out of the app's
// sealed-pages.ts without a change: these digests are those of the text as it stood there (taken from the file before the move).
import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { PAGE_CSS, SIZE_SCRIPT, esc, sealedPage, tokenCss } from "../src/sealed-look";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

describe("the sealed pages' look", () => {
  test("the stylesheet and the field's size script are the app's, byte for byte", () => {
    expect(PAGE_CSS.length).toBe(11095);
    expect(digest(PAGE_CSS)).toBe("b4b3a9dea925e7f8964f1f3d44c402bc0ff764e6ffccc5186468207f5241c7eb");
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
