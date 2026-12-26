// The Library in the right sidebar (window/Library.tsx): the engine's list, narrowed here by kind and by who sent it, and the open bot's own folder.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type { BotRow, LibraryRow, ShownFile } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Library } = await import("../src/window/Library");

const bots = [{ id: "luna", name: "Luna", mood: "idle", unread: false }, { id: "wren", name: "Wren", mood: "idle", unread: false }] as BotRow[];
const row = (id: string, name: string, kind: string, over: Partial<LibraryRow> = {}): LibraryRow => ({ id, name, kind, at: 1_000, of: "Luna", ...over });
const ALL = [
  row("k.1", "Harbour.jpg", "picture", { kept: { on: "Studio", files: ["file_1", "file_9"] } }), row("k.2", "Trip plan.pdf", "document", { of: "Wren" }), row("k.3", "Budget.xlsx", "sheet", { of: "Plan the year" }), row("k.4", "Notes.md", "document"),
  row("k.5", "Photos.zip", "file", { away: "Laptop" }), row("k.6", "Ticket.pdf", "document", { attached: true }), row("k.7", "Receipts.csv", "sheet"),
];
let removed: unknown[] = [], refuse = false;
let asked: [string, string | undefined][] = [], shown: [ShownFile, string][] = [], seen: (() => void) | undefined;
beforeEach(() => {
  removed = []; refuse = false; asked = []; shown = []; seen = undefined;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class { constructor(fn: (e: { isIntersecting: boolean }[]) => void) { seen = () => fn([{ isIntersecting: true }]); } observe() {} disconnect() {} };
  (window as unknown as { moss: unknown }).moss = {
    library: async (query: string, cursor?: string) => { asked.push([query, cursor]); return cursor === undefined ? { items: ALL.filter((i) => i.name.toLowerCase().includes(query.toLowerCase())), asking: false, ...(query === "" ? { next: "more" } : {}) } : { items: [row("k.8", "Older.pdf", "document", { of: "Wren" })], asking: false }; },
    settingsCall: async (method: string, params: unknown) => { removed.push([method, params]); return refuse ? { ok: false } : { ok: true, value: {} }; },
    libraryPreview: async () => ({ picture: "data:image/jpeg;base64,AA" }),
    botHome: async (_bot: string, path: string) => (path === "" ? { entries: [{ name: "Packing list.md", folder: false }] } : { text: "Tickets" }),
    openShown: async (file: ShownFile, action: string) => { shown.push([file, action]); return { ok: true }; }, handFile: async () => {},
  };
});
afterEach(cleanup);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function draw() {
  const opened: unknown[][] = [], paths: string[] = [];
  const r = render(h(Library, { bots, bot: bots[0]!, onFile: (...a: unknown[]) => { opened.push(a); }, onHomeFile: (p: string) => { paths.push(p); } }));
  await settle();
  const names = () => [...r.container.querySelectorAll(".library__grid b, .library__rows .side__words > span")].map((e) => e.textContent);
  const choose = async (name: string) => { fireEvent.click(r.getByLabelText("Filter")); fireEvent.click(r.getByRole("menuitemradio", { name })); await settle(); };
  return { r, opened, paths, names, choose };
}

test("the engine's list: the six newest in the grid, the others under it, and a page more once its end is seen", async () => {
  const { r, names } = await draw();
  expect(names()).toEqual(["Harbour", "Trip plan", "Budget", "Notes", "Photos", "Ticket", "Receipts"]);
  expect(r.container.querySelectorAll(".library__grid li")).toHaveLength(6);
  await act(async () => { seen!(); await new Promise((ok) => setTimeout(ok, 10)); });
  expect([names().at(-1), asked]).toEqual(["Older", [["", undefined], ["", "more"]]]);
});

test("one on an environment that is off says so under its name, and a picture that can't be drawn has the sign of its kind", async () => {
  const { r } = await draw();
  expect(r.getByTitle("Photos.zip, on Laptop, which is off").querySelector("small")?.textContent).toBe("Laptop is off");
  const harbour = r.getByTitle("Harbour.jpg");
  expect(harbour.querySelector("img")).not.toBeNull();
  fireEvent.error(harbour.querySelector("img")!);
  expect([harbour.querySelector("img"), harbour.querySelector("svg") === null]).toEqual([null, false]);
});

