// An open is the editor's own word, and a save is of the document Office opened: the real Editor, PanelController, Frames
// and tools over a fake page API for each of the three editors (`window.<app>`: its list of documents, its Save, its
// events), and a file store the host half writes. The fakes can show a file as the shown document, put it BESIDE the one
// shown (as WordCraft does), or ignore it. What is asserted is the store's bytes: a file is never written with another's
// content, and an open the editor didn't confirm leaves the panel's name and save target as they were.
import { GONE_LINE } from "../shared/save";
import { CHANGED_LINE } from "../shared/save-guard";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { acceptChannels, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakePiecedWrites, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { Editor } from "../client/editor";
import { DIFFERENT_DOCUMENT } from "../client/identity";
import { Frames } from "../host/frames";
import { SaveGuards } from "../host/files";
import { KeptCopies } from "../host/kept-store";
import { servePanel } from "../host/index";
import { runTool, type ToolDeps } from "../host/tools";
import { appById, type OfficeApp } from "../shared/apps";
import { commandKey } from "../../../vendor/craft/host-theme";

const enc = new TextEncoder();
const dec = new TextDecoder();
/** A "zip" the fakes read as text after its 4-byte header. */
const file = (text: string) => Uint8Array.from([0x50, 0x4b, 0x03, 0x04, ...enc.encode(text)]);
const textOf = (b: Uint8Array | undefined) => (b === undefined ? undefined : dec.decode(b.subarray(4)));

interface Doc { id: number; title: string; content: string; dirty: boolean }
/** `empty-only`: a file lands only where there is nothing to be beside (no document, or a blank unused one), as WordCraft's
 *  page-host open was seen to behave; any other open never appears. */
type Mode = "shown" | "beside" | "ignore" | "empty-only";

/** An editor's page API and its canvas events, as the real ones behave at the points that matter here. */
class FakeCraft {
  docs: Doc[] = [];
  active = 0;
  mode: Mode = "shown";
  /** What the next `<app>:save` event is named, whatever document is shown (a stale or confused editor). */
  saveName?: string;
  /** How long the editor takes to show a file it was handed (ms). */
  openDelay = 2;
  saveEvents: { name: string; saveAs: boolean }[] = [];
  /** An editor whose close of a document always refuses (whatever the document holds). */
  refuseClose = false;
  /** An editor that says a document is clean only in its list, never by a `dirty` event (nothing says it after a save). */
  quiet = false;
  /** Done once, when the editor has written down what it holds and its answer is still on the way. */
  meanwhile?: () => void;
  #next = 1;
  constructor(readonly app: OfficeApp, readonly canvas: HTMLCanvasElement) {
    this.add("Untitled", "blank");
    canvas.addEventListener(`${app.id}:open`, (e) => this.#opened((e as CustomEvent).detail as { name: string; bytes: Uint8Array }));
    // `<app>:saved` (the file was stored under this name) is not heard by the real editors: a document is clean by its own Save alone.
    (globalThis as Record<string, unknown>)[app.id] = this.api();
  }
  add(title: string, content: string): Doc {
    const d = { id: this.#next++, title, content, dirty: false };
    this.docs.push(d);
    this.active = d.id;
    return d;
  }
  get shown(): Doc { return this.docs.find((d) => d.id === this.active)!; }
  /** Closes a document, as the editor's own close does: unsaved work refuses it unless forced. */
  close(id: number, force: boolean): void {
    const d = this.docs.find((x) => x.id === id);
    if (d === undefined) throw new Error(`no document ${id}`);
    if (this.refuseClose) throw new Error("the editor won't close it");
    if (d.dirty && !force) throw new Error("unsaved changes: pass force");
    this.docs = this.docs.filter((x) => x !== d);
    this.active = this.docs.length > 0 ? this.docs[this.docs.length - 1]!.id : 0;
  }
  /** An open the editor has been handed and hasn't shown yet. */
  pendingOpen = false;
  #opened({ name, bytes }: { name: string; bytes: Uint8Array }): void {
    if (this.mode === "ignore") return;
    const blank = this.docs.length === 1 && this.docs[0]!.content === "blank" && !this.docs[0]!.dirty;
    if (this.mode === "empty-only" && this.docs.length > 0 && !blank) return;
    this.pendingOpen = true;
    const content = textOf(bytes)!;
    setTimeout(() => {
      this.pendingOpen = false;
      if (blank) {
        Object.assign(this.docs[0]!, { title: name, content });
        return;
      }
      const shown = this.active;
      this.add(name, content);
      if (this.mode === "beside" && shown !== 0) this.active = shown;
    }, this.openDelay);
  }
  edit(text: string): void {
    const d = this.shown;
    d.content += text;
    d.dirty = true;
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:dirty`, { detail: { dirty: true } }));
  }
  #emit(name: string, d: Doc, saveAs: boolean): void {
    const n = this.saveName ?? name;
    this.saveEvents.push({ name: n, saveAs });
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:save`, { detail: { name: n, saveAs, bytes: file(d.content).buffer } }));
  }
  api() {
    const a = this.app.id;
    const execute = async (command: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      if (command === "view.switchWindows" && a === "wordcraft") {
        // With nothing open the editor answers a refusal, not an empty list (WordCraft's "no document is open").
        if (this.docs.length === 0) throw new Error("no document is open; create one (file.new) or open one (file.open) first");
        if (typeof params.id === "number") this.active = params.id;
        return { documents: this.docs.map((d) => ({ id: d.id, title: d.title, path: null, dirty: d.dirty, active: d.id === this.active })) };
      }
      if (command === "file.closeDocument" && a === "wordcraft") return void this.close(typeof params.id === "number" ? params.id : this.active, params.force === true);
      // DeckCraft's close shows no prompt (it closes the shown document, edited or not); GridCraft's window close refuses unsaved work unless forced.
      if (command === "file.close" && a === "deckcraft") return void this.close(this.active, true);
      if (command === "window.close" && a === "gridcraft") return void this.close(Number(params.window), params.force === true);
      if (command === "file.save") {
        this.#emit(this.shown.title, this.shown, false);
        this.shown.dirty = false;
        if (!this.quiet) this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:dirty`, { detail: { dirty: false } }));
        return;
      }
      if (command === "file.saveAs") {
        // WordCraft's own refusal, by the file name alone.
        if (a === "wordcraft" && params.copy === true && String(params.path) === this.shown.title) throw new Error("a copy can't have the same name as the open document: choose another name");
        return void this.#emit(String(params.path), this.shown, true);
      }
      if (command === "file.saveBytes") return void this.#emit(`copy.${String(params.format)}`, this.shown, false);
      if (command === "file.new") {
        this.add("Document2", "blank");
        return {};
      }
      if (command === "text.insert") return void this.edit(String(params.text));
      return {};
    };
    const request = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      if (method === "window.list" && a === "gridcraft") return this.docs.map((d, i) => ({ window: d.id, doc: d.id, index: i, title: d.title, dirty: d.dirty, active: d.id === this.active, hidden: false }));
      if (method === "window.close" && a === "gridcraft") return void this.close(Number(params.window), params.force === true);
      if (method === "window.activate" && a === "gridcraft") return void (this.active = Number(params.window));
      throw new Error(`unknown method ${method}`);
    };
    /** The answer as it was when it was asked for, whatever comes before it arrives. */
    const said = async <T>(answer: Promise<T>): Promise<T> => {
      const is = await answer, then = this.meanwhile;
      this.meanwhile = undefined;
      then?.();
      return is;
    };
    return {
      execute: (c: string, p?: Record<string, unknown>) => (c === "view.switchWindows" && p?.id === undefined ? said(execute(c, p)) : execute(c, p)),
      request: (m: string, p?: Record<string, unknown>) => (m === "window.list" ? said(request(m, p)) : request(m, p)),
      commands: async () => [],
      docInspect: () => said((async () => (a === "deckcraft" && this.docs.length === 0 ? Promise.reject(new Error("no presentation is open")) : a === "deckcraft" ? { path: this.shown?.content === "blank" ? null : this.shown?.title ?? null, dirty: this.shown?.dirty ?? false } : { path: null, dirty: this.shown?.dirty ?? false, text: this.shown?.content ?? "" }))()),
      uiInspect: async () => ({ documents: this.docs.map((d) => ({ title: d.title, dirty: d.dirty, path: d.content === "blank" ? null : d.title })) }),
      screenshot: async () => ({}),
    };
  }
}

/** The disk the host half reads and writes (the pieced-write fake). */
function disk(initial: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store);
  return {
    store,
    stat: async (path: string) => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as never) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
    write: async (path: string, data: string | Uint8Array) => void store.set(path, typeof data === "string" ? enc.encode(data) : data.slice()),
    writeBegin: pieced.writeBegin,
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
  };
}

const live: PanelController[] = [];
afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

/** The person's save key, pressed over the editor: what reaches the editor's own canvas is `reached`. */
function pressSave(canvas: HTMLElement): { reached: boolean } {
  const seen = { reached: false };
  document.body.append(canvas);
  canvas.addEventListener("keydown", () => (seen.reached = true), { once: true });
  const mac = commandKey() === "Cmd";
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
  canvas.remove();
  return seen;
}

const EXT: Record<string, string> = { wordcraft: "docx", gridcraft: "xlsx", deckcraft: "pptx" };

/** What these rows are about is which document an open and a save act on, with files that are plain text, not packages: the
 *  save guard (host/files.ts) has its own tests (save-guard.test.ts, host.test.ts, panel.test.tsx), so here it holds nothing
 *  and every save is let through to the file as it is. */
function noGuard(): SaveGuards {
  return {
    prepare: async () => ({ opened: { notes: [] }, id: "none", accept: () => undefined }),
    record: async () => ({ notes: [] }),
    notes: () => [], has: () => false, settled: async () => true, settle: () => undefined, forget: () => undefined, moved: () => undefined, adopted: () => undefined,
    original: () => undefined, rebase: () => undefined, check: async () => ({}),
  } as unknown as SaveGuards;
}

function engineHalf(files: Record<string, Uint8Array>) {
  const streams = fakeStreams(), fs = disk(files), frames = new Frames(), guards = noGuard(), copies = new KeptCopies(undefined);
  acceptChannels({ streams: streams.host }, "office", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, guards, copies);
  });
  return { streams, fs, frames, guards, copies };
}

/** A panel (real controller and editor) and the host half (real frames and tools), joined by a fake channel. */
async function world(appId: "wordcraft" | "gridcraft" | "deckcraft", files: Record<string, Uint8Array>, o: { /** Another page of a world that is there: its engine half goes on. */ of?: { engine: ReturnType<typeof engineHalf> }; tab?: string } = {}) {
  const app = appById(appId)!;
  const engine = o.of?.engine ?? engineHalf(files), { streams, fs, frames, guards } = engine;
  const clock = { skew: 0 };
  const picks: { save?: FilePickResult; /** The press came too late for MOSS's picker. */ late?: boolean } = {};
  const editor = new Editor(app, document, { confirmMs: 700, pollMs: 5 });
  const craft = new FakeCraft(app, editor.canvas);
  const api = fakeApi({
    pluginId: "office",
    downloads: {
      status: async () => ({ state: "ready", size: app.size, base: `http://localhost/_x/office/${appId}/` }),
      list: async () => [], fetch: async () => ({ base: "x" }),
      read: (async () => { throw new Error("no read"); }) as never,
      program: (async () => { throw new Error("no program"); }) as never,
      import: (async () => ({ default: async () => void editor.canvas.dispatchEvent(new Event(`${appId}:ready`)) })) as never,
    },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ pickSave: async () => { if (picks.late === true) throw new Error("files.pickSave goes only right after the user's own key press or click"); return picks.save ?? { cancelled: true }; }, pickOpen: async () => ({ cancelled: true }), url: (t) => `https://files.invalid/${t}` }),
  });
  const ctl = new PanelController({ api, app, session: "s1", editor, reconnectMs: 5, newAfterMs: 60_000, now: () => Date.now() + clock.skew });
  if (o.tab !== undefined) ctl.setPlace(o.tab, false);
  live.push(ctl);
  await ctl.init();
  for (let i = 0; i < 400 && frames.list(appId)[0]?.state?.ready !== true; i++) await new Promise((r) => setTimeout(r, 5));
  expect(frames.list(appId)[0]?.state?.ready).toBe(true);
  const deps: ToolDeps = { frames, files: fs, guards, checkWaitMs: 0, downloads: { status: async () => ({ state: "ready", size: 1 }) }, timeoutMs: 3_000, saveTimeoutMs: 3_000 };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(deps, name, args);
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  /** The hands are off the document for a while: its copy is made. */
  const rest = async () => { clock.skew += 30_000; for (let i = 0; i < 400 && ctl.view.kept !== "current"; i++) await new Promise((r) => setTimeout(r, 10)); expect(ctl.view.kept).toBe("current"); };
  return { app, ctl, editor, craft, fs, tool, picks, engine, rest, ext: EXT[appId]! };
}

