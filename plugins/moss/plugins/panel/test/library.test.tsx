import { fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AGAIN, LibraryEntry } from "../client/library/entry";
import { sizeOf, when } from "../client/library/strings";
import { useEffect, useState } from "react";
import type { LibraryItem } from "../client/library/types";

// Unmount while the page still owns its clock, also after a failed assertion.
afterEach(() => {
  try { cleanup(); } finally { jest.useRealTimers(); }
});

const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

const item = (n: number, name: string, more: Partial<LibraryItem> = {}): LibraryItem => ({ id: `o.s${n}.${name}`, name, kind: "document", at: 10_000 - n, session: `s${n}`, title: `Session ${n}`, computer: "Studio", ...more });
const ALL = [item(1, "plan.md"), item(2, "tree.png", { kind: "picture" }), item(3, "film.mp4", { kind: "video", computer: "Laptop", off: true })];

/** A plugin's viewer, as the catalog says one behaves. */
function Viewer({ props: p }: { props: { id: string; name: string; piece?: { id: string; at: number; dataBase64: string; next?: number }; onNeed(id: string, ask: number, at: number): void } }) {
  const [got, setGot] = useState("");
  useEffect(() => { setGot(""); p.onNeed(p.id, 1, 0); }, [p.id]);
  useEffect(() => { if (p.piece !== undefined) { setGot((g) => g + atob(p.piece!.dataBase64)); p.onNeed(p.id, 1, p.piece.next ?? -1); } }, [p.piece?.at, p.piece?.id]);
  return <p data-viewer="">{`${p.name} ${got}`}</p>;
}

/** The conversation's Markdown, as a stand-in. */
const Reader = ({ props: p }: { props: { text: string; small?: boolean } }) => <p data-reader={p.small === true ? "small" : "whole"}>{p.text}</p>;

/** The files whose copies an editor let go. */
const gone: string[] = [];
/** An editor: a press changes the document, another saves it, first asking where, and one gives its file another name. */
function Editor({ props: p }: { props: { id: string; path?: string; save?: number; closing?: boolean; place?: { ask: number; path?: string }; onPlace(id: string, ask: number, ext: string): void; onState(id: string, s: { dirty: boolean; saved?: number; kept?: boolean }): void; onRenamed(id: string, path: string): void } }) {
  const at = p.path ?? p.place?.path;
  // Save, pressed outside: through once the page has answered where, saved if it had a place.
  useEffect(() => { if (p.save !== undefined) { if (at === undefined) p.onPlace(p.id, 100 + p.save, "xlsx"); else p.onState(p.id, { dirty: false, saved: p.save }); } }, [p.save]);
  useEffect(() => { if (p.save !== undefined && p.place?.ask === 100 + p.save) p.onState(p.id, { dirty: p.place.path === undefined, saved: p.save }); }, [p.place?.ask]);
  useEffect(() => { if (p.place?.ask === 7 && p.place.path !== undefined) p.onState(p.id, { dirty: false }); }, [p.place?.ask]);
  const [written, setWritten] = useState("");
  // One whose changes have a copy: told that they are left, it lets the copy go first and then holds nothing. "stuck" never says so.
  useEffect(() => { if (p.closing === true && written === "copied") { gone.push(at ?? "new"); setTimeout(() => p.onState(p.id, { dirty: false }), 20); } }, [p.closing]);
  return <div data-editor={at ?? "new"}><button onClick={() => { setWritten("written"); p.onState(p.id, { dirty: true }); }}>Write in it</button><output>{written}</output><button onClick={() => { setWritten("copied"); p.onState(p.id, { dirty: true, kept: true }); }}>Write with a copy</button><button onClick={() => { setWritten("stuck"); p.onState(p.id, { dirty: true, kept: true }); }}>Write and get stuck</button><button onClick={() => p.onState(p.id, { dirty: true, saved: 0 })}>Fail to save</button><button onClick={() => p.onRenamed(p.id, at!.replace(/[^/]+$/, "Costs.xlsx"))}>Rename it</button><button onClick={() => (at === undefined ? p.onPlace(p.id, 7, "xlsx") : p.onState(p.id, { dirty: false }))}>Save it</button><button onClick={() => p.onPlace(p.id, 7, "xlsx")}>Save it as a new one</button></div>;
}

