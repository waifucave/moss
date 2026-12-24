// What the engine reads of a page the person points at (packages/core/src/browser/point-page.ts), in a document of the test's own.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { BrowserPageReading as PageReading, BrowserPartWords as PartWords } from "@waifucave/moss-protocol";
import { readPage } from "../../../packages/core/src/browser/point-page";

const registered = typeof document === "undefined";
beforeAll(() => { if (registered) GlobalRegistrator.register(); });
afterAll(async () => { if (registered) await GlobalRegistrator.unregister(); });

describe("what is read of a page", () => {
  const rect = (el: Element, x: number, y: number, width: number, height: number) => { el.getBoundingClientRect = () => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) }) as DOMRect; };
  let real: typeof document.elementFromPoint;
  beforeAll(() => { real = document.elementFromPoint; });
  afterEach(() => { document.body.innerHTML = ""; document.elementFromPoint = real; });

  test("its parts by kind and name, never a field's value, and nothing that is hidden or lies under something else", () => {
    document.body.innerHTML = `<main id="top"><h1>Prices</h1><button>Sign up</button><input aria-label="Card number" value="4242 4242"><p style="visibility:hidden">Hidden</p><p id="under">Under</p><div id="over">A dialog</div></main>`;
    const at = (s: string) => document.querySelector(s)!;
    rect(at("main"), 0, 0, 600, 400); rect(at("h1"), 10, 10, 200, 40); rect(at("button"), 10, 60, 100, 30); rect(at("input"), 10, 100, 200, 30);
    rect(at("p"), 10, 140, 100, 20); rect(at("#under"), 300, 200, 100, 40); rect(at("#over"), 280, 180, 200, 100);
    document.elementFromPoint = (x: number, y: number) => (x >= 280 && y >= 180 ? at("#over") : at("main"));
    const read = readPage(null, 100, 4_000, 60) as PageReading;
    expect(read.parts.map((p) => [p.kind, p.name])).toEqual([["section", ""], ["heading", "Prices"], ["button", "Sign up"], ["field", "Card number"], ["part", "A dialog"]]);
    expect(JSON.stringify(read)).not.toContain("4242");
    expect(readPage(2, 100, 4_000, 60)).toEqual({ words: "Sign up", place: "main#top > button" });
    // The field says nothing: what is typed in it is the person's.
    expect((readPage(3, 100, 4_000, 60) as PartWords).words).toBe("");
    expect(readPage({ x: 0, y: 0, width: 260, height: 150 }, 100, 4_000, 60)).toEqual({ words: "Prices\nSign up", place: "main#top > h1" });
  });
});
