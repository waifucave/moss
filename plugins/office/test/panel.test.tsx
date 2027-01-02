// A panel with the SDK's fakes: its download card (not fetched → "Get the editor" → progress → the editor starts; a
// failed download → its reason and a retry), its header once the editor is up, and its saves: Save writes the open
// file through the host half, a new document or an import-only format goes to Save as… in the native format, and a file
// the editor hands over on its own (an export) is held for Save as…, never written over the open file.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type Channel, type DownloadStatus, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { emitLayerMessage, fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EditorTheme } from "../client/craft-theme";
import { PanelController } from "../client/controller";
import { bundledBase, findBundled, glueLoaderOf, NO_LOADER } from "../client/editor";
import type { Bundled, CellFormat, EditorChrome, EditorFiles, EditorLike, EditorStatus, HeldFile, OpenResult } from "../client/editor";
import { OfficeEdit, OfficePanel, OfficePreview } from "../client/index";
import { QuietBar } from "../client/quiet-bar";
import { appById, type OfficeApp } from "../shared/apps";
import { SAVE_REFUSED_LINE } from "../shared/save";
import { FALLBACK_NOTE, refusalLine, UNCHECKED_LINE, UNREADABLE_NOTE, type Refused } from "../shared/save-guard";
import type { ToHost } from "../shared/wire";
import { CT, makePackage, noise, type Part } from "./package";

afterEach(cleanup);

const zip = (n = 64) => {
  const b = new Uint8Array(n);
  b.set([0x50, 0x4b, 0x03, 0x04]);
  return b;
};