function mount(calls: Record<string, (p: any) => unknown> = {}, params: { item?: string } = {}, viewer = false, makes: readonly string[] = [], session?: string) {
  const core = fakeCore({
    "library.list": (p: { query?: string; kinds?: string[]; session?: string; from?: string }) => ({ items: ALL.filter((i) => p.from !== "own" && (p.query === undefined || i.name.includes(p.query)) && (p.kinds === undefined || p.kinds.includes(i.kind)) && (p.session === undefined || i.session === p.session)), more: false, asking: false }),
    "library.preview": ({ id }: { id: string }) => (id.endsWith(".md") ? { text: "# The plan" } : {}),
    "library.read": ({ id }: { id: string }) => (id.endsWith(".md") ? { name: "plan.md", text: "# The plan\nall of it" } : { name: "tree.png", why: "tree.png isn't there any more." }),
    "library.open": () => ({ name: "plan.md", exists: true }),
    ...calls,
  } as never);
  const routes: unknown[] = [];
  render(<TestLayer runtime={runtimeWith({ api: () => fakeApi({}), core: () => core, ...(viewer ? {
    spot: (name) => (name === "file.view" || name === "file.edit" ? { shape: "list" as const } : undefined), component: (_: string, name: string) => (name === "Editor" ? Editor : name === "Reader" ? Reader : Viewer) as never,
    entries: [{ pluginId: "drawing", id: "view-vector", spot: "file.view", component: "Viewer", fields: { extensions: ["svg"] } }, { pluginId: "moss/conversation", id: "view-markdown", spot: "file.view", component: "Reader", fields: { extensions: ["md"], text: true } }, { pluginId: "office", id: "edit-sheets", spot: "file.edit", component: "Editor", fields: { title: "Sheets", extensions: ["xlsx"], makes: "xlsx" } }, { pluginId: "creative", id: "edit-pdf", spot: "file.edit", component: "Editor", fields: { title: "PDF", extensions: ["pdf"] } }, { pluginId: "office", id: "view-documents", spot: "file.view", component: "Viewer", fields: { extensions: ["docx"] } }, ...makes.map((m) => ({ pluginId: "office", id: `edit-${m}`, spot: "file.edit", component: "Editor", fields: { title: m, extensions: [m], makes: m } }))],
  } : {}) })}><LibraryEntry props={{ params, ...(session === undefined ? {} : { session }), navigate: (r) => routes.push(r), now: 20_000 }} /></TestLayer>);
  return { core, routes, of: (m: string) => core.calls.filter((c) => c.method === m).map((c) => c.params) };
}
const ready = () => act(() => settle());
const press = async (name: string | RegExp) => { await act(async () => void fireEvent.click(screen.getByRole("button", { name }))); await ready(); };
/** A choice in a menu of the page. */
const type = async (menu: string, choice: string) => { await press(menu); await act(async () => void fireEvent.click(screen.getByRole("menuitemradio", { name: choice }))); await ready(); };
const names = () => [...document.querySelectorAll(".cl-library__name")].map((e) => e.textContent);

