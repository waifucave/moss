// A file's own page (window/SideStrip.tsx, FileView): the small preview at once, then the file itself; its sign when there is neither.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { ShownFile } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { FileView } = await import("../src/window/SideStrip");
afterEach(cleanup);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

test("the page of a sent file asks for the whole of it by its place; the strip's small view doesn't", async () => {
  const asked: ShownFile[] = [];
  let come = (_: { picture?: string; text?: string }): void => {};
  (window as unknown as { moss: unknown }).moss = { fileLook: (f: ShownFile) => { asked.push(f); return new Promise((ok) => { come = ok; }); } };
  const file = { name: "Scan.pdf", kind: "file" as const, n: 1, seq: 7, preview: "data:small" };
  const small = render(h(FileView, { bot: "luna", file }));
  await settle();
  expect(asked).toEqual([]);
  small.unmount();
  const page = render(h(FileView, { bot: "luna", file, bare: true }));
  await settle();
  expect([asked, page.container.querySelector("img")?.getAttribute("src")]).toEqual([[{ bot: "luna", name: "Scan.pdf", kind: "file", n: 1, seq: 7 }], "data:small"]);
  await act(async () => { come({ picture: "data:whole" }); });
  expect(page.container.querySelector("img")?.getAttribute("src")).toBe("data:whole");
});

test("a text is there to read, and a file nothing is known of shows its sign", async () => {
  (window as unknown as { moss: unknown }).moss = { fileLook: async (f: ShownFile) => (f.name === "List.md" ? { text: "Tickets" } : {}) };
  const text = render(h(FileView, { bot: "luna", file: { name: "List.md", kind: "file", n: 1, seq: 7 }, bare: true }));
  await settle();
  expect(text.container.querySelector("pre")?.textContent).toBe("Tickets");
  const zip = render(h(FileView, { bot: "luna", file: { name: "Photos.zip", kind: "file", n: 1, seq: 7 }, bare: true }));
  await settle();
  expect(zip.container.textContent).toContain("ZIPOpen it to see it in its own app.");
});