class FakeEditor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  started: string[] = [];
  loaders: (((f: string) => Promise<unknown>) | undefined)[] = [];
  opened: { name: string; size: number }[] = [];
  calls: { method: string; args: unknown[] }[] = [];
  saves: string[] = [];
  saveSize = 64;
  copies: { format: string; name: string }[] = [];
  confirms: boolean[] = [];
  savedNames: string[] = [];
  readonly canvas = document.createElement("canvas");
  #change = new Set<() => void>();
  #held = new Set<(f: HeldFile) => void>();
  constructor(readonly app: OfficeApp) {}
  tell() { for (const f of [...this.#change]) f(); }
  files: (EditorFiles | undefined)[] = [];
  themes: EditorTheme[] = [];
  chrome: EditorChrome[] = [];
  async start(base: string, load?: (f: string) => Promise<never>, files?: EditorFiles) { this.started.push(base); this.loaders.push(load); this.files.push(files); this.status = "loading"; this.tell(); }
  setTheme(t: EditorTheme) { this.themes.push(t); }
  setChrome(chrome: EditorChrome) { this.chrome.push(chrome); }
  #format = new Set<(f: CellFormat) => void>();
  onFormat(fn: (f: CellFormat) => void) { this.#format.add(fn); return () => this.#format.delete(fn); }
  sayFormat(f: CellFormat) { for (const fn of [...this.#format]) fn(f); }
  becomeReady() { this.status = "ready"; this.tell(); }
  attach() {}
  async call(method: string, args: unknown[]) { this.calls.push({ method, args }); return { ok: method }; }
  /** What the next open answers: shown by the editor (the default), or not. */
  openAnswer: OpenResult = { opened: true };
  attempts: string[] = [];
  bound: string[] = [];
  async open(name: string, bytes: Uint8Array): Promise<OpenResult> {
    this.attempts.push(name);
    if (!this.openAnswer.opened) return this.openAnswer;
    this.name = name;
    this.opened.push({ name, size: bytes.length });
    this.tell();
    return { opened: true };
  }
  async bindActive(name: string) { this.bound.push(name); }
  async save(format: string) { this.saves.push(format); return { name: this.name ?? `x.${format}`, bytes: zip(this.saveSize) }; }
  copyBytes?: Uint8Array;
  copyFails?: string;
  copyDelay = 0;
  async copy(format: string, name: string, confirm = false) {
    this.confirms.push(confirm);
    this.copies.push({ format, name });
    if (this.copyDelay > 0) await new Promise((r) => setTimeout(r, this.copyDelay));
    if (this.copyFails !== undefined) throw new Error(this.copyFails);
    return { name, bytes: this.copyBytes ?? zip(Math.max(80, this.saveSize)) };
  }
  renamed(name: string) { this.name = name; this.tell(); }
  saved(name: string) { this.savedNames.push(name); this.name = name; this.dirty = false; this.tell(); }
  hand(f: HeldFile) { for (const fn of [...this.#held]) fn(f); }
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
  onHeld(fn: (f: HeldFile) => void) { this.#held.add(fn); return () => this.#held.delete(fn); }
}

const sheets = appById("gridcraft")!;
const slides = appById("deckcraft")!;
/** Sheets' bundled build, as findBundled answers it. */
const BUNDLED: Bundled = { base: "/_p/office/editors/gridcraft-web/", files: { glue: "gridcraft-web-abc.js", wasm: "gridcraft-web-abc_bg.wasm" }, load: async () => ({ default: async () => undefined }) as never, version: "0.20.0" };

/** A panel's world: the plugin API (its downloads controlled by the test), the host half's end of the channel (its
 *  writes recorded), and the picks the person makes. */
function world(o: { refuse?: string | Refused; failWrite?: string; status?: DownloadStatus; fetch?: () => Promise<{ base: string }>; save?: FilePickResult; openPick?: FilePickResult } = {}) {
  const streams = fakeStreams();
  const writes: { to: unknown; size: number }[] = [];
  const checks: { path: string; id?: string; result: unknown }[] = [];
  const hostChannels: Channel[] = [];
  acceptChannels({ streams: streams.host }, "office", (ch) => {
    hostChannels.push(ch);
    ch.on(async (msg, bytes, reply) => {
      const m = msg as ToHost;
      if (m.op === "write") {
        writes.push({ to: m.to, size: bytes?.length ?? 0 });
        if (o.failWrite !== undefined) reply?.fail(o.failWrite);
        else if (o.refuse !== undefined && m.to.kind === "path") await reply?.({ ok: false, refused: typeof o.refuse === "string" ? { kinds: o.refuse } : o.refuse });
        else await reply?.({ ok: true });
      } else {
        if (m.op === "checked") checks.push({ path: m.path, ...(m.id !== undefined ? { id: m.id } : {}), result: m.result });
        await reply?.({ ok: true });
      }
    });
  });
  let status: DownloadStatus = o.status ?? { state: "absent", size: sheets.size };
  let save = o.save;
  const picks: { kind: string; opts: unknown }[] = [];
  const api = fakeApi({
    pluginId: "office",
    downloads: { status: async () => status, list: async () => [], fetch: o.fetch ?? (async () => ({ base: "/_x/office/gridcraft/" })), read: (async () => { throw new Error("no read in this test"); }) as never, program: (async () => { throw new Error("no program in this test"); }) as never, import: (async () => { throw new Error("no import in this test"); }) as never },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({
      pickSave: async (opts) => { picks.push({ kind: "save", opts }); return save ?? { cancelled: true }; },
      pickOpen: async (opts) => { picks.push({ kind: "open", opts }); return o.openPick ?? { cancelled: true }; },
      url: (token) => `https://files.invalid/${token}`,
    }),
  });
  return { api, writes, checks, hostChannels, picks, setStatus: (s: DownloadStatus) => void (status = s), setSave: (p: FilePickResult) => void (save = p) };
}

const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!ok()) throw new Error(`never: ${what}`);
};

describe("the download card", () => {
  test("not fetched → the person's press → progress → ready, and the editor starts from the download's base", async () => {
    let finish!: (v: { base: string }) => void;
    const w = world({ fetch: () => new Promise((r) => (finish = r)) });
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor, pollMs: 5 });
    await c.init();
    expect(c.view.fetched).toBe("absent");
    expect(editor.started).toEqual([]);
    const fetching = c.getEditor();
    expect(c.view.fetched).toBe("fetching");
    w.setStatus({ state: "fetching", size: sheets.size, got: 7_000_000 });
    await until("progress", () => c.view.got === 7_000_000);
    finish({ base: "/_x/office/gridcraft/" });
    await fetching;
    expect(c.view.fetched).toBe("ready");
    expect(editor.started).toEqual(["/_x/office/gridcraft/"]);
    expect(c.view.editor).toBe("loading");
    editor.becomeReady();
    expect(c.view.editor).toBe("ready");
    c.dispose();
  });

  test("while the download's status is unanswered the panel says Starting, with no button; once it answers absent the button appears", async () => {
    const w = world();
    let answer!: (s: DownloadStatus) => void;
    (w.api.downloads as { status: unknown }).status = () => new Promise<DownloadStatus>((r) => (answer = r));
    const editor = new FakeEditor(slides);
    const runtime = runtimeWith({ api: () => w.api });
    const { container } = render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={slides} editor={editor} bundle={null} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(screen.getByText(`Starting ${slides.title}…`)).toBeTruthy();
    expect(container.querySelector("[data-office-state]")?.getAttribute("data-office-state")).toBe("download-checking");
    await act(async () => { answer({ state: "absent", size: sheets.size }); await settle(); });
    expect(screen.getByRole("button", { name: "Get the editor" })).toBeTruthy();
    expect(container.querySelector("[data-office-state]")?.getAttribute("data-office-state")).toBe("download-absent");
  });

  test("a failed download says why, and its retry fetches again", async () => {
    let n = 0;
    const w = world({ fetch: async () => { if (++n === 1) throw new Error("the archive's SHA-256 isn't the pinned one"); return { base: "/_x/office/gridcraft/" }; } });
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor, pollMs: 5 });
    await c.init();
    await c.getEditor();
    expect(c.view).toMatchObject({ fetched: "failed", fetchError: "the archive's SHA-256 isn't the pinned one" });
    await c.getEditor();
    expect(c.view.fetched).toBe("ready");
    expect(c.view.fetchError).toBeUndefined();
    expect(editor.started.length).toBe(1);
    c.dispose();
  });

  test("an editor already downloaded starts with no press", async () => {
    const w = world({ status: { state: "ready", size: sheets.size, base: "/_x/office/gridcraft/" } });
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor });
    await c.init();
    expect(editor.started).toEqual(["/_x/office/gridcraft/"]);
    c.dispose();
  });

  test("the editor's glue is loaded through the runtime's downloads.import, from its own download; without it there is no loader", async () => {
    const imported: [string, string][] = [];
    const w = world({ status: { state: "ready", size: sheets.size, base: "/_x/office/gridcraft/" } });
    (w.api.downloads as { import: unknown }).import = async (n: string, p: string) => { imported.push([n, p]); return { default: async () => undefined }; };
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor });
    await c.init();
    const mod = (await editor.loaders[0]!("gridcraft-web-1e8d4f6cb124dea7.js")) as { default: unknown };
    expect(typeof mod.default).toBe("function");
    expect(imported).toEqual([["gridcraft", "gridcraft-web-1e8d4f6cb124dea7.js"]]);
    c.dispose();
    expect(glueLoaderOf({ downloads: {} }, sheets)).toBeUndefined();
    expect(NO_LOADER).toContain("downloads.import");
  });

  test("drawn: the card with its size, source and credit, then progress, then the strip over the editor", async () => {
    let finish!: (v: { base: string }) => void;
    const w = world({ fetch: () => new Promise((r) => (finish = r)) });
    const editor = new FakeEditor(slides);
    const runtime = runtimeWith({ api: () => w.api });
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={slides} editor={editor} bundle={null} /></TestLayer>);
    await act(() => settle());
    expect(screen.getByText("Slides runs a presentation editor in this panel.")).toBeTruthy();
    expect(screen.getByText(/Based on DeckCraft 0\.20\.0 by the ArtCraft team \(MIT or Apache-2\.0\), in MOSS's own build of it/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Get the editor" })); await settle(); });
    w.setStatus({ state: "fetching", size: sheets.size, got: 7_226_000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 650)); await settle(); });
    expect(screen.getByText("Downloading… 7.2 of 14.5 MB")).toBeTruthy();
    await act(async () => { finish({ base: "/_x/office/gridcraft/" }); await settle(); });
    await act(async () => { editor.becomeReady(); await settle(); });
    // The Quiet strip: the file's actions are in its name's menu, and Present is asked of the editor.
    fireEvent.click(document.querySelector("[data-quiet-file]")!);
    expect(screen.getAllByRole("menuitem").map((row) => row.querySelector("span")?.textContent)).toEqual(["Open…", "Save", "Save as…", "Export…", "Print…", "About this presentation", "About Slides"]);
    const asked: string[] = [];
    editor.canvas.addEventListener("deckcraft:quiet", (e) => asked.push((e as CustomEvent<string>).detail));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export…" }));
    fireEvent.click(screen.getByRole("button", { name: "Slides" }));
    fireEvent.click(screen.getByRole("button", { name: "Present" }));
    expect(asked).toEqual(["page:export", "left", "main"]);
    expect(screen.getByText("Untitled presentation")).toBeTruthy();
    expect(document.querySelector("[data-office-panel=deckcraft]")?.getAttribute("data-office-state")).toBe("ready");
  });
});