for (const appId of ["wordcraft", "gridcraft", "deckcraft"] as const) {
  const ext = EXT[appId];
  const A = `home/S/A.${ext}`;
  const B = `home/S/B.${ext}`;
  const a0 = file("A-original");
  const b0 = file("B-original");
  // WordCraft and DeckCraft: the document Office opened is closed before the next is handed over. GridCraft: after it is shown.
  const closesFirst = appId !== "gridcraft";

  describe(`${appId}: an open is confirmed by the editor, a save is of the document opened`, () => {
    test("a confirmed open, an edit and a matching save write the opened file with the editor's content", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      const opened = await w.tool("OfficeOpen", { path: A, app: appId });
      expect(opened).toEqual({ text: `Opened A.${ext} in ${w.app.title}.`, error: false });
      expect(w.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A } });
      w.craft.edit("+edit");
      const saved = await w.tool("OfficeSave", { app: appId });
      expect(saved.error).toBe(false);
      expect(saved.text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
      expect(w.fs.store.get(B)).toEqual(b0);
      // The panel's own Save is the same save.
      w.craft.edit("+more");
      expect((await w.ctl.save(true)).saved).toBe(true);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit+more");
      expect(w.fs.store.get(B)).toEqual(b0);
    });

    test("what is typed while a save is being written isn't in the file and stays unsaved; the next save writes it and is clean", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+one");
      const end = w.fs.writeEnd;
      w.fs.writeEnd = async (h, o) => { w.fs.writeEnd = end; w.craft.edit("+two"); return end(h, o); };
      expect((await w.ctl.save(true)).saved).toBe(true);
      expect([textOf(w.fs.store.get(A)), w.ctl.view.dirty]).toEqual(["A-original+one", true]);
      expect((await w.ctl.save(true)).saved).toBe(true);
      expect([textOf(w.fs.store.get(A)), w.ctl.view.dirty]).toEqual(["A-original+one+two", false]);
    });

    test("while a save is being written the work stays unsaved and keeps its copy; a write that fails leaves both, and the copy goes once the file is written", async () => {
      const w = await world(appId, { [A]: a0 }, { tab: "s1/t" });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+one");
      await w.rest();
      const during: unknown[] = [], end = w.fs.writeEnd, is = () => [w.ctl.view.dirty, w.ctl.view.kept];
      w.fs.writeEnd = async () => { during.push(is()); throw new Error("ENOSPC: no space left on device"); };
      expect(await w.ctl.save(true)).toMatchObject({ saved: false });
      w.picks.save = { grants: [{ token: "grant:Other", name: `Other.${ext}`, kind: "file", access: "write" }] };
      expect(await w.ctl.saveAs()).toMatchObject({ saved: false });
      expect([...during, is()]).toEqual([[true, "current"], [true, "current"], [true, "current"]]);
      expect(await w.engine.copies.find({ app: appId, tab: "s1/t" }, undefined, async () => undefined)).toBeUndefined();
      w.ctl.dispose();
      const x = await world(appId, {}, { of: w, tab: "s1/t" });
      for (let i = 0; i < 400 && x.ctl.view.kept !== "current"; i++) await new Promise((r) => setTimeout(r, 5));
      expect([textOf(x.fs.store.get(A)), x.ctl.view.name]).toEqual(["A-original", `A.${ext}`]);
      x.fs.writeEnd = async (h, o) => { during.push([x.ctl.view.dirty, x.ctl.view.kept]); return end(h, o); };
      expect(await x.ctl.save(true)).toMatchObject({ saved: true });
      expect([during.at(-1), textOf(x.fs.store.get(A)), x.ctl.view.dirty, x.ctl.view.kept]).toEqual([[true, "current"], "A-original+one", false, undefined]);
    });

    test("the file is gone since it was opened: a save says so and offers Save as, the work stays unsaved, and nothing is written back unasked", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.fs.store.delete(A);
      expect(await w.tool("OfficeSave", { app: appId })).toEqual({ error: true, text: expect.stringContaining(GONE_LINE) });
      expect((await w.ctl.save(true)).saved).toBe(false);
      expect(w.ctl.view).toMatchObject({ dirty: true, note: { text: GONE_LINE, error: true, saveAs: true } });
      expect(w.fs.store.size).toBe(0);
      expect((await w.tool("OfficeSave", { app: appId, replace: true })).text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
    });

    test("the file changed on disk since it was opened or last saved: neither the bot's save nor the person's writes over it, and the edit stays unsaved; the same content again refuses nothing", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.fs.store.set(A, a0.slice());
      expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved A.${ext}`);
      w.craft.edit("+more");
      const theirs = new TextEncoder().encode("A-by-the-person");
      w.fs.store.set(A, theirs);
      const bot = await w.tool("OfficeSave", { app: appId });
      expect(bot).toEqual({ error: true, text: `Not saved: A.${ext} was changed on disk by something other than Office after it was opened or last saved here, and this save would undo that. OfficeOpen it with discard: true to start from the file as it is now, save at a path of its own, or pass replace: true to write over it.` });
      expect((await w.ctl.save(true)).saved).toBe(false);
      expect(w.ctl.view).toMatchObject({ dirty: true, note: { text: CHANGED_LINE, error: true, saveAs: true } });
      expect(w.fs.store.get(A)).toEqual(theirs);
      expect((await w.tool("OfficeSave", { app: appId, replace: true })).text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit+more");
      w.craft.edit("+last");
      expect((await w.ctl.save(true)).saved).toBe(true);
    });

    test("a file the person picked in Save as… is the open document's own: a bot's save to its path is that document's save", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.picks.save = { grants: [{ token: "grant:Mine", name: `Mine.${ext}`, kind: "file", access: "write" }] };
      expect((await w.ctl.saveAs()).saved).toBe(true);
      // The pick's place on the disk: the same file under its own path.
      w.fs.store.set(`home/S/Mine.${ext}`, w.fs.store.get("grant:Mine")!);
      w.craft.edit("+more");
      expect((await w.tool("OfficeSave", { app: appId, path: `home/S/Mine.${ext}` })).text).toStartWith(`Saved Mine.${ext}`);
      expect(textOf(w.fs.store.get("grant:Mine"))).toBe("A-original+edit+more");
    });

    test("a change made while the editor is asked what it holds is unsaved, though the answer still calls the document clean", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.meanwhile = () => w.craft.edit("+typed");
      await w.editor.bindActive(`A.${ext}`);
      expect([w.craft.meanwhile === undefined, w.craft.shown.dirty, w.editor.dirty, w.ctl.view.dirty]).toEqual([true, true, true, true]);
    });

    test("the person's save key is the panel's Save: the file is written, and the editor never sees the key", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+key");
      expect(pressSave(w.editor.canvas).reached).toBe(false);
      for (let i = 0; i < 400 && (w.ctl.view.dirty || w.ctl.view.busy !== undefined); i++) await new Promise((r) => setTimeout(r, 5));
      expect(textOf(w.fs.store.get(A))).toBe("A-original+key");
      expect(w.ctl.view.dirty).toBe(false);
      expect(w.ctl.view.held).toBeUndefined();
    });

    test("a Save as writes the change there and reads as saved, also once the editor is asked again; the next edit is unsaved", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+as");
      w.picks.save = { grants: [{ token: "grant:Other", name: `Other.${ext}`, kind: "file", access: "write" }] };
      expect(await w.ctl.saveAs()).toMatchObject({ saved: true, name: `Other.${ext}` });
      await w.editor.bindActive(`Other.${ext}`);
      expect(textOf(w.fs.store.get("grant:Other"))).toBe("A-original+as");
      expect(w.fs.store.get(A)).toEqual(a0);
      expect(w.ctl.view.dirty).toBe(false);
      w.craft.edit("+next");
      expect(w.ctl.view.dirty).toBe(true);
      expect((await w.ctl.save()).saved).toBe(true);
      expect(textOf(w.fs.store.get("grant:Other"))).toBe("A-original+as+next");
      expect(w.fs.store.get(A)).toEqual(a0);
    });

    test("Rename… gives the open document's file another name: unsaved changes stay unsaved, and the next Save writes the renamed file", async () => {
      const w = await world(appId, { [A]: a0, [B]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+kept");
      expect(await w.ctl.rename("B")).toBe(false);
      expect(w.ctl.view.note).toMatchObject({ error: true, text: `Not renamed: there is already a B.${ext} here` });
      const done = await w.ctl.rename("Renamed");
      expect([done, w.ctl.view.note?.text]).toEqual([true, `Renamed to Renamed.${ext}.`]);
      const now = A.replace(`A.${ext}`, `Renamed.${ext}`);
      expect([w.fs.store.has(A), w.fs.store.get(now)]).toEqual([false, a0]);
      expect(w.ctl.view).toMatchObject({ name: `Renamed.${ext}`, target: { kind: "path", path: now }, dirty: true });
      expect((await w.ctl.save()).saved).toBe(true);
      expect(textOf(w.fs.store.get(now))).toBe("A-original+kept");
      expect([w.fs.store.has(A), w.ctl.view.dirty, w.ctl.view.name]).toEqual([false, false, `Renamed.${ext}`]);
    });

    test("a Save chosen inside the editor is the panel's Save; one of another file is kept for a Save as, and the document stays unsaved", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+search");
      await w.craft.api().execute("file.save");
      for (let i = 0; i < 400 && (w.ctl.view.dirty || w.ctl.view.busy !== undefined); i++) await new Promise((r) => setTimeout(r, 5));
      expect(textOf(w.fs.store.get(A))).toBe("A-original+search");
      expect(w.ctl.view.held).toBeUndefined();
      expect(w.ctl.view.dirty).toBe(false);
      w.craft.edit("+other");
      w.craft.saveName = `Other.${ext}`;
      await w.craft.api().execute("file.save");
      expect(w.ctl.view.held?.name).toBe(`Other.${ext}`);
      expect(w.ctl.view.dirty).toBe(true);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+search");
    });

    test("a document whose file could not be written, or that only the editor saved, stays unsaved and says why", async () => {
      const w = await world(appId, { [A]: a0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      const clean = () => void w.editor.canvas.dispatchEvent(new CustomEvent(`${appId}:dirty`, { detail: { dirty: false } }));
      const begin = w.fs.writeBegin;
      w.fs.writeBegin = async () => { throw new Error("the disk is full"); };
      expect(await w.ctl.save()).toMatchObject({ saved: false });
      clean();
      expect(w.ctl.view.dirty).toBe(true);
      expect(w.ctl.view.note?.text).toContain("the disk is full");
      w.fs.writeBegin = begin;
      expect((await w.ctl.save()).saved).toBe(true);
      expect(w.ctl.view.dirty).toBe(false);
      // A bot has the editor itself save: nothing is on disk, so it stays unsaved.
      w.craft.edit("+bot");
      await w.tool("OfficeExecute", { app: appId, command: "file.save" });
      clean();
      expect(w.ctl.view.dirty).toBe(true);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
    });

    test("an open the editor ignores answers opened: false and leaves the name and the save target as they were; neither file is written", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.mode = "ignore";
      const r = await w.tool("OfficeOpen", { path: B, app: appId, discard: true });
      expect(r.error).toBe(true);
      expect(r.text).toContain(`B.${ext} wasn't opened`);
      expect(r.text).toContain("unchanged");
      expect(w.ctl.view.name).toBe(`A.${ext}`);
      expect(w.ctl.view.target).toEqual({ kind: "path", path: A });
      expect(w.ctl.state().target).toBe(A);
      const saved = await w.tool("OfficeSave", { app: appId });
      if (closesFirst) {
        // WordCraft closed A (discarded, as asked) to make room, so the editor shows no document: nothing is written.
        expect(r.text).toContain("was closed in the editor first");
        expect(saved).toEqual({ text: `Not saved: ${DIFFERENT_DOCUMENT}`, error: true });
        expect(w.fs.store.get(A)).toEqual(a0);
      } else {
        // The save writes the document the editor shows, to its own file.
        expect(saved.text).toStartWith(`Saved A.${ext}`);
        expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
      }
      expect(w.fs.store.get(B)).toEqual(b0);
    });

    test("an open that lands beside the shown document: the editor's own switch shows it (GridCraft) or the first was closed to make room (WordCraft, DeckCraft). Either way neither file gets the other's content", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.mode = "beside";
      const r = await w.tool("OfficeOpen", { path: B, app: appId, discard: true });
      expect(r).toEqual({ text: `Opened B.${ext} in ${w.app.title}.`, error: false });
      expect(w.craft.shown.title).toBe(`B.${ext}`);
      expect(w.ctl.view).toMatchObject({ name: `B.${ext}`, target: { kind: "path", path: B } });
      const saved = await w.tool("OfficeSave", { app: appId });
      expect(saved.text).toStartWith(`Saved B.${ext}`);
      expect(textOf(w.fs.store.get(B))).toBe("B-original");
      // The first document's unsaved edit was discarded as the open asked, never written to either file.
      expect(w.fs.store.get(A)).toEqual(a0);
    });

    test("an editor that takes a file only where nothing is open (WordCraft, DeckCraft): the document Office opened is closed first, and the second is shown and saved as itself; GridCraft refuses and keeps the first", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.mode = "empty-only";
      // Unsaved work is refused unless the open says discard: the first document is still there, with its edit.
      const plain = await w.tool("OfficeOpen", { path: B, app: appId });
      expect(plain.error).toBe(true);
      expect(plain.text).toContain("unsaved changes");
      expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
      const r = await w.tool("OfficeOpen", { path: B, app: appId, discard: true });
      if (closesFirst) {
        expect(r).toEqual({ text: `Opened B.${ext} in ${w.app.title}.`, error: false });
        expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
        expect(w.ctl.view).toMatchObject({ name: `B.${ext}`, target: { kind: "path", path: B } });
        expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved B.${ext}`);
        expect(textOf(w.fs.store.get(B))).toBe("B-original");
        expect(w.fs.store.get(A)).toEqual(a0);
      } else {
        expect(r.error).toBe(true);
        expect(w.ctl.view.name).toBe(`A.${ext}`);
        expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved A.${ext}`);
        expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
        expect(w.fs.store.get(B)).toEqual(b0);
      }
    });

    test("the person's Open… never closes unsaved work: the editor's own close refuses it, the open fails, and the first document stays with its edit", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.mode = "empty-only";
      const r = await w.ctl.openBytes(`B.${ext}`, b0, { kind: "grant", token: "g", name: `B.${ext}`, writable: false });
      expect(r.opened).toBe(false);
      expect(w.ctl.view.name).toBe(`A.${ext}`);
      expect(w.craft.docs.map((d) => [d.title, d.dirty])).toEqual([[`A.${ext}`, true]]);
      expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
      expect(w.fs.store.get(B)).toEqual(b0);
    });

    test("a document that was saved is closed to make room without asking, and the second is shown and saved as itself", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      expect((await w.tool("OfficeSave", { app: appId })).error).toBe(false);
      // The panel tells the host half it is saved a moment after the save.
      await new Promise((r) => setTimeout(r, 60));
      w.craft.mode = "empty-only";
      const r = await w.tool("OfficeOpen", { path: B, app: appId });
      if (closesFirst) {
        expect(r).toEqual({ text: `Opened B.${ext} in ${w.app.title}.`, error: false });
        expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
        expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved B.${ext}`);
        expect(textOf(w.fs.store.get(B))).toBe("B-original");
      } else {
        expect(r.error).toBe(true);
        expect(w.fs.store.get(B)).toEqual(b0);
      }
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
    });

    test("the second document replaces the first in the editor's own list: closed forced when the open discards unsaved work, a normal close when it was saved", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      expect((await w.tool("OfficeOpen", { path: B, app: appId, discard: true })).error).toBe(false);
      expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
      expect(w.craft.shown.title).toBe(`B.${ext}`);
      expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved B.${ext}`);
      expect(textOf(w.fs.store.get(B))).toBe("B-original");
      expect(w.fs.store.get(A)).toEqual(a0);
      // A saved document is closed without being forced: back to the first, edited and saved, then the second.
      expect((await w.tool("OfficeOpen", { path: A, app: appId })).error).toBe(false);
      w.craft.edit("+kept");
      expect((await w.tool("OfficeSave", { app: appId })).error).toBe(false);
      await new Promise((r) => setTimeout(r, 60));
      expect((await w.tool("OfficeOpen", { path: B, app: appId })).error).toBe(false);
      expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+kept");
    });

    test("the person's Open… of a file over unsaved work: WordCraft's close refuses it and the open fails; the others keep the unsaved document open beside the new one, which is shown and saved as itself", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const w = await world(appId, { [A]: a0, [B]: b0 });
        await w.tool("OfficeOpen", { path: A, app: appId });
        w.craft.edit("+edit");
        const r = await w.ctl.openBytes(`B.${ext}`, b0, { kind: "grant", token: "g", name: `B.${ext}`, writable: false });
        if (appId === "wordcraft") {
          expect(r.opened).toBe(false);
          expect(w.craft.docs.map((d) => [d.title, d.dirty])).toEqual([[`A.${ext}`, true]]);
          expect(w.ctl.view.name).toBe(`A.${ext}`);
        } else {
          expect(r.opened).toBe(true);
          expect(w.craft.docs.map((d) => [d.title, d.dirty])).toEqual([[`A.${ext}`, true], [`B.${ext}`, false]]);
          expect(w.craft.shown.title).toBe(`B.${ext}`);
          expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toContain("has unsaved changes");
        }
        expect(w.fs.store.get(A)).toEqual(a0);
      } finally {
        warn.mockRestore();
      }
    });

    test("a close the editor refuses: WordCraft refuses the open; the others keep the new document shown, leave the first open and say so", async () => {
      const warn = spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const w = await world(appId, { [A]: a0, [B]: b0 });
        await w.tool("OfficeOpen", { path: A, app: appId });
        w.craft.refuseClose = true;
        const r = await w.tool("OfficeOpen", { path: B, app: appId });
        if (appId === "wordcraft") {
          expect(r.error).toBe(true);
          expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
          expect(w.ctl.view.name).toBe(`A.${ext}`);
        } else {
          expect(r.error).toBe(false);
          expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`, `B.${ext}`]);
          expect(w.craft.shown.title).toBe(`B.${ext}`);
          expect(w.ctl.view.name).toBe(`B.${ext}`);
          expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toContain(`didn't close A.${ext}`);
          expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved B.${ext}`);
          expect(textOf(w.fs.store.get(B))).toBe("B-original");
        }
        expect(w.fs.store.get(A)).toEqual(a0);
      } finally {
        warn.mockRestore();
      }
    });

    test("the panel is clean once the second document is shown and saved, though the editor never says so by an event: no unsaved-changes prompt for a document Office replaced", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.quiet = true;
      w.craft.edit("+edit");
      expect(w.editor.dirty).toBe(true);
      expect((await w.tool("OfficeOpen", { path: B, app: appId, discard: true })).error).toBe(false);
      expect(w.editor.dirty).toBe(false);
      expect(w.ctl.view.dirty).toBe(false);
      expect((await w.tool("OfficeSave", { app: appId })).error).toBe(false);
      expect(w.editor.dirty).toBe(false);
      expect(w.ctl.view.dirty).toBe(false);
      // The editor's own new (clean) document shown: still clean.
      await w.tool("OfficeExecute", { app: appId, command: "file.new" });
      for (let i = 0; i < 100 && w.editor.dirty; i++) await new Promise((r) => setTimeout(r, 5));
      expect(w.ctl.view.dirty).toBe(false);
    });

    test("a Save while the editor shows another document writes nothing, and says so", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      // The editor's own new document (or a person's open in it) is shown now.
      await w.craft.api().execute("file.new");
      const refused = await w.tool("OfficeSave", { app: appId });
      expect(refused.error).toBe(true);
      expect(refused.text).toBe(`Not saved: ${DIFFERENT_DOCUMENT}`);
      expect(w.fs.store.get(A)).toEqual(a0);
      expect(w.fs.store.get(B)).toEqual(b0);
      const panel = await w.ctl.save(true);
      expect(panel).toEqual({ saved: false, reason: DIFFERENT_DOCUMENT });
      expect(w.fs.store.get(A)).toEqual(a0);
      expect(w.ctl.view.note).toEqual({ text: `Not saved: ${DIFFERENT_DOCUMENT}`, error: true });
    });

    test("OfficeSave with the open file's own path is its Save: while the editor shows another document it writes nothing, however the path is spelled", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      await w.craft.api().execute("file.new");
      for (const spelled of [A, `home/S/./x/../A.${ext}`, A.toUpperCase().replace("HOME/S", "home/s")]) {
        const refused = await w.tool("OfficeSave", { app: appId, path: spelled });
        expect(refused).toEqual({ text: `Not saved: ${DIFFERENT_DOCUMENT}`, error: true });
        expect(w.fs.store.get(A)).toEqual(a0);
      }
      // A copy under the document's own name in another folder is checked the same way.
      const copy = await w.tool("OfficeSave", { app: appId, path: `home/S/sub/A.${ext}` });
      expect(copy.error).toBe(true);
      expect(copy.text).toContain("different document");
      expect(w.fs.store.has(`home/S/sub/A.${ext}`)).toBe(false);
      expect(w.fs.store.get(B)).toEqual(b0);
    });

    test("a Save pressed while an open is still in flight is made for the document the open leaves: A is never written with B's content", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.openDelay = 120;
      const opening = w.tool("OfficeOpen", { path: B, app: appId, discard: true });
      // The open has reached the panel and the editor is still taking the file when Save is pressed.
      for (let i = 0; i < 200 && w.craft.docs.length === 1 && !w.craft.pendingOpen; i++) await new Promise((r) => setTimeout(r, 2));
      const saving = w.ctl.save(true);
      const [opened, saved] = await Promise.all([opening, saving]);
      expect(opened).toEqual({ text: `Opened B.${ext} in ${w.app.title}.`, error: false });
      expect(saved).toEqual({ saved: true, name: `B.${ext}`, to: B });
      expect(w.fs.store.get(A)).toEqual(a0);
      expect(textOf(w.fs.store.get(B))).toBe("B-original");
      // The same from a bot's OfficeSave.
      const again = w.tool("OfficeOpen", { path: A, app: appId, discard: true });
      for (let i = 0; i < 200 && !w.craft.pendingOpen; i++) await new Promise((r) => setTimeout(r, 2));
      const bot = w.tool("OfficeSave", { app: appId });
      await again;
      expect((await bot).text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original");
      expect(textOf(w.fs.store.get(B))).toBe("B-original");
    });

    test("a save the editor hands over under another document's name is never written, even when its list still names ours", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      w.craft.saveName = `Other.${ext}`;
      const refused = await w.tool("OfficeSave", { app: appId });
      expect(refused).toEqual({ text: `Not saved: ${DIFFERENT_DOCUMENT}`, error: true });
      expect(w.fs.store.get(A)).toEqual(a0);
      expect(w.craft.saveEvents).toEqual([{ name: `Other.${ext}`, saveAs: false }]);
      // A held file is for the person's Save as…, and that one wasn't kept either.
      expect(w.ctl.view.held).toBeUndefined();
      w.craft.saveName = undefined;
      expect((await w.tool("OfficeSave", { app: appId })).text).toStartWith(`Saved A.${ext}`);
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit");
    });

    test("the same file name opened again is a new document the editor must show: one it ignores is refused, not taken for the open one", async () => {
      const w = await world(appId, { [A]: a0, [B]: b0 });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.mode = "ignore";
      const again = await w.tool("OfficeOpen", { path: A, app: appId });
      expect(again.error).toBe(true);
      expect(again.text).toContain("wasn't opened");
      w.craft.mode = "shown";
      expect((await w.tool("OfficeOpen", { path: A, app: appId })).error).toBe(false);
    });

    test("an editor with nothing open yet takes the first file (WordCraft starts so, and then has no list of documents to give)", async () => {
      const w = await world(appId, {});
      w.craft.docs = [];
      w.craft.active = 0;
      w.craft.mode = "empty-only";
      expect(await w.editor.open(`A.${ext}`, a0, true)).toEqual({ opened: true });
      expect(w.craft.docs.map((d) => [d.title, d.content])).toEqual([[`A.${ext}`, "A-original"]]);
    });

    test("a new document's Save whose press came too late for the picker says so and offers Save as…; the document stays unsaved, and the next one saves it", async () => {
      const w = await world(appId, {});
      w.craft.edit("+first");
      w.picks.late = true;
      expect(await w.ctl.save()).toEqual({ saved: false, reason: "Not saved yet: use Save as… to choose where." });
      expect(w.ctl.view).toMatchObject({ dirty: true, note: { text: "Not saved yet: use Save as… to choose where.", error: true, saveAs: true } });
      w.picks.late = false;
      w.picks.save = { grants: [{ token: "grant:N", name: `N.${ext}`, kind: "file", access: "write" }] };
      expect(await w.ctl.saveAs()).toMatchObject({ saved: true });
      expect([textOf(w.fs.store.get("grant:N")), w.ctl.view.note?.text]).toEqual(["blank+first", `Saved as N.${ext}.`]);
    });

    test("a new document saved under the very name the editor gives it is written, again and again", async () => {
      const w = await world(appId, {});
      const name = `Document1.${ext}`;
      w.craft.shown.title = name;
      w.craft.edit("+first");
      const to = `grant:${name}`;
      w.picks.save = { grants: [{ token: to, name, kind: "file", access: "write" }] };
      expect(await w.ctl.saveAs()).toMatchObject({ saved: true });
      w.craft.edit("+second");
      expect(await w.ctl.save(true)).toMatchObject({ saved: true });
      expect(textOf(w.fs.store.get(to))).toBe("blank+first+second");
      expect(w.ctl.view.note?.error).toBeUndefined();
      expect(w.ctl.view.dirty).toBe(false);
    });

    test("the page stops with an edit in it: its tab has the edit back by itself, unsaved, and Save writes it over the file it is of", async () => {
      const w = await world(appId, { [A]: a0 }, { tab: "s1/t" });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      await w.rest();
      expect(w.ctl.view.dirty).toBe(true);
      expect(w.craft.shown).toMatchObject({ dirty: true, content: "A-original+edit" });
      expect(w.fs.store.get(A)).toEqual(a0);
      w.ctl.dispose();
      const x = await world(appId, {}, { of: w, tab: "s1/t" });
      for (let i = 0; i < 200 && x.ctl.view.name === undefined; i++) await new Promise((r) => setTimeout(r, 10));
      expect(x.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A }, dirty: true, kept: "current" });
      expect(x.ctl.view.note?.text).toMatch(/^Your changes from .* are back\. They aren't saved yet\.$/);
      expect(x.craft.shown.content).toBe("A-original+edit");
      expect(w.fs.store.get(A)).toEqual(a0);
      x.craft.edit("+more");
      expect(await x.ctl.save()).toMatchObject({ saved: true });
      expect(textOf(w.fs.store.get(A))).toBe("A-original+edit+more");
      expect(x.ctl.view.kept).toBeUndefined();
      x.ctl.dispose();
      // Saved: nothing comes back any more.
      const y = await world(appId, {}, { of: w, tab: "s1/t" });
      await new Promise((r) => setTimeout(r, 60));
      expect(y.ctl.view).toMatchObject({ dirty: false });
      expect(y.ctl.view.name).toBeUndefined();
    });

    test("a copy was made, the document changes again and is saved in the same panel: it is saved and the copy is gone", async () => {
      const w = await world(appId, { [A]: a0 }, { tab: "s1/t" });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      await w.rest();
      w.craft.edit("+more");
      expect(await w.ctl.save()).toMatchObject({ saved: true });
      expect([textOf(w.fs.store.get(A)), w.ctl.view.dirty, w.ctl.view.kept, w.craft.shown.dirty]).toEqual(["A-original+edit+more", false, undefined, false]);
      w.ctl.dispose();
      const x = await world(appId, {}, { of: w, tab: "s1/t" });
      await new Promise((r) => setTimeout(r, 60));
      expect(x.ctl.view.name).toBeUndefined();
    });

    test("the same file opened in another tab asks first: a bot waits, Keep has the edit, and a file changed since is not written over", async () => {
      const w = await world(appId, { [A]: a0 }, { tab: "s1/t" });
      await w.tool("OfficeOpen", { path: A, app: appId });
      w.craft.edit("+edit");
      await w.rest();
      w.ctl.dispose();
      const x = await world(appId, {}, { of: w, tab: "s1/u" });
      await x.tool("OfficeOpen", { path: A, app: appId });
      for (let i = 0; i < 200 && x.ctl.view.offer === undefined; i++) await new Promise((r) => setTimeout(r, 10));
      expect(x.ctl.view).toMatchObject({ offer: { name: `A.${ext}` }, dirty: false });
      expect((await x.tool("OfficeExecute", { app: appId, command: "text.insert", params: { text: "bot" } })).text).toContain("the person is being asked whether to keep changes that weren't saved");
      await x.ctl.keepOffer();
      expect(x.ctl.view).toMatchObject({ dirty: true, name: `A.${ext}` });
      expect(x.ctl.view.offer).toBeUndefined();
      expect(x.craft.shown.content).toBe("A-original+edit");
      w.fs.store.set(A, b0);
      expect((await x.ctl.save()).saved).toBe(false);
      expect(w.fs.store.get(A)).toEqual(b0);
    });

    test("a new document's Save as… binds the shown document: its Save then writes there, never over another file", async () => {
      const w = await world(appId, { [A]: a0 });
      w.craft.edit("+new");
      const to = `grant:N.${ext}`;
      w.picks.save = { grants: [{ token: to, name: `N.${ext}`, kind: "file", access: "write" }] };
      expect(await w.ctl.saveAs()).toEqual({ saved: true, name: `N.${ext}`, to: `N.${ext}` });
      expect(textOf(w.fs.store.get(to))).toBe("blank+new");
      w.craft.edit("+more");
      expect(await w.ctl.save(true)).toEqual({ saved: true, name: `N.${ext}`, to: `N.${ext}` });
      expect(textOf(w.fs.store.get(to))).toBe("blank+new+more");
      expect(w.fs.store.get(A)).toEqual(a0);
    });
  });
}
