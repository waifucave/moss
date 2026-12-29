// The Library (window/Library.tsx): MOSS Code's own page over the engine's list, with whose a file is, one bot's alone, and the ways to its
// session and its bot. What the page itself does has its rows with the page (plugins/moss/plugins/panel/test/library.test.tsx).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { onCaughtError } from "../../../packages/app-release/src/reply-log";
import type { BotRow } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Library } = await import("../src/window/Library");
const { breakMarkdown } = await import("../../../plugins/moss/plugins/conversation/test/throw-markdown");

const bots = [{ id: "luna", name: "Luna", mood: "idle", unread: false }, { id: "wren", name: "Wren", mood: "idle", unread: false }] as BotRow[];
const of = (id: string, name: string) => ({ title: name, bot: { id, name } });
const ALL = [
  { id: "k.file_1", name: "Harbour.jpg", kind: "picture", at: 4_000, computer: "Studio", ...of("luna", "Luna"), kept: { files: ["file_1", "file_9"], bot: "Luna" } },
  { id: "k.file_2", name: "Ticket.pdf", kind: "document", at: 3_000, computer: "Studio", ...of("wren", "Wren"), kept: { files: ["file_2"], bot: "Wren", attached: true } },
  { id: "o.a1.Notes.md", name: "Notes.md", kind: "document", at: 2_000, computer: "Studio", session: "a1", title: "Write the notes", bot: { id: "luna", name: "Luna" } },
  { id: "o.c1.page.html", name: "page.html", kind: "page", at: 1_000, computer: "Studio", session: "c1", title: "A page" },
];
let calls: [string, Record<string, unknown>][] = [], sessions: string[] = [], opens = true, dragged: [string | undefined, boolean][] = [];
const closed: string[] = [];
beforeEach(() => {
  sessionStorage.clear();
  closed.length = 0;
  calls = []; sessions = []; opens = true; dragged = [];
  (window as unknown as { moss: unknown }).moss = {
    libraryPage: async (id: string) => id === "o.c1.page.html" ? "moss-page://sample/" : undefined,
    pageClose: (src: string) => closed.push(src),
    settingsCall: async (method: string, params: Record<string, unknown>) => {
      calls.push([method, params]);
      const id = String(params.id);
      if (method === "library.preview" && /\.(webm|gif)$/.test(id)) return { ok: true, value: { picture: "AA==" } };
      return { ok: true, value: method === "library.list" ? { items: ALL, more: false, asking: false } : method === "library.space" ? { on: "Studio", bytes: 0 }
        : method === "library.read" && id.endsWith(".webm") ? { dataBase64: "AA==", mediaType: "video/webm" }
        : method === "library.read" && id.endsWith(".wav") ? { dataBase64: "AA==", mediaType: "audio/wav" }
        : method === "library.read" ? id === "k.file_1" ? { name: "Harbour.jpg", dataBase64: "AA==", mediaType: "image/jpeg" } : id.endsWith(".md") ? { name: "Notes.md", text: "# The notes" } : id.endsWith(".html") ? { name: "page.html", text: "<h1>A page</h1><script>1</script>" } : { name: id }
        : method === "library.open" ? { name: id, exists: true } : {} };
    },
    handFile: async () => undefined, dragOut: async (file: { library?: string }, start: boolean) => { dragged.push([file.library, start]); return true; },
    openCodingSession: async (id: string) => { sessions.push(id); return opens; }, openLink: async () => true,
  };
});
afterEach(cleanup);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
async function draw() {
  const went: string[] = [], r = render(h(Library, { bots, onBot: (id: string) => { went.push(id); } }), { onCaughtError });
  await settle();
  const press = async (name: string | RegExp, role = "button") => { await act(async () => { fireEvent.click(r.getAllByRole(role, { name })[0]!); }); await settle(); };
  const file = async (name: string) => { await act(async () => { fireEvent.click(r.container.querySelector(`[title="${name}"][data-item]`)!); }); await settle(); };
  const asked = () => calls.filter(([m]) => m === "library.list").at(-1)![1];
  return { r, went, press, file, asked };
}