describe("Sheets: MOSS's own build", () => {
  const resolved = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "moss", "plugins", "base-theme", "tokens.resolved.json"), "utf8")) as { light: Record<string, string>; dark: Record<string, string> };
  const LIGHT = resolved.light;
  const DARK = resolved.dark;

  test("found in the plugin's own folder by its moss-editor.json; none there, or one naming files out of the folder, is no build", async () => {
    expect(bundledBase("office", "editors/gridcraft-web")).toBe("/_p/office/editors/gridcraft-web/");
    const asked: string[] = [];
    const answer = (body: unknown, ok = true) => (async (u: string) => { asked.push(u); return { ok, json: async () => body } as Response; }) as unknown as typeof fetch;
    const good = { editor: "gridcraft", version: "0.20.0", glue: "gridcraft-web-abc.js", wasm: "gridcraft-web-abc_bg.wasm", boot: "moss-boot.js" };
    const b = await findBundled(sheets, "office", { fetch: answer(good) });
    expect(asked).toEqual(["/_p/office/editors/gridcraft-web/moss-editor.json"]);
    expect(b).toMatchObject({ base: "/_p/office/editors/gridcraft-web/", files: { glue: "gridcraft-web-abc.js", wasm: "gridcraft-web-abc_bg.wasm" }, version: "0.20.0" });
    expect(await findBundled(sheets, "office", { fetch: answer(good, false) })).toBeUndefined();
    expect(await findBundled(sheets, "office", { fetch: answer({ ...good, glue: "../x.js" }) })).toBeUndefined();
    expect(await findBundled(sheets, "office", { fetch: answer({ ...good, editor: "wordcraft" }) })).toBeUndefined();
    expect(await findBundled(slides, "office", { fetch: answer(good) })).toBeUndefined();
  });

  test("it starts from its folder with its own files, nothing downloaded and no Get the editor; without it the panel says this MOSS lacks it", async () => {
    let fetched = 0;
    const w = world({ fetch: async () => { fetched++; return { base: "/_x/" }; } });
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor, bundle: async () => BUNDLED });
    await c.init();
    expect(editor.started).toEqual(["/_p/office/editors/gridcraft-web/"]);
    expect(editor.files).toEqual([BUNDLED.files]);
    expect(c.view.fetched).toBe("ready");
    expect(fetched).toBe(0);
    c.dispose();

    const runtime = runtimeWith({ api: () => w.api });
    const { container } = render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={new FakeEditor(sheets)} bundle={async () => undefined} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
    expect(container.querySelector("[data-office-unbundled]")?.textContent).toContain("this copy of MOSS doesn't have it");
    expect(container.querySelector("[data-office-unbundled]")?.textContent).toContain("Based on GridCraft by the ArtCraft team (MIT or Apache-2.0), built by MOSS");
  });

  test("Documents starts with the person's chosen signature", async () => {
    const w = world(), docs = appById("wordcraft")!;
    await w.api.settings.set("commentAuthor", "  Reader  ");
    const editor = new FakeEditor(docs);
    render(<TestLayer runtime={runtimeWith({ api: () => w.api })} pluginId="office"><OfficePanel app={docs} editor={editor} bundle={async () => BUNDLED} /></TestLayer>);
    await act(() => settle());
    expect(editor.started).toHaveLength(1);
    expect(editor.canvas.getAttribute("data-author")).toBe("Reader");
  });

  test("MOSS's look reaches the editor, and a light↔dark switch reaches it live", async () => {
    const w = world();
    const editor = new FakeEditor(sheets);
    const runtime = { ...runtimeWith({ api: () => w.api }), tokens: () => LIGHT };
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={async () => BUNDLED} /></TestLayer>);
    await act(() => settle());
    expect(editor.themes.at(-1)?.appearance).toBe("light");
    expect(editor.themes.at(-1)?.theme.light["surface.background"]).toBe("#F5F5F5");
    await act(async () => { emitLayerMessage({ type: "tokens", tokens: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`test-root-${i}`, DARK])) }); await settle(); });
    expect(editor.themes.at(-1)?.appearance).toBe("dark");
    expect(editor.themes.at(-1)?.theme.dark["surface.background"]).toBe("#202020");
    expect(editor.chrome).toEqual(["none"]);
  });

  test("the editor starts with its own chrome off under the strip: the file's name with its menu, the sheets, Share asked of the editor, and Save as… where the editor asks for a copy", async () => {
    const w = world();
    const editor = new FakeEditor(sheets);
    render(<TestLayer runtime={runtimeWith({ api: () => w.api })} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={async () => BUNDLED} /></TestLayer>);
    await act(() => settle());
    await act(async () => { editor.becomeReady(); await settle(); });
    expect(editor.chrome).toEqual(["none"]);
    fireEvent.click(document.querySelector("[data-quiet-file]")!);
    expect(screen.getAllByRole("menuitem").map((row) => row.querySelector("span")?.textContent)).toEqual(["Open…", "Save", "Save as…", "Print…", "About this workbook", "About Sheets"]);
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "About Sheets" })); await settle(); });
    expect(document.querySelector("[data-office-about]")?.textContent).toContain("Based on GridCraft by the ArtCraft team (MIT or Apache-2.0)");
    expect(document.querySelector("[data-office-about]")?.textContent).toContain("LICENSE-MIT, LICENSE-APACHE, NOTICE");
    const asked: string[] = [];
    editor.canvas.addEventListener("gridcraft:quiet", (e) => asked.push((e as CustomEvent<string>).detail));
    fireEvent.click(screen.getByRole("button", { name: "Sheets" }));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(asked).toEqual(["left", "main"]);
    const picks = w.picks.length;
    await act(async () => { editor.canvas.setAttribute("data-quiet-wants", "1:copy"); await settle(); });
    expect(w.picks.length).toBe(picks + 1);
  });
});

