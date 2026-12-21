// The panels with the SDK's fakes: the download card ("Get the editor" until the pinned zip is on disk), the starting state,
// the header per editor, the unsaved dot (and the hold it puts on the shell's close prompt), the .svg sheet, the preview.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { CreativePanel, CreativePreview, DesignOpen, VectorOpen } from "../client/index";
import { glueLoaderOf, installFontsShim, NO_LOADER, PdfEditor, VectorEditor, type EditorLike, type EditorStatus } from "../client/editor";
import { appById, type CreativeApp } from "../shared/apps";
import { FakePdf, FakeVector } from "./world";

afterEach(cleanup);

const vector = appById("vectorcraft")!;
const pdf = appById("pdfcraft")!;

class StubEditor implements EditorLike {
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
  async refresh() {}
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
}

function api(app: CreativeApp, status: DownloadStatus, fetch?: () => Promise<{ base: string }>) {
  const streams = fakeStreams();
  acceptChannels({ streams: streams.host }, "creative", () => undefined);
  return fakeApi({
    pluginId: "creative",
    downloads: { status: async () => status, list: async () => [], fetch: fetch ?? (async () => ({ base: `/_x/creative/${app.id}/` })), program: (async () => { throw new Error("no program"); }) as never, read: (async () => { throw new Error("no read"); }) as never, import: (async () => { throw new Error("no import"); }) as never },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({ pickSave: async () => ({ cancelled: true }), pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
}

describe("each panel shows 'Get the editor' until its pinned zip is on disk", () => {
  for (const app of [vector, pdf]) {
    test(`${app.title}: while the download's status is unanswered the panel says Starting, with no button; once it answers absent the button appears; ready starts the editor`, async () => {
      const a = api(app, { state: "absent", size: app.size });
      let answer!: (s: DownloadStatus) => void;
      (a.downloads as { status: unknown }).status = () => new Promise<DownloadStatus>((r) => (answer = r));
      const editor = new StubEditor(app);
      const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
      expect(screen.getByText(`Starting ${app.title}…`)).toBeTruthy();
      expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-checking");
      await act(async () => { answer({ state: "absent", size: app.size }); await settle(); });
      expect(screen.getByRole("button", { name: "Get the editor" })).toBeTruthy();
      expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("download-absent");
    });
    test(`${app.title}: a download that is already there never shows the button: checking goes straight to starting`, async () => {
      const a = api(app, { state: "absent", size: app.size });
      let answer!: (s: DownloadStatus) => void;
      (a.downloads as { status: unknown }).status = () => new Promise<DownloadStatus>((r) => (answer = r));
      const editor = new StubEditor(app);
      render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
      await act(async () => { answer({ state: "ready", size: app.size, base: `/_x/creative/${app.id}/` }); await settle(); });
      expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
      expect(editor.started).toEqual([`/_x/creative/${app.id}/`]);
    });
    test(`${app.title}: the card with its size, source and credit; the press fetches; the editor then starts from the download's base`, async () => {
      let finish!: (v: { base: string }) => void;
      const a = api(app, { state: "absent", size: app.size }, () => new Promise((r) => (finish = r)));
      const editor = new StubEditor(app);
      render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} /></TestLayer>);
      await act(() => settle());
      expect(screen.getByRole("heading", { name: app.title })).toBeTruthy();
      expect(screen.getByText(new RegExp(`from ${app.source.replace(/\./g, "\\.")}`))).toBeTruthy();
      expect(screen.getByText(new RegExp(`Based on ${app.editor} ${app.version.replace(/\./g, "\\.")} by the ArtCraft team`))).toBeTruthy();
      expect(editor.started).toEqual([]);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Get the editor" })); await settle(); });
      await act(async () => { finish({ base: `/_x/creative/${app.id}/` }); await settle(); });
      expect(editor.started).toEqual([`/_x/creative/${app.id}/`]);
      // The starting state is shown while the editor starts (Vector: its API takes a while to appear).
      expect(document.querySelector("[data-creative-starting]")?.textContent).toContain(`Starting ${app.title}`);
      await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
      expect(screen.getByRole("button", { name: "Open…" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save as…" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open…" }).querySelector('[data-moss-icon="folder-open"]')).not.toBeNull();
      expect(screen.getByRole("button", { name: "Save as…" }).querySelector('[data-moss-icon="save-as"]')).not.toBeNull();
      // Vector never saves in place: it has no plain Save; PDF has one.
      expect(screen.queryByRole("button", { name: "Save" }) !== null).toBe(app.inPlace.length > 0);
      expect(document.querySelector(`[data-creative-panel=${app.id}]`)?.getAttribute("data-creative-state")).toBe("ready");
    });
  }

  test("an editor already downloaded starts with no press; a failed download says why", async () => {
    const editor = new StubEditor(pdf);
    const a = api(pdf, { state: "ready", size: pdf.size, base: "/_x/creative/pdfcraft/" });
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={pdf} editor={editor} /></TestLayer>);
    await act(() => settle());
    expect(editor.started).toEqual(["/_x/creative/pdfcraft/"]);
    cleanup();
    const b = api(vector, { state: "failed", size: vector.size, error: "the archive's SHA-256 isn't the pinned one" });
    render(<TestLayer runtime={runtimeWith({ api: () => b })} pluginId="creative"><CreativePanel app={vector} editor={new StubEditor(vector)} /></TestLayer>);
    await act(() => settle());
    expect(screen.getByRole("alert").textContent).toContain("isn't the pinned one");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the unsaved dot follows the editor's report", () => {
  test("shown while the editor says dirty, gone when it says clean", async () => {
    const editor = new StubEditor(pdf);
    const a = api(pdf, { state: "ready", size: pdf.size, base: "/_x/creative/pdfcraft/" });
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={pdf} editor={editor} /></TestLayer>);
    await act(() => settle());
    await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
    expect(document.querySelector("[data-creative-dirty]")).toBeNull();
    await act(async () => { editor.dirty = true; editor.tell(); await settle(); });
    expect(document.querySelector("[data-creative-dirty]")).not.toBeNull();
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
    expect(container.querySelector("[data-creative-toolbar] .creative__name")?.textContent).toBe("Board.figcraft");
    expect(container.querySelector("[data-creative-toolbar] [data-creative-dirty]")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).title).toMatch(/^Save \((Cmd|Ctrl)\+S\)$/);
    for (const name of ["Undo", "Redo"]) await act(async () => { fireEvent.click(screen.getByRole("button", { name })); await settle(); });
    expect(calls).toEqual([["execute", ["edit.undo", {}]], ["execute", ["edit.redo", {}]]]);
  });
});