test("the Library keeps the file list and preview when its Markdown reader throws", async () => {
  const broken = breakMarkdown("# The notes");
  try {
    const { r, file } = await draw();
    await file("Notes.md");
    expect(r.container.querySelector(".cl-library__viewer [data-reply-plain]")?.textContent).toBe("# The notes");
    expect(r.container.querySelectorAll(".cl-library__name").length).toBe(4);
  } finally { broken.mockRestore(); }
});

test("the seven shared creation tiles and Open use the window's editor tabs, keeping Reveal separate", async () => {
  const { sample } = await import("./editor-sample");
  const { OpenEditor, Catalogue } = await import("../src/window/editor/Deck");
  const ed: [string, string | undefined][] = [];
  Object.assign(window.moss!, { editorOpen: async () => "moss-editor://preview/" });
  const page = render(h(Catalogue.Provider, { value: sample }, h(OpenEditor.Provider, { value: (name, item) => { ed.push([name, item?.id]); } },
    h(Library, { bots, onBot: () => {} }))));
  await settle();
  const tiles = [...page.container.querySelectorAll<HTMLButtonElement>(".cl-page__make")];
  expect(tiles).toHaveLength(7);
  for (const tile of tiles) await act(async () => { fireEvent.click(tile); });
  expect(ed.map(([name]) => name.split(".").pop())).toEqual(["docx", "pptx", "xlsx", "figcraft", "svg", "whiteboard", "datapage"]);
  await act(async () => { fireEvent.click(page.container.querySelector('[data-item="k.file_2"]')!); });
  await settle();
  expect(page.container.querySelector("iframe")?.getAttribute("aria-label")).toBe("Ticket.pdf");
  await act(async () => { fireEvent.click(page.getByRole("button", { name: "Open" })); });
  expect(ed.at(-1)).toEqual(["Ticket.pdf", "k.file_2"]);
  expect(calls.some(([method]) => method === "library.open")).toBe(false);
});

test("every file stands there, and whose, one bot's and a type are asked of the engine", async () => {
  const { r, press, asked } = await draw();
  expect([...r.container.querySelectorAll(".cl-library__name")].map((e) => e.textContent)).toEqual(["Harbour.jpg", "Ticket.pdf", "Notes.md", "page.html"]);
  await press("From your bots");
  expect(asked()).toMatchObject({ by: "bots" });
  await press("From sessions");
  expect(asked()).toMatchObject({ by: "sessions" });
  await press("Yours");
  expect(asked()).toMatchObject({ by: "person" });
  await press("All");
  await press("All bots");
  await press("Wren", "menuitemradio");
  expect(asked()).toEqual({ bot: "wren", limit: 60 });
});

test("a bot's file leads to its chat; one of a session to MOSS Code, which says so when it can't be opened", async () => {
  const { r, went, press, file } = await draw();
  await file("Harbour.jpg");
  expect(r.container.querySelector<HTMLImageElement>(".cl-library__whole")!.src).toStartWith("data:image/jpeg");
  await press("Go to chat");
  expect(went).toEqual(["luna"]);
  await file("Notes.md");
  expect(r.container.querySelector(".cl-library__viewer h1")!.textContent).toBe("The notes");
  await press("Go to session");
  expect([sessions, r.queryByRole("alert")]).toEqual([["a1"], null]);
  opens = false;
  await press("Go to session");
  expect(r.getByRole("alert").textContent).toBe("MOSS Code couldn’t be opened.");
});

test("a page opens in its sandbox, with Source and Open in browser still available", async () => {
  const { r, press, file } = await draw();
  await file("page.html");
  const frame = r.container.querySelector("iframe")!;
  expect([frame.getAttribute("src"), frame.getAttribute("sandbox"), frame.getAttribute("referrerpolicy")]).toEqual(["moss-page://sample/", "allow-scripts", "no-referrer"]);
  await press("Source");
  expect(closed).toEqual(["moss-page://sample/"]);
  expect(r.container.querySelector(".cl-library__text")!.textContent).toContain("<script>1</script>");
  expect(r.container.querySelector(".cl-library__beside :is(iframe, script)")).toBeNull();
  await press("Open in browser");
  expect(calls.at(-1)).toEqual(["library.open", { id: "o.c1.page.html", action: "open" }]);
});