describe("saves from the panel", () => {
  async function ready(w: ReturnType<typeof world>) {
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor, reconnectMs: 5 });
    await c.init();
    await until("the channel", () => w.hostChannels.length === 1);
    editor.status = "ready";
    editor.tell();
    return { c, editor };
  }

  test("a panel whose session becomes known after it opened opens its channel again with it, keeping its document", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    expect((w.hostChannels[0]!.meta as { session?: string }).session).toBeUndefined();
    c.setSession("code-1");
    await until("the second channel", () => w.hostChannels.length === 2);
    expect((w.hostChannels[1]!.meta as { session?: string }).session).toBe("code-1");
    expect(c.state().session).toBe("code-1");
    expect(c.view.name).toBe("Budget.xlsx");
    expect(editor.opened.length).toBe(1);
    c.dispose();
  });

  test("Save writes the file it came from, in its own format, through the host half", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    const r = await c.save(true);
    expect(r).toEqual({ saved: true, name: "Budget.xlsx", to: "home/S/p/Budget.xlsx" });
    expect(editor.saves).toEqual(["xlsx"]);
    expect(w.writes).toEqual([{ to: { kind: "path", path: "home/S/p/Budget.xlsx" }, size: 64 }]);
    expect(editor.savedNames).toEqual(["Budget.xlsx"]);
    expect(c.view.note?.text).toBe("Saved to home/S/p/Budget.xlsx.");
    c.dispose();
  });

  test("Save pressed outside the editor of a file of the person's own: saved where the page says, and told; not saved without a place; under another name it goes on there", async () => {
    const w = world(), editor = new FakeEditor(sheets), told: { dirty: boolean; saved?: number; kept?: boolean | "older" }[] = [], names: string[] = [];
    const manifest = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ editor: sheets.id, version: sheets.version, boot: "moss-boot.js", glue: "editor.js", wasm: "editor.wasm" })) as unknown as typeof fetch);
    let at: string | undefined, press!: () => void;
    function Page() {
      const [save, setSave] = useState<number | undefined>(undefined);
      const [place, setPlace] = useState<{ ask: number; path?: string } | undefined>(undefined);
      press = () => setSave((n) => (n ?? 0) + 1);
      return <OfficeEdit app={sheets} editor={editor} props={{ id: "new", extension: "xlsx", ...(save === undefined ? {} : { save }), ...(place === undefined ? {} : { place }), onPlace: (_id, ask) => setPlace({ ask, ...(at === undefined ? {} : { path: at }) }), onState: (_id, is) => told.push(is), onRenamed: (_id, path) => names.push(path) }} />;
    }
    render(<TestLayer runtime={runtimeWith({ api: () => w.api })} pluginId="office"><Page /></TestLayer>);
    await act(async () => { await until("the channel", () => w.hostChannels.length === 1); });
    await act(async () => { editor.status = "ready"; editor.dirty = true; editor.tell(); });
    await act(async () => press());
    for (let i = 0; i < 20 && !told.some((x) => x.saved === 1); i++) await act(() => settle());
    expect([told.at(-1), w.writes]).toEqual([{ dirty: true, saved: 1 }, []]);
    at = "home/S/MOSS/Library/Budget.xlsx";
    await act(async () => press());
    for (let i = 0; i < 20 && !told.some((x) => x.saved === 2); i++) await act(() => settle());
    expect([told.find((x) => x.saved === 2), w.writes.length]).toEqual([{ dirty: false, saved: 2 }, 1]);
    // Another name, while a change isn't saved: it stays, the page is told, and the next save goes to the file under its new name.
    await act(async () => { editor.dirty = true; editor.tell(); });
    await act(async () => { fireEvent.click(document.querySelector("[data-quiet-file]")!); await settle(); });
    await act(async () => { fireEvent.click(document.querySelector("[data-quiet-rename]")!); await settle(); });
    const field = document.querySelector<HTMLInputElement>("input")!;
    await act(async () => { fireEvent.change(field, { target: { value: "Costs" } }); fireEvent.keyDown(field, { key: "Enter" }); await settle(); });
    for (let i = 0; i < 20 && names.length === 0; i++) await act(() => settle());
    expect([names, told.at(-1), editor.dirty]).toEqual([["home/S/MOSS/Library/Costs.xlsx"], { dirty: true, kept: "older" }, true]);
    await act(async () => press());
    for (let i = 0; i < 20 && !told.some((x) => x.saved === 3); i++) await act(() => settle());
    expect([told.find((x) => x.saved === 3), w.writes.at(-1)!.to]).toEqual([{ dirty: false, saved: 3 }, { kind: "grant", token: "home/S/MOSS/Library/Costs.xlsx" }]);
    // Typed while that save was being written: the page is told that something is unsaved, so leaving after the save waits.
    const saved = editor.saved.bind(editor);
    editor.saved = (name) => { saved(name); editor.dirty = true; editor.tell(); };
    await act(async () => press());
    for (let i = 0; i < 20 && !told.some((x) => x.saved === 4); i++) await act(() => settle());
    expect(told.find((x) => x.saved === 4)).toEqual({ dirty: true, saved: 4 });
    manifest.mockRestore();
  });

  test("the menu of a file of the person's own saves it; another file is opened from the library, not here", () => {
    render(<QuietBar app={sheets} appearance="light" view={{ fetched: "ready", size: 1, editor: "ready", dirty: true, aside: true, target: { kind: "path", path: "home/S/MOSS/Library/Budget.xlsx" } }} act={{ open() {}, save() {}, saveAs() {}, rename() {}, history() {}, steps: async () => [], undoSteps() {}, about() {} }} />);
    fireEvent.click(document.querySelector("[data-quiet-file]")!);
    expect(screen.getAllByRole("menuitem").map((b) => b.querySelector("span")!.textContent)).toEqual(["Save", "Save as…", "Rename…", "Print…", "About this workbook", "About Sheets"]);
  });

  test("a new document: a bot's Save is refused with a path to give; the person's goes to Save as… in .xlsx", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    expect(await c.save(false)).toEqual({ saved: false, reason: "a new document has no file yet; save it with a path ending .xlsx" });
    // The person cancelling the picker is no save.
    expect(await c.save(true)).toEqual({ saved: false, reason: "cancelled" });
    w.picks.length = 0;
    w.setSave({ grants: [{ token: "grant:new", name: "Plan.xlsx", kind: "file", access: "write" }] });
    expect(w.writes).toEqual([]);
    await c.save(true);
    expect(w.picks[0]).toEqual({ kind: "save", opts: { suggestedName: "Workbook.xlsx", filters: [{ name: "Sheets", extensions: ["xlsx"] }] } });
    expect(editor.copies).toEqual([{ format: "xlsx", name: "Plan.xlsx" }]);
    expect(w.writes).toEqual([{ to: { kind: "grant", token: "grant:new" }, size: 80 }]);
    expect(c.view.target).toEqual({ kind: "grant", token: "grant:new", name: "Plan.xlsx", writable: true });
    // From now on Save writes there.
    await c.save(true);
    expect(w.writes.at(-1)).toEqual({ to: { kind: "grant", token: "grant:new" }, size: 64 });
    c.dispose();
  });

  test("an import-only format goes to Save as… with the native extension, and the original is never written", async () => {
    const w = world({ save: { grants: [{ token: "grant:x", name: "Old.xlsx", kind: "file", access: "write" }] } });
    const { c } = await ready(w);
    await c.openBytes("Old.xls", zip(10), { kind: "path", path: "home/S/p/Old.xls" });
    await c.save(true);
    expect((w.picks[0]!.opts as { suggestedName: string }).suggestedName).toBe("Old.xlsx");
    expect(w.writes.map((x) => x.to)).toEqual([{ kind: "grant", token: "grant:x" }]);
    c.dispose();
  });

  test("a file opened with Open… is read-only: Save goes to Save as…", async () => {
    const w = world();
    const { c } = await ready(w);
    await c.openBytes("Mine.xlsx", zip(10), { kind: "grant", token: "grant:o", name: "Mine.xlsx", writable: false });
    await c.save(true);
    expect(w.picks.map((p) => p.kind)).toEqual(["save"]);
    expect(w.writes).toEqual([]);
    c.dispose();
  });

  test("an export the editor hands over is held for Save as…: Save still writes only the open file, in its format", async () => {
    const w = world({ save: { grants: [{ token: "grant:pdf", name: "Budget.pdf", kind: "file", access: "write" }] } });
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    editor.hand({ name: "Budget.pdf", bytes: new TextEncoder().encode("%PDF-1.7 ..."), saveAs: false });
    expect(c.view.held?.name).toBe("Budget.pdf");
    expect(c.state().held).toBe("Budget.pdf");
    expect(w.writes).toEqual([]);
    await c.save(true);
    expect(w.writes).toEqual([{ to: { kind: "path", path: "home/S/p/Budget.xlsx" }, size: 64 }]);
    await c.saveHeld();
    expect(w.picks.at(-1)).toEqual({ kind: "save", opts: { suggestedName: "Budget.pdf", filters: [{ name: "PDF", extensions: ["pdf"] }] } });
    expect(w.writes.at(-1)).toEqual({ to: { kind: "grant", token: "grant:pdf" }, size: 12 });
    expect(c.view.held).toBeUndefined();
    c.dispose();
  });

  test("the host half's open and calls reach the editor", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    const host = w.hostChannels[0]!;
    await host.request({ op: "open", name: "Budget.xlsx", path: "home/S/p/Budget.xlsx" }, zip(4 * 1024 * 1024));
    expect(editor.opened).toEqual([{ name: "Budget.xlsx", size: 4 * 1024 * 1024 }]);
    expect(c.view.target).toEqual({ kind: "path", path: "home/S/p/Budget.xlsx" });
    // Unsaved work is never replaced unasked, and a waiting open never replaces a document opened after it.
    editor.dirty = true;
    editor.tell();
    expect((await host.request({ op: "open", name: "Other.xlsx" }, zip(8))).msg).toEqual({ opened: false, reason: "Budget.xlsx has unsaved changes", unsaved: true });
    expect((await host.request({ op: "open", name: "Other.xlsx", discard: true }, zip(8))).msg).toEqual({ opened: true });
    expect((await host.request({ op: "open", name: "Old.xlsx", at: 0 }, zip(8))).msg).toEqual({ opened: false, reason: "Other.xlsx was opened since" });
    const r = await host.request({ op: "call", method: "execute", args: ["cell.set", { cell: "A1" }] });
    expect(r.msg).toEqual({ result: { ok: "execute" } });
    const copy = await host.request({ op: "copy", format: "csv", name: "out.csv" });
    expect(copy.bytes?.length).toBe(80);
    c.dispose();
  });

  test("an open the editor doesn't confirm answers opened: false with its reason; the name, the save target and the note's file stay as they were", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    const host = w.hostChannels[0]!;
    editor.openAnswer = { opened: false, reason: "Sheets didn't show Other.xlsx as a new open document within 18 s" };
    const r = await host.request({ op: "open", name: "Other.xlsx", path: "home/S/p/Other.xlsx" }, zip(8));
    expect(r.msg).toEqual({ opened: false, reason: "Sheets didn't show Other.xlsx as a new open document within 18 s" });
    expect(c.view.name).toBe("Budget.xlsx");
    expect(c.view.target).toEqual({ kind: "path", path: "home/S/p/Budget.xlsx" });
    expect(c.view.note).toEqual({ text: "Other.xlsx wasn't opened: Sheets didn't show Other.xlsx as a new open document within 18 s", error: true });
    expect(c.state()).toMatchObject({ name: "Budget.xlsx", target: "home/S/p/Budget.xlsx" });
    // A Save still writes the document that is open, to its own file.
    expect((await c.save(true)).saved).toBe(true);
    expect(w.writes).toEqual([{ to: { kind: "path", path: "home/S/p/Budget.xlsx" }, size: 64 }]);
    c.dispose();
  });

  test("Open… of a file the editor doesn't show says so and keeps the open document (and its Save target)", async () => {
    const w = world({ openPick: { grants: [{ token: "grant:o", name: "Mine.xlsx", kind: "file", access: "read", size: 4 }] } });
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    editor.openAnswer = { opened: false, reason: "not shown" };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(zip(4))) as never;
    try {
      await c.open();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(editor.attempts).toEqual(["Budget.xlsx", "Mine.xlsx"]);
    expect(c.view.name).toBe("Budget.xlsx");
    expect(c.view.target).toEqual({ kind: "path", path: "home/S/p/Budget.xlsx" });
    expect(c.view.note).toEqual({ text: "Mine.xlsx wasn't opened: not shown", error: true });
    c.dispose();
  });

  test("Open… refuses a picked file past what a panel opens, before reading it", async () => {
    const w = world({ openPick: { grants: [{ token: "grant:huge", name: "Huge.xlsx", kind: "file", access: "read", size: 200 * 1024 * 1024 }] } });
    const { c, editor } = await ready(w);
    await c.open();
    expect(c.view.note).toEqual({ text: "Huge.xlsx is 200 MB; the Office panels open files of up to 128 MB.", error: true });
    expect(editor.opened).toEqual([]);
    c.dispose();
  });

  test("a file over 16 MB opens with no word about saving; Save and Save as… send all of it to the host half", async () => {
    const w = world({ save: { grants: [{ token: "grant:x", name: "Big.xlsx", kind: "file", access: "write" }] } });
    const { c, editor } = await ready(w);
    const size = 40 * 1024 * 1024;
    editor.saveSize = size;
    await c.openBytes("Big.xlsx", zip(17 * 1024 * 1024), { kind: "path", path: "home/S/Big.xlsx" });
    expect(c.view.note).toBeUndefined();
    expect(await c.save(true)).toEqual({ saved: true, name: "Big.xlsx", to: "home/S/Big.xlsx" });
    expect(await c.saveAs()).toEqual({ saved: true, name: "Big.xlsx", to: "Big.xlsx" });
    console.log(`panel writes: ${JSON.stringify(w.writes.map((x) => x.size))}`);
    expect(w.writes).toEqual([{ to: { kind: "path", path: "home/S/Big.xlsx" }, size }, { to: { kind: "grant", token: "grant:x" }, size }]);
    c.dispose();
  });

  test("a write the host half fails is said as Not saved: with its reason, and the document stays unsaved", async () => {
    const w = world({ failWrite: "Saving to Studio needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode." });
    const { c, editor } = await ready(w);
    await c.openBytes("Big.xlsx", zip(10), { kind: "path", path: "home/Studio/Big.xlsx" });
    const r = await c.save(true);
    expect(r).toEqual({ saved: false, reason: "Saving to Studio needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode." });
    expect(c.view.note).toEqual({ text: "Not saved: Saving to Studio needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode.", error: true });
    expect(editor.savedNames).toEqual([]);
    c.dispose();
  });
});

