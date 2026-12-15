// A panel with the SDK's fakes: the editor MOSS ships (found in the plugin's folder → it starts; none → the panel says this MOSS
// has none, with no button), its header once the editor is up, and its saves: Save writes the open
// file through the host half, a new document or an import-only format goes to Save as… in the native format, and a file
// the editor hands over on its own (an export) is held for Save as…, never written over the open file.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { acceptChannels, type Channel, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles, fakeStreams, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { bundledBase, findBundled, type Bundled } from "../client/editor";
import type { EditorLike, EditorStatus, HeldFile, OpenResult } from "../client/editor";
import { OfficePanel, OfficePreview } from "../client/index";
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
  #change = new Set<() => void>();
  #held = new Set<(f: HeldFile) => void>();
  constructor(readonly app: OfficeApp) {}
  tell() { for (const f of [...this.#change]) f(); }
  async start(base: string, load?: (f: string) => Promise<unknown>) { this.started.push(base); this.loaders.push(load); this.status = "loading"; this.tell(); }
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
  saved(name: string) { this.savedNames.push(name); this.name = name; this.dirty = false; this.tell(); }
  hand(f: HeldFile) { for (const fn of [...this.#held]) fn(f); }
  onChange(fn: () => void) { this.#change.add(fn); return () => this.#change.delete(fn); }
  onHeld(fn: (f: HeldFile) => void) { this.#held.add(fn); return () => this.#held.delete(fn); }
}

const sheets = appById("gridcraft")!;
/** MOSS's build of an editor, found: its base, its files and a loader that records what it was asked for. */
const stubBundle = async (): Promise<Bundled> => ({ base: bundledBase("office", "editors/gridcraft-web"), files: { glue: sheets.glue, wasm: sheets.wasm }, version: sheets.version, load: (async () => ({ default: async () => undefined })) as never });

/** A panel's world: the plugin API, the host half's end of the channel (its
 *  writes recorded), and the picks the person makes. */
function world(o: { refuse?: string | Refused; failWrite?: string; save?: FilePickResult; openPick?: FilePickResult } = {}) {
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
  let save = o.save;
  const picks: { kind: string; opts: unknown }[] = [];
  const api = fakeApi({
    pluginId: "office",
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeFiles({
      pickSave: async (opts) => { picks.push({ kind: "save", opts }); return save ?? { cancelled: true }; },
      pickOpen: async (opts) => { picks.push({ kind: "open", opts }); return o.openPick ?? { cancelled: true }; },
      url: (token) => `https://files.invalid/${token}`,
    }),
  });
  return { api, writes, checks, hostChannels, picks, setSave: (p: FilePickResult) => void (save = p) };
}

const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!ok()) throw new Error(`never: ${what}`);
};

describe("the editor MOSS ships", () => {
  test("found in the plugin's folder: the panel is ready at once with no press, and the editor starts from that folder with its own files", async () => {
    const w = world();
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ bundle: stubBundle, api: w.api, app: sheets, editor });
    expect(c.view.fetched).toBe("checking");
    await c.init();
    expect(c.view.fetched).toBe("ready");
    expect(editor.started).toEqual(["/_p/office/editors/gridcraft-web/"]);
    expect(c.view.editor).toBe("loading");
    editor.becomeReady();
    expect(c.view.editor).toBe("ready");
    c.dispose();
  });

  test("this MOSS has no build of it (a development tree before the release staged it): the panel says so, with no button, and the host half hears it failed", async () => {
    const w = world();
    const editor = new FakeEditor(sheets);
    const runtime = runtimeWith({ api: () => w.api });
    const { container } = render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={async () => undefined} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/comes with MOSS, and this copy of MOSS doesn't have it/)).toBeTruthy();
    expect(container.querySelector("[data-office-state]")?.getAttribute("data-office-state")).toBe("unbundled");
    expect(editor.started).toEqual([]);
  });

  test("findBundled: upstream's release (no moss-editor.json) is found by its wasm, with the app's own file names and the plugin's boot module; a folder with none is not found", async () => {
    const seen: string[] = [];
    const found = await findBundled(sheets, "office", { fetch: (async (url: string, init?: { method?: string }) => { seen.push(`${init?.method ?? "GET"} ${url}`); return new Response("", { status: url.endsWith("moss-editor.json") ? 404 : 200 }); }) as never, doc: document });
    expect(found?.base).toBe("/_p/office/editors/gridcraft-web/");
    expect(found?.files).toEqual({ glue: sheets.glue, wasm: sheets.wasm });
    expect(seen).toEqual(["GET /_p/office/editors/gridcraft-web/moss-editor.json", `HEAD /_p/office/editors/gridcraft-web/${sheets.wasm}`]);
    expect(await findBundled(sheets, "office", { fetch: (async () => new Response("", { status: 404 })) as never, doc: document })).toBeUndefined();
  });

  test("findBundled: a build MOSS made itself says what it is in moss-editor.json, and names only files of its folder", async () => {
    const manifest = { editor: "gridcraft", version: "9.9.9", glue: "g-1.js", wasm: "g-1_bg.wasm", boot: "moss-boot.js" };
    const ok = await findBundled(sheets, "office", { fetch: (async () => new Response(JSON.stringify(manifest))) as never, doc: document });
    expect([ok?.files, ok?.version]).toEqual([{ glue: "g-1.js", wasm: "g-1_bg.wasm" }, "9.9.9"]);
    expect(await findBundled(sheets, "office", { fetch: (async () => new Response(JSON.stringify({ ...manifest, glue: "../x.js" }))) as never, doc: document })).toBeUndefined();
    expect(await findBundled(sheets, "office", { fetch: (async () => new Response(JSON.stringify({ ...manifest, editor: "wordcraft" }))) as never, doc: document })).toBeUndefined();
  });

  test("drawn: nothing to download and nothing to press: the header over the editor once it is ready, with the file name's place and the three buttons", async () => {
    const w = world();
    const editor = new FakeEditor(sheets);
    const runtime = runtimeWith({ api: () => w.api });
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={stubBundle} /></TestLayer>);
    await act(() => settle());
    expect(screen.queryByRole("button", { name: "Get the editor" })).toBeNull();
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
    const c = new PanelController({ bundle: stubBundle, api: w.api, app: sheets, editor, reconnectMs: 5 });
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

describe("a save the host half refuses (content the editor can't keep)", () => {
  async function ready(w: ReturnType<typeof world>) {
    const editor = new FakeEditor(sheets);
    const c = new PanelController({ bundle: stubBundle, api: w.api, app: sheets, editor, reconnectMs: 5 });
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
    const w = world({ refuse: "comments" });
    const editor = new FakeEditor(sheets);
    const runtime = runtimeWith({ api: () => w.api });
    render(<TestLayer runtime={runtime} pluginId="office"><OfficePanel app={sheets} editor={editor} bundle={stubBundle} /></TestLayer>);
    await act(() => settle());
    await act(async () => { editor.becomeReady(); await settle(); });
    await until("the channel", () => w.hostChannels.length === 1);
    const ch = w.hostChannels[0]!;
    await act(async () => { await ch.request({ op: "open", name: "Budget.xlsx", path: "home/S/p/Budget.xlsx" }, zip(10)).catch(() => undefined); await settle(); });
    expect(document.querySelector("[data-office-saveas-offer]")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); await settle(); });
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
    const c = new PanelController({ bundle: stubBundle, api: w.api, app: docs, editor, reconnectMs: 5 });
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
    expect(c.view.note).toEqual({ text: "Opened Report.docx." });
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
    expect(m.calls).toEqual([{ path: "home/S/p/Budget.xlsx", mediaType: XLSX }]);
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
    expect(calls).toEqual([{ path: "home/S/p/Old.xlsb" }]);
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