test("the grid shows small stills of a film and GIF without reading either whole file", async () => {
  const g = globalThis as unknown as Record<string, unknown>, observer = g.IntersectionObserver;
  g.IntersectionObserver = class {
    constructor(private show: (entries: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { this.show([{ target, isIntersecting: true }]); }
    unobserve() {}
    disconnect() {}
  };
  ALL.push({ id: "o.a1.Preview.webm", name: "Preview.webm", kind: "video", at: 900, computer: "Studio", session: "a1", title: "Clips" },
    { id: "o.a1.Loop.gif", name: "Loop.gif", kind: "picture", at: 800, computer: "Studio", session: "a1", title: "Clips" });
  try {
    const { r } = await draw();
    for (const name of ["Preview.webm", "Loop.gif"]) {
      expect(r.container.querySelector(`[title="${name}"] .cl-library__picture`)?.getAttribute("src")).toBe("data:image/jpeg;base64,AA==");
    }
    expect(calls.some(([method]) => method === "library.read")).toBe(false);
  } finally { ALL.splice(-2); g.IntersectionObserver = observer; }
});

test("a film and a sound have the Library's player, waiting for a press", async () => {
  ALL.push({ id: "o.a1.Clip.webm", name: "Clip.webm", kind: "video", at: 900, computer: "Studio", session: "a1", title: "Clips" },
    { id: "o.a1.Note.wav", name: "Note.wav", kind: "sound", at: 800, computer: "Studio", session: "a1", title: "Clips" });
  try {
    const { r, file } = await draw();
    for (const [name, tag] of [["Clip.webm", "video"], ["Note.wav", "audio"]] as const) {
      await file(name);
      const player = r.container.querySelector(tag)!;
      expect(player.getAttribute("src")).toStartWith("blob:");
      expect(player.hasAttribute("controls")).toBe(true);
      expect(player.hasAttribute("autoplay")).toBe(false);
    }
  } finally { ALL.splice(-2); }
});

test("a file the library keeps is deleted after a question", async () => {
  const { r, press, file } = await draw();
  await file("Harbour.jpg");
  await press("Delete");
  expect(calls.some(([m]) => m === "library.remove")).toBe(false);
  await act(async () => { fireEvent.click([...r.getByRole("alertdialog").querySelectorAll("button")].at(-1)!); });
  await settle();
  expect(calls.find(([m]) => m === "library.remove")![1]).toEqual({ files: ["file_1", "file_9"] });
});

test("a file is dragged out of the window as the file it is, one of a bot's and one of a session's", async () => {
  const { r } = await draw();
  for (const name of ["Harbour.jpg", "Notes.md"]) {
    const file = r.container.querySelector<HTMLElement>(`[title="${name}"][data-item]`)!;
    expect(file.getAttribute("draggable")).toBe("true");
    await act(async () => { fireEvent.pointerDown(file); });
    await settle();
    await act(async () => { fireEvent.dragStart(file); });
  }
  expect(dragged).toEqual([["k.file_1", false], ["k.file_1", true], ["o.a1.Notes.md", false], ["o.a1.Notes.md", true]]);
});

test("a board and a data page wear their own signs", async () => {
  ALL.push({ id: "o.a1.Returns.whiteboard", name: "Returns.whiteboard", kind: "document", at: 900, computer: "Studio", session: "a1", title: "Returns" }, { id: "o.a1.Loans.datapage", name: "Loans.datapage", kind: "sheet", at: 800, computer: "Studio", session: "a1", title: "Loans" });
  try {
    const { r } = await draw();
    const sign = (name: string) => r.container.querySelector(`[title="${name}"][data-item] [data-moss-icon]`)?.getAttribute("data-moss-icon");
    expect([sign("Returns.whiteboard"), sign("Loans.datapage"), sign("Ticket.pdf")]).toEqual(["board", "chart", "file-text"]);
  } finally { ALL.splice(-2); }
});