describe("a save the host half refuses (content the editor can't keep)", () => {
  async function ready(w: ReturnType<typeof world>) {
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ api: w.api, app: sheets, editor, reconnectMs: 5 });
    await c.init();
    await until("the channel", () => w.hostChannels.length === 1);
    editor.status = "ready";
    editor.tell();
    return { c, editor };
  }

  test("the panel says the line exactly, offers Save as…, names what is missing, and the document stays unsaved", async () => {
    const w = world({ refuse: "pictures (2), comments" });
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    editor.dirty = true;
    editor.tell();
    const r = await c.save(true);
    expect(r).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: pictures (2), comments)` });
    expect(c.view.note).toEqual({ text: "This document has content the editor can't keep: use Save as", error: true, saveAs: true, missing: "pictures (2), comments" });
    expect(editor.savedNames).toEqual([]);
    // The editor's own Save counted the document as saved; the panel does not: it was unsaved before, and stays so.
    expect(c.view.dirty).toBe(true);
    editor.tell();
    expect(c.view.dirty).toBe(true);
    expect(c.state().dirty).toBe(true);
    // A bot's Save says it too.
    expect(await c.save(false)).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: pictures (2), comments)` });
    c.dispose();
  });

  test("a save compared with the original that would remove content says so, names what, and says how to remove it on purpose", async () => {
    const w = world({ refuse: { kinds: "pictures (2), comments", how: "removed" } });
    const { c } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    const line = "This save would remove content the original has (pictures (2), comments): if you removed it on purpose, use Save as";
    expect(refusalLine({ kinds: "pictures (2), comments", how: "removed" })).toBe(line);
    expect(await c.save(true)).toEqual({ saved: false, reason: line });
    expect(c.view.note).toEqual({ text: line, error: true, saveAs: true });
    // A document that was clean before the refused Save is clean after it: no unsaved prompt that wasn't there.
    expect(c.view.dirty).toBe(false);
    expect(c.state().dirty).toBe(false);
    c.dispose();
  });

  test("a save that couldn't be compared with the original says it wasn't written", async () => {
    const w = world({ refuse: { kinds: "", how: "unchecked" } });
    const { c } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    expect(await c.save(true)).toEqual({ saved: false, reason: UNCHECKED_LINE });
    expect(c.view.note).toEqual({ text: UNCHECKED_LINE, error: true, saveAs: true });
    c.dispose();
  });

  test("Save as… after a refusal writes the new file, which then saves in place; the original is never written", async () => {
    const w = world({ refuse: "pictures", save: { grants: [{ token: "grant:new", name: "Copy.xlsx", kind: "file", access: "write" }] } });
    const { c, editor } = await ready(w);
    await c.openBytes("Budget.xlsx", zip(10), { kind: "path", path: "home/S/p/Budget.xlsx" });
    await c.save(true);
    expect(await c.saveAs()).toEqual({ saved: true, name: "Copy.xlsx", to: "Copy.xlsx" });
    expect(w.writes.map((x) => x.to)).toEqual([{ kind: "path", path: "home/S/p/Budget.xlsx" }, { kind: "grant", token: "grant:new" }]);
    editor.dirty = false;
    editor.tell();
    expect(c.view.dirty).toBe(false);
    expect(c.view.name).toBe("Copy.xlsx");
    c.dispose();
  });

  test("what the host half found at open is said with the open; a line that refuses a save offers Save as…", async () => {
    const w = world();
    const { c } = await ready(w);
    await c.openBytes("Plan.xlsx", zip(10), { kind: "path", path: "home/S/Plan.xlsx" }, [`${SAVE_REFUSED_LINE} (Strict Open XML).`]);
    expect(c.view.note).toEqual({ text: `Opened Plan.xlsx. ${SAVE_REFUSED_LINE} (Strict Open XML).`, saveAs: true });
    await c.openBytes("Doc.docx", zip(10), { kind: "path", path: "home/S/Doc.docx" }, ["This is a Strict Open XML file: Documents saves it as ordinary Open XML."]);
    expect(c.view.note).toEqual({ text: "Opened Doc.docx. This is a Strict Open XML file: Documents saves it as ordinary Open XML." });
    c.dispose();
  });

  test("a file the host half found can't be kept whole is refused before the editor is asked, and Save as… clears it", async () => {
    const w = world({ save: { grants: [{ token: "grant:new", name: "Plan2.xlsx", kind: "file", access: "write" }] } });
    const { c, editor } = await ready(w);
    await c.openBytes("Plan.xlsx", zip(10), { kind: "path", path: "home/S/Plan.xlsx" }, [`${SAVE_REFUSED_LINE} (Strict Open XML).`], "Strict Open XML");
    expect(await c.save(true)).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: Strict Open XML)` });
    expect(await c.save(false)).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: Strict Open XML)` });
    expect(c.view.note).toEqual({ text: SAVE_REFUSED_LINE, error: true, saveAs: true, missing: "Strict Open XML" });
    expect(editor.saves).toEqual([]);
    expect(w.writes).toEqual([]);
    expect(c.view.dirty).toBe(false);
    expect(await c.saveAs()).toEqual({ saved: true, name: "Plan2.xlsx", to: "Plan2.xlsx" });
    expect(w.writes.map((x) => x.to)).toEqual([{ kind: "grant", token: "grant:new" }]);
    c.dispose();
  });

  test("drawn: the line in the note, a Save as… offer under it, and what is missing", async () => {
    const w = world({ refuse: "comments", status: { state: "ready", size: sheets.size, base: "/_x/office/gridcraft/" } });
    const editor = new FakeEditor(sheets);
    const runtime = runtimeWith({ api: () => w.api });
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={async () => BUNDLED} /></TestLayer>);
    await act(() => settle());
    await act(async () => { editor.becomeReady(); await settle(); });
    await until("the channel", () => w.hostChannels.length === 1);
    const ch = w.hostChannels[0]!;
    await act(async () => { await ch.request({ op: "open", name: "Budget.xlsx", path: "home/S/p/Budget.xlsx" }, zip(10)).catch(() => undefined); await settle(); });
    expect(document.querySelector("[data-office-saveas-offer]")).toBeNull();
    fireEvent.click(document.querySelector("[data-quiet-file]")!);
    await act(async () => { fireEvent.click(document.querySelector("[data-office-save]")!); await settle(); });
    await until("the note", () => document.querySelector("[data-office-note]")?.textContent === SAVE_REFUSED_LINE);
    expect(document.querySelector("[data-office-saveas-offer]")?.textContent).toBe("Save as…");
    expect(document.querySelector("[data-office-missing]")?.textContent).toBe("Missing: comments");
  });
});

