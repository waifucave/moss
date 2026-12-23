// A tab's site icon on the wire: optional, a base64 data: URL of an image type, at most 16 KB. An older peer's view
// without it reads as before.
import { describe, expect, test } from "bun:test";
import { BROWSER_METHODS, TAB_ICON_MAX, TabView, isTabIcon } from "../src/browser";

const view = { id: "tab_1", computer: "Studio", owner: { kind: "bot", bot: "alpha" }, partition: "persist:bot-alpha", url: "https://example.com/", title: "Example Domain", place: "headless", viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false } as const;

describe("TabView.icon", () => {
  test("a view without an icon reads as before; with one, it keeps it", () => {
    expect(TabView.parse(view)).not.toHaveProperty("icon");
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    expect(TabView.parse({ ...view, icon }).icon).toBe(icon);
  });

  test("only an image's data: URL within the cap", () => {
    for (const ok of ["data:image/png;base64,iVBORw0KGgo=", "data:image/svg+xml;base64,PHN2Zy8+", "data:image/x-icon;base64,AAABAA==", "data:image/vnd.microsoft.icon;base64,AAABAA==", "data:image/webp;base64,UklGRg==", "data:image/gif;base64,R0lGOA==", "data:image/jpeg;base64,/9j/"]) {
      expect(isTabIcon(ok)).toBe(true);
    }
    for (const bad of ["https://example.com/favicon.ico", "data:text/html;base64,PGI+", "data:image/svg+xml,<svg onload=x>", "data:image/png;base64,", "data:image/png;base64,ab cd", "javascript:alert(1)", `data:image/png;base64,${"A".repeat(TAB_ICON_MAX)}`]) {
      expect(isTabIcon(bad)).toBe(false);
      expect(TabView.safeParse({ ...view, icon: bad }).success).toBe(false);
    }
  });

  test("the app's report carries it", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const p = BROWSER_METHODS.browserReport.params.parse({ events: [{ kind: "changed", tab: { ...view, icon } }] });
    expect(p.events[0]).toMatchObject({ tab: { icon } });
  });
});

describe("TabView.failed", () => {
  test("a view of a page that loaded has none; one that didn't says why, and the app's report carries it", () => {
    expect(TabView.parse(view)).not.toHaveProperty("failed");
    const p = BROWSER_METHODS.browserReport.params.parse({ events: [{ kind: "changed", tab: { ...view, failed: "ERR_CONNECTION_REFUSED" } }] });
    expect(p.events[0]).toMatchObject({ tab: { failed: "ERR_CONNECTION_REFUSED" } });
  });
});
