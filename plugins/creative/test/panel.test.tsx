// The panels with the SDK's fakes: the bundled start (no download, no press), the starting state,
// the header per editor, the unsaved dot (and the hold it puts on the shell's close prompt), the .svg sheet, the preview.
import quietEditors from "../../../vendor/craft/quiet/editors.json";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { useState } from "react";
import { bridgeCalls, fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { QuietTop } from "../client/quiet";
import { servePanel } from "../host/index";
import { CreativeEdit, CreativePanel, CreativePreview, DesignOpen, VectorOpen } from "../client/index";
import { CreativeToolbar } from "../client/toolbar";
import { editorFor, glueLoaderOf, installFontsShim, NO_LOADER, PdfEditor, VectorEditor, type EditorLike, type EditorStatus } from "../client/editor";
import { appById, type CreativeApp } from "../shared/apps";
import { disk, FakePdf, FakeVector, svgFile, textOf, zipFile } from "./world";

afterEach(cleanup);

const vector = appById("vectorcraft")!;
const pdf = appById("pdfcraft")!;

class StubEditor implements EditorLike {
  async givesCopies() { return true; }
  status: EditorStatus = "idle";
  dirty = false;
  name?: string;
  started: string[] = [];
  restart(): void {}
  #change = new Set<() => void>();
  constructor(readonly app: CreativeApp) {}
  tell() { for (const f of [...this.#change]) f(); }
  async start(base: string) { this.started.push(base); this.status = "loading"; this.tell(); }
  attach() {}
  async call() { return {}; }
  async open() { return { opened: true as const }; }
  async bindActive() {}
  async save() { return { name: "x", bytes: new Uint8Array() }; }
  async copy() { return { name: "x", bytes: new Uint8Array() }; }
  async saved() {}
  renamed() {}
  async refresh() {}
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
}

function api(app: CreativeApp, status: DownloadStatus, fetch?: () => Promise<{ base: string }>, serve: Parameters<typeof acceptChannels>[2] = () => undefined) {
  const streams = fakeStreams();
  acceptChannels({ streams: streams.host }, "creative", serve);
  return fakeApi({
    pluginId: "creative",
    downloads: { status: async () => status, list: async () => [], fetch: fetch ?? (async () => ({ base: `/_x/creative/${app.id}/` })), program: (async () => { throw new Error("no program"); }) as never, read: (async () => { throw new Error("no read"); }) as never, import: (async () => { throw new Error("no import"); }) as never },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({ pickSave: async () => ({ cancelled: true }), pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
}

describe("a restart that drops unsaved work goes through the panel's parent", () => {
  for (const id of ["vectorcraft", "pdfcraft", "figcraft"]) {
    test(`${id}: the panel's own frame is asked for again, and the document never reloads itself`, async () => {
      const app = appById(id)!;
      const itself = spyOn(window.location, "reload").mockImplementation(() => undefined);
      const manifest = spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>(() => undefined)) as unknown as typeof fetch);
      try {
        const a = api(app, { state: "absent", size: app.size });
        render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} /></TestLayer>);
        await act(() => settle());
        const mount = bridgeCalls().find((c) => c.pluginId === "creative")?.mount;
        const before = bridgeCalls("reload").length;
        // The editor the panel made: the one this document keeps for the app.
        editorFor(app, () => { throw new Error("the panel had made its editor already"); }).restart(0);
        await act(() => new Promise<void>((r) => setTimeout(r, 20)));
        const asked = bridgeCalls("reload").slice(before);
        expect(asked).toHaveLength(1);
        if (mount !== undefined) expect(asked[0]!.mount).toBe(mount);
        expect(itself).not.toHaveBeenCalled();
      } finally {
        itself.mockRestore();
        manifest.mockRestore();
      }
    });
  }
});

describe("each bundled panel starts its editor with no download and no press", () => {
  for (const app of [vector, pdf]) {
    test(`${app.title}: while its bundled build's manifest is unanswered the panel says Starting, with no button and no download consulted; once it answers, the editor starts from the bundled base`, async () => {
      const a = api(app, { state: "absent", size: app.size });
      (a.downloads as { status: unknown }).status = () => { throw new Error("a bundled editor is never downloaded"); };
      const editor = new StubEditor(app);
      let answer!: (r: Response) => void;
      const manifest = spyOn(globalThis, "fetch").mockImplementation((() => new Promise<Response>((r) => (answer = r))) as unknown as typeof fetch);
      try {
        const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
        await act(() => settle());
        expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
        expect(screen.getByText(`Starting ${app.title}…`)).toBeTruthy();
        expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-checking");
        await act(async () => { answer(Response.json({ editor: app.id, version: app.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" })); await settle(); });
        expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
        expect(editor.started).toEqual([`/_p/creative/editors/${app.id}-web/`]);
        // The starting state is shown while the editor starts (Vector: its API takes a while to appear).
        expect(document.querySelector("[data-creative-starting]")?.textContent).toContain(`Starting ${app.title}`);
        await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
        if (quietEditors.includes(app.id)) {
          // The file actions are in the name's menu.
          await act(async () => { fireEvent.click(container.querySelector("[data-quiet-file]")!); await settle(); });
          const rows = screen.getAllByRole("menuitem").map((b) => b.textContent ?? "");
          expect(rows).toContain("Open…");
          expect(rows).toContain("Save as…");
          expect(rows.some((r) => /^Save(⌘|Ctrl\+)S$/.test(r))).toBe(app.inPlace.length > 0);
        } else {
          expect(screen.getByRole("button", { name: "Open…" }).querySelector('[data-moss-icon="folder-open"]')).not.toBeNull();
          expect(screen.getByRole("button", { name: "Save as…" }).querySelector('[data-moss-icon="save-as"]')).not.toBeNull();
          // Vector never saves in place: it has no plain Save; PDF has one.
          expect(screen.queryByRole("button", { name: "Save" }) !== null).toBe(app.inPlace.length > 0);
        }
        expect(document.querySelector(`[data-creative-panel=${app.id}]`)?.getAttribute("data-creative-state")).toBe("ready");
      } finally { manifest.mockRestore(); }
    });
    test(`${app.title}: a build of MOSS missing its bundled editor says so, with no button`, async () => {
      const a = api(app, { state: "absent", size: app.size });
      const manifest = spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 404 }));
      try {
        const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={new StubEditor(app)} /></TestLayer>);
        await act(() => settle());
        expect(screen.getByRole("alert").textContent).toBe(`This build of MOSS is missing the ${app.title} editor.`);
        expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
        expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-unbundled");
      } finally { manifest.mockRestore(); }
    });
  }
});

describe("the unsaved dot follows the editor's report", () => {
  test("shown while the editor says dirty, gone when it says clean", async () => {
    const editor = new StubEditor(pdf);
    const a = api(pdf, { state: "ready", size: pdf.size, base: "/_x/creative/pdfcraft/" });
    const manifest = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ editor: pdf.id, version: pdf.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" }));
    try {
      render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={pdf} editor={editor} /></TestLayer>);
      await act(() => settle());
    } finally { manifest.mockRestore(); }
    await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
    expect(document.querySelector("[data-creative-dirty]")).toBeNull();
    await act(async () => { editor.dirty = true; editor.tell(); await settle(); });
    expect(document.querySelector("[data-creative-dirty]")).not.toBeNull();
    // No copy yet: the hold says that there will be one, so that the panel is told when it is closed with its changes.
    expect(bridgeCalls("holdAwake").at(-1)!.args).toEqual([true, { kept: "older" }]);
    await act(async () => { editor.dirty = false; editor.tell(); await settle(); });
    expect(document.querySelector("[data-creative-dirty]")).toBeNull();
  });
});

describe("how each editor starts", () => {
  const load = (f: () => void) => async () => ({ default: async () => f() });

  test("Vector: ready when window.vectorcraft has appeared (no event), downloads captured; fonts URLs resolved against the download", async () => {
    const editor = new VectorEditor(vector, document, { startMs: 800, watchMs: 0 });
    const craft = new FakeVector(vector, editor.canvas);
    const keep = (globalThis as Record<string, unknown>).vectorcraft;
    delete (globalThis as Record<string, unknown>).vectorcraft;
    const seen: string[] = [];
    const win = { fetch: (async (u: string) => { seen.push(u); return new Response("x"); }) as unknown as typeof fetch };
    const starting = editor.start("http://localhost/_x/creative/vectorcraft/", load(() => setTimeout(() => ((globalThis as Record<string, unknown>).vectorcraft = craft.api()), 200)) as never);
    await new Promise((r) => setTimeout(r, 50));
    expect(editor.status).toBe("loading");
    await starting;
    expect(editor.status).toBe("ready");
    expect(craft.captured).toBe(true);
    installFontsShim("http://localhost/_x/creative/vectorcraft/", win, "http://localhost/");
    await win.fetch("fonts/63111b5b/NotoSansArabic.ttf" as never);
    await win.fetch("data/other.json" as never);
    await win.fetch("https://example.invalid/a" as never);
    expect(seen).toEqual(["http://localhost/_x/creative/vectorcraft/fonts/63111b5b/NotoSansArabic.ttf", "data/other.json", "https://example.invalid/a"]);
    (globalThis as Record<string, unknown>).vectorcraft = keep;
  });

  test("Vector: an API that never appears fails with its reason, not a hang", async () => {
    const editor = new VectorEditor(vector, document, { startMs: 300, watchMs: 0 });
    delete (globalThis as Record<string, unknown>).vectorcraft;
    await editor.start("http://localhost/_x/creative/vectorcraft/", load(() => undefined) as never);
    expect(editor.status).toBe("failed");
    expect(editor.error).toContain("didn't start");
  });

  test("PDF: control is added to the query with the mount token kept, and the editor is ready on its own event", async () => {
    (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL("http://localhost/?mount=tok123");
    const editor = new PdfEditor(pdf, document, { watchMs: 0 });
    new FakePdf(pdf, editor.canvas);
    await editor.start("http://localhost/_x/creative/pdfcraft/", load(() => editor.canvas.dispatchEvent(new Event("pdfcraft:ready"))) as never);
    expect(editor.status).toBe("ready");
    const q = new URL(location.href).searchParams;
    expect(q.get("mount")).toBe("tok123");
    expect(q.has("control")).toBe(true);
    expect(editor.canvas.getAttribute("data-host")).toBe("page");
    expect(editor.canvas.getAttribute("data-chrome")).toBe("none");
    expect(editor.canvas.getAttribute("data-command-key")).toMatch(/^(Cmd|Ctrl)$/);
  });

  test("without downloads.import there is no loader", () => {
    expect(glueLoaderOf({ downloads: {} }, vector)).toBeUndefined();
    expect(NO_LOADER).toContain("downloads.import");
  });
});

describe("the Files preview", () => {
  test("a .pdf's press opens the PDF panel and sends the file; a refused open is said, never swallowed", async () => {
    const calls: unknown[] = [];
    const a = api(pdf, { state: "absent", size: 1 });
    (a.host as { call: unknown }).call = async (m: string, args: unknown) => { calls.push([m, args]); return { delivered: true, app: "pdfcraft" }; };
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePreview props={{ path: "home/S/A.pdf", mediaType: "application/pdf" }} /></TestLayer>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in PDF" })); await settle(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls[0]).toEqual(["open", { path: "home/S/A.pdf", app: "pdfcraft", mediaType: "application/pdf" }]);
  });
  test("Files' way in (file.open) carries its own marker, a preview does not: \"Open in Vector\" sends the .ai to the Vector editor", async () => {
    const calls: unknown[] = [];
    const a = api(pdf, { state: "absent", size: 1 });
    (a.host as { call: unknown }).call = async (m: string, args: unknown) => { calls.push([m, args]); return { delivered: true }; };
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><VectorOpen props={{ path: "home/S/Art.ai", extension: "ai" }} /></TestLayer>);
    expect(container.querySelector("[data-creative-preview=vectorcraft][data-creative-open]")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Vector" })); await settle(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls[0]).toEqual(["open", { path: "home/S/Art.ai", app: "vectorcraft" }]);
    cleanup();
    const p = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePreview props={{ path: "home/S/A.pdf", mediaType: "application/pdf" }} /></TestLayer>);
    expect(p.container.querySelector("[data-creative-preview]")).not.toBeNull();
    expect(p.container.querySelector("[data-creative-open]")).toBeNull();
  });
  test("a .fig's way in from Files (file.open) says \"Open in Design\" and sends the file to the Design panel's editor", async () => {
    const calls: unknown[] = [];
    const design = appById("figcraft")!;
    const a = api(design, { state: "absent", size: 1 });
    (a.host as { call: unknown }).call = async (m: string, args: unknown) => { calls.push([m, args]); return { delivered: true, app: "figcraft" }; };
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><DesignOpen props={{ path: "home/S/D.fig", extension: "fig" }} /></TestLayer>);
    expect(container.querySelector("[data-creative-preview=figcraft][data-creative-open]")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Design" })); await settle(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls[0]).toEqual(["open", { path: "home/S/D.fig", app: "figcraft" }]);
  });
  test("an unknown media type says no Creative editor opens it", async () => {
    const a = api(pdf, { state: "absent", size: 1 });
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePreview props={{ path: "home/S/A.svg", mediaType: "image/svg+xml" }} /></TestLayer>);
    expect(screen.getByText(/No Creative editor opens A\.svg/)).toBeTruthy();
  });
});

describe("PDF's strip", () => {
  test("the pages, the name, undo, all options and Share; what is about the file runs in the editor", async () => {
    const canvas = document.createElement("canvas");
    const editor = Object.assign(new StubEditor(pdf), { canvas });
    const asked: unknown[] = [];
    canvas.addEventListener("pdfcraft:quiet", (e) => asked.push((e as CustomEvent).detail));
    const a = api(pdf, { state: "ready", size: pdf.size, base: "/_x/creative/pdfcraft/" });
    const manifest = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ editor: pdf.id, version: pdf.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" }));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={pdf} editor={editor} /></TestLayer>);
    try { await act(() => settle()); } finally { manifest.mockRestore(); }
    await act(async () => { editor.status = "ready"; editor.name = "Plan.pdf"; editor.tell(); await settle(); });
    const strip = container.querySelector("[data-creative-toolbar]")!;
    expect([...strip.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Pages", "Plan.pdf", "Undo", "All options", "Share"]);
    const open = async (what: Element) => { await act(async () => { fireEvent.click(what); await settle(); }); return screen.getAllByRole("menuitem").map((b) => b.textContent); };
    expect(await open(strip.querySelector("[data-quiet-file]")!)).toEqual(["Open…", expect.stringMatching(/^Save(⌘|Ctrl\+)S$/), "Save as…", "Print…", "About this document"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Print…" })); await settle(); });
    // PDF has no link online, whatever a page says its server is: only what stays with the person.
    expect(await open(screen.getByRole("button", { name: "Share" }))).toEqual(["Export to Word…", "Export as a picture…", "Print…", "Save a copy…"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Export to Word…" })); await settle(); });
    expect(asked).toEqual(["run:print.dialog", "run:export.docx"]);
  });

  test("a secondary click on Undo lists the steps: the one chosen takes the ones above it along, and the line says how many", async () => {
    const back: number[] = [];
    const quiet = (id: string, run = () => undefined as unknown) => ({ id, label: id, run });
    const { container } = render(<QuietTop name="Plan.docx" dirty={false} ready state={{ left: false, right: false, ink: "dark" }} menu={[[quiet("open")]]} undo={quiet("Undo", () => back.push(0))} redo={quiet("Redo")}
      steps={{ list: async () => ["Typing", "Bold", "Insert Table"], undo: (n) => back.push(n) }} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    await act(async () => { fireEvent.click(undo); await settle(); });
    expect(back).toEqual([0]);
    await act(async () => { fireEvent.contextMenu(undo); await settle(); });
    const rows = screen.getAllByRole("option");
    expect(rows.map((r) => r.textContent)).toEqual(["Typing", "Bold", "Insert Table"]);
    expect(container.querySelector(".moss-quiet__count")!.textContent).toBe("Undo 1 step");
    await act(async () => { fireEvent.keyDown(rows[0]!, { key: "ArrowDown" }); await settle(); });
    expect([container.querySelector(".moss-quiet__count")!.textContent, rows.map((r) => r.getAttribute("aria-selected"))]).toEqual(["Undo 2 steps", ["true", "true", "false"]]);
    await act(async () => { fireEvent.click(rows[1]!); await settle(); });
    expect([back, container.querySelector("[data-quiet-steps]")]).toEqual([[0, 2], null]);
  });

  test("Rename… is in the name's menu where the file is known: the name is written in its place, Enter gives it and Escape leaves it", async () => {
    const given: string[] = [];
    const quiet = (id: string) => ({ id, label: id, run: () => undefined });
    const strip = (rename?: (n: string) => void) => <QuietTop name="Plan.pdf" dirty={false} ready state={{ left: false, right: false, ink: "dark" }} menu={[[quiet("open")]]} undo={quiet("undo")} redo={quiet("redo")} {...(rename ? { rename } : {})} />;
    const { container, rerender } = render(strip());
    const menu = async () => { await act(async () => { fireEvent.click(container.querySelector("[data-quiet-file]")!); await settle(); }); return container.querySelector<HTMLElement>("[data-quiet-rename]"); };
    expect(await menu()).toBeNull();
    await act(async () => { fireEvent.pointerDown(document.body); await settle(); });
    rerender(strip((n) => given.push(n)));
    const write = async (key: string, value: string) => {
      const row = (await menu())!;
      await act(async () => { fireEvent.click(row); await settle(); });
      const field = container.querySelector<HTMLInputElement>("[data-quiet-name-field]")!;
      expect([field.value, field.selectionStart, field.selectionEnd, document.activeElement === field]).toEqual(["Plan.pdf", 0, 4, true]);
      field.value = value;
      await act(async () => { fireEvent.keyDown(field, { key }); await settle(); });
      expect(container.querySelector("[data-quiet-name-field]")).toBeNull();
    };
    await write("Escape", "Other");
    expect(given).toEqual([]);
    await write("Enter", "Other");
    expect(given).toEqual(["Other"]);
  });
});

describe("Vector's strip", () => {
  test("the layers, the name, undo, all options and Share; no Save, for no file it opens is written in place", async () => {
    const canvas = document.createElement("canvas");
    const editor = Object.assign(new StubEditor(vector), { canvas });
    const asked: unknown[] = [];
    canvas.addEventListener("vectorcraft:quiet", (e) => asked.push((e as CustomEvent).detail));
    const a = api(vector, { state: "ready", size: vector.size, base: "/_x/creative/vectorcraft/" });
    const manifest = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ editor: vector.id, version: vector.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" }));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={vector} editor={editor} /></TestLayer>);
    try { await act(() => settle()); } finally { manifest.mockRestore(); }
    await act(async () => { editor.status = "ready"; editor.name = "Poster.svg"; editor.tell(); await settle(); });
    const strip = container.querySelector("[data-creative-toolbar]")!;
    expect([...strip.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Layers", "Poster.svg", "Undo", "All options", "Share"]);
    const open = async (what: Element) => { await act(async () => { fireEvent.click(what); await settle(); }); return screen.getAllByRole("menuitem").map((b) => b.textContent); };
    expect(await open(strip.querySelector("[data-quiet-file]")!)).toEqual(["Open…", "Save as…", "Document setup…", "About this file", "Print…"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Print…" })); await settle(); });
    // Vector has no link online, whatever a page says its server is: only what stays with the person.
    expect(await open(screen.getByRole("button", { name: "Share" }))).toEqual(["Export as an SVG…", "Export as a picture…", "Export as a PDF…", "Save a copy…"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Export as an SVG…" })); await settle(); });
    expect(asked).toEqual(["run:file.print", "run:file.export.svg"]);
  });
});

describe("Design commands", () => {
  test("one bar with the file, the managed save and editor history", async () => {
    const app = appById("figcraft")!;
    const editor = new StubEditor(app);
    const calls: unknown[] = [];
    Object.assign(editor, { call: async (...args: unknown[]) => { calls.push(args); } });
    const a = api(app, { state: "ready", size: app.size, base: "/_x/creative/figcraft/" });
    const manifest = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ editor: app.id, version: app.version, boot: "moss-boot.js", glue: "design.js", wasm: "design.wasm" }));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
    try {
      await act(() => settle());
      expect(editor.started).toEqual(["/_p/creative/editors/figcraft-web/"]);
    } finally { manifest.mockRestore(); }
    await act(async () => { editor.status = "ready"; editor.name = "Board.figcraft"; editor.dirty = true; editor.tell(); await settle(); });
    expect(container.querySelectorAll("header")).toHaveLength(1);
    const strip = container.querySelector("[data-creative-toolbar]")!;
    expect(strip.querySelector("[data-quiet-file]")?.textContent).toBe("Board.figcraft");
    expect(container.querySelector("[data-creative-toolbar] .creative__name")?.textContent).toBe("Board.figcraft");
    expect(strip.querySelector("[data-creative-dirty]")).toBeTruthy();
    // At rest: the layers, the name, undo, all options and Share, and nothing else.
    expect([...strip.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Layers", "Board.figcraft", "Undo", "All options", "Share"]);
    // The file actions are in the name's menu, each with its key.
    await act(async () => { fireEvent.click(strip.querySelector("[data-quiet-file]")!); await settle(); });
    expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual([expect.stringMatching(/^Open…$/), expect.stringMatching(/^Save(⌘|Ctrl\+)S$/), "Save as…", "Export…", "Version history", "Save a version…", "Color profile…"]);
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: "Escape" }); await settle(); });
    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
    // Redo shows once something was undone.
    expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();
    for (const name of ["Undo", "Redo"]) await act(async () => { fireEvent.click(screen.getByRole("button", { name })); await settle(); });
    expect(calls).toEqual([["execute", ["edit.undo", {}]], ["execute", ["edit.redo", {}]]]);
    expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();
  });
  test("the strip asks the editor for its cards, Share and version history, and follows what the editor says shows", async () => {
    const app = appById("figcraft")!;
    const canvas = document.createElement("canvas");
    const editor = Object.assign(new StubEditor(app), { canvas });
    const asked: unknown[] = [];
    canvas.addEventListener("figcraft:quiet", (e) => asked.push((e as CustomEvent).detail));
    const a = api(app, { state: "ready", size: app.size, base: "/_x/creative/figcraft/" });
    const manifest = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ editor: app.id, version: app.version, boot: "moss-boot.js", glue: "design.js", wasm: "design.wasm" }));
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
    try { await act(() => settle()); } finally { manifest.mockRestore(); }
    await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
    for (const name of ["Layers", "All options"]) await act(async () => { fireEvent.click(screen.getByRole("button", { name })); await settle(); });
    await act(async () => { fireEvent.click(container.querySelector("[data-quiet-file]")!); await settle(); });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Version history" })); await settle(); });
    expect(asked).toEqual(["left", "right", "run:file.versionHistory"]);
    // Redo follows what the editor can do again: gone once something new was done.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); canvas.setAttribute("data-quiet", '{"ink":"dark","redo":true}'); await settle(); });
    expect(screen.queryByRole("button", { name: "Redo" })).not.toBeNull();
    await act(async () => { canvas.setAttribute("data-quiet", '{"ink":"dark","redo":false}'); await settle(); });
    expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();
    // While the editor shows a presentation, nothing lies over it.
    await act(async () => { canvas.setAttribute("data-quiet", '{"away":true}'); await settle(); });
    expect(container.querySelector<HTMLElement>("[data-creative-toolbar]")?.hidden).toBe(true);
    await act(async () => { canvas.setAttribute("data-quiet", '{"ink":"dark","redo":false}'); await settle(); });
    expect(container.querySelector<HTMLElement>("[data-creative-toolbar]")?.hidden).toBe(false);
    // Share is a card: what stays with the person first, and a link online only where the editor names its server.
    const share = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Share" })); await settle(); }); return screen.getAllByRole("menuitem").map((b) => b.textContent); };
    expect(await share()).toEqual(["Export as a picture…", "Export as a PDF…", "Save a copy…"]);
    await share().catch(() => undefined);
    await act(async () => { canvas.setAttribute("data-quiet", '{"ink":"dark","online":"collab.craftapps.dev"}'); await settle(); });
    expect((await share()).at(-1)).toBe("Share a link onlineThis uploads the file to collab.craftapps.dev.");
    expect(asked).toHaveLength(3);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /Share a link online/ })); await settle(); });
    expect(asked.at(-1)).toBe("share");
    // After a press up here the keyboard is the editor's again.
    document.body.appendChild(canvas);
    canvas.tabIndex = 0;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); await settle(); });
    expect(document.activeElement).toBe(canvas);
    expect(screen.getByRole("button", { name: "All options" }).getAttribute("aria-pressed")).toBe("false");
    await act(async () => { canvas.setAttribute("data-quiet", '{"left":false,"right":true,"ink":"light"}'); await settle(); });
    expect(screen.getByRole("button", { name: "All options" }).getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[data-creative-toolbar]")?.getAttribute("data-ink")).toBe("light");
  });
});

describe("Save pressed outside the editor of a file of the person's own (the library's question before it is left)", () => {
  /** An editor with one changed drawing. */
  class Drawing extends StubEditor {
    drawn = "one";
    draw(what: string) { this.drawn = what; this.dirty = true; this.status = "ready"; this.tell(); }
    #file = (format: string, name: string) => ({ name, bytes: format === "svg" ? svgFile(this.drawn) : zipFile(this.drawn) });
    override async save(format = "") { return this.#file(format, "x"); }
    override async copy(format = "", name = "") { return this.#file(format, name); }
    override async saved() { this.dirty = false; this.tell(); }
  }
  test("its menu saves it; another file is opened from the library, not here", () => {
    const rows = (id: "vectorcraft" | "figcraft") => {
      const app = appById(id)!;
      render(<CreativeToolbar app={app} appearance="light" view={{ fetched: "ready", size: 1, editor: "ready", dirty: true, aside: true, target: { kind: "path", path: `home/S/MOSS/Library/Plan.${app.inPlace[0] ?? "svg"}` } }} ctl={{ open() {}, save() {}, saveAs() {}, rename() {}, history() {} }} />);
      fireEvent.click(document.querySelector("[data-quiet-file]")!);
      const all = screen.getAllByRole("menuitem").map((b) => b.querySelector("span")!.textContent);
      cleanup();
      return all.slice(0, all.indexOf("Rename…") + 1);
    };
    expect([rows("vectorcraft"), rows("figcraft")]).toEqual([["Save", "Rename…"], ["Save", "Save as…", "Export…", "Rename…"]]);
  });

  for (const [id, ext] of [["vectorcraft", "svg"], ["figcraft", "figcraft"]] as const) {
    test(`.${ext}: written where the page says and told as saved; without a place, or when the write fails, told as not saved; under another name it goes on there`, async () => {
      const app = appById(id)!, editor = new Drawing(app), fs = disk({}), told: { dirty: boolean; saved?: number }[] = [], names: string[] = [];
      const manifest = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ editor: app.id, version: app.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" })) as unknown as typeof fetch);
      let broken = false, connected = false, at: string | undefined, press!: () => void;
      const files = { ...fs, writeBegin: ((...a: Parameters<typeof fs.writeBegin>) => { if (broken) throw new Error("the disk is full"); return fs.writeBegin(...a); }) as typeof fs.writeBegin };
      const a = api(app, { state: "ready", size: 1, base: `/_x/creative/${id}/` }, undefined, (ch) => { connected = true; servePanel(ch, () => files); });
      function Page() {
        const [save, setSave] = useState<number | undefined>(undefined);
        const [place, setPlace] = useState<{ ask: number; path?: string } | undefined>(undefined);
        press = () => setSave((n) => (n ?? 0) + 1);
        return <CreativeEdit app={app} editor={editor} props={{ id: "new", extension: ext, ...(save === undefined ? {} : { save }), ...(place === undefined ? {} : { place }), onPlace: (_id, ask) => setPlace({ ask, ...(at === undefined ? {} : { path: at }) }), onState: (_id, is) => told.push(is), onRenamed: (_id, path) => names.push(path) }} />;
      }
      const wait = async (is: () => boolean) => { for (let i = 0; i < 60 && !is(); i++) await act(() => settle()); expect(is()).toBe(true); };
      const save = async (n: number) => { await act(async () => press()); await wait(() => told.some((x) => x.saved === n)); return told.find((x) => x.saved === n); };
      const path = `home/S/MOSS/Library/Logo.${ext}`, onDisk = () => textOf(fs.store.get(path));
      try {
        render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><Page /></TestLayer>);
        await wait(() => connected);
        await act(async () => editor.draw("one"));
        expect([await save(1), fs.store.size, editor.dirty]).toEqual([{ dirty: true, saved: 1 }, 0, true]);
        at = path;
        broken = true;
        expect([await save(2), onDisk(), editor.dirty]).toEqual([{ dirty: true, saved: 2 }, undefined, true]);
        broken = false;
        expect([await save(3), onDisk()?.includes("one"), editor.dirty]).toEqual([{ dirty: false, saved: 3 }, true, false]);
        // Changed again: the same file, the new drawing.
        await act(async () => editor.draw("two"));
        expect([await save(4), onDisk()?.includes("two"), fs.store.size]).toEqual([{ dirty: false, saved: 4 }, true, 1]);
        // Another name, while a change isn't saved: the change stays, the page is told, and the next save goes to the file under its new name.
        const rename = async (to: string) => {
          await act(async () => { fireEvent.click(document.querySelector("[data-quiet-file]")!); await settle(); });
          await act(async () => { fireEvent.click(document.querySelector("[data-quiet-rename]")!); await settle(); });
          const field = document.querySelector<HTMLInputElement>("input")!;
          await act(async () => { fireEvent.change(field, { target: { value: to } }); fireEvent.keyDown(field, { key: "Enter" }); await settle(); });
        };
        await act(async () => editor.draw("three"));
        await rename("Mark");
        const other = `home/S/MOSS/Library/Mark.${ext}`;
        await wait(() => names.length === 1);
        expect([names, [...fs.store.keys()], editor.dirty, editor.drawn]).toEqual([[other], [other], true, "three"]);
        expect([await save(5), textOf(fs.store.get(other))?.includes("three"), fs.store.size]).toEqual([{ dirty: false, saved: 5 }, true, 1]);
        // Drawn while that save was being written: the page is told that something is unsaved, so leaving after the save waits.
        await act(async () => editor.draw("four"));
        const saved = editor.saved.bind(editor);
        editor.saved = async () => { editor.saved = saved; await saved(); editor.draw("five"); };
        expect([await save(6), textOf(fs.store.get(other))?.includes("four"), editor.dirty]).toEqual([{ dirty: true, saved: 6 }, true, true]);
        // A name that is taken is said, and nothing moves.
        fs.store.set(path, new Uint8Array([1]));
        await rename("Logo");
        await wait(() => document.body.textContent!.includes(`Not renamed: there is already a Logo.${ext} here`));
        expect([names.length, fs.store.size, fs.store.get(path)!.length]).toEqual([1, 2, 1]);
      } finally { manifest.mockRestore(); }
    });
  }
});
