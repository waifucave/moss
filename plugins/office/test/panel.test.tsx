// A panel with the SDK's fakes: its download card (not fetched → "Get the editor" → progress → the editor starts; a
// failed download → its reason and a retry), its header once the editor is up, and its saves: Save writes the open
// file through the host half, a new document or an import-only format goes to Save as… in the native format, and a file
// the editor hands over on its own (an export) is held for Save as…, never written over the open file.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type Channel, type DownloadStatus, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { glueLoaderOf, NO_LOADER } from "../client/editor";
import type { EditorLike, EditorStatus, HeldFile, OpenResult } from "../client/editor";
import { OfficePanel, OfficePreview } from "../client/index";
import { appById, type OfficeApp } from "../shared/apps";
import type { ToHost } from "../shared/wire";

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
  savedNames: string[] = [];
  #change = new Set<() => void>();
  #held = new Set<(f: HeldFile) => void>();
  constructor(readonly app: OfficeApp) {}
  tell() { for (const f of [...this.#change]) f(); }
  async start(base: string, load?: (f: string) => Promise<never>) { this.started.push(base); this.loaders.push(load); this.status = "loading"; this.tell(); }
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
  async copy(format: string, name: string) { this.copies.push({ format, name }); return { name, bytes: zip(Math.max(80, this.saveSize)) }; }
  saved(name: string) { this.savedNames.push(name); this.name = name; this.dirty = false; this.tell(); }
  hand(f: HeldFile) { for (const fn of [...this.#held]) fn(f); }
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
  onHeld(fn: (f: HeldFile) => void) { this.#held.add(fn); return () => this.#held.delete(fn); }
}

const sheets = appById("gridcraft")!;

/** A panel's world: the plugin API (its downloads controlled by the test), the host half's end of the channel (its
 *  writes recorded), and the picks the person makes. */
function world(o: { failWrite?: string; status?: DownloadStatus; fetch?: () => Promise<{ base: string }>; save?: FilePickResult; openPick?: FilePickResult } = {}) {
  const streams = fakeStreams();
  const writes: { to: unknown; size: number }[] = [];
  const hostChannels: Channel[] = [];
  acceptChannels({ streams: streams.host }, "office", (ch) => {
    hostChannels.push(ch);
    ch.on(async (msg, bytes, reply) => {
      const m = msg as ToHost;
      if (m.op === "write") {
        writes.push({ to: m.to, size: bytes?.length ?? 0 });
        if (o.failWrite !== undefined) reply?.fail(o.failWrite);
        else await reply?.({ ok: true });
      } else await reply?.({ ok: true });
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
  return { api, writes, hostChannels, picks, setStatus: (s: DownloadStatus) => void (status = s), setSave: (p: FilePickResult) => void (save = p) };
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

  test("drawn: the card with its size, source and credit, then progress, then the header over the editor", async () => {
    let finish!: (v: { base: string }) => void;
    const w = world({ fetch: () => new Promise((r) => (finish = r)) });
    const editor = new FakeEditor(sheets);
    const runtime = runtimeWith({ api: () => w.api });
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} /></TestLayer>);
    await act(() => settle());
    expect(screen.getByText(/about 14 MB, from github\.com\/storytold\/gridcraft/)).toBeTruthy();
    expect(screen.getByText(/Based on GridCraft 0\.20\.0 by the ArtCraft team \(MIT or Apache-2\.0\)/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Get the editor" })); await settle(); });
    w.setStatus({ state: "fetching", size: sheets.size, got: 7_226_000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 650)); await settle(); });
    expect(screen.getByText("Downloading… 7.2 of 14.5 MB")).toBeTruthy();
    await act(async () => { finish({ base: "/_x/office/gridcraft/" }); await settle(); });
    await act(async () => { editor.becomeReady(); await settle(); });
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save as…" })).toBeTruthy();
    expect(screen.getByText("Untitled workbook")).toBeTruthy();
    expect(document.querySelector("[data-office-panel=gridcraft]")?.getAttribute("data-office-state")).toBe("ready");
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
    expect(c.view.note?.text).toBe("Opened Big.xlsx.");
    expect(await c.save(true)).toEqual({ saved: true, name: "Big.xlsx", to: "home/S/Big.xlsx" });
    expect(await c.saveAs()).toEqual({ saved: true, name: "Big.xlsx", to: "Big.xlsx" });
    console.log(`panel writes: ${JSON.stringify(w.writes.map((x) => x.size))}`);
    expect(w.writes).toEqual([{ to: { kind: "path", path: "home/S/Big.xlsx" }, size }, { to: { kind: "grant", token: "grant:x" }, size }]);
    c.dispose();
  });

  test("a write the host half fails is said as Not saved: with its reason, and the document stays unsaved", async () => {
    const w = world({ failWrite: "Saving to Studio needs MOSS to ask you first: save it on this computer or raise the level." });
    const { c, editor } = await ready(w);
    await c.openBytes("Big.xlsx", zip(10), { kind: "path", path: "home/Studio/Big.xlsx" });
    const r = await c.save(true);
    expect(r).toEqual({ saved: false, reason: "Saving to Studio needs MOSS to ask you first: save it on this computer or raise the level." });
    expect(c.view.note).toEqual({ text: "Not saved: Saving to Studio needs MOSS to ask you first: save it on this computer or raise the level.", error: true });
    expect(editor.savedNames).toEqual([]);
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
    expect(m.calls).toEqual([{ path: "home/S/p/Budget.xlsx", mediaType: XLSX }]);
    expect(screen.getByRole("status").textContent).toBe("Opened in Sheets.");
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
    expect(yes.calls).toEqual([{ path: "home/S/p/Budget.xlsx", mediaType: XLSX }, { path: "home/S/p/Budget.xlsx", mediaType: XLSX, discard: true }]);
    expect(screen.getByRole("status").textContent).toBe("Opened in Sheets.");
  });
});
