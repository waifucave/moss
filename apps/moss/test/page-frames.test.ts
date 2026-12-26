// The documents of connectors' pages in MOSS's window (src/main/page-frames.ts).
import { expect, test } from "bun:test";
import { PAGE_FRAMES_MAX, PageFrames, type FrameLike } from "../src/main/page-frames";

const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example.com; connect-src https://api.example.com";
const window: FrameLike = { url: "moss-app://app/index.html", parent: null };

test("a page is served on an address of its own, with the engine's policy, until it is closed", async () => {
  const pages = new PageFrames(), src = pages.add({ html: "<p>chart</p>", csp: CSP }), r = pages.serve(src);
  expect(src).toMatch(/^moss-page:\/\/[0-9a-f]{24}\/$/);
  expect([r.status, await r.text(), r.headers.get("content-security-policy")]).toEqual([200, "<p>chart</p>", `${CSP}; frame-ancestors moss-app:`]);
  expect([pages.has(src), pages.has(`${src}other`), pages.has("https://example.com/")]).toEqual([true, false, false]);
  pages.drop(src);
  expect([pages.has(src), pages.serve(src).status]).toEqual([false, 404]);
});

test("a page's frame reaches the hosts it declared, and the window's own page reaches none", () => {
  const pages = new PageFrames(), frame: FrameLike = { url: pages.add({ html: "", csp: CSP }), parent: window };
  expect(["https://api.example.com/v1", "https://cdn.example.com/a.js", "https://other.example/", "http://api.example.com/"].map((u) => pages.allows(u, frame))).toEqual([true, true, false, false]);
  expect([pages.allows("https://api.example.com/v1", { url: "https://cdn.example.com/in", parent: frame }), pages.allows("https://api.example.com/v1", window), pages.allows("https://api.example.com/v1", null)]).toEqual([true, false, false]);
});

test("the oldest of too many open pages goes", () => {
  const pages = new PageFrames(), all = Array.from({ length: PAGE_FRAMES_MAX + 1 }, () => pages.add({ html: "", csp: CSP }));
  expect([pages.has(all[0]!), pages.has(all[1]!), pages.has(all.at(-1)!)]).toEqual([false, true, true]);
});
