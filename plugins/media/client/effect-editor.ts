import { kitText } from "@waifucave/moss-plugin-sdk/ui";
// Motion's editor in this frame's document: EffectCraft's web build, started the way its own page starts it. It has NO ready event: the
// glue's exports are wrapped into `window.effectcraft` (request, execute, files, saveToBrowser, …) and `start(canvasId)` is called; the
// editor is running when start's promise has settled and a `ui.inspect` is answered (about 1.2 to 2 s). Its page flags are read from the
// document's query: `?empty` opens a blank project and neither restores nor records the last visit's session, so a frame started again
// to drop unsaved work never brings the work back.
//
// Files go in and out only through the editor's own file table: a project goes in with `addFile(File)` (it opens), a copy comes out with
// `saveToBrowser(path)` then `readFile(path)`, and a render is handed over by the editor as a download of a blob, which page-hooks.ts
// catches (the bytes only, no browser download). The panel writes every byte through MOSS's files. Footage is never relinked in this
// build: a project that records footage opens with it missing.
import type { MediaApp } from "../shared/apps";
import { PointerNudge } from "../../../vendor/craft/nudge";
import { baseName } from "../shared/apps";
import type { ExportKind } from "../shared/exports";
import { looksLike } from "../shared/save";
import { sendTheme, type EditorTheme } from "../../../vendor/craft/host-theme";
import { isExport, NO_LOADER, msg, sleep, toBytes, within, type CallMethod, type EditorFiles, type EditorLike, type EditorStatus, type GlueLoader, type HeldFile, type MediaRow, type OpenResult } from "./editor";
import { pageHooks, type PageHooks } from "./page-hooks";
import { editorLanguage } from "../../../vendor/craft/language";

export const E_CALL_MS = 22_000;
export const E_SNAPSHOT_MS = 6_000;
export const E_START_MS = 60_000;
export const E_WATCH_MS = 3_000;
export const E_NUDGE_MS = 250;
/** How long a render may run before it is stopped: under the host's relay for an export (150 s). */
export const E_RENDER_MS = 110_000;
/** How long after the queue says done the file may still be on its way (a download or the file table). */
export const E_HAND_OVER_MS = 12_000;
export const E_OPEN_MS = 60_000;

/** The project.summary item types that are footage (a file the project records). */
const FOOTAGE_TYPES = new Set(["Video", "Image", "Image Sequence", "Audio", "3D Model", "Data"]);

interface Summary { path?: string; dirty: boolean; activeComp?: number; items: { id: number; name: string; type: string; missing: boolean }[]; undo: string[] }

type EffApi = {
  request(method: string, params?: unknown): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  execute(command: string, params?: unknown): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  commands(): Promise<unknown>;
  inspect(): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
  files(): unknown;
  readFile(path: string): Promise<unknown>;
  addFile(file: File, name?: string): Promise<unknown>;
  info(): unknown;
  saveToBrowser(path?: string): Promise<{ path?: unknown; bytes?: unknown } | undefined>;
  removeStored(path: string): Promise<unknown>;
};

/** The shape of the module the glue exports (what the editor's own page wraps into `window.effectcraft`). */
type Glue = {
  default(o: { module_or_path: unknown }): Promise<unknown>;
  start?: (canvasId: string) => Promise<unknown> | unknown;
  request?(method: string, params?: unknown): Promise<unknown>;
  files?(): unknown;
  readFile?(path: string): Promise<unknown>;
  addFile?(name: string, bytes: Uint8Array): Promise<unknown>;
  info?(): unknown;
  saveToBrowser?(path?: string): Promise<unknown>;
  listStored?(): Promise<unknown>;
  removeStored?(path: string): Promise<unknown>;
  flush?(): Promise<unknown>;
};

