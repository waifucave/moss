// The same rule as the MOSS app's card page (apps/moss/test/sealed-card-size.test.ts): no height report while the frame has no width.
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
    // Placed in MOSS Code's window it says its own height to the part that holds it, and none to a window.
    const told: unknown[] = [], toWindow: number[] = [];
    new Function("b", "window", "document", `${line(page)}; size();`)({ size: (h: number) => toWindow.push(h) }, { innerWidth: 438, parent: { postMessage: (m: unknown) => told.push(m) } }, { querySelector: () => ({ getBoundingClientRect: () => ({ height: 580.4 }) }) });
    expect([told, toWindow]).toEqual([[{ mossSealedSize: { height: 581 } }], []]);
    expect(page).toContain("new ResizeObserver(size).observe(document.body)");
  });
});