describe("the editor's round trip of an opened document", () => {
  const pic = (name: string, seed: number): Part => ({ path: `word/media/${name}`, rel: "image", ct: CT.png, data: noise(seed) });
  const comments: Part = { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" };
  const docs = appById("wordcraft")!;
  const PATH = "home/S/Report.docx";

  async function ready(w: ReturnType<typeof world>) {
    const editor = new FakeEditor(docs);
    const c = new PanelController({ api: w.api, app: docs, editor, reconnectMs: 5 });
    await c.init();
    await until("the channel", () => w.hostChannels.length === 1);
    editor.status = "ready";
    editor.tell();
    return { c, editor };
  }
  const settled = (c: PanelController, w: ReturnType<typeof world>) => until("the round trip's word", () => w.checks.length > 0).then(() => c);

  test("a document the editor keeps whole: the host half is told it passed, and a save writes what the person made", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    const original = await makePackage({ format: "docx", parts: [pic("a.png", 1), comments] });
    editor.copyBytes = await makePackage({ format: "docx", parts: [pic("renamed.png", 1), { ...comments, path: "word/c2.xml" }] });
    await c.openBytes("Report.docx", original, { kind: "path", path: PATH });
    await settled(c, w);
    expect(editor.copies).toEqual([{ format: "docx", name: "Report (check).docx" }]);
    expect(editor.confirms).toEqual([true]);
    expect(w.checks).toEqual([{ path: PATH, result: { passed: true } }]);
    expect(c.view.note).toBeUndefined();
    editor.copyBytes = await makePackage({ format: "docx", parts: [] });
    expect(await c.save(true)).toMatchObject({ saved: true });
    c.dispose();
  });

  test("a part the editor dropped on the round trip: said at open with Save as…, and a save is refused before the editor is asked", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    const original = await makePackage({ format: "docx", parts: [pic("a.png", 1), pic("b.png", 2), comments] });
    editor.copyBytes = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    await c.openBytes("Report.docx", original, { kind: "path", path: PATH });
    await settled(c, w);
    expect(w.checks).toEqual([{ path: PATH, result: { kinds: "comments, pictures" } }]);
    expect(c.view.note).toEqual({ text: `Opened Report.docx. ${SAVE_REFUSED_LINE} (comments, pictures).`, saveAs: true });
    expect(await c.save(true)).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: comments, pictures)` });
    expect(editor.saves).toEqual([]);
    expect(w.writes).toEqual([]);
    c.dispose();
  });

  test("a Save that comes before the round trip ends waits for it, with a line that says so", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    const original = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    editor.copyBytes = await makePackage({ format: "docx", parts: [] });
    editor.copyDelay = 80;
    await c.openBytes("Report.docx", original, { kind: "path", path: PATH });
    const saving = c.save(false);
    await until("the waiting line", () => c.view.busy === "Checking what the editor kept…");
    expect(await saving).toEqual({ saved: false, reason: `${SAVE_REFUSED_LINE} (missing: pictures)` });
    expect(c.view.busy).toBeUndefined();
    expect(editor.saves).toEqual([]);
    c.dispose();
  });

  test("when the round trip can't be made (the editor gives no copy, or the document isn't a package) the host half is told to compare saves with the original", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    editor.copyFails = "the editor didn't hand over a .docx file";
    await c.openBytes("Report.docx", await makePackage({ format: "docx", parts: [pic("a.png", 1)] }), { kind: "path", path: PATH });
    await settled(c, w);
    expect(w.checks).toEqual([{ path: PATH, result: { fallback: true, why: expect.any(String) } }]);
    expect(c.view.note).toEqual({ text: `Opened Report.docx. ${FALLBACK_NOTE}` });
    w.checks.length = 0;
    await c.openBytes("Other.docx", zip(10), { kind: "path", path: "home/S/Other.docx" });
    await settled(c, w);
    expect(w.checks).toEqual([{ path: "home/S/Other.docx", result: { fallback: true, why: expect.any(String) } }]);
    c.dispose();
  });

  test("a file the host half couldn't read opens with its note and the Save as… offer, and the round trip adds no second note", async () => {
    const w = world();
    const { c } = await ready(w);
    await c.openBytes("Plan.xlsx", zip(10), { kind: "path", path: "home/S/Plan.xlsx" }, [UNREADABLE_NOTE]);
    expect(c.view.note).toEqual({ text: `Opened Plan.xlsx. ${UNREADABLE_NOTE}`, saveAs: true });
    await settled(c, w);
    expect(c.view.note).toEqual({ text: `Opened Plan.xlsx. ${UNREADABLE_NOTE}`, saveAs: true });
    c.dispose();
  });

  test("the round trip's result goes to the host half with the open it is for", async () => {
    const w = world();
    const { c } = await ready(w);
    await c.openBytes("Report.docx", await makePackage({ format: "docx", parts: [pic("a.png", 1)] }), { kind: "path", path: PATH }, [], undefined, "open-3");
    await settled(c, w);
    expect(w.checks).toEqual([{ path: PATH, id: "open-3", result: { fallback: true, why: expect.any(String) } }]);
    c.dispose();
  });

  test("an open the editor didn't confirm starts no round trip and changes nothing the guard holds; the open before it is still the one checked", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    editor.copyBytes = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    await c.openBytes("Report.docx", await makePackage({ format: "docx", parts: [pic("a.png", 1)] }), { kind: "path", path: PATH }, [], undefined, "open-1");
    await settled(c, w);
    expect(w.checks).toEqual([{ path: PATH, id: "open-1", result: { passed: true } }]);
    w.checks.length = 0;
    editor.copies.length = 0;
    editor.openAnswer = { opened: false, reason: "the editor didn't show it" };
    const r = await c.openBytes("Other.docx", await makePackage({ format: "docx", parts: [] }), { kind: "path", path: "home/S/Other.docx" }, ["a note"], "equations", "open-2");
    expect(r.opened).toBe(false);
    expect(editor.copies).toEqual([]);
    expect(w.checks).toEqual([]);
    expect(c.view.target).toEqual({ kind: "path", path: PATH });
    // A save is still the first document's, with its own verdict (passed): written as it is.
    editor.openAnswer = { opened: true };
    expect((await c.save(true)).saved).toBe(true);
    c.dispose();
  });

  test("the round trip asks the editor for the document it confirmed, by its name; a Save queued behind the open makes the round trip first, and writes once", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    const pkg = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    editor.copyBytes = pkg;
    const opening = c.openBytes("Report.docx", pkg, { kind: "path", path: PATH }, [], undefined, "open-9");
    const saving = c.save(true);
    await opening;
    expect((await saving).saved).toBe(true);
    expect(editor.copies).toEqual([{ format: "docx", name: "Report (check).docx" }]);
    expect(editor.confirms).toEqual([true]);
    expect(w.checks).toEqual([{ path: PATH, id: "open-9", result: { passed: true } }]);
    expect(w.writes.filter((x) => (x.to as { kind: string }).kind === "path")).toHaveLength(1);
    c.dispose();
  });

  test("a round trip whose open was replaced before it ran is dropped: nothing is told to the host half for it", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    editor.copyBytes = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    editor.copyDelay = 40;
    const one = await makePackage({ format: "docx", parts: [pic("a.png", 1)] });
    const two = await makePackage({ format: "docx", parts: [] });
    const first = c.openBytes("Report.docx", one, { kind: "path", path: PATH }, [], undefined, "open-1");
    const second = c.openBytes("Plan.docx", two, { kind: "grant", token: "g", name: "Plan.docx", writable: false });
    await Promise.all([first, second]);
    await new Promise((r) => setTimeout(r, 120));
    expect(w.checks.filter((x) => x.id === "open-1")).toEqual([]);
    c.dispose();
  });

  test("a document the person changed before the round trip came back is not judged by it", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    editor.copyBytes = await makePackage({ format: "docx", parts: [] });
    editor.copyDelay = 60;
    await c.openBytes("Report.docx", await makePackage({ format: "docx", parts: [pic("a.png", 1)] }), { kind: "path", path: PATH });
    editor.dirty = true;
    editor.tell();
    await settled(c, w);
    expect(w.checks).toEqual([{ path: PATH, result: { fallback: true, why: expect.any(String) } }]);
    c.dispose();
  });

  test("a file opened with Open… (read-only) is not round-tripped", async () => {
    const w = world();
    const { c, editor } = await ready(w);
    await c.openBytes("Report.docx", await makePackage({ format: "docx", parts: [pic("a.png", 1)] }), { kind: "grant", token: "g", name: "Report.docx", writable: false });
    await new Promise((r) => setTimeout(r, 30));
    expect(editor.copies).toEqual([]);
    expect(w.checks).toEqual([]);
    c.dispose();
  });
});

describe("the Files panel's preview", () => {
  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  function mountPreview(o: { openPanel?: () => Promise<void>; answers: unknown[]; confirm?: boolean }) {
    const calls: unknown[] = [];
    const confirms: string[] = [];
    const opened: string[] = [];
    const api = fakeApi({
      pluginId: "office",
      host: { call: (async (_name: string, args: unknown) => { calls.push(args); return o.answers.shift(); }) as never, on: () => () => undefined },
      shell: { openPanel: async (k: string) => { opened.push(k); return o.openPanel?.(); } } as never,
      confirm: async (t: string) => { confirms.push(t); return o.confirm ?? false; },
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })} pluginId="office"><OfficePreview props={{ path: "home/S/p/Budget.xlsx", mediaType: XLSX }} /></TestLayer>);
    return { calls, confirms, opened };
  }

  test("the press opens the Sheets panel and hands it the file", async () => {
    const m = mountPreview({ answers: [{ delivered: true }] });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(m.opened).toEqual(["sheets"]);
    expect(m.calls).toEqual([{ documentId: expect.any(String), path: "home/S/p/Budget.xlsx", mediaType: XLSX }]);
    expect(screen.getByRole("status").textContent).toBe("Opened in Sheets.");
  });

  test("opened from file.open (the file only, no media type) it finds the editor by the file's extension", async () => {
    const calls: unknown[] = [];
    const opened: string[] = [];
    const api = fakeApi({
      pluginId: "office",
      host: { call: (async (_name: string, args: unknown) => { calls.push(args); return { delivered: true }; }) as never, on: () => () => undefined },
      shell: { openPanel: async (k: string) => { opened.push(k); } } as never,
    });
    render(<TestLayer runtime={runtimeWith({ api: () => api })} pluginId="office"><OfficePreview props={{ path: "home/S/p/Old.xlsb", extension: "xlsb" }} /></TestLayer>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(opened).toEqual(["sheets"]);
    expect(calls).toEqual([{ documentId: expect.any(String), path: "home/S/p/Old.xlsb" }]);
  });

  test("a refused panel is said, never swallowed: the person opens it from the bar, and the file waits there", async () => {
    mountPreview({ openPanel: async () => { throw new Error("the window answers only while one of this plugin's bots shows its tab"); }, answers: [{ delivered: false }] });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(screen.getByRole("status").textContent).toBe("Open the Sheets panel from the bar (the window answers only while one of this plugin's bots shows its tab). Budget.xlsx opens there once the panel is open.");
    cleanup();
    // A Sheets panel already open (another tab's) took it: the preview says where it went.
    mountPreview({ openPanel: async () => { throw new Error("refused"); }, answers: [{ delivered: true, session: "code-2" }] });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(screen.getByRole("status").textContent).toBe("Open the Sheets panel from the bar (refused). Budget.xlsx opened in the Sheets panel that was already open (session code-2).");
  });

  test("over unsaved work it asks first: no keeps the work, yes replaces it", async () => {
    const no = mountPreview({ answers: [{ delivered: false, unsaved: "Plan.xlsx has unsaved changes" }], confirm: false });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(no.confirms).toEqual(["Plan.xlsx has unsaved changes. Open Budget.xlsx in Sheets in its place? The unsaved changes are lost."]);
    expect(no.calls.length).toBe(1);
    expect(screen.getByRole("status").textContent).toBe("Budget.xlsx wasn't opened: Plan.xlsx has unsaved changes.");
    cleanup();
    const yes = mountPreview({ answers: [{ delivered: false, unsaved: "Plan.xlsx has unsaved changes" }, { delivered: true }], confirm: true });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open in Sheets" })); await settle(); });
    expect(yes.calls).toEqual([{ documentId: expect.any(String), path: "home/S/p/Budget.xlsx", mediaType: XLSX }, { documentId: expect.any(String), path: "home/S/p/Budget.xlsx", mediaType: XLSX, discard: true }]);
    expect(screen.getByRole("status").textContent).toBe("Opened in Sheets.");
  });
});
