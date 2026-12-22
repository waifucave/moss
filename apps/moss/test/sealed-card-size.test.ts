// A card's own page reports its height to the window that holds it. Measured before its frame has a width it would read every word wrapped
// (3082 px on a cold start) and the frame, which only grows, kept that height: the page says nothing until it has a width, then says its real height.
import { describe, expect, test } from "bun:test";
import { ownCardPage } from "../src/main/sealed-pages";

describe("a card page's height report", () => {
  test("a card page measured before its frame has a width says nothing; the same page says its real height once it has one", () => {
    const line = (page: string) => page.slice(page.indexOf("const size = () =>"), page.indexOf("\n", page.indexOf("const size = () =>")));
    const said = (page: string, width: number, height: number) => {
      const sent: number[] = [];
      new Function("b", "window", "document", `${line(page)}; size();`)({ size: (h: number) => sent.push(h) }, { innerWidth: width }, { documentElement: { scrollHeight: height } });
      return sent;
    };
    const page = ownCardPage({ cardId: "card_x", token: "se_1", origin: "user", issuedAt: 0, expiresAt: null, options: [{ id: "approve", kind: "approve", label: "Approve" }], fields: {} } as never);
    expect(said(page, 0, 3082)).toEqual([]);
    expect(said(page, 8, 3082)).toEqual([]);
    expect(said(page, 560, 222.2)).toEqual([223]);
    expect(page).toContain("new ResizeObserver(size).observe(document.body)");
  });
});
