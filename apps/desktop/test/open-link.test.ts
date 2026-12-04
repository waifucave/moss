// A part's link opened in the person's browser (ui/open-link.ts's openLinkFor, `moss:open-link`): an http or https address on
// the person's own press opens; another scheme, or no press, opens nothing. The browser is a stand-in.
import { describe, expect, test } from "bun:test";
import { linkTarget, openLinkFor } from "../src/main/ui/open-link";

describe("a part's link, opened in the person's browser", () => {
  test("an https address opens on a press", () => {
    const opened: string[] = [];
    expect(openLinkFor("https://github.com/winfsp/winfsp", () => true, (u) => opened.push(u))).toBe(true);
    expect(opened).toEqual(["https://github.com/winfsp/winfsp"]);
    expect(linkTarget("http://example.com/a")).toBe("http://example.com/a");
  });

  test("another scheme, or no address, is refused and nothing opens", () => {
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "moss://settings", "mailto:a@b.c", "not a link", "", 42, undefined]) {
      const opened: string[] = [];
      expect(openLinkFor(url, () => true, (u) => opened.push(u))).toBe(false);
      expect(opened).toEqual([]);
    }
  });

  test("without the person's press, nothing opens", () => {
    const opened: string[] = [];
    expect(openLinkFor("https://github.com/winfsp/winfsp", () => false, (u) => opened.push(u))).toBe(false);
    expect(opened).toEqual([]);
  });
});