export interface EffectOptions {
  /** How long a start may take. */
  startMs?: number;
  pollMs?: number;
  watchMs?: number;
  nudgeMs?: number;
  renderMs?: number;
  handOverMs?: number;
  openMs?: number;
  reload?: () => void;
  /** Compiles the module at a URL (a test gives a stand-in). */
  compile?: (url: string) => Promise<unknown>;
  hooks?: PageHooks;
  /** The window the page flag is added to and the API is put on. */
  win?: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A name in the editor's own file table (its `addFile` takes a name with no folder and answers with the path, `/<name>`). */
const tableName = (name: string): string => baseName(name).replace(/[\\/]/g, "_");

export class EffectEditor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  readonly canvas: HTMLCanvasElement;
  readonly #extras: HTMLElement[];
  #starting?: Promise<void>;
  /** The editor's own path for the project the panel opened (or saved as). */
  #bound?: string;
  /** Every path of the editor's file table this panel opened or saved to: the project shown is the one the panel opened while its path is one of these. */
  readonly #known = new Set<string>();
  /** The undo list at which the editor's unsaved report is taken as clean (what the panel itself did: a save, a render queue item, an open). */
  #cleanSig?: string;
  #busy = 0;
  readonly #nudge: PointerNudge;
  #watch?: ReturnType<typeof setInterval>;
  #line: Promise<unknown> = Promise.resolve();
  #copies = 0;
  /** What the last start said about the editor's own session (`restored`), for MediaStatus. */
  restored?: boolean;
  readonly #change = new Set<() => void>();
  readonly #held = new Set<(f: HeldFile) => void>();
  #theme?: EditorTheme;
  readonly #ownSave = new Set<() => void>();
  /** The undo list at the last report: a project that turns clean with the same list was saved by the editor itself (it says so by no event). */
  #seen?: string;
  readonly #hooks: PageHooks;
  readonly #win: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  constructor(readonly app: MediaApp, protected readonly doc: Document = document, protected readonly o: EffectOptions = {}) {
    this.#hooks = o.hooks ?? pageHooks;
    this.#win = o.win ?? (globalThis as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
    const c = doc.createElement("canvas");
    c.id = app.canvasId;
    c.className = "media-canvas";
    c.tabIndex = 0;
    c.setAttribute("data-host", "page");
    this.canvas = c;
    this.#nudge = new PointerNudge(doc, () => doc.getElementById(app.canvasId) ?? this.canvas, o.nudgeMs ?? E_NUDGE_MS);
    // The elements the editor's own page has around its canvas (it removes the loading note once it runs and says why it stopped in the other).
    const loading = doc.createElement("div");
    loading.id = "loading";
    loading.style.cssText = "position:absolute;inset:0;pointer-events:none;font:12px system-ui;opacity:0.6";
    loading.textContent = kitText("moss.kit.editor.loading");
    const stopped = doc.createElement("div");
    stopped.id = `${app.id}_stopped`;
    stopped.hidden = true;
    const detail = doc.createElement("p");
    detail.id = `${app.id}_stopped_detail`;
    stopped.append(detail);
    this.#extras = [loading, stopped];
  }

  #set(s: EditorStatus): void {
    this.status = s;
    if (s === "ready") {
      if (this.#theme !== undefined) sendTheme(this.canvas, this.app.id, this.#theme);
      this.#startWatch();
    }
    this.#tell();
  }

  #tell(): void {
    for (const fn of [...this.#change]) fn();
  }

  onChange(fn: () => void): () => void {
    this.#change.add(fn);
    return () => this.#change.delete(fn);
  }

  /** What the person exported in the editor itself: kept for their Save as…, never written by itself. */
  onHeld(fn: (f: HeldFile) => void): () => void {
    this.#held.add(fn);
    return () => this.#held.delete(fn);
  }

  setTheme(theme: EditorTheme): void {
    this.#theme = theme;
    if (this.status === "ready") sendTheme(this.canvas, this.app.id, theme);
  }

  onOwnSave(fn: () => void): () => void {
    this.#ownSave.add(fn);
    return () => this.#ownSave.delete(fn);
  }

  attach(el: HTMLElement): void {
    if (this.canvas.parentElement !== el) el.append(this.canvas, ...this.#extras);
  }

  #startWatch(): void {
    const ms = this.o.watchMs ?? E_WATCH_MS;
    if (ms <= 0 || this.#watch !== undefined) return;
    this.#watch = setInterval(() => {
      if (this.doc.hidden || this.#busy > 0 || this.status !== "ready") return;
      void this.refresh();
    }, ms);
  }

  #api(): EffApi {
    const a = this.#win[this.app.id] as EffApi | undefined;
    if (a === undefined || typeof a.execute !== "function" || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  /** Its frame loop draws only on input, and its queries are answered on a frame: while any request waits, pointer input goes to the canvas. */
  async #ask<T>(run: (api: EffApi) => Promise<T> | T, ms: number, what: string): Promise<T> {
    const api = this.#api();
    this.#draw();
    try {
      return await within(run(api), Math.max(500, ms), `${this.app.title}: ${what}`);
    } finally {
      this.#rest();
    }
  }

  #draw(): void {
    this.#nudge.draw();
  }

  #rest(): void {
    this.#nudge.rest();
  }

  execute(command: string, params: unknown = {}, ms = E_CALL_MS): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.#ask((a) => a.execute(command, params), ms, command);
  }

  request(method: string, params: unknown = {}, ms = E_CALL_MS): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    return this.#ask((a) => a.request(method, params), ms, method);
  }

  // ---- start ----

  start(base: string, load?: GlueLoader, files?: EditorFiles): Promise<void> {
    if (this.#starting !== undefined) return this.#starting;
    this.canvas.lang = editorLanguage();
    this.#set("loading");
    this.#starting = (async () => {
      try {
        if (load === undefined) throw new Error(NO_LOADER);
        const w = this.#win;
        const href = String(w.location?.href ?? "http://localhost/");
        const root = new URL(base.endsWith("/") ? base : `${base}/`, href);
        // A blank project, no session restored or recorded (the editor's own `?empty`): added before the editor reads the query.
        try {
          const u = new URL(href);
          if (!u.searchParams.has("empty")) {
            u.searchParams.set("empty", "");
            w.history?.replaceState?.(w.history.state, "", `${u.pathname}${u.search}${u.hash}`);
          }
        } catch {
          // The flag stays off: the editor then opens what the last visit left.
        }
        this.#hooks.install(base, w);
        // (A bot's render that ends after its wait isn't the person's, and a render's log isn't an export.)
        this.#hooks.unasked = (d) => { if (isExport(d.name) && !/^render-\d+-[0-9a-z]+\.|RenderLog\.txt$/i.test(d.name)) for (const fn of [...this.#held]) fn(d); };
        const mod = (await load(files?.glue ?? this.app.glue)) as unknown as Glue;
        const wasmUrl = new URL(files?.wasm ?? this.app.wasm, root).href;
        // The editor's page compiles the module once (its render workers get the same compiled module) and hands it over by this global.
        const module = await within(this.o.compile !== undefined ? this.o.compile(wasmUrl) : compileStreaming(wasmUrl), 120_000, "compile");
        w.effectcraftModule = module;
        w.effectcraftLoad = {};
        await within(mod.default({ module_or_path: module }), 120_000, "init");
        if (typeof mod.start !== "function") throw new Error("the editor's glue has no start()");
        w[this.app.id] = this.#wrap(mod);
        const run: { settled: "pending" | "ok" | "failed" } = { settled: "pending" };
        void Promise.resolve(mod.start(this.app.canvasId)).then(
          () => { run.settled = "ok"; },
          (e: unknown) => { run.settled = "failed"; this.error = msg(e); },
        );
        // Running: start() has settled and the editor answers a ui.inspect.
        const deadline = Date.now() + (this.o.startMs ?? E_START_MS);
        this.#draw();
        try {
          let answered = false;
          while (!answered && run.settled !== "failed" && Date.now() < deadline) {
            await sleep(this.o.pollMs ?? 50);
            if (run.settled === "ok") answered = await Promise.race([Promise.resolve(w[this.app.id].inspect()).then(() => true, () => false), sleep(1500).then(() => false)]);
          }
          if (answered) {
            this.restored = (w[this.app.id].info() as { restored?: unknown } | undefined)?.restored === true;
            this.#set("ready");
          } else {
            this.error ??= `${this.app.title} didn't start in ${Math.round((this.o.startMs ?? E_START_MS) / 1000)} s`;
            this.#set("failed");
          }
        } finally {
          this.#rest();
        }
        for (const el of this.#extras) if (el.id === "loading") el.remove();
      } catch (e) {
        this.error = msg(e);
        this.#set("failed");
      }
    })();
    return this.#starting;
  }

  /** What the editor's own page builds from the glue's exports. */
  #wrap(mod: Glue): EffApi {
    const need = <T>(f: T | undefined, what: string): T => {
      if (f === undefined) throw new Error(`the editor's glue has no ${what}`);
      return f;
    };
    const call = (m: string, p?: unknown): Promise<any> => Promise.resolve(need(mod.request, "request").call(mod, m, p ?? {})); // eslint-disable-line @typescript-eslint/no-explicit-any
    const w = this.#win;
    return {
      request: (m, p) => call(m, p),
      execute: (c, p) => call("engine.execute", { command: c, params: p ?? {} }),
      commands: () => call("engine.commands"),
      inspect: () => call("ui.inspect"),
      screenshot: (p) => call("ui.screenshot", p),
      files: () => need(mod.files, "files").call(mod),
      readFile: (p) => Promise.resolve(need(mod.readFile, "readFile").call(mod, p)),
      addFile: async (f, name) => need(mod.addFile, "addFile").call(mod, name ?? f.name, new Uint8Array(await f.arrayBuffer())),
      info: () => ({ ...(need(mod.info, "info").call(mod) as object), crossOriginIsolated: w.crossOriginIsolated, load: w.effectcraftLoad }),
      saveToBrowser: (p) => Promise.resolve(need(mod.saveToBrowser, "saveToBrowser").call(mod, p ?? undefined)) as Promise<{ path?: unknown; bytes?: unknown }>,
      removeStored: (p) => Promise.resolve(need(mod.removeStored, "removeStored").call(mod, p)),
    };
  }

  restart(afterMs = 1000): void {
    setTimeout(() => (this.o.reload ?? (() => location.reload()))(), afterMs);
  }

  // ---- the project as the editor reports it ----

  async #summary(ms = E_SNAPSHOT_MS): Promise<Summary> {
    const r = (await this.execute("project.summary", {}, ms)) as Record<string, unknown> | null;
    const items = Array.isArray(r?.items) ? (r!.items as unknown[]).flatMap((x) => {
      const o = x as Record<string, unknown> | null;
      return o !== null && typeof o === "object" && typeof o.id === "number" ? [{ id: o.id, name: String(o.name ?? ""), type: String(o.type ?? ""), missing: o.missing === true }] : [];
    }) : [];
    return {
      ...(typeof r?.path === "string" ? { path: r.path } : {}),
      dirty: r?.dirty === true,
      ...(typeof r?.activeComp === "number" ? { activeComp: r.activeComp } : {}),
      items,
      undo: Array.isArray(r?.undo) ? (r!.undo as unknown[]).map(String) : [],
    };
  }

  #isDirty(s: Summary): boolean {
    if (!s.dirty) {
      this.#cleanSig = undefined;
      return false;
    }
    return this.#cleanSig === undefined || JSON.stringify(s.undo) !== this.#cleanSig;
  }

  /** The history as it was when the project was last stored for a save: what was done since is in no file. */
  #storedAt?: string;

  /** Takes the project as it stands as the clean one (the editor's own report says dirty after something the panel did itself). */
  #takeClean(s: Summary): void {
    this.#cleanSig = s.dirty ? JSON.stringify(s.undo) : undefined;
  }

  async #readDirty(): Promise<void> {
    try {
      const s = await this.#summary();
      const now = this.#isDirty(s);
      const undo = JSON.stringify(s.undo);
      const own = !s.dirty && this.dirty && this.#seen === undo;
      this.#seen = undo;
      if (now !== this.dirty) {
        this.dirty = now;
        this.#tell();
      }
      if (own) for (const fn of [...this.#ownSave]) fn();
    } catch {
      // Not ready, or not answering: the last report stands.
    }
  }

  async refresh(): Promise<void> {
    if (this.status !== "ready") return;
    await this.#readDirty();
  }

  async settle(): Promise<void> {
    this.#takeClean(await this.#summary());
    this.dirty = false;
    this.#tell();
  }

  /** Runs `job` after the open, save, copy or export before it. */
  #inLine<T>(job: () => Promise<T>): Promise<T> {
    this.#busy++;
    const run = this.#line.then(job, job);
    this.#line = run.catch(() => undefined).finally(() => void this.#busy--);
    return run;
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    this.#api();
    switch (method) {
      case "commands":
        return this.#ask((a) => a.commands(), E_CALL_MS, "commands");
      case "screenshot":
        return this.#ask((a) => a.screenshot({}), E_CALL_MS, "screenshot");
      case "execute": {
        const answer = await this.execute(String(args[0]), args[1] ?? {});
        // A bot's command: what it had the editor save is no save of the person's either.
        this.#seen = undefined;
        void this.refresh();
        return answer;
      }
      case "inspect":
        return this.#inspect(typeof args[0] === "string" ? args[0] : "project", args[1]);
    }
  }

  async #inspect(what: string, path: unknown): Promise<unknown> {
    switch (what) {
      case "ui":
        return this.#ask((a) => a.inspect(), E_CALL_MS, "ui.inspect");
      case "files":
        return this.#ask((a) => a.files(), E_CALL_MS, "files");
      case "sequence":
        return this.execute("comp.info", {});
      case "clips": {
        // The active composition's layers, counted: short, where the composition's own dump is long.
        const c = (await this.execute("comp.info", {})) as { id?: unknown; name?: unknown; layers?: unknown } | null;
        return { composition: c?.id, name: c?.name, layers: Array.isArray(c?.layers) ? c!.layers.length : 0 };
      }
      case "exports": {
        const caps = (await this.execute("app.capabilities", {})) as { export?: unknown } | null;
        return { listedByTheEditor: Array.isArray(caps?.export) ? caps!.export : [] };
      }
      case "head": {
        // The first 32 bytes of a file the editor holds (hex and printable text): what a file is, without its contents.
        const b = toBytes(await this.#ask((a) => a.readFile(String(path ?? "")), E_CALL_MS, "readFile"));
        const h = (b ?? new Uint8Array()).subarray(0, 32);
        return { path, size: b?.length ?? 0, hex: [...h].map((x) => x.toString(16).padStart(2, "0")).join(" "), text: [...h].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : ".")).join("") };
      }
      case "media":
        return { project: await this.#projectLine(), media: await this.mediaRows() };
      default:
        return { project: await this.#projectLine(), media: await this.mediaRows(), restored: this.restored ?? null };
    }
  }

  /** The open project in a few short fields (the editor's own summary lists every item). */
  async #projectLine(): Promise<Record<string, unknown>> {
    const s = await this.#summary();
    const types: Record<string, number> = {};
    for (const i of s.items) types[i.type] = (types[i.type] ?? 0) + 1;
    return { ...(s.path !== undefined ? { path: s.path } : {}), dirty: this.#isDirty(s), activeComp: s.activeComp ?? null, items: s.items.length, byType: types };
  }

  // ---- open ----

  open(name: string, bytes: Uint8Array, discard = false): Promise<OpenResult> {
    return this.#inLine(() => this.#open(name, bytes, discard));
  }

  async #open(name: string, bytes: Uint8Array, discard: boolean): Promise<OpenResult> {
    const title = this.app.title;
    const no = (reason: string): OpenResult => ({ opened: false, reason: `${reason}; the open project is unchanged` });
    if (this.doc.hidden) return no(`the ${title} panel isn't showing, and its editor answers only while it shows`);
    if (this.status !== "ready") return no(`${title}'s editor isn't ready`);
    let before: Summary;
    try {
      before = await this.#summary();
    } catch (e) {
      return no(`${title} didn't say which project it holds, so the open couldn't be confirmed and wasn't tried (${msg(e)})`);
    }
    if (this.#isDirty(before)) {
      const was = this.name ?? before.path ?? "the open project";
      // The editor asks the person about unsaved work, and its question cannot be answered through its API: it is started again in a fresh frame.
      if (discard) return { opened: false, reason: `${title} restarts to drop the changes to ${was}`, restarting: true };
      return { opened: false, reason: `${was} has unsaved changes`, unsaved: true };
    }
    const file = new File([bytes as BlobPart], tableName(name === "" ? "Untitled.ecproj" : name));
    let at: unknown;
    try {
      at = await this.#ask((a) => a.addFile(file, file.name), this.o.openMs ?? E_OPEN_MS, "addFile");
    } catch (e) {
      return no(`${title} refused ${name}: ${msg(e)}`);
    }
    if (typeof at !== "string") return no(`${title} didn't say where it opened ${name}`);
    let after: Summary;
    try {
      after = await this.#summary();
    } catch (e) {
      return no(`${title} didn't confirm ${name} as the open project (${msg(e)})`);
    }
    if (after.path === undefined || baseName(after.path) !== baseName(at)) return no(`${title} shows ${after.path ?? "no project"}, not ${name}`);
    this.#bound = at;
    this.#known.clear();
    this.#known.add(at);
    this.#known.add(after.path);
    this.#takeClean(after);
    this.name = name;
    this.dirty = false;
    this.#tell();
    return { opened: true, missingMedia: after.items.filter((i) => FOOTAGE_TYPES.has(i.type) && i.missing).length };
  }

  async mediaRows(): Promise<MediaRow[]> {
    const s = await this.#summary();
    return s.items.filter((i) => FOOTAGE_TYPES.has(i.type)).map((i) => ({ item: i.id, name: i.name, path: "", status: i.missing ? "missing" : "online" }));
  }

  async importMedia(name: string, bytes: Uint8Array): Promise<{ path: string; items: number[] }> {
    const file = new File([bytes as BlobPart], baseName(name));
    const at = await this.#ask((a) => a.addFile(file, file.name), this.o.openMs ?? E_OPEN_MS, "addFile");
    if (typeof at !== "string") throw new Error(`${this.app.title} didn't import ${baseName(name)}`);
    return { path: at, items: [] };
  }

  async relink(): Promise<{ online: boolean; why?: string }> {
    return { online: false, why: `${this.app.title} never relinks footage in its browser build` };
  }

  async dropImported(): Promise<void> {
    // An import's items are not known here, and nothing was linked: nothing to take out.
  }

  // ---- save, copy, render ----

  /** The project shown must be one this panel opened or saved to: else a save would be of another project's content. */
  async #assertBound(): Promise<string> {
    const b = this.#bound;
    if (b === undefined) throw new Error(`${this.app.title} didn't confirm which project it shows, so nothing was written.`);
    let shown: Summary;
    try {
      shown = await this.#summary();
    } catch {
      throw new Error(`${this.app.title} didn't say which project it is showing, so nothing was written.`);
    }
    if (shown.path === undefined || !this.#known.has(shown.path)) throw new Error("The editor is showing a different project than the one this would save over: nothing was written.");
    return b;
  }

  /** The project's bytes as the editor stores them at `path` (an explicit path: the editor's own binding doesn't matter), then taken out of the table. */
  async #stored(path: string): Promise<Uint8Array> {
    this.#storedAt = await this.#summary().then((s) => JSON.stringify(s.undo), () => undefined);
    const got = await this.#ask((a) => a.saveToBrowser(path), E_CALL_MS * 3, "saveToBrowser");
    const at = typeof got?.path === "string" ? got.path : path;
    this.#known.add(at);
    let bytes: Uint8Array | undefined;
    for (let i = 0; i < 20 && bytes === undefined; i++) {
      const b = toBytes(await this.#ask((a) => a.readFile(at), E_CALL_MS, "readFile").catch(() => undefined));
      if (b !== undefined && b.length > 0) bytes = b;
      else await sleep(this.o.pollMs ?? 50);
    }
    // What the panel had it store is no save of the person's.
    this.#seen = undefined;
    if (bytes === undefined) throw new Error(`${this.app.title} gave no file at ${at}`);
    return bytes;
  }

  /** The project's bytes by the editor's own Save a Copy: storing it (`#stored`) makes the copy the project's file and calls the project saved, so that the
   *  person's next save inside the editor couldn't be told. The editor hands the copy over as a download, which is taken here. */
  async #aside(path: string): Promise<Uint8Array> {
    const name = baseName(path), waiting = this.#hooks.expect((n) => n === name);
    try {
      await this.execute("file.saveCopy", { path }, E_CALL_MS * 3);
      const got = await Promise.race([waiting.got, sleep(E_HAND_OVER_MS).then(() => undefined)]);
      if (got === undefined || got.bytes.length === 0) throw new Error(`${this.app.title} gave no copy of the project`);
      return got.bytes;
    } finally {
      waiting.cancel();
    }
  }

  save(): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      const path = await this.#assertBound();
      const bytes = await this.#stored(path);
      await this.#assertBound();
      if (!looksLike("ecproj", bytes)) throw new Error("the editor's file isn't a .ecproj project, so nothing was written");
      return { name: baseName(path), bytes };
    });
  }

  copy(name: string, aside?: true): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      if (this.#bound !== undefined) await this.#assertBound();
      const at = `/copies/${++this.#copies}-${baseName(name).replace(/[\\/]/g, "_")}`;
      const bytes = aside === true ? await this.#aside(at) : await this.#stored(at);
      await this.#ask((a) => a.removeStored(at), E_CALL_MS, "removeStored").catch(() => undefined);
      if (this.#bound !== undefined) await this.#assertBound();
      if (!looksLike("ecproj", bytes)) throw new Error("the editor's file isn't a .ecproj project, so nothing was written");
      return { name, bytes };
    });
  }

  exportAs(kind: ExportKind, o: { resolution?: string } = {}): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      const bytes = await this.#render(kind, o.resolution ?? "full");
      // The render queue is part of the project: the item the render used is taken out again, and a project that was clean stays clean.
      const after = await this.#summary().catch(() => undefined);
      if (after !== undefined && !this.dirty) this.#takeClean(after);
      await this.#readDirty();
      return { name: `render-${++this.#copies}.${kind.ext}`, bytes };
    });
  }

  async #render(kind: ExportKind, resolution: string): Promise<Uint8Array> {
    const ext = new RegExp(`\\.${kind.ext}$`, "i");
    const out = `/renders/render-${this.#copies + 1}-${Date.now().toString(36)}.${kind.ext}`;
    const add = async (params: Record<string, unknown>): Promise<{ id?: number; outputPath?: string } | undefined> =>
      (await this.request("ui.menu.invoke", { id: "renderQueue.add", params }, E_CALL_MS)) as { id?: number; outputPath?: string } | undefined;
    let item: { id?: number } | undefined;
    try {
      item = await add({ format: kind.id, resolution, output: out });
    } catch {
      // An editor that doesn't take an output path: the queue's own default name.
      item = await add({ format: kind.id, resolution });
    }
    const id = typeof item?.id === "number" ? item.id : undefined;
    if (id === undefined) throw new Error(`${this.app.title}'s render queue gave no item for the ${kind.label} render`);
    const waiting = this.#hooks.expect((n) => ext.test(n));
    const log = this.#hooks.expect((n) => /RenderLog\.txt$/i.test(n));
    let produced: string | undefined;
    const names: string[] = [];
    try {
      await this.execute("renderQueue.render", { wait: false }, E_CALL_MS);
      const until = Date.now() + (this.o.renderMs ?? E_RENDER_MS);
      let me: Record<string, unknown> | undefined;
      let done = false;
      while (!done && Date.now() < until) {
        await sleep(this.o.pollMs ?? 200);
        const q = (await this.execute("renderQueue.list", {}, E_CALL_MS)) as { items?: unknown } | null;
        me = (Array.isArray(q?.items) ? (q!.items as Record<string, unknown>[]) : []).find((i) => i?.id === id);
        done = me !== undefined && (me.last_timing !== undefined || /^(done|failed|stopped|cancel)/i.test(String(me.statusLabel ?? me.status ?? "")));
      }
      if (!done) {
        await this.execute("renderQueue.stop", {}, E_CALL_MS).catch(() => undefined);
        throw new Error(`the ${kind.label} render didn't finish in ${Math.round((this.o.renderMs ?? E_RENDER_MS) / 1000)} s and was stopped`);
      }
      if (me!.last_timing === undefined) {
        // Failed: the editor's own log says why (its Error line).
        const text = await Promise.race([log.got.then((d) => new TextDecoder().decode(d.bytes)), sleep(2000).then(() => undefined)])
          ?? await this.#ask((a) => a.readFile(String(me!.logPath ?? "")), E_CALL_MS, "readFile").then((b) => { const x = toBytes(b); return x === undefined ? undefined : new TextDecoder().decode(x); }, () => undefined);
        const why = /Error:\s*([^\n]*?)(?:\s+Renderer:|\n|$)/.exec(text ?? "")?.[1] ?? String(me!.statusLabel ?? "failed");
        throw new Error(`the ${kind.label} render failed: ${why.slice(0, 240)}`);
      }
      // The editor hands the file over as a download of a blob, and keeps it in its file table; either is the file.
      const path = typeof me!.last_output === "string" ? me!.last_output : undefined;
      names.push(...(path !== undefined ? [path] : []));
      const handOver = Date.now() + (this.o.handOverMs ?? E_HAND_OVER_MS);
      while (Date.now() < handOver) {
        const got = await Promise.race([waiting.got, sleep(this.o.pollMs ?? 200).then(() => undefined)]);
        if (got !== undefined && looksLike(kind.ext, got.bytes)) return got.bytes;
        if (path !== undefined) {
          const b = toBytes(await this.#ask((a) => a.readFile(path), E_CALL_MS, "readFile").catch(() => undefined));
          if (b !== undefined && b.length > 0 && looksLike(kind.ext, b)) {
            produced = path;
            return b;
          }
        }
      }
      throw new Error(`${this.app.title} finished the ${kind.label} render but gave no file${path !== undefined ? ` at ${path}` : ""}`);
    } finally {
      waiting.cancel();
      log.cancel();
      await this.execute("renderQueue.remove", { item: id }, E_CALL_MS).catch(() => undefined);
      for (const p of new Set([out, produced, ...names].filter((x): x is string => x !== undefined))) await this.#ask((a) => a.removeStored(p), E_CALL_MS, "removeStored").catch(() => undefined);
    }
  }

  renamed(name: string): void {
    this.name = name;
    this.#tell();
  }

  async saved(name: string): Promise<void> {
    this.name = name;
    try {
      const s = await this.#summary();
      this.#takeClean(s);
      if (s.dirty && this.#storedAt !== undefined) this.#cleanSig = this.#storedAt;
      this.#storedAt = undefined;
    } catch {
      // The report is read again below.
    }
    await this.#readDirty();
    this.#tell();
  }

  async bindActive(): Promise<void> {
    try {
      const s = await this.#summary();
      if (s.path !== undefined) {
        this.#bound = s.path;
        this.#known.add(s.path);
      }
    } catch {
      // The binding stays as it was.
    }
  }
}

async function compileStreaming(url: string): Promise<WebAssembly.Module> {
  try {
    return await WebAssembly.compileStreaming(fetch(url));
  } catch {
    return WebAssembly.compile(await (await fetch(url)).arrayBuffer());
  }
}
