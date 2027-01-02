// A file's own page (window/SideStrip.tsx, FileView): the small preview at once, then the file itself; its sign when there is neither.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { FileLook, ShownFile } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { FileView } = await import("../src/window/SideStrip");
afterEach(cleanup);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

test("two same-named chat files keep separate editors across tab switches and release only the closed one", async () => {
  const { sample } = await import("./editor-sample");
  const { EditorDeck, Catalogue } = await import("../src/window/editor/Deck");
  const { sentFile, useFileTabs } = await import("../src/window/FileTabs");
  let tabs!: ReturnType<typeof useFileTabs>;
  const asked: number[] = [], closed: string[] = [];
  (window as unknown as { moss: unknown }).moss = {
    editorOpen: async (file: ShownFile) => { asked.push(file.seq!); return "moss-editor://document-" + file.seq + "/"; },
    editorClose: (src: string) => closed.push(src),
  };
  function Host() { tabs = useFileTabs(); return h(Catalogue.Provider, { value: sample }, h(EditorDeck, { tabs })); }
  const r = render(h(Host));
  const file = (seq: number) => sentFile("maple", { name: "Budget.xlsx", kind: "file", n: 1, seq });
  await act(async () => tabs.open(file(2)));
  const first = r.container.querySelector("iframe");
  expect(first).not.toBeNull();
  await act(async () => tabs.open(file(4)));
  expect(r.container.querySelectorAll("iframe")).toHaveLength(2);
  await act(async () => tabs.open(file(2)));
  expect(r.container.querySelector("section:not([hidden]) iframe")).toBe(first);
  expect(asked).toEqual([2, 4]);
  const confirm = window.confirm;
  try {
    await act(async () => tabs.held(file(2).key, true));
    expect(tabs.files.map(f => !!f.unsaved)).toEqual([true, false]);
    window.confirm = () => false;
    await act(async () => tabs.close(file(2).key));
    expect(closed).toEqual([]);
    window.confirm = () => true;
    await act(async () => tabs.close(file(2).key));
    // Its editor is told first; it goes once it says that it holds nothing any more.
    await act(async () => tabs.held(file(2).key, false));
    expect(closed).toEqual(["moss-editor://document-2/"]);
  } finally { window.confirm = confirm; }
  r.unmount();
  expect(closed).toEqual(["moss-editor://document-2/", "moss-editor://document-4/"]);
});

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

test("the file tab shows a sandboxed page and releases a late media address too", async () => {
  const closed: string[] = [];
  let finish = (_: FileLook): void => {};
  (window as unknown as { moss: unknown }).moss = {
    fileLook: async (file: ShownFile) => file.name.endsWith(".html") ? { page: "moss-page://sample/" } : new Promise<FileLook>((resolve) => { finish = resolve; }),
    pageClose: (src: string) => closed.push(src),
  };
  const tab = (name: string) => h(FileView, { key: name, bot: "luna", file: { name, kind: "file", seq: 1, n: 1 }, bare: true });
  const r = render(tab("Weekend.html"));
  await settle();
  expect(r.container.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
  r.rerender(tab("Film.mp4"));
  r.unmount();
  finish({ media: { url: "media", mediaType: "video/mp4" } });
  await settle();
  expect(closed).toEqual(["moss-page://sample/", "media"]);
});

test("a page's tab shows its source at one press and the page again at the next; a file that is no page has no such button", async () => {
  const { FilePage, sentFile } = await import("../src/window/FileTabs");
  (window as unknown as { moss: unknown }).moss = {
    fileLook: async (file: ShownFile) => file.name.endsWith(".html") ? { page: "moss-page://sample/", text: "<h1>Saturday</h1>" } : { text: "Tickets" },
    pageClose: () => {}, openShown: async () => ({ ok: true }),
  };
  const tab = (name: string) => { const open = sentFile("luna", { name, kind: "file", seq: 1, n: 1 }); return h(FilePage, { key: open.key, open }); };
  const r = render(tab("Weekend.html"));
  await settle();
  const button = () => r.getByRole("button", { name: "Source" });
  expect([button().getAttribute("aria-pressed"), r.container.querySelector("pre")]).toEqual(["false", null]);
  await act(async () => button().click());
  expect([button().getAttribute("aria-pressed"), r.container.querySelector("iframe"), r.container.querySelector("pre")?.textContent]).toEqual(["true", null, "<h1>Saturday</h1>"]);
  await act(async () => button().click());
  expect(r.container.querySelector("iframe")?.getAttribute("src")).toBe("moss-page://sample/");
  r.rerender(tab("List.md"));
  await settle();
  expect([r.container.querySelector("pre")?.textContent, r.queryByRole("button", { name: "Source" })]).toEqual(["Tickets", null]);
});

test("a GIF switches between its original and one still frame as reduced motion changes", async () => {
  const original = window.matchMedia.bind(window);
  const query = original("(prefers-reduced-motion: reduce)");
  let reduced = true;
  Object.defineProperty(query, "matches", { get: () => reduced });
  window.matchMedia = (q) => q.includes("reduced-motion") ? query : original(q);
  (window as unknown as { moss: unknown }).moss = { fileLook: async () => ({ media: { url: "sample.gif", mediaType: "image/gif" } }) };
  try {
    const r = render(h(FileView, { bot: "luna", file: { name: "Loop.gif", kind: "image", seq: 1, n: 1 }, bare: true }));
    await settle();
    expect(r.container.querySelector("img")).toBeNull();
    expect(r.getByRole("img", { name: "Loop.gif" }).tagName).toBe("CANVAS");
    await act(async () => { reduced = false; query.dispatchEvent(new Event("change")); });
    expect(r.container.querySelector("img")?.getAttribute("src")).toBe("sample.gif");
  } finally { window.matchMedia = original; }
});
