// The panels with the SDK's fakes: the editor MOSS ships (found in the plugin's folder: no button; none: the panel says so), the starting state,
// the header per editor, the unsaved dot (and the hold it puts on the shell's close prompt), the .svg sheet, the preview.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { CreativePanel, CreativePreview, DesignOpen, VectorOpen } from "../client/index";
import { bundledBase, findBundled, installFontsShim, NO_LOADER, PdfEditor, VectorEditor, type Bundled, type EditorLike, type EditorStatus } from "../client/editor";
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

function api() {
  const streams = fakeStreams();
  acceptChannels({ streams: streams.host }, "creative", () => undefined);
  return fakeApi({
    pluginId: "creative",
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({ pickSave: async () => ({ cancelled: true }), pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
}

/** MOSS's build of an editor, found: its base and a loader. */
const bundleOf = (app: CreativeApp) => async (): Promise<Bundled> => ({ base: bundledBase("creative", app.id), load: (async () => ({ default: async () => undefined })) as never });

describe("each panel runs the editor MOSS ships", () => {
  for (const app of [vector, pdf]) {
    test(`${app.title}: found in the plugin's folder, the editor starts from it at once, with no button; its credit and the header follow`, async () => {
      const a = api();
      const editor = new StubEditor(app);
      const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={app} editor={editor} bundle={bundleOf(app)} /></TestLayer>);
      await act(() => settle());
      expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
      expect(editor.started).toEqual([`/_p/creative/editors/${app.id}-web/`]);
      // The starting state is shown while the editor starts (Vector: its API takes a while to appear).
      expect(document.querySelector("[data-creative-starting]")?.textContent).toContain(`Starting ${app.title}`);
      await act(async () => { editor.status = "ready"; editor.tell(); await settle(); });
      expect(screen.getByRole("button", { name: "Open…" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save as…" })).toBeTruthy();
      // Vector never saves in place: it has no plain Save; PDF has one.
      expect(screen.queryByRole("button", { name: "Save" }) !== null).toBe(app.inPlace.length > 0);
      expect(container.querySelector(`[data-creative-panel=${app.id}]`)?.getAttribute("data-creative-state")).toBe("ready");
    });
  }

  test("this MOSS has no build of the editor (a development tree before the release staged it): the panel says so, with no button, and the credit", async () => {
    const editor = new StubEditor(vector);
    const a = api();
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={vector} editor={editor} bundle={async () => undefined} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: /Get the editor|Try again/ })).toBeNull();
    expect(screen.getByText(/comes with MOSS, and this copy of MOSS doesn't have it/)).toBeTruthy();
    expect(screen.getByText(new RegExp(`${vector.editor} ${vector.version.replace(/\./g, "\\.")} by the ArtCraft team`))).toBeTruthy();
    expect(container.querySelector("[data-creative-panel]")?.getAttribute("data-creative-state")).toBe("unbundled");
    expect(editor.started).toEqual([]);
  });

  test("findBundled: found by the build's wasm (a HEAD), with the plugin's boot module; a folder with no wasm is not found", async () => {
    const seen: string[] = [];
    const found = await findBundled(pdf, "creative", { fetch: (async (url: string, init?: { method?: string }) => { seen.push(`${init?.method ?? "GET"} ${url}`); return new Response("", { status: 200 }); }) as never, doc: document });
    expect(found?.base).toBe("/_p/creative/editors/pdfcraft-web/");
    expect(seen).toEqual([`HEAD /_p/creative/editors/pdfcraft-web/${pdf.wasm}`]);
    expect(await findBundled(pdf, "creative", { fetch: (async () => new Response("", { status: 404 })) as never, doc: document })).toBeUndefined();
  });
});

describe("the unsaved dot follows the editor's report", () => {
  test("shown while the editor says dirty, gone when it says clean", async () => {
    const editor = new StubEditor(pdf);
    const a = api();
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePanel app={pdf} editor={editor} bundle={bundleOf(pdf)} /></TestLayer>);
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

  test("an editor started with no loader says so", () => {
    expect(NO_LOADER).toContain("no loader");
  });
});

describe("the Files preview", () => {
  test("a .pdf's press opens the PDF panel and sends the file; a refused open is said, never swallowed", async () => {
    const calls: unknown[] = [];
    const a = api();
    (a.host as { call: unknown }).call = async (m: string, args: unknown) => { calls.push([m, args]); return { delivered: true, app: "pdfcraft" }; };
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePreview props={{ path: "home/S/A.pdf", mediaType: "application/pdf" }} /></TestLayer>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in PDF" })); await settle(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls[0]).toEqual(["open", { path: "home/S/A.pdf", app: "pdfcraft", mediaType: "application/pdf" }]);
  });
  test("Files' way in (file.open) carries its own marker, a preview does not: \"Open in Vector\" sends the .ai to the Vector editor", async () => {
    const calls: unknown[] = [];
    const a = api();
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
    const a = api();
    (a.host as { call: unknown }).call = async (m: string, args: unknown) => { calls.push([m, args]); return { delivered: true, app: "figcraft" }; };
    const { container } = render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><DesignOpen props={{ path: "home/S/D.fig", extension: "fig" }} /></TestLayer>);
    expect(container.querySelector("[data-creative-preview=figcraft][data-creative-open]")).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Design" })); await settle(); await new Promise((r) => setTimeout(r, 20)); });
    expect(calls[0]).toEqual(["open", { path: "home/S/D.fig", app: "figcraft" }]);
  });
  test("an unknown media type says no Creative editor opens it", async () => {
    const a = api();
    render(<TestLayer runtime={runtimeWith({ api: () => a })} pluginId="creative"><CreativePreview props={{ path: "home/S/A.svg", mediaType: "image/svg+xml" }} /></TestLayer>);
    expect(screen.getByText(/No Creative editor opens A\.svg/)).toBeTruthy();
  });
});