test("a press opens the file by its id in the library, for the bot that sent it; one on an environment that is off can't be pressed", async () => {
  const { r, opened } = await draw();
  fireEvent.click(r.getByTitle("Trip plan.pdf")); fireEvent.click(r.getByTitle("Budget.xlsx")); fireEvent.click(r.getByTitle("Photos.zip, on Laptop, which is off"));
  expect(opened).toEqual([["wren", { name: "Trip plan.pdf", kind: "file", library: "k.2" }], ["luna", { name: "Budget.xlsx", kind: "file", library: "k.3" }]]);
});

test("the bots' Library shows boards with documents and data pages with tables", async () => {
  ALL.push(row("b", "Returns.whiteboard", "file"), row("d", "Loans.datapage", "file"));
  try {
    const { r, names, choose } = await draw();
    expect(r.getByTitle("Returns.whiteboard").querySelector('[data-moss-icon="board"]')).not.toBeNull();
    expect(r.getByTitle("Loans.datapage").querySelector('[data-moss-icon="chart"]')).not.toBeNull();
    await choose("Documents");
    expect(names()).toContain("Returns");
    expect(names()).not.toContain("Loans");
    await choose("Tables");
    expect(names()).toContain("Loans");
    expect(names()).not.toContain("Returns");
  } finally { ALL.splice(-2); }
});

test("the filter narrows by kind and by bot, each taken off by its chip; the search asks the engine", async () => {
  const { r, names, choose } = await draw();
  await choose("Documents");
  expect(names()).toEqual(["Trip plan", "Notes", "Ticket"]);
  await choose("Wren");
  expect(names()).toEqual(["Trip plan"]);
  fireEvent.click(r.getByLabelText("Documents, remove")); fireEvent.click(r.getByLabelText("Wren, remove"));
  fireEvent.change(r.getByLabelText("Search files"), { target: { value: "budget" } });
  await act(async () => { await new Promise((ok) => setTimeout(ok, 260)); });
  expect([names(), asked.at(-1)]).toEqual([["Budget"], ["budget", undefined]]);
});

test("the open bot's own folder is an entry of the filter, with its files and the way to the folder itself", async () => {
  const { r, paths, choose } = await draw();
  await choose("Luna's folder");
  fireEvent.click(r.getByText("Packing list.md"));
  fireEvent.click(r.getByText(/^Show in (Finder|folder)$/));
  expect([paths, shown]).toEqual([["Packing list.md"], [[{ bot: "luna", name: "", kind: "file", path: "" }, "reveal"]]]);
  fireEvent.click(r.getByLabelText("Luna's folder, remove"));
  await settle();
  expect(r.getByTitle("Harbour.jpg")).toBeDefined();
});

test("the right button on a file the library keeps gives Delete, which asks first; one that isn't kept has no menu", async () => {
  const { r, names, opened } = await draw();
  const under = (title: string) => fireEvent.contextMenu(r.getByTitle(title));
  under("Trip plan.pdf");
  expect(r.queryByRole("menu")).toBeNull();
  under("Harbour.jpg"); fireEvent.click(r.getByRole("menuitem", { name: "Delete" }));
  expect(r.getByRole("alertdialog").textContent).toContain("Delete Harbour.jpg?It goes from the library on Studio, for all your devices. Its messages can't open it any more.");
  fireEvent.click(r.getByText("Keep it"));
  expect([removed, r.queryByRole("alertdialog")]).toEqual([[], null]);
  const say = async () => { under("Harbour.jpg"); fireEvent.click(r.getByRole("menuitem", { name: "Delete" })); fireEvent.click(r.getByText("Delete")); await settle(); };
  refuse = true; await say();
  expect(r.getByRole("alert").textContent).toBe("It wasn't deleted. Try again.");
  refuse = false; fireEvent.click(r.getByText("Delete")); await settle();
  expect([removed.at(-1), names().includes("Harbour"), r.queryByRole("alertdialog"), opened]).toEqual([["library.remove", { files: ["file_1", "file_9"] }], false, null, []]);
});