describe("the library", () => {
  test("a session SVG is drawn as a picture even when a vector viewer is installed", async () => {
    const svg = item(8, "Sign.svg", { kind: "picture" });
    const w = mount({ "library.list": () => ({ items: [svg], more: false, asking: false }),
      "library.read": () => ({ mediaType: "image/svg+xml", dataBase64: btoa("<svg/>") }) }, {}, true);
    await ready();
    await press(/^Sign[.]svg/);
    expect(w.of("library.read")).toEqual([{ id: svg.id }]);
    expect(document.querySelector(".cl-library__whole")).not.toBeNull();
    expect(document.querySelector("[data-viewer]")).toBeNull();
  });

  for (const ext of ["png", "mp4", "csv", "json"]) test("a personal ." + ext + " displays first and Edit opens its editor", async () => {
    const name = "Sample." + ext;
    const own = item(8, name, { id: "p.Studio/" + name, session: undefined, own: { folder: "Library", path: "home/Studio/Library/" + name } });
    const w = mount({ "library.list": () => ({ items: [own], more: false, asking: false }), "library.read": () => ({ text: "File contents" }) }, {}, true, [ext]);
    await ready();
    await press(/^Sample[.]/);
    expect(document.querySelector("[data-editor]")).toBeNull();
    expect(w.of("library.read")).toEqual([{ id: own.id }]);
    await press("Edit");
    expect(document.querySelector("[data-editor]")?.getAttribute("data-editor")).toBe(own.own!.path!);
  });

  test("one observer starts just the previews near the page and releases the rest on leaving", async () => {
    const real = globalThis.IntersectionObserver;
    const watching = new Set<Element>();
    let count = 0, near!: (el: Element) => void;
    globalThis.IntersectionObserver = class {
      constructor(f: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        count++;
        near = (target) => f([{ target, isIntersecting: true }]);
      }
      observe(el: Element) { watching.add(el); }
      unobserve(el: Element) { watching.delete(el); }
      disconnect() { watching.clear(); }
    } as never;
    try {
      const files = [item(101, "first.txt"), item(102, "next.txt")];
      const w = mount({ "library.list": () => ({ items: files, more: false, asking: false }) });
      await ready();
      expect([count, watching.size, w.of("library.preview").length]).toEqual([1, 2, 0]);
      const [first, next] = [...watching];
      await act(async () => { near(first!); near(first!); await settle(); });
      expect(w.of("library.preview")).toEqual([{ id: files[0]!.id }]);
      expect([...watching]).toEqual([next!]);
      cleanup();
      expect(watching.size).toBe(0);
    } finally { globalThis.IntersectionObserver = real; }
  });

  test("the whole first page is named before the thumbnails answer", async () => {
    const files = Array.from({ length: 60 }, (_, i) => item(i, "entry-" + i + ".md"));
    const previews = Promise.withResolvers<{ text: string }>();
    const w = mount({
      "library.list": () => ({ items: files, more: false, asking: false }),
      "library.preview": () => previews.promise,
    });
    await ready();
    expect(w.of("library.list")).toEqual([{ limit: 60 }]);
    expect(names()).toEqual(files.map(f => f.name));
    expect(document.querySelectorAll(".cl-library__thumb")).toHaveLength(60);
    await act(async () => { previews.resolve({ text: "ready" }); await settle(); });
    expect(names()).toEqual(files.map(f => f.name));
  });

  test("lists what the sessions made; kinds and words narrow it, and the layout changes", async () => {
    const w = mount();
    await ready();
    expect(names()).toEqual(["plan.md", "tree.png", "film.mp4"]);
    expect(document.querySelector("[data-off]")!.textContent).toContain("Laptop is off");
    await type("Type", "Pictures");
    expect(names()).toEqual(["tree.png"]);
    await type("Pictures", "Other");
    expect([names(), screen.getByText("Nothing matches.") !== null, w.of("library.list").at(-1)]).toEqual([[], true, { kinds: ["sound", "file"], limit: 60 }]);
    await type("Other", "All types");
    await press("From agents");
    expect([names().length, w.of("library.list").at(-1)]).toEqual([3, { from: "sessions", limit: 60 }]);
    await press("Yours");
    expect([names(), w.of("library.list").at(-1)]).toEqual([[], { from: "own", limit: 60 }]);
    await press("All");
    await type("Sort", "By name");
    expect(w.of("library.list").at(-1)).toEqual({ sort: "name", limit: 60 });
    await type("Sort", "Newest first");
    await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plan" } }));
    await ready();
    expect(names()).toEqual(["plan.md"]);
    await press("List");
    expect(document.querySelector(".cl-library__files")!.getAttribute("data-look")).toBe("list");
    await press("Grid");
    await act(async () => void fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } }));
  });

  test("a file picked shows beside the list; from there it opens, and one gets to its session", async () => {
    const w = mount();
    await ready();
    await press(/^plan\.md/);
    expect(document.querySelector(".cl-library__text")!.textContent).toBe("# The plan\nall of it");
    await press("Open");
    await press("Show in folder");
    expect(w.of("library.open")).toEqual([{ id: "o.s1.plan.md", action: "open" }, { id: "o.s1.plan.md", action: "reveal" }]);
    await press("Go to session");
    expect(w.routes).toEqual([{ route: "agent", params: { session: "s1" } }]);
    await press(/^tree\.png/);
    expect(screen.getByRole("alert").textContent).toBe("tree.png isn't there any more.");
    await press("Close");
    expect(document.querySelector(".cl-library__beside")).toBeNull();
  });

  test("one on an environment that is off says so, is not asked for, and still leads to its session", async () => {
    const w = mount();
    await ready();
    await press(/^film\.mp4/);
    expect(document.querySelector(".cl-library__say")!.textContent).toBe("film.mp4 is on Laptop, which can't be reached now.");
    expect([screen.queryByRole("button", { name: "Open" }), w.of("library.read"), (w.of("library.preview") as { id: string }[]).some((p) => p.id.includes("film"))]).toEqual([null, [], false]);
    await press("Go to session");
    expect(w.routes).toEqual([{ route: "agent", params: { session: "s3" } }]);
  });

  test("why a file wasn't opened is said beside it", async () => {
    mount({ "library.open": () => ({ name: "plan.md", why: "plan.md is on Studio, which can't be reached now. Try again when it is back." }) });
    await ready();
    await press(/^plan\.md/);
    await press("Open");
    expect(screen.getByRole("alert").textContent).toBe("plan.md is on Studio, which can't be reached now. Try again when it is back.");
  });

  test("the file another page asked for shows at once", async () => {
    mount({}, { item: "o.s2.tree.png" });
    await ready();
    expect(document.querySelector(".cl-library__beside-name")!.textContent).toBe("tree.png");
  });

  test("while the engine is still looking it asks again; the next page joins under the first", async () => {
    let asked = 0;
    const w = mount({ "library.list": (p: { cursor?: string }) => (p.cursor === "c" ? { items: [item(9, "old.md")], more: false, asking: false } : ++asked === 1 ? { items: [], more: false, asking: true } : { items: ALL, more: true, cursor: "c", asking: false }) });
    await ready();
    expect(screen.getByText("Loading")).toBeTruthy();
    await act(async () => { await Bun.sleep(AGAIN.asking + 50); });
    await ready();
    expect(names().slice(0, 3)).toEqual(["plan.md", "tree.png", "film.mp4"]);
    if (names().length === 3) await press("Show more");
    expect([names().at(-1), w.of("library.list").filter((p) => (p as { cursor?: string }).cursor === "c").length]).toEqual(["old.md", 1]);
  });

  test("a document shows in the viewer a plugin has for it, handed over piece by piece; without one it says so", async () => {
    const asked: unknown[] = [];
    const w = mount({ "library.list": () => ({ items: [item(1, "plan.docx"), item(2, "deck.key", { kind: "slides" })], more: false, asking: false }),
      "library.read": (p: { offset?: number; whole?: true }) => { asked.push(p); return p.whole !== true ? { name: "deck.key", size: 3 } : p.offset === 0 ? { name: "plan.docx", dataBase64: "QUI=", next: 2 } : { name: "plan.docx", dataBase64: "Qw==" }; } }, {}, true);
    await ready();
    await press(/^plan\.docx/);
    expect([document.querySelector("[data-viewer]")!.textContent, asked]).toEqual(["plan.docx ABC", [{ id: "o.s1.plan.docx", whole: true, offset: 0 }, { id: "o.s1.plan.docx", whole: true, offset: 2 }]]);
    await press(/^deck\.key/);
    expect([document.querySelector("[data-viewer]"), screen.getByText("Files of this kind aren't shown here.") !== null]).toEqual([null, true]);
    expect(w.of("library.open")).toEqual([]);
  });

  test("a page shows as the page, with its source, the browser and its session a press away", async () => {
    const made = '<script src="https://cdn.example/x.js"></script><h1>Shop</h1>';
    const w = mount({ "library.list": () => ({ items: [item(1, "shop.html", { kind: "page" })], more: false, asking: false }), "library.read": () => ({ name: "shop.html", text: made }) });
    await ready();
    await press(/^shop\.html/);
    const page = () => document.querySelector("[data-moss-app-view]");
    expect([page()!.getAttribute("data-moss-app-view"), document.querySelector(".cl-library__text")]).toEqual(["page:9999:o.s1.shop.html", null]);
    expect(screen.getByText("Parts of this page come from the internet and show only in the browser.")).toBeTruthy();
    await press("Source");
    expect([page(), document.querySelector(".cl-library__text")!.textContent]).toEqual([null, made]);
    await press("Open in browser");
    await press("Go to session");
    expect([w.of("library.open"), w.routes]).toEqual([[{ id: "o.s1.shop.html", action: "open" }], [{ route: "agent", params: { session: "s1" } }]]);
  });

  test("New makes a file of the person's own: named, saved where the engine says, then listed as theirs, with a session a press away", async () => {
    const own = item(5, "Budget.xlsx", { id: "p.Studio/Budget.xlsx", kind: "sheet", session: undefined, title: undefined, own: { folder: "MOSS/Library", path: "home/Studio/MOSS/Library/Budget.xlsx" } });
    let there = false;
    const w = mount({ "library.list": () => ({ items: there ? [own, ...ALL] : ALL, more: false, asking: false }), "library.place": () => { there = true; return { id: own.id, name: "Budget.xlsx", path: own.own!.path, folder: "MOSS/Library" }; } }, {}, true);
    await ready();
    await press("New");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Sheets", "Add plugins"]);
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Sheets" })));
    await ready();
    expect([document.querySelector("[data-editor]")!.getAttribute("data-editor"), document.querySelector(".cl-library__facts")!.textContent, w.of("library.place")]).toEqual(["new", "Not saved yet", []]);
    await act(async () => void fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Budget" } }));
    await press("Write in it");
    await press("Save it");
    await ready();
    expect(w.of("library.place")).toEqual([{ name: "Budget", extension: "xlsx" }]);
    expect([document.querySelector(".cl-library__beside-name")!.textContent, document.querySelector(".cl-library__facts")!.textContent]).toEqual(["Budget.xlsx", "In your home, MOSS/Library · just now"]);
    expect([names()[0], document.querySelector(".cl-library__from")!.textContent, screen.queryByRole("button", { name: "Go to session" })]).toEqual(["Budget.xlsx", "Yours", null]);
    await press("Show in folder");
    await press("Start a session with it");
    expect([w.of("library.open"), w.routes]).toEqual([[{ id: "p.Studio/Budget.xlsx", action: "reveal" }], [{ route: "new", params: { library: "Budget.xlsx" } }]]);
  });

  test("starting a session from an edited file asks to save before leaving the library", async () => {
    const sheet = item(8, "Orders.xlsx", { id: "p.Studio/Orders.xlsx", kind: "sheet", session: undefined, own: { folder: "MOSS/Library", path: "home/Studio/MOSS/Library/Orders.xlsx" } });
    const w = mount({ "library.list": () => ({ items: [sheet], more: false, asking: false }) }, {}, true);
    await ready();
    await press(/^Orders\.xlsx/);
    await press("Write in it");
    await press("Start a session with it");
    expect(w.routes).toEqual([]);
    await press("Keep editing");
    expect(screen.getByText("written")).toBeTruthy();
    await press("Start a session with it");
    await press("Save");
    expect(w.routes).toEqual([{ route: "new", params: { library: "Orders.xlsx" } }]);
  });

  test("a file renamed in its editor: the page, the list and what is opened later go by the new name, and what isn't saved in it stays", async () => {
    const sheet = (name: string) => item(1, name, { id: `p.Studio/${name}`, kind: "sheet", session: undefined, title: undefined, own: { folder: "MOSS/Library", path: `home/Studio/MOSS/Library/${name}` } });
    // The engine's list comes to know it later.
    let name = "Budget.xlsx";
    const w = mount({ "library.list": () => ({ items: [sheet(name), item(2, "plan.md")], more: false, asking: false }) }, { item: "p.Studio/Budget.xlsx" }, true);
    await ready();
    const editor = () => document.querySelector("[data-editor]")!, beside = () => document.querySelector(".cl-library__beside-name")!.textContent, here = editor();
    await press("Write in it");
    await press("Rename it");
    const now = [beside(), names(), editor() === here, editor().getAttribute("data-editor"), document.querySelector("output")!.textContent];
    expect(now).toEqual(["Costs.xlsx", ["Costs.xlsx", "plan.md"], true, "home/Studio/MOSS/Library/Costs.xlsx", "written"]);
    await press("Show in folder");
    expect(w.of("library.open")).toEqual([{ id: "p.Studio/Costs.xlsx", action: "reveal" }]);
    // It is asked about before another file is picked, by its new name.
    await press(/^plan\.md/);
    expect(screen.getByRole("alertdialog").textContent).toContain("Costs.xlsx has changes that aren't saved.");
    await press("Leave without saving");
    expect([beside(), names()]).toEqual(["plan.md", ["Costs.xlsx", "plan.md"]]);
    await press(/^Costs\.xlsx/);
    expect([beside(), editor().getAttribute("data-editor")]).toEqual(["Costs.xlsx", "home/Studio/MOSS/Library/Costs.xlsx"]);
    // Another page still asks for it by the name it had, and the engine lists the new one by now.
    cleanup();
    name = "Costs.xlsx";
    mount({ "library.list": () => ({ items: [sheet(name)], more: false, asking: false }) }, { item: "p.Studio/Budget.xlsx" }, true);
    await ready();
    expect([beside(), names()]).toEqual(["Costs.xlsx", ["Costs.xlsx"]]);
  });

  test("a file sent under the same name keeps its name and its place when one's own is renamed, and is deleted alone", async () => {
    const own = item(1, "Budget.xlsx", { id: "p.Studio/Budget.xlsx", kind: "sheet", session: undefined, title: undefined, own: { folder: "MOSS/Library", path: "home/Studio/MOSS/Library/Budget.xlsx" } });
    const sent = item(2, "Budget.xlsx", { id: "k.file_a", kind: "sheet", session: undefined, title: undefined, kept: { files: ["file_a"], attached: true } });
    const w = mount({ "library.list": () => ({ items: [own, sent], more: false, asking: false }), "library.remove": () => ({ ok: true }) }, { item: "p.Studio/Budget.xlsx" }, true);
    const ids = () => [...document.querySelectorAll("[data-item]")].map((e) => e.getAttribute("data-item"));
    await ready();
    await press("Rename it");
    expect([names(), ids(), screen.queryByRole("button", { name: "Delete" })]).toEqual([["Costs.xlsx", "Budget.xlsx"], ["p.Studio/Costs.xlsx", "k.file_a"], null]);
    // A sent one has no place of the person's: no editor opens it, so nothing renames it.
    await press(/^Budget\.xlsx/);
    expect([document.querySelector(".cl-library__beside-name")!.textContent, document.querySelector("[data-editor]")]).toEqual(["Budget.xlsx", null]);
    await press("Delete");
    await act(async () => void fireEvent.click(screen.getByRole("alertdialog").querySelectorAll("button")[1]!));
    await ready();
    expect([w.of("library.remove"), names(), ids()]).toEqual([[{ files: ["file_a"] }], ["Costs.xlsx"], ["p.Studio/Costs.xlsx"]]);
  });

  test("a listed file whose own place is empty asks for a new one: it is that file from then on, in the same editor", async () => {
    const at = (name: string) => ({ id: `p.Studio/${name}`, name, path: `home/Studio/MOSS/Library/${name}`, folder: "MOSS/Library" });
    const listed = (name: string) => item(8, name, { id: at(name).id, kind: "sheet", session: undefined, own: { folder: "MOSS/Library", path: at(name).path } });
    let files = ["Orders.xlsx"];
    const w = mount({ "library.list": () => ({ items: files.map(listed), more: false, asking: false }), "library.place": () => { files = ["Orders 2.xlsx"]; return at("Orders 2.xlsx"); } }, {}, true);
    await ready();
    await press(/^Orders\.xlsx/);
    const editor = document.querySelector("[data-editor]");
    expect(editor).not.toBeNull();
    await press("Save it as a new one");
    await ready();
    expect([w.of("library.place"), document.querySelector(".cl-library__beside-name")!.textContent, names(), document.querySelector("[data-editor]") === editor]).toEqual([[{ name: "Orders.xlsx", extension: "xlsx" }], "Orders 2.xlsx", ["Orders 2.xlsx"], true]);
  });

  test("a new file saved and renamed frees its first name for the next one", async () => {
    const at = (name: string) => ({ id: `p.Studio/${name}`, name, path: `home/Studio/MOSS/Library/${name}`, folder: "MOSS/Library" });
    const files: string[] = [];
    const w = mount({ "library.list": () => ({ items: files.map((name, n) => item(n, name, { id: `p.Studio/${name}`, session: undefined, title: undefined, own: { folder: "MOSS/Library", path: at(name).path } })), more: false, asking: false }), "library.place": () => { files.push("Untitled sheet.xlsx"); return at("Untitled sheet.xlsx"); } }, {}, true);
    await ready();
    const make = async () => { await press("New"); await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Sheets" }))); await ready(); await press("Save it"); await ready(); };
    await make();
    files[0] = "Costs.xlsx";
    await press("Rename it");
    expect([document.querySelector(".cl-library__beside-name")!.textContent, names()]).toEqual(["Costs.xlsx", ["Costs.xlsx"]]);
    await make();
    expect([document.querySelector(".cl-library__beside-name")!.textContent, names(), w.of("library.place").length]).toEqual(["Untitled sheet.xlsx", ["Costs.xlsx", "Untitled sheet.xlsx"], 2]);
  });

  test("the coloured tiles make new files too, and lead to the plugins that make more; they go while something is looked for or shown", async () => {
    const w = mount({}, {}, true);
    await ready();
    const tiles = () => [...document.querySelectorAll(".cl-page__make")].map((e) => e.textContent);
    expect([tiles(), screen.getByRole("region", { name: "Make something new" }) !== null]).toEqual([["Sheets"], true]);
    await press("Add plugins");
    expect(w.routes).toEqual([{ route: "plugins", params: { tab: "find" } }]);
    await press("From agents");
    expect(tiles()).toEqual([]);
    await press("All");
    await press("Sheets");
    expect([document.querySelector("[data-editor]")!.getAttribute("data-editor"), tiles()]).toEqual(["new", []]);
  });

  test("New and the tiles keep one order, whatever order the editors came in", async () => {
    mount({}, {}, true, ["svg", "blend", "datapage", "figcraft", "pptx", "whiteboard", "docx"]);
    await ready();
    const order = ["docx", "pptx", "Sheets", "figcraft", "svg", "whiteboard", "datapage", "blend"];
    expect([...document.querySelectorAll(".cl-page__make")].map((e) => e.textContent)).toEqual(order);
    await press("New");
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([...order, "Add plugins"]);
  });

  test("changes that aren't saved are asked about before another file is picked; one that can't be saved says why", async () => {
    const w = mount({ "library.place": () => { throw new Error("The folder MOSS/Library couldn't be made in your home."); } }, {}, true);
    await ready();
    await press("New");
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Sheets" })));
    await ready();
    await press("Write in it");
    await press("Save it");
    expect(screen.getByRole("alert").textContent).toBe("The folder MOSS/Library couldn't be made in your home.");
    await press(/^plan\.md/);
    expect(screen.getByRole("alertdialog").textContent).toContain("Untitled sheet has changes that aren't saved.");
    await press("Keep editing");
    expect([screen.queryByRole("alertdialog"), document.querySelector("[data-editor]") !== null]).toEqual([null, true]);
    await press(/^plan\.md/);
    await press("Leave without saving");
    expect([document.querySelector("[data-editor]"), document.querySelector(".cl-library__beside-name")!.textContent, w.routes]).toEqual([null, "plan.md", []]);
  });

  test("left without saving, an editor lets its copy of the changes go before it is gone; one that never answers is left all the same", async () => {
    const sheet = item(8, "Orders.xlsx", { id: "p.Studio/Orders.xlsx", kind: "sheet", session: undefined, own: { folder: "MOSS/Library", path: "home/Studio/MOSS/Library/Orders.xlsx" } });
    mount({ "library.list": () => ({ items: [sheet, item(2, "plan.md")], more: false, asking: false }) }, { item: "p.Studio/Orders.xlsx" }, true);
    await ready();
    const beside = () => document.querySelector(".cl-library__beside-name")!.textContent;
    gone.length = 0;
    await press("Write with a copy");
    // A save that didn't go through says nothing of the copy: it is still there.
    await press("Fail to save");
    await press(/^plan\.md/);
    await press("Leave without saving");
    await act(() => Bun.sleep(60));
    expect([gone, beside()]).toEqual([["home/Studio/MOSS/Library/Orders.xlsx"], "plan.md"]);
    await press(/^Orders\.xlsx/);
    await press("Write and get stuck");
    await press(/^plan\.md/);
    await press("Leave without saving");
    await act(() => Bun.sleep(1_100));
    expect([gone.length, beside()]).toEqual([1, "plan.md"]);
  });

  test("Save in that question saves and goes on; a new file without a name is given one there; one that can't be saved stays", async () => {
    let why: string | undefined = "The folder MOSS/Library couldn't be made in your home.";
    const w = mount({ "library.place": ({ name }: { name: string }) => { if (why !== undefined) throw new Error(why); return { id: `p.Studio/${name}.xlsx`, name: `${name}.xlsx`, path: `home/Studio/MOSS/Library/${name}.xlsx`, folder: "MOSS/Library" }; } }, {}, true);
    await ready();
    await press("Sheets");
    await press("Write in it");
    await press(/^tree\.png/);
    expect([...document.querySelectorAll(".cl-answer")].map((e) => e.firstChild!.textContent)).toEqual(["Leave without saving", "Keep editing", "Save"]);
    // Its name is asked for in one place, not two.
    expect(screen.getAllByRole("textbox").map((e) => e.getAttribute("aria-label"))).toEqual(["Its name"]);
    await act(async () => void fireEvent.change(screen.getByRole("textbox", { name: "Its name" }), { target: { value: "Budget" } }));
    await press(/^Save$/);
    expect([screen.getByText(why).textContent, screen.queryByRole("alertdialog") !== null, document.querySelector("[data-editor]") !== null]).toEqual([why, true, true]);
    why = undefined;
    await press(/^Save$/);
    expect([w.of("library.place").at(-1), document.querySelector("[data-editor]"), document.querySelector(".cl-library__beside-name")!.textContent]).toEqual([{ name: "Budget", extension: "xlsx" }, null, "tree.png"]);
  });

  test("a Markdown file reads as an answer does, on its card too, and its source is a press away", async () => {
    // Every card is in view.
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class { constructor(private readonly f: (all: { target: Element; isIntersecting: boolean }[]) => void) {} observe(target: Element) { this.f([{ target, isIntersecting: true }]); } unobserve() {} disconnect() {} } as never;
    try { mount({}, {}, true); await ready(); } finally { globalThis.IntersectionObserver = real; }
    expect(document.querySelector('[data-item="o.s1.plan.md"] [data-reader="small"]')!.textContent).toBe("# The plan");
    await press(/^plan\.md/);
    expect([document.querySelector('[data-reader="whole"]')!.textContent, document.querySelector(".cl-library__text")]).toEqual(["# The plan\nall of it", null]);
    await press("Source");
    expect([document.querySelector('[data-reader="whole"]'), document.querySelector(".cl-library__text")!.textContent]).toEqual([null, "# The plan\nall of it"]);
  });

  test("the file picked stays in view when the list beside it grows narrower, and so does the one just put away", async () => {
    mount();
    await ready();
    const page = document.querySelector<HTMLElement>(".cl-page")!, real = Element.prototype.getBoundingClientRect;
    // The page shows 800; the files stand 260 apart in one column, from 100 on.
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const n = [...document.querySelectorAll(".cl-library__cell")].indexOf(this);
      const top = n < 0 ? 0 : 100 + 260 * n - page.scrollTop, height = n < 0 ? 800 : 226;
      return { top, bottom: top + height, height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    };
    try {
      await press(/^film\.mp4/);
      expect(page.scrollTop).toBe(100 + 520 + 226 - 800 + 16);
      page.scrollTop = 500;
      await press("Close");
      expect(page.scrollTop).toBe(500);
      await press(/^plan\.md/);
      expect(page.scrollTop).toBe(500 - 400 - 16);
    } finally { Element.prototype.getBoundingClientRect = real; }
  });

  test("back from a viewer, the file that had the focus has it again and the list stays where it was scrolled to", async () => {
    mount();
    await ready();
    const file = screen.getByRole("button", { name: /^plan\.md/ });
    file.focus();
    file.blur();
    const how = spyOn(file, "focus");
    window.dispatchEvent(new Event("focus"));
    await ready();
    expect([document.activeElement === file, how.mock.calls]).toEqual([true, [[{ preventScroll: true }]]]);
  });

  test("a file made in a chat shows the chat's name and leads to the chat; nothing there calls it a session", async () => {
    const chats = [item(1, "menu.md", { id: "s.c1.4.1", session: "c1", title: "Plan a birthday", chat: true }), item(2, "guests.csv", { id: "s.c2.4.1", session: "c2", title: undefined, chat: true })];
    const w = mount({ "library.list": () => ({ items: chats, more: false, asking: false }) });
    await ready();
    expect([...document.querySelectorAll(".cl-library__from")].map((e) => e.textContent)).toEqual(["Plan a birthday", "New chat"]);
    await press(/^menu\.md/);
    expect(document.querySelector(".cl-library__facts")!.textContent).toStartWith("Plan a birthday");
    await press("Go to chat");
    expect(w.routes).toEqual([{ route: "agent", params: { session: "c1" } }]);
    expect(`${document.body.textContent} ${[...document.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")).join(" ")}`).not.toMatch(/session/i);
  });

  test("times and sizes in few words", () => {
    const now = Date.UTC(2026, 11, 23, 14, 0), ago = (ms: number) => when(now - ms, now);
    expect([ago(5_000), ago(300_000), ago(7_200_000), ago(3 * 86_400_000), ago(40 * 86_400_000)]).toEqual(["just now", "5 min ago", "2 h ago", "3 d ago", "Nov 13"]);
    expect([0, 999, 1_500, 25_000, 999_999, 3_200_000].map(sizeOf)).toEqual(["0 B", "999 B", "1.5 KB", "25 KB", "1.0 MB", "3.2 MB"]);
  });

  test("what is kept: the space it takes at the list's foot, and a file deleted after its question, with every sending of it", async () => {
    const KEPT = { id: "k.file_a", name: "notes.md", kind: "document", at: 10_000, computer: "Studio", kept: { files: ["file_a", "file_b"], attached: true } };
    let there: unknown[] = [KEPT, ALL[0]!];
    const w = mount({
      "library.list": () => ({ items: there, more: false, asking: false }), "library.space": () => ({ on: "Studio", bytes: 1_240_000_000, files: 2, waiting: [] }),
      "library.remove": () => { there = there.slice(1); return { ok: true }; },
    });
    await ready();
    expect(document.querySelector(".cl-library__space")!.textContent).toBe("1.2 GB kept on Studio");
    expect(document.querySelector(".cl-library__from")!.textContent).toBe("Sent by you");
    await press(/^plan\.md/);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    await press(/^notes\.md/);
    await press("Delete");
    expect(screen.getByRole("alertdialog").textContent).toContain("Delete notes.md from the library on Studio? Its messages can't open it any more.");
    // The question stands under the buttons, which don't move: its own Delete never comes under the press that asked.
    expect(document.querySelector(".cl-library__acts")!.compareDocumentPosition(screen.getByRole("alertdialog")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await press("Keep it");
    expect([screen.queryByRole("alertdialog"), w.of("library.remove")]).toEqual([null, []]);
    await press("Delete");
    await act(async () => void fireEvent.click(screen.getByRole("alertdialog").querySelectorAll("button")[1]!));
    await ready();
    expect([w.of("library.remove"), names()]).toEqual([[{ files: ["file_a", "file_b"] }], ["plan.md"]]);
  });

  test("while the environment that keeps the files is off, what lies here isn't called what is kept there", async () => {
    jest.useFakeTimers();
    let away = true;
    await act(async () => {
      mount({ "library.space": () => (away ? { on: "Studio", bytes: 3_000_000, files: 1, waiting: [], away: true } : { on: "Studio", bytes: 1_240_000_000, files: 2, waiting: [] }) });
    });
    expect(document.querySelector(".cl-library__space")).toBeNull();
    away = false;
    await advance(3 * AGAIN.open);
    expect(document.querySelector(".cl-library__space")!.textContent).toBe("1.2 GB kept on Studio");
    // What it said last stands while it is off again.
    away = true;
    await advance(3 * AGAIN.open);
    expect(document.querySelector(".cl-library__space")!.textContent).toBe("1.2 GB kept on Studio");
  });

  test("after a word was searched and taken out again, the rest of the files still come", async () => {
    const all = Array.from({ length: 150 }, (_, n) => item(n, `file ${n}.txt`));
    mount({ "library.list": (p: { query?: string; limit: number; cursor?: string }) => {
      const kept = all.filter((i) => p.query === undefined || i.name.includes(p.query)), from = p.cursor === undefined ? 0 : Number(p.cursor), more = from + p.limit < kept.length;
      return { items: kept.slice(from, from + p.limit), more, ...(more ? { cursor: String(from + p.limit) } : {}), asking: false };
    } });
    await ready();
    await press("Show more");
    expect(names()).toHaveLength(120);
    const field = screen.getByRole("searchbox");
    await act(async () => void fireEvent.change(field, { target: { value: "file 149" } }));
    await ready();
    expect(names()).toEqual(["file 149.txt"]);
    await act(async () => void fireEvent.change(field, { target: { value: "" } }));
    await ready();
    expect(names()).toHaveLength(60);
    await press("Show more");
    expect(names()).toHaveLength(120);
    await press("Show more");
    expect(names()).toHaveLength(150);
  });

  test("files deleted elsewhere leave the list also where the person had scrolled further", async () => {
    // One refresh after paging. A short real timer can redraw the list faster than act can settle.
    jest.useFakeTimers();
    let all = Array.from({ length: 80 }, (_, n) => item(n, `file ${n}.txt`));
    const reads: (string | undefined)[] = [];
    await act(async () => {
      mount({ "library.list": (p: { limit: number; cursor?: string }) => {
        reads.push(p.cursor);
        const from = p.cursor === undefined ? 0 : Number(p.cursor), more = from + p.limit < all.length;
        return { items: all.slice(from, from + p.limit), more, ...(more ? { cursor: String(from + p.limit) } : {}), asking: false };
      } });
    });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show more" })));
    expect(names()).toHaveLength(80);
    all = all.slice(0, 50);
    await advance(AGAIN.open);
    expect(names()).toHaveLength(50);
    expect(names()).toEqual(all.map((file) => file.name));
    expect(reads).toEqual([undefined, "60", undefined]);
    cleanup();
    await advance(AGAIN.open);
    expect(reads).toHaveLength(3);
  });

  test("an engine that keeps no files: no line, no Delete", async () => {
    mount({ "library.space": () => { throw new Error("no such method"); } });
    await ready();
    await press(/^plan\.md/);
    expect([document.querySelector(".cl-library__space"), screen.queryByRole("button", { name: "Delete" })]).toEqual([null, null]);
  });
});

test("in a session's panel: only what it made, with nothing of the page around it; a file shown there leads back to the others", async () => {
  const { of } = mount({}, {}, false, [], "s1");
  await ready();
  expect((of("library.list")[0] as { session?: string }).session).toBe("s1");
  expect([screen.queryByRole("heading", { name: "Library" }), screen.queryByRole("searchbox"), screen.queryByRole("button", { name: "New" })]).toEqual([null, null, null]);
  expect([...document.querySelectorAll(".cl-library__file")].map((e) => e.textContent)).toEqual([expect.stringContaining("plan.mdDocument")]);
  fireEvent.click(document.querySelector<HTMLElement>(".cl-library__file")!);
  await ready();
  expect([screen.queryByRole("button", { name: "Go to session" }), screen.queryByRole("button", { name: "Open" }) !== null]).toEqual([null, true]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(document.querySelector(".cl-library__beside")).toBeNull();
});

test("a file requested from another page is no longer in the Library", async () => {
  mount({}, { item: "o.s1.gone.txt" });
  await ready();
  expect(screen.getByText("This file is no longer in the Library.")).toBeTruthy();
});
