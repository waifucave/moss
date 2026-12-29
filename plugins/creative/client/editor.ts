// The two editors in this frame's document: VectorCraft (no page-host mode: it starts on its own canvas and is ready when
// `window.vectorcraft` has appeared) and PdfCraft (page host mode with `?control`: `pdfcraft:ready`, `window.pdfcraft` is
// its canvas). A module starts once per document, so each editor and its canvas are kept for the document's life and moved
// into whichever element shows them. Opens, saves and copies run one at a time; an open is known from the editor's own
// report of its documents (identity.ts), never from the call that handed the file over.
import { PointerNudge } from "../../../vendor/craft/nudge";
import { commandKey, sendTheme, type EditorTheme } from "../../../vendor/craft/host-theme";
import type { DownloadsApi } from "@waifucave/moss-plugin-sdk";
import { baseName, extOf, nameKey, withExt, type CreativeApp } from "../shared/apps";
import { looksLike, routeSaveEvent, type SaveEvent } from "../shared/save";
import { bind, describeSnapshot, DIFFERENT_DOCUMENT, isBound, isFresh, judgeOpen, refOf, shownName, unsavedReason, type Bound, type DocRef, type Snapshot } from "./identity";
import { editorLanguage } from "../../../vendor/craft/language";

export type EditorStatus = "idle" | "loading" | "ready" | "failed";
export type OpenResult = { opened: true } | { opened: false; reason: string; unsaved?: true; restarting?: true };
export type CallMethod = "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot";

/** What the panel needs of an editor (tests give a fake). */
export interface EditorLike {
  readonly app: CreativeApp;
  /** The canvas the editor draws on (a test's stand-in has none). */
  readonly canvas?: HTMLCanvasElement;
  readonly status: EditorStatus;
  readonly error?: string;
  /** The shown document's own unsaved report, as last read. */
  readonly dirty: boolean;
  readonly name?: string;
  setTheme?(theme: EditorTheme): void;
  start(base: string, load?: GlueLoader, files?: { glue: string; wasm: string }): Promise<void>;
  attach(el: HTMLElement): void;
  call(method: CallMethod, args: unknown[]): Promise<unknown>;
  /** Hands the editor a file and answers only once the editor's own report shows it as a new document it shows. Until then
   *  nothing about the open document changes. A dirty document is replaced only with `discard`: the replaced one is closed
   *  in the editor first (forced only then). */
  open(name: string, bytes: Uint8Array, discard?: boolean): Promise<OpenResult>;
  /** Starts the editor frame again (see BaseEditor.restart). */
  restart(afterMs?: number): void;
  /** Takes the document shown now as the one the panel's saves are of, going by `name` too (after a Save as…). */
  bindActive(name: string): Promise<void>;
  /** The shown document's bytes in `format`, only if the editor shows the document Creative opened. */
  save(format: string): Promise<{ name: string; bytes: Uint8Array }>;
  /** The same as a copy named `name` (what a Save as… or a bot's path writes). */
  /** `aside`: a copy that becomes no file of the document (plugins/office/client/kept.ts). */
  copy(format: string, name: string, aside?: true): Promise<{ name: string; bytes: Uint8Array }>;
  /** Whether the editor can give a copy `aside`; rejects when it didn't say. */
  givesCopies(): Promise<boolean>;
  /** The file was stored under `name`: the editor is told, and its report of the shown document is read again. */
  saved(name: string): Promise<void>;
  /** The document's file has another name now; what is open, and whether it is saved, stays as it is. */
  renamed(name: string): void;
  /** Reads the shown document's unsaved report now. */
  refresh(): Promise<void>;
  onChange(fn: () => void): () => void;
  /** An editor whose Save the host confirms (Design's `?save=managed`): the person's own Save, as the editor hands it over. */
  onPersonSave?(fn: (save: PersonSave) => void): () => void;
  /** Answers a person's save the host stored (`figcraft:saved`): the editor marks the document saved. */
  confirmSaved?(id: string): void;
  /** The document is now the file `name` (a Save as the editor confirmed itself): its name and the names a save is checked against. */
  adoptName?(name: string): void;
}

/** A save the person made in the editor itself (Ctrl/Cmd+S), waiting for the host's word that the file is stored. */
export interface PersonSave { id: string; name: string; saveAs: boolean; bytes: Uint8Array }

export const CALL_MS = 22_000;
export const SAVE_EVENT_MS = 15_000;
export const OPEN_CONFIRM_MS = 18_000;
export const OPEN_CONFIRM_PER_MB_MS = 3_000;
export const OPEN_CONFIRM_MAX_MS = 120_000;
export const CLOSE_MS = 10_000;
export const SNAPSHOT_MS = 4_000;
export const OPEN_POLL_MS = 250;
/** Vector's start: its API appearing took about 17 s on CI; up to this. */
export const VECTOR_START_MS = 45_000;
export const PDF_START_MS = 60_000;
/** How often an idle, showing panel reads its document's unsaved report. */
export const WATCH_MS = 2_000;
/** While a PDF request waits, input is sent to its canvas this often: its frame loop draws only on input. */
export const NUDGE_MS = 250;

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 400);

function within<T>(p: Promise<T> | T, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([Promise.resolve(p), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The bytes in whatever an editor hands back (bytes, a buffer, a base64 string or data URL, or an object holding one). */
export function toBytes(x: unknown, depth = 0): Uint8Array | undefined {
  if (x instanceof Uint8Array) return x;
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (ArrayBuffer.isView(x)) return new Uint8Array((x as ArrayBufferView).buffer, (x as ArrayBufferView).byteOffset, (x as ArrayBufferView).byteLength);
  if (Array.isArray(x) && x.length > 0 && x.every((n) => typeof n === "number")) return Uint8Array.from(x as number[]);
  if (typeof x === "string" && x.length > 0) {
    const m = /^data:[^,]*;base64,(.*)$/s.exec(x);
    try {
      const bin = atob((m ? m[1]! : x).replace(/\s+/g, ""));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return undefined;
    }
  }
  if (x !== null && typeof x === "object" && depth < 2) {
    const o = x as Record<string, unknown>;
    for (const k of ["bytes", "data", "base64", "contents", "content"]) {
      if (o[k] !== undefined) {
        const b = toBytes(o[k], depth + 1);
        if (b !== undefined) return b;
      }
    }
  }
  return undefined;
}

/** Loads the editor's glue module by its path inside the download (the layer runtime's `downloads.import`). */
export type GlueLoader = (glueFile: string) => Promise<{ default(o: { module_or_path: string }): Promise<unknown> }>;

export function glueLoaderOf(api: { readonly downloads?: Partial<Pick<DownloadsApi, "import">> }, app: CreativeApp): GlueLoader | undefined {
  const downloads = api.downloads;
  if (typeof downloads?.import !== "function") return undefined;
  return async (glueFile) => (await downloads.import!(app.id, glueFile)) as unknown as Awaited<ReturnType<GlueLoader>>;
}
export const NO_LOADER = "this version of MOSS can't load a downloaded editor into a plugin's panel (it has no downloads.import)";

/** VectorCraft fetches its fonts by a relative `fonts/…` URL, which the plugin's page resolves against its own address (not
 *  the download's): without this, every font fetch fails. Only a relative `fonts/` URL is rewritten, once per document. */
const shimmed = new WeakMap<object, { root: string }>();
export function installFontsShim(base: string, win: { fetch: typeof fetch } = globalThis as unknown as { fetch: typeof fetch }, href = typeof location === "undefined" ? "http://localhost/" : location.href): void {
  const root = new URL(base.endsWith("/") ? base : `${base}/`, href).href;
  const had = shimmed.get(win);
  if (had !== undefined) {
    had.root = root;
    return;
  }
  const state = { root };
  shimmed.set(win, state);
  const orig = win.fetch.bind(win);
  win.fetch = ((input: RequestInfo | URL, init?: RequestInit) => (typeof input === "string" && /^fonts\//.test(input) ? orig(new URL(input, state.root).href, init) : orig(input as RequestInfo, init))) as typeof fetch;
}

interface Asked { format: string; names?: ReadonlySet<string>; take(e: SaveEvent & { bytes: Uint8Array }): void; other(): void }

export abstract class BaseEditor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  readonly canvas: HTMLCanvasElement;
  protected starting?: Promise<void>;
  /** The document Creative opened (or saved as): what the editor must show for a save to be of it. */
  protected bound?: Bound;
  #binding?: Promise<void>;
  #line: Promise<unknown> = Promise.resolve();
  #watch?: ReturnType<typeof setInterval>;
  #busy = 0;
  readonly #change = new Set<() => void>();

  constructor(readonly app: CreativeApp, protected readonly doc: Document = document, protected readonly o: { confirmMs?: number; pollMs?: number; watchMs?: number; startMs?: number; nudgeMs?: number; eventMs?: number; reload?: () => void } = {}) {
    const c = doc.createElement("canvas");
    c.id = app.canvasId;
    c.className = "creative-canvas";
    c.tabIndex = 0;
    this.canvas = c;
    this.#nudge = new PointerNudge(doc, () => doc.getElementById(app.canvasId) ?? this.canvas, o.nudgeMs ?? NUDGE_MS);
  }

  protected set(s: EditorStatus): void {
    this.status = s;
    if (s === "ready") this.#startWatch();
    this.tell();
  }

  protected tell(): void {
    for (const fn of [...this.#change]) fn();
  }

  onChange(fn: () => void): () => void {
    this.#change.add(fn);
    return () => this.#change.delete(fn);
  }

  attach(el: HTMLElement): void {
    if (this.canvas.parentElement !== el) el.append(this.canvas);
  }

  #startWatch(): void {
    const ms = this.o.watchMs ?? WATCH_MS;
    if (ms <= 0 || this.#watch !== undefined) return;
    this.#watch = setInterval(() => {
      if (this.doc.hidden || this.#busy > 0 || this.status !== "ready") return;
      void this.snapshot(SNAPSHOT_MS).catch(() => undefined);
    }, ms);
  }

  // ---- what each editor supplies
  abstract start(base: string, load?: GlueLoader, files?: { glue: string; wasm: string }): Promise<void>;
  /** The editor's own report of its documents. `full`: the list too (an open reads it), else the shown one. */
  protected abstract read(ms: number, full: boolean): Promise<Snapshot>;
  protected abstract sendOpen(name: string, bytes: Uint8Array): Promise<void>;
  /** Starts the editor frame again after `afterMs` (the document reloads), as the discard of unsaved work: neither editor can drop an
   *  edited document through its API (PdfCraft asks and answers only by a click; VectorCraft answers `{ pending: "saveChanges" }` to every
   *  forced close). An open that answers `restarting` has not started it: whoever has made sure the file will be opened afterwards does. */
  restart(afterMs = 1000): void {
    setTimeout(() => (this.o.reload ?? (() => location.reload()))(), afterMs);
  }
  /** Asks the editor to close the shown document (forced: unsaved work too). Says what it threw or answered. */
  protected abstract closeShown(force: boolean, ms: number): Promise<{ threw?: string; answer: string }>;
  protected abstract produce(format: string, name: string, own: boolean, aside?: true): Promise<Uint8Array>;
  /** A file holds what the editor handed over last. What was changed while it was being written is in none, and stays unsaved. */
  protected abstract afterSaved(): Promise<void>;
  /** Whether the editor's report after an open shows the file as a new document it shows. */
  protected judge(before: Snapshot, after: Snapshot, name: string): { confirmed: DocRef } | { none: true } {
    return judgeOpen(before, after, name);
  }
  abstract call(method: CallMethod, args: unknown[]): Promise<unknown>;

  protected within<T>(p: Promise<T> | T, ms: number, what: string): Promise<T> {
    return within(p, Math.max(500, ms), `${this.app.title}: ${what}`);
  }

  readonly #nudge: PointerNudge;

  /** Starts the pointer input that makes an editor whose frame loop draws only on input draw frames (a command or a click is
   *  applied on a frame). Counted: input goes on until every `draw` has its `rest`. */
  protected draw(): void {
    this.#nudge.draw();
  }

  protected rest(): void {
    this.#nudge.rest();
  }

  protected checkReady(): void {
    if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
  }

  protected async snapshot(ms = SNAPSHOT_MS, full = false): Promise<Snapshot> {
    const s = await this.read(ms, full);
    const d = s.active?.dirty;
    const now = s.active === undefined ? false : typeof d === "boolean" ? d : this.dirty;
    if (now !== this.dirty) {
      this.dirty = now;
      this.tell();
    }
    return s;
  }

  async refresh(): Promise<void> {
    await this.snapshot().catch(() => undefined);
  }

  /** Runs `job` after the open, save or copy before it. */
  #inLine<T>(job: () => Promise<T>): Promise<T> {
    this.#busy++;
    const run = this.#line.then(job, job);
    this.#line = run.catch(() => undefined).finally(() => void this.#busy--);
    return run;
  }

  open(name: string, bytes: Uint8Array, discard = false): Promise<OpenResult> {
    return this.#inLine(() => this.#open(name, bytes, discard));
  }

  async #open(name: string, bytes: Uint8Array, discard: boolean): Promise<OpenResult> {
    const title = this.app.title;
    let closed: string | undefined;
    const no = (reason: string): OpenResult => ({ opened: false, reason: `${reason}; ${closed === undefined ? "the open document is unchanged" : `${closed} was closed in the editor first (its file on disk is as it was last saved), and the panel's file name and where it saves are unchanged`}` });
    if (this.doc.hidden) return no(`the ${title} panel isn't showing, and its editor answers only while it shows`);
    if (this.status !== "ready") return no(`${title}'s editor isn't ready`);
    const total = this.o.confirmMs ?? Math.min(OPEN_CONFIRM_MAX_MS, OPEN_CONFIRM_MS + Math.ceil(bytes.length / 1_048_576) * OPEN_CONFIRM_PER_MB_MS);
    const deadline = Date.now() + total;
    const left = () => Math.max(500, Math.min(SNAPSHOT_MS, deadline - Date.now()));
    let before: Snapshot;
    try {
      before = await this.snapshot(left(), true);
    } catch (e) {
      return no(`${title} didn't say which documents it holds, so the open couldn't be confirmed and wasn't tried (${msg(e)})`);
    }
    // The document Creative opened before, if the editor still shows it: the one this open replaces.
    const prev = this.bound;
    const replaced = prev !== undefined && isBound(prev, before.active) ? before.active : undefined;
    if (replaced !== undefined && prev !== undefined) {
      const was = shownName(replaced);
      if (replaced.dirty === true && !discard) return { opened: false, reason: unsavedReason(was), unsaved: true };
      // The person has agreed to lose the changes: an editor that cannot close a document with unsaved work (PdfCraft asks, and
      // its question cannot be answered through its API) is started again in a fresh frame, and the file opens there.
      if (replaced.dirty === true && discard) {
        return { opened: false, reason: `${title} restarts to drop the changes to ${was}`, restarting: true };
      }
      const done = await this.closeShown(discard, CLOSE_MS).catch((e: unknown) => ({ threw: msg(e), answer: "" }));
      let now: Snapshot | undefined;
      try {
        now = await this.snapshot(left(), true);
      } catch {
        now = undefined;
      }
      const there = now === undefined ? true : isBound(prev, now.active);
      if (there) return no(`${title} didn't close ${was} to make room (${(done.threw ?? done.answer).replace(/\s+/g, " ").slice(0, 160)}), so ${name} wasn't opened`);
      closed = was;
      before = now!;
    }
    try {
      await this.sendOpen(name, bytes);
    } catch (e) {
      return no(`${title} refused ${name}: ${msg(e)}`);
    }
    let after: Snapshot | undefined;
    let why = "";
    while (Date.now() < deadline) {
      await sleep(this.o.pollMs ?? OPEN_POLL_MS);
      try {
        after = await this.snapshot(left(), true);
        const j = this.judge(before, after, name);
        if ("confirmed" in j) {
          this.bound = bind(j.confirmed, name);
          this.#binding = undefined;
          this.name = name;
          this.tell();
          return { opened: true };
        }
      } catch (e) {
        why = msg(e);
      }
    }
    return no(`${title} didn't show ${name} as a new open document within ${Math.round(total / 1000)} s, so it wasn't opened (before: ${describeSnapshot(before)}; after: ${describeSnapshot(after)}${why !== "" ? `; ${why}` : ""})`);
  }

  /** The shown document is now the file `name`, with nothing else told to the editor (it has marked itself saved). */
  adoptName(name: string): void {
    this.name = name;
    this.bound?.names.add(nameKey(name));
    this.tell();
  }

  renamed(name: string): void {
    this.adoptName(name);
  }

  async saved(name: string): Promise<void> {
    this.name = name;
    this.bound?.names.add(nameKey(name));
    await this.afterSaved().catch(() => undefined);
    await this.snapshot().catch(() => undefined);
    this.tell();
  }

  bindActive(name: string): Promise<void> {
    const run = (async () => {
      try {
        const s = await this.snapshot();
        this.bound = bind(s.active, name);
      } catch {
        this.bound?.names.add(nameKey(name));
      }
    })();
    this.#binding = run;
    return run;
  }

  /** The shown document must be the one Creative opened: else a save would be of another file's content. */
  protected async assertBound(): Promise<void> {
    await this.#binding;
    const b = this.bound;
    let shown: Snapshot;
    try {
      shown = await this.snapshot();
    } catch {
      throw new Error(`${this.app.title} didn't say which document it is showing, so nothing was written.`);
    }
    // A document made in the editor: no file was opened here, so the one it shows is it.
    if (b === undefined) {
      if (shown.active === undefined) throw new Error(`${this.app.title} shows no document, so nothing was written.`);
      this.bound = bind(shown.active, this.name ?? shownName(shown.active));
      return;
    }
    if (!isBound(b, shown.active)) throw new Error(DIFFERENT_DOCUMENT);
  }

  save(format: string): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      this.checkReady();
      await this.assertBound();
      const name = withExt(this.name ?? this.app.untitled, format);
      const bytes = await this.produce(format, name, true);
      // The document must still be the bound one after the editor's save.
      await this.assertBound();
      return { name, bytes };
    });
  }

  async givesCopies(): Promise<boolean> { return true; }

  copy(format: string, name: string, aside?: true): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      this.checkReady();
      await this.assertBound();
      const bytes = await this.produce(format, name, false, aside);
      await this.assertBound();
      return { name, bytes };
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------

type VectorApi = {
  execute(command: string, params?: unknown): Promise<unknown>;
  commands(): Promise<unknown>;
  docInspect(params?: unknown): Promise<unknown>;
  inspect?(params?: unknown): Promise<unknown>;
  uiInspect?(params?: unknown): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
  request?(method: string, params?: unknown): Promise<unknown>;
  openFile(name: string, bytes: Uint8Array): Promise<unknown>;
  captureDownloads(on: boolean): unknown;
  files(): Promise<unknown> | unknown;
  readFile(path: string): Promise<unknown> | unknown;
};

const NO_DOCUMENT = /no document (is )?open/i;

export class VectorEditor extends BaseEditor {
  #n = 0;

  #api(): VectorApi {
    const a = (globalThis as unknown as Record<string, VectorApi | undefined>)[this.app.id];
    if (a === undefined || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  constructor(app: CreativeApp, doc: Document = document, o: ConstructorParameters<typeof BaseEditor>[2] = {}) {
    super(app, doc, o);
    const c = this.canvas;
    c.setAttribute("data-host", "page");
    c.setAttribute("data-chrome", "none");
    c.setAttribute("data-command-key", commandKey());
  }

  #theme?: EditorTheme;
  setTheme(value: EditorTheme): void {
    this.#theme = value;
    if (this.status === "ready") sendTheme(this.canvas, this.app.id, value);
  }

  start(base: string, load?: GlueLoader, files = { glue: this.app.glue, wasm: this.app.wasm }): Promise<void> {
    if (this.starting !== undefined) return this.starting;
    this.canvas.lang = editorLanguage();
    this.set("loading");
    this.starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        if (load === undefined) throw new Error(NO_LOADER);
        installFontsShim(base);
        const mod = await load(files.glue);
        await mod.default({ module_or_path: new URL(files.wasm, root).href });
        // It sends no ready event: its own API appearing is its start.
        const deadline = Date.now() + (this.o.startMs ?? VECTOR_START_MS);
        const has = () => typeof (globalThis as unknown as Record<string, { commands?: unknown } | undefined>)[this.app.id]?.commands === "function";
        while (!has() && Date.now() < deadline) await sleep(100);
        if (!has()) {
          this.error = `${this.app.title} didn't start in ${Math.round(VECTOR_START_MS / 1000)} s`;
          this.set("failed");
          return;
        }
        this.status = "ready";
        // Saves stay in the page for us to read (`readFile`), never a browser download.
        this.#api().captureDownloads(true);
        if (this.#theme) sendTheme(this.canvas, this.app.id, this.#theme);
        this.set("ready");
      } catch (e) {
        this.error = msg(e);
        this.set("failed");
      }
    })();
    return this.starting;
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    const api = this.#api();
    const fn = (api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method === "uiInspect" ? "inspect" : method];
    if (typeof fn !== "function") throw new Error(`${this.app.title} has no ${method}`);
    const answer = await this.within(fn.apply(api, args), CALL_MS, method);
    if (method === "execute" || method === "request") void this.snapshot().catch(() => undefined);
    return answer;
  }

  protected async read(ms: number, full: boolean): Promise<Snapshot> {
    const api = this.#api();
    let active: DocRef | undefined;
    try {
      active = refOf(await this.within(api.docInspect(), ms, "document.inspect"));
    } catch (e) {
      if (!NO_DOCUMENT.test(msg(e))) throw e;
      return { docs: [], via: "document.inspect (no document open)" };
    }
    const docs = active === undefined ? [] : [active];
    if (full && typeof api.inspect === "function") {
      // The editor's own list of documents, where it gives one (its shape is read tolerantly).
      const ui = await this.within(api.inspect(), ms, "inspect").catch(() => undefined) as { documents?: unknown } | undefined;
      const list = Array.isArray(ui?.documents) ? ui!.documents.map(refOf).filter((d): d is DocRef => d !== undefined) : [];
      for (const d of list) if (!docs.some((x) => x.names.some((n) => d.names.includes(n)))) docs.push(d);
    }
    return { docs, ...(active !== undefined ? { active } : {}), via: "document.inspect" };
  }

  protected async sendOpen(name: string, bytes: Uint8Array): Promise<void> {
    const r = await this.within(this.#api().openFile(name, bytes), CALL_MS, "openFile");
    if (r === false) throw new Error("it didn't take the file");
  }

  protected async closeShown(force: boolean, ms: number): Promise<{ threw?: string; answer: string }> {
    const api = this.#api();
    // `file.close` may answer `{ pending }` (it wants an answer from the person); that isn't a close. The forced forms are tried in turn.
    const attempts: Record<string, unknown>[] = force ? [{ force: true }, { discard: true }, { save: false }, {}] : [{}];
    let threw: string | undefined;
    let answer = "";
    for (const p of attempts) {
      try {
        const r = await this.within(api.execute("file.close", p), ms, "file.close");
        answer = JSON.stringify(r) ?? "";
        threw = undefined;
        if (r !== null && typeof r === "object" && "pending" in r) continue;
        const s = await this.snapshot(SNAPSHOT_MS).catch(() => undefined);
        if (s !== undefined && (s.active === undefined || (this.bound !== undefined && !isBound(this.bound, s.active)))) return { answer };
      } catch (e) {
        threw = msg(e);
      }
    }
    return { ...(threw !== undefined ? { threw } : {}), answer };
  }

  /** `file.saveAs { path, svg: {} }` (which calls the document saved as it stands then; `file.saveCopy` for a copy `aside`: the document stays the one it is, and as unsaved as it is) with captured downloads, then `readFile`: the answer's own byte count, the format and the
   *  file's own beginning must agree, or nothing is handed over. */
  protected async produce(format: string, _name: string, _own: boolean, aside?: true): Promise<Uint8Array> {
    if (format !== "svg") throw new Error(`${this.app.title} saves .svg only`);
    const api = this.#api();
    api.captureDownloads(true);
    const path = `moss-save-${++this.#n}.svg`;
    const command = aside === true ? "file.saveCopy" : "file.saveAs";
    const res = await this.within(api.execute(command, { path, svg: {} }), 30_000, command) as { pending?: unknown; bytes?: unknown; format?: unknown; path?: unknown } | null;
    if (res !== null && typeof res === "object" && "pending" in res) throw new Error(`${this.app.title} asked for options instead of saving, so nothing was written`);
    if (res?.format !== undefined && res.format !== "svg") throw new Error(`${this.app.title} saved a ${String(res.format)} file, not an .svg, so nothing was written`);
    const got = toBytes(await this.within(api.readFile(typeof res?.path === "string" ? res.path : path), 15_000, "readFile"));
    if (got === undefined || got.length === 0) throw new Error(`${this.app.title} gave no file to save`);
    if (typeof res?.bytes === "number" && res.bytes !== got.length) throw new Error(`${this.app.title}'s saved file is ${got.length} bytes, not the ${res.bytes} it said, so nothing was written`);
    if (!looksLike("svg", got)) throw new Error(`the editor's file isn't an .svg file, so nothing was written`);
    return got;
  }

  protected async afterSaved(): Promise<void> {
    // The editor's own Save as called the document saved as it was then, and reports every change since: nothing to tell it.
  }
}

// ---------------------------------------------------------------------------------------------------------------------

type PdfApi = { request(method: string, params?: unknown): Promise<unknown> };

/** A copy's name in the editor: never the document's own. */
let asides = 0;
const asideName = (format: string): string => `moss-copy-${++asides}.${format}`;

/** What `file.saveCopy` without a path says: an editor that has the command asks for the path, an older one doesn't know it. Anything else (no answer in
 *  time) is no word on it: rejects. */
async function knowsCopies(said: Promise<unknown>): Promise<boolean> {
  const r = await said.catch((e: unknown) => ({ ok: false, error: msg(e) })) as { ok?: unknown; error?: unknown } | null;
  if (/unknown method/i.test(String(r?.error))) return false;
  if (r?.ok === false && /missing/i.test(String(r.error))) return true;
  throw new Error(String(r?.error ?? "no answer"));
}

function checkedCopy(format: string, said: unknown, bytes: Uint8Array): Uint8Array {
  const r = said as { ok?: unknown; error?: unknown; result?: { bytes?: unknown }; bytes?: unknown } | null, size = r?.result?.bytes ?? r?.bytes;
  if (r?.ok === false) throw new Error(String(r.error ?? "the editor made no copy"));
  if (!looksLike(format, bytes) || size !== bytes.length) throw new Error(`the editor's copy isn't a whole .${format} file`);
  return bytes;
}

export class PdfEditor extends BaseEditor {
  #asked?: Asked;
  #eventDirty = false;
  /** The document whose bytes the editor handed over and that no file holds yet. The editor calls it saved from that moment;
   *  here it stays unsaved until `saved` says that it was written. */
  #unwritten?: { of: object | undefined };
  /** The bytes that were asked for last: what `saved` speaks of. */
  #handed?: { of: object | undefined };
  #theme?: EditorTheme;
  setTheme(value: EditorTheme): void {
    this.#theme = value;
    if (this.status === "ready") sendTheme(this.canvas, this.app.id, value);
  }
  constructor(app: CreativeApp, doc: Document = document, o: ConstructorParameters<typeof BaseEditor>[2] = {}) {
    super(app, doc, o);
    const c = this.canvas;
    const id = app.id;
    c.setAttribute("data-host", "page");
    c.setAttribute("data-chrome", "none");
    c.setAttribute("data-command-key", commandKey());
    c.addEventListener(`${id}:ready`, () => {
      if (this.#theme) sendTheme(this.canvas, this.app.id, this.#theme);
      this.set("ready");
    });
    c.addEventListener(`${id}:failed`, (e) => {
      this.error = String(((e as CustomEvent).detail as { error?: unknown } | undefined)?.error ?? "the editor couldn't start");
      this.set("failed");
    });
    c.addEventListener(`${id}:dirty`, (e) => {
      this.#eventDirty = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true;
      this.dirty = this.#eventDirty || this.#isUnwritten();
      this.tell();
    });
    c.addEventListener(`${id}:save`, (e) => this.#onSave((e as CustomEvent).detail));
  }

  #isUnwritten(): boolean {
    return this.#unwritten?.of !== undefined && this.#unwritten.of === this.bound;
  }

  /** Takes the copy that was asked for (`file.saveCopy`): it comes as a save does, with the id no save has, and changes nothing of the document. */
  #copied?: (bytes: Uint8Array) => void;

  #onSave(detail: unknown): void {
    const d = (detail ?? {}) as { name?: unknown; bytes?: unknown; saveAs?: unknown; id?: unknown };
    if (d.id === ASKED) return this.#copied?.(toBytes(d.bytes) ?? new Uint8Array());
    // A copy or a Save as of a document without unsaved work leaves nothing unwritten.
    if (d.saveAs !== true || this.dirty) this.#unwritten = { of: this.bound };
    // Clean from here on: what its event says next is a change that these bytes haven't.
    this.#eventDirty = false;
    const bytes = toBytes(d.bytes) ?? new Uint8Array();
    const e: SaveEvent & { bytes: Uint8Array } = { name: String(d.name ?? "untitled"), size: bytes.length, bytes, ...(typeof d.saveAs === "boolean" ? { saveAs: d.saveAs } : {}) };
    const asked = this.#asked;
    const route = routeSaveEvent(e, asked);
    if (asked !== undefined && route === "use") asked.take(e);
    else if (asked !== undefined && route === "other") asked.other();
    // Anything else (an autosave, the editor's own Save As) is never written: Creative only writes what it asked for.
  }

  #api(): PdfApi {
    const a = (globalThis as unknown as Record<string, PdfApi | undefined>)[this.app.id];
    if (a === undefined || typeof a.request !== "function" || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  /** Its egui frame loop draws only on input, and its UI queries answer on a frame: while any request waits, pointer input
   *  goes to the canvas every NUDGE_MS (a resize event alone doesn't do it). */
  async #ask(method: string, params: unknown, ms: number): Promise<unknown> {
    const api = this.#api();
    this.draw();
    try {
      return await this.within(api.request(method, params), ms, method);
    } finally {
      this.rest();
    }
  }

  start(base: string, load?: GlueLoader, files = { glue: this.app.glue, wasm: this.app.wasm }): Promise<void> {
    if (this.starting !== undefined) return this.starting;
    this.canvas.lang = editorLanguage();
    this.set("loading");
    this.starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        if (load === undefined) throw new Error(NO_LOADER);
        // Its control API exists only with `?control`, set by replaceState so the mount token in the query is kept.
        const u = new URL(location.href);
        if (!u.searchParams.has("control")) {
          u.searchParams.set("control", "");
          history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
        }
        const mod = await load(files.glue);
        await mod.default({ module_or_path: new URL(files.wasm, root).href });
        const deadline = Date.now() + PDF_START_MS;
        while (this.status === "loading" && Date.now() < deadline) await sleep(100);
        if (this.status === "loading") {
          this.error = `${this.app.title} didn't start in ${Math.round(PDF_START_MS / 1000)} s`;
          this.set("failed");
        }
      } catch (e) {
        this.error = msg(e);
        this.set("failed");
      }
    })();
    return this.starting;
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    this.#api();
    let answer: unknown;
    switch (method) {
      case "commands":
        answer = await this.#ask("ui.commands", undefined, CALL_MS);
        break;
      case "docInspect":
      case "uiInspect":
        answer = await this.#ask("ui.state", undefined, CALL_MS);
        break;
      case "screenshot":
        answer = await this.#ask("ui.screenshot", undefined, CALL_MS);
        break;
      case "execute":
        answer = await this.#ask("ui.command", { id: args[0], ...((args[1] as object | undefined) ?? {}) }, CALL_MS);
        break;
      case "request":
        answer = await this.#ask(String(args[0]), args[1], CALL_MS);
        break;
    }
    if (method === "execute" || method === "request") void this.snapshot().catch(() => undefined);
    return answer;
  }

  /** Whether the editor answers `document.inspect` (turned off at its first refusal). */
  #inspects = true;

  protected async read(ms: number, _full: boolean): Promise<Snapshot> {
    const st = await this.#ask("ui.state", undefined, ms) as { documents?: unknown; active?: { doc?: unknown } | null } | null;
    const list = Array.isArray(st?.documents) ? st!.documents : [];
    const docs = list.map(refOf).filter((d): d is DocRef => d !== undefined);
    const activeId = st?.active?.doc;
    // The editor's `active` can read null for a while with its one document listed (seen on CI): that document is the one shown.
    const active = activeId === undefined || activeId === null ? (docs.length === 1 ? docs[0] : undefined) : docs.find((d) => d.key === String(activeId));
    // An entry with no unsaved flag of its own: the editor's own document report (`document.inspect`, where it answers), then its last `dirty` event.
    if (active !== undefined && active.dirty === undefined && this.#inspects) {
      try {
        const r = refOf(await this.#ask("document.inspect", undefined, Math.min(ms, 4_000)));
        if (r?.dirty !== undefined) active.dirty = r.dirty;
        else if (r === undefined) this.#inspects = false;
      } catch {
        this.#inspects = false;
      }
    }
    if (active !== undefined && active.dirty === undefined) active.dirty = this.#eventDirty;
    if (active !== undefined && this.#isUnwritten()) active.dirty = true;
    return { docs, ...(active !== undefined ? { active } : {}), via: "ui.state" };
  }

  protected async sendOpen(name: string, bytes: Uint8Array): Promise<void> {
    (this.doc.getElementById(this.app.canvasId) ?? this.canvas).dispatchEvent(new CustomEvent(`${this.app.id}:open`, { detail: { name, bytes } }));
  }

  /** A click on a widget by its label. The editor builds its accessibility tree on request: a click before it exists is refused
   *  ("no accessibility tree yet; draw a frame first", seen on CI), so `ui.inspect` asks for it and the click is tried again. */
  async #click(label: string, ms: number): Promise<string> {
    let last = "";
    for (let i = 0; i < 6; i++) {
      try {
        return JSON.stringify(await this.#ask("ui.click", { label }, ms));
      } catch (e) {
        last = `refused: ${msg(e)}`;
        if (!/accessibility tree|draw a frame/i.test(last)) return last;
        await this.#ask("ui.inspect", { query: label, limit: 5 }, ms).catch(() => undefined);
        await sleep(300);
      }
    }
    return last;
  }


  /** Closes the shown document the way the editor's own source does (pdfcraft v0.23.2): `file.close` is `request_close_tab`
   *  (crates/ui-egui/src/commands.rs:427): a clean document closes at once, one with unsaved work opens the unsaved-changes
   *  dialog (crates/ui-egui/src/editing/close.rs:19-37, 256-283; `ui.state.close_prompt` is true while it asks). It has no
   *  force or discard parameter and no command for the dialog: the dialog's buttons are answered with `ui.click {label}`
   *  (the editor's own control tests do: crates/ui-egui/tests/it/control.rs:456). Forced: "Don't save" (the label close.rs:278 sets);
   *  not forced: "Cancel", so nothing is left asking. `file.revert` is no way round it: it asks too (close.rs:55-59). */
  protected async closeShown(force: boolean, ms: number): Promise<{ threw?: string; answer: string }> {
    let answer = "";
    type State = { close_prompt?: unknown; documents?: unknown } | null;
    const state = async (): Promise<State> => (await this.#ask("ui.state", undefined, ms)) as State;
    const listed = (st: State): number => (Array.isArray(st?.documents) ? st!.documents.length : 0);
    const settle = async (before: number): Promise<State> => {
      let st = await state();
      const until = Date.now() + (this.o.confirmMs ?? 10_000);
      while (Date.now() < until && listed(st) >= before && st?.close_prompt !== true) {
        await sleep(100);
        st = await state();
      }
      return st;
    };
    // A queued command or a click is applied on a frame, and the editor draws only on input: the input goes on between the requests too.
    this.draw();
    try {
      const before = listed(await state());
      answer = JSON.stringify(await this.#ask("ui.command", { id: "file.close" }, ms)) ?? "";
      let st = await settle(before);
      if (st?.close_prompt === true) {
        const labels = force ? ["Don't save", "Don\u2019t save"] : ["Cancel"];
        for (const label of labels) {
          const r = await this.#click(label, ms);
          answer += ` click ${JSON.stringify(label)}: ${r}`;
          st = await settle(before);
          if (st?.close_prompt !== true) break;
        }
      }
      answer += ` close_prompt=${String(st?.close_prompt)} documents=${listed(st)}`;
      return { answer };
    } catch (e) {
      return { threw: msg(e), answer };
    } finally {
      this.rest();
    }
  }

  givesCopies(): Promise<boolean> { return knowsCopies(this.#ask("file.saveCopy", {}, CALL_MS)); }

  protected async produce(format: string, name: string, own: boolean, aside?: true): Promise<Uint8Array> {
    if (format !== "pdf") throw new Error(`${this.app.title} saves .pdf only`);
    if (aside === true) {
      const got = new Promise<Uint8Array>((take) => void (this.#copied = take));
      try {
        return checkedCopy(format, await this.#ask("file.saveCopy", { path: asideName(format) }, SAVE_EVENT_MS), await this.within(got, this.o.eventMs ?? SAVE_EVENT_MS, "the copy"));
      } finally {
        this.#copied = undefined;
      }
    }
    let take!: (e: { bytes: Uint8Array }) => void;
    let other!: () => void;
    const got = new Promise<{ bytes: Uint8Array } | { other: true }>((r) => {
      take = r;
      other = () => r({ other: true });
    });
    this.#asked = { format, names: new Set([...(this.bound?.names ?? []), ...(own ? [nameKey(name)] : [])]), take: (e) => take(e), other };
    const unsaved = this.dirty;
    try {
      await this.#ask("ui.command", { id: "file.save" }, CALL_MS);
      const r = await this.#answered(got);
      if ("other" in r) throw new Error(DIFFERENT_DOCUMENT);
      if (!looksLike("pdf", r.bytes)) throw new Error("the editor's file isn't a .pdf file, so nothing was written");
      // A copy of a document without unsaved work leaves it so.
      if (!own && !unsaved) this.#unwritten = undefined;
      this.#handed = this.#unwritten;
      return r.bytes;
    } finally {
      this.#asked = undefined;
    }
  }

  /** The file of a save that was asked for. The editor may ask the person first (whether to lock a signature into the page;
   *  `ui.state` says `save_waits` meanwhile): that time is theirs and isn't counted. A question closed without a save ends it. */
  async #answered<T>(got: Promise<T>): Promise<T> {
    const limit = this.o.eventMs ?? SAVE_EVENT_MS;
    const wait = (ms: number) => Promise.race([got.then((file) => ({ file })), sleep(ms).then(() => undefined)]);
    // The pointer input that makes the editor draw would take a press on the question's buttons away, so while it is open
    // the editor is only made to draw once a press or a key has ended.
    let ended = false;
    const end = () => void (ended = true);
    for (const type of ["pointerup", "keyup"]) this.doc.addEventListener(type, end, true);
    try {
      let asking = false;
      for (let since = Date.now(); ; ) {
        const r = await wait(Math.min(250, limit / 4));
        if (r !== undefined) return r.file;
        const nudged = !asking || ended;
        ended = false;
        const state = (nudged ? this.#ask("ui.state", undefined, SNAPSHOT_MS) : within(this.#api().request("ui.state"), SNAPSHOT_MS, "ui.state")) as Promise<{ save_waits?: unknown } | null>;
        const waits = await state.then((st) => st?.save_waits === true, () => undefined);
        if (waits === true || (waits === undefined && asking)) {
          asking = true;
          since = Date.now();
        } else if (asking) {
          // The save runs with the answer, so its file is here by now, or none comes.
          const last = await wait(Math.min(1_000, limit));
          if (last !== undefined) return last.file;
          throw new Error("the editor's question was closed without saving");
        } else if (Date.now() - since > limit) throw new Error(`${this.app.title}: the saved file: no answer in ${Math.round(limit / 1000)} s`);
      }
    } finally {
      for (const type of ["pointerup", "keyup"]) this.doc.removeEventListener(type, end, true);
    }
  }

  protected async afterSaved(): Promise<void> {
    if (this.#unwritten === this.#handed) this.#unwritten = undefined;
  }
}


// ---------------------------------------------------------------------------------------------------------------------

type FigApi = {
  request(method: string, params?: unknown): Promise<unknown>;
  execute(command: string, params?: unknown): Promise<unknown>;
  commands(): Promise<unknown>;
  docInspect(params?: unknown): Promise<unknown>;
  uiInspect?(params?: unknown): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
};

/** FigCraft's start (the page host mode with `?control` and `?save=managed`): its own `figcraft:ready` and then `window.figcraft`. */
export const FIG_START_MS = 60_000;
/** How long a file sent with `figcraft:open` has to show before `openFile` is tried. */
export const FIG_OPEN_EVENT_MS = 8_000;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** The document an inspect answer describes, or none: with no document open it answers `{ documents: 0 }` (no name, no id). */
export function figDocOf(raw: unknown): DocRef | undefined {
  if (!isObject(raw)) return undefined;
  const r = refOf(raw);
  return r !== undefined && (r.names.length > 0 || r.key !== undefined) ? r : undefined;
}

/** A listing of the open documents, whatever its shape (a list, or an object holding one). */
export function figDocsOf(raw: unknown): DocRef[] {
  const list = Array.isArray(raw) ? raw : isObject(raw) ? (["documents", "docs", "list", "items"].map((k) => raw[k]).find((x) => Array.isArray(x)) as unknown[] | undefined) ?? [] : [];
  return list.map(figDocOf).filter((d): d is DocRef => d !== undefined);
}

export class FigEditor extends BaseEditor {
  #theme?: EditorTheme;
  setTheme(value: EditorTheme): void {
    this.#theme = value;
    if (this.status === "ready") sendTheme(this.canvas, this.app.id, value);
  }

  #eventDirty = false;
  /** The document whose file the editor handed over and that no file holds yet. The editor is told at once that it is saved, so that it reports
   *  each change made while the file is written; here it stays unsaved until `saved` says that it was. */
  #unwritten?: object;
  #isUnwritten(): boolean { return this.#unwritten !== undefined && this.#unwritten === this.bound; }
  #readySeen = false;
  /** Our own file requests in flight: an editor event meanwhile is never the person's save. */
  #own = 0;
  readonly #saves = new Set<(s: PersonSave) => void>();

  constructor(app: CreativeApp, doc: Document = document, o: ConstructorParameters<typeof BaseEditor>[2] = {}) {
    super(app, doc, o);
    const c = this.canvas;
    const id = app.id;
    c.setAttribute("data-host", "page");
    c.setAttribute("data-control", "");
    // A save of the document stays unsaved in the editor until the host answers `figcraft:saved` (the person's own Ctrl/Cmd+S).
    c.setAttribute("data-save", "managed");
    c.setAttribute("data-chrome", "none");
    c.setAttribute("data-command-key", commandKey());
    c.addEventListener(`${id}:ready`, () => {
      this.#readySeen = true;
    });
    c.addEventListener(`${id}:failed`, (e) => {
      const d = (e as CustomEvent).detail as { error?: unknown; id?: unknown } | undefined;
      // A failed save carries its id (the editor tells the person itself); only a failed start stops the editor.
      if (typeof d?.id === "string" && d.id !== "") return;
      this.error = String(d?.error ?? "the editor couldn't start");
      this.set("failed");
    });
    c.addEventListener(`${id}:dirty`, (e) => {
      this.#eventDirty = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true;
      this.dirty = this.#eventDirty || this.#isUnwritten();
      this.tell();
    });
    c.addEventListener(`${id}:save`, (e) => this.#onSave((e as CustomEvent).detail));
  }

  #onSave(detail: unknown): void {
    const d = (detail ?? {}) as { name?: unknown; bytes?: unknown; saveAs?: unknown; id?: unknown };
    // Only a save of the document carries an id (copies and exports carry none), and none of our own requests is the person's.
    if (this.#own > 0 || typeof d.id !== "string" || d.id === "") return;
    const save: PersonSave = { id: d.id, name: String(d.name ?? "untitled"), saveAs: d.saveAs === true, bytes: toBytes(d.bytes) ?? new Uint8Array() };
    for (const fn of [...this.#saves]) fn(save);
  }

  onPersonSave(fn: (save: PersonSave) => void): () => void {
    this.#saves.add(fn);
    return () => this.#saves.delete(fn);
  }

  confirmSaved(id: string): void {
    (this.doc.getElementById(this.app.canvasId) ?? this.canvas).dispatchEvent(new CustomEvent(`${this.app.id}:saved`, { detail: { id } }));
    // That file holds what an earlier save couldn't write as well.
    this.#unwritten = undefined;
    this.dirty = this.#eventDirty;
    this.tell();
  }

  #raw(): FigApi | undefined {
    const a = (globalThis as unknown as Record<string, FigApi | undefined>)[this.app.id];
    return a !== undefined && typeof a.request === "function" && typeof a.execute === "function" && typeof a.docInspect === "function" ? a : undefined;
  }

  #api(): FigApi {
    const a = this.#raw();
    if (a === undefined || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  /** Its frame loop draws only on input, and a command is applied on a frame: while a request waits, input goes to the canvas. */
  async #ask<T>(job: (api: FigApi) => Promise<T> | T, ms: number, what: string): Promise<T> {
    const api = this.#api();
    this.draw();
    try {
      return await this.within(job(api), ms, what);
    } finally {
      this.rest();
    }
  }

  start(base: string, load?: GlueLoader, files = { glue: this.app.glue, wasm: this.app.wasm }): Promise<void> {
    if (this.starting !== undefined) return this.starting;
    this.canvas.lang = editorLanguage();
    this.set("loading");
    this.starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        if (load === undefined) throw new Error(NO_LOADER);
        // Its control API exists only with `?control`, and its saves wait for the host with `?save=managed`: set by replaceState so the mount token in the query is kept.
        const u = new URL(location.href);
        if (!u.searchParams.has("control") || u.searchParams.get("save") !== "managed") {
          u.searchParams.set("control", "");
          u.searchParams.set("save", "managed");
          history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
        }
        const mod = await load(files.glue);
        await mod.default({ module_or_path: new URL(files.wasm, root).href });
        const deadline = Date.now() + (this.o.startMs ?? FIG_START_MS);
        while (this.status === "loading" && !(this.#readySeen && this.#raw() !== undefined) && Date.now() < deadline) await sleep(100);
        if (this.status === "loading") {
          if (this.#readySeen && this.#raw() !== undefined) {
            if (this.#theme) sendTheme(this.canvas, this.app.id, this.#theme);
            this.#notes?.[0]?.remove();
            this.set("ready");
          } else {
            this.error = `${this.app.title} didn't start in ${Math.round((this.o.startMs ?? FIG_START_MS) / 1000)} s`;
            this.set("failed");
          }
        }
      } catch (e) {
        this.error = msg(e);
        this.set("failed");
      }
    })();
    return this.starting;
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    this.#api();
    const answer = await this.#ask((api) => {
      switch (method) {
        case "commands": return api.commands();
        case "docInspect": return api.docInspect(...args);
        case "uiInspect": return typeof api.uiInspect === "function" ? api.uiInspect(...args) : api.request("ui.inspect", args[0] ?? {});
        case "screenshot": return api.screenshot(...(args.length > 0 ? args : [{}]));
        case "execute": return api.execute(String(args[0]), args[1] ?? {});
        case "request": return api.request(String(args[0]), args[1] ?? {});
      }
    }, CALL_MS, method);
    if (method === "execute" || method === "request") void this.snapshot().catch(() => undefined);
    return answer;
  }

  protected async read(ms: number, full: boolean): Promise<Snapshot> {
    let raw: unknown;
    try {
      raw = await this.#ask((api) => api.docInspect(), ms, "document.inspect");
    } catch (e) {
      if (!NO_DOCUMENT.test(msg(e))) throw e;
      return { docs: [], via: "document.inspect (no document open)" };
    }
    const active = figDocOf(raw);
    if (active !== undefined && active.dirty === undefined) active.dirty = this.#eventDirty;
    if (active !== undefined && this.#isUnwritten()) active.dirty = true;
    const docs = active === undefined ? [] : [active];
    if (full) {
      // The editor's own list of open documents, where it gives one: an open is told from it too.
      const listed = figDocsOf(await this.#ask((api) => api.execute("doc.list", {}), ms, "doc.list").catch(() => undefined));
      for (const d of listed) if (!docs.some((x) => (x.key !== undefined && x.key === d.key) || x.names.some((n) => d.names.includes(n)))) docs.push(d);
    }
    return { docs, ...(active !== undefined ? { active } : {}), via: "document.inspect" };
  }

  /** The editor names a document it opens from a .fig or a REST .json by what the file holds, not by its file name: an open is
   *  confirmed by a document the editor didn't hold before (its id, else its name or its count), whatever it is called. */
  protected override judge(before: Snapshot, after: Snapshot, _name: string): { confirmed: DocRef } | { none: true } {
    const a = after.active;
    return a !== undefined && isFresh(a, before, after) ? { confirmed: a } : { none: true };
  }

  /** The editor's page has a loading note and a "stopped" note beside its canvas (its start looks them up by id): they are made
   *  here, empty, and the loading one goes once the editor runs. */
  override attach(el: HTMLElement): void {
    super.attach(el);
    if (this.#notes !== undefined) return;
    const loading = this.doc.createElement("div");
    loading.id = `${this.app.id}_loading`;
    loading.style.cssText = "position:absolute;inset:0;pointer-events:none";
    const stopped = this.doc.createElement("div");
    stopped.id = `${this.app.id}_stopped`;
    stopped.hidden = true;
    const detail = this.doc.createElement("p");
    detail.id = `${this.app.id}_stopped_detail`;
    stopped.append(detail);
    this.#notes = [loading, stopped];
    el.append(loading, stopped);
  }
  #notes?: HTMLElement[];

  /** How the last open reached the editor: `event` (its documented host message) or `openFile` (its own control call, when the event showed nothing). */
  openRoute?: string;

  /** The file goes in with `figcraft:open` on the canvas, the editor's documented host message: it opens as a file picked, and
   *  its Save of that file under its own name is the host's. If the editor shows nothing within a few seconds, `openFile` (the
   *  control call the editor's own measurements used) is tried; whichever lands is the document, and the open is confirmed by the report. */
  protected async sendOpen(name: string, bytes: Uint8Array): Promise<void> {
    const api = this.#api();
    const had = await this.snapshot(SNAPSHOT_MS, true).catch(() => undefined);
    (this.doc.getElementById(this.app.canvasId) ?? this.canvas).dispatchEvent(new CustomEvent(`${this.app.id}:open`, { detail: { name, bytes } }));
    this.openRoute = "event";
    this.canvas.setAttribute("data-open-route", "event");
    const until = Date.now() + (this.o.eventMs ?? FIG_OPEN_EVENT_MS);
    while (Date.now() < until) {
      await sleep(this.o.pollMs ?? OPEN_POLL_MS);
      const now = await this.snapshot(SNAPSHOT_MS, true).catch(() => undefined);
      if (had !== undefined && now !== undefined && "confirmed" in this.judge(had, now, name)) return;
    }
    // One more look just before the fallback: the event may have landed late, and a second open would leave two documents.
    const last = await this.snapshot(SNAPSHOT_MS, true).catch(() => undefined);
    if (had !== undefined && last !== undefined && "confirmed" in this.judge(had, last, name)) return;
    this.openRoute = "openFile";
    this.canvas.setAttribute("data-open-route", "openFile");
    const r = await this.#ask(() => (api as unknown as { openFile(n: string, b: Uint8Array): Promise<unknown> }).openFile(name, bytes), CALL_MS, "openFile");
    if (r === false) throw new Error("it didn't take the file");
  }

  /** Closes the shown document (`file.close`); an unsaved one is never closed here (a discard restarts the frame). */
  protected async closeShown(_force: boolean, ms: number): Promise<{ threw?: string; answer: string }> {
    let answer = "";
    try {
      answer = JSON.stringify(await this.#ask((api) => api.execute("file.close", {}), ms, "file.close")) ?? "";
      const until = Date.now() + Math.min(ms, 4_000);
      while (Date.now() < until) {
        const s = await this.snapshot(SNAPSHOT_MS).catch(() => undefined);
        if (s !== undefined && (s.active === undefined || (this.bound !== undefined && !isBound(this.bound, s.active)))) break;
        await sleep(100);
      }
      return { answer };
    } catch (e) {
      return { threw: msg(e), answer };
    }
  }

  /** The document's bytes: `file.saveAs { data: true }` answers the .figcraft as base64 data (a path fails in a browser), and
   *  `file.export { format }` an export; the answer's byte count and the file's own beginning must agree with the format. */
  protected async produce(format: string, _name: string, _own: boolean, aside?: true): Promise<Uint8Array> {
    const doc = this.app.copies.includes(format), saves = doc && aside !== true;
    if (!doc && !this.app.exports.includes(format)) throw new Error(`${this.app.title} doesn't write .${format} files`);
    this.#own++;
    if (saves && this.dirty) this.#unwritten = this.bound;
    try {
      const res = await this.#ask((api) => {
        if (!doc) return api.execute("file.export", { format });
        const file = api.execute("file.saveAs", { data: true });
        // This route hands the file over without calling the document saved. Both are in the queue that the editor empties in one frame: a change comes before both or after both.
        if (saves) void api.execute("file.markSaved", {}).catch(() => undefined);
        return file;
      }, 60_000, doc ? "file.saveAs" : "file.export") as { pending?: unknown; bytes?: unknown; format?: unknown; data?: unknown } | null;
      if (res !== null && typeof res === "object" && "pending" in res) throw new Error(`${this.app.title} asked for options instead of saving, so nothing was written`);
      if (res?.format !== undefined && res.format !== format) throw new Error(`${this.app.title} gave a ${String(res.format)} file, not a .${format}, so nothing was written`);
      const got = toBytes(res?.data);
      if (got === undefined || got.length === 0) throw new Error(`${this.app.title} gave no file to save`);
      if (typeof res?.bytes === "number" && res.bytes !== got.length) throw new Error(`${this.app.title}'s file is ${got.length} bytes, not the ${res.bytes} it said, so nothing was written`);
      if (!looksLike(format, got)) throw new Error(`the editor's file isn't a .${format} file, so nothing was written`);
      return got;
    } finally {
      this.#own--;
    }
  }

  protected async afterSaved(): Promise<void> {
    this.#unwritten = undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

type PhotoApi = {
  request(method: string, params?: unknown): Promise<unknown>;
  execute(command: string, params?: unknown): Promise<unknown>;
  commands(): Promise<unknown>;
  uiInspect?(params?: unknown): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
};

export const PHOTO_START_MS = 60_000;
/** One request of the photo editor: a command on a large photo takes long where the computer draws without a graphics card. */
export const PHOTO_CALL_MS = 60_000;
/** A save packs every layer: two of 24 megapixels took 54 s on a runner with no graphics card. */
export const PHOTO_SAVE_MS = 120_000;
/** The `id` the editor's save message carries when the file was asked for here (`app.save` with a name). */
const ASKED = "asked";

/** PhotoCraft in the page host mode: `photocraft:ready`, then `window.photocraft`. Its documents are read with `session.inspect`; a file is
 *  asked for by its name with `app.save` (never a picker) and comes back in a `photocraft:save` with `id: "asked"`. */
export class PhotoEditor extends BaseEditor {
  #theme?: EditorTheme;
  #readySeen = false;
  #take?: (bytes: Uint8Array) => void;
  /** A save the person made in the editor itself: no file holds it, whatever the editor says, until the panel writes one. */
  #unwritten?: object;
  /** That save as it was when a file was asked for: a later one is in no file yet. */
  #handed?: object;

  constructor(app: CreativeApp, doc: Document = document, o: ConstructorParameters<typeof BaseEditor>[2] = {}) {
    super(app, doc, o);
    const c = this.canvas;
    c.setAttribute("data-host", "page");
    c.addEventListener(`${app.id}:ready`, () => void (this.#readySeen = true));
    c.addEventListener(`${app.id}:failed`, (e) => {
      if (this.status === "ready") return;
      this.error = String(((e as CustomEvent).detail as { error?: unknown } | undefined)?.error ?? "the editor couldn't start");
      this.set("failed");
    });
    c.addEventListener(`${app.id}:dirty`, (e) => {
      const dirty = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true || this.#unwritten !== undefined;
      if (dirty === this.dirty) return;
      this.dirty = dirty;
      this.tell();
    });
    c.addEventListener(`${app.id}:save`, (e) => {
      const d = ((e as CustomEvent).detail ?? {}) as { id?: unknown; bytes?: unknown };
      if (d.id === ASKED) return this.#take?.(toBytes(d.bytes) ?? new Uint8Array());
      this.#unwritten = {};
      this.dirty = true;
      this.tell();
    });
  }

  setTheme(value: EditorTheme): void {
    this.#theme = value;
    if (this.status === "ready") sendTheme(this.canvas, this.app.id, value);
  }

  #raw(): PhotoApi | undefined {
    const a = (globalThis as unknown as Record<string, PhotoApi | undefined>)[this.app.id];
    return a !== undefined && typeof a.request === "function" && typeof a.execute === "function" ? a : undefined;
  }

  async #ask<T>(job: (api: PhotoApi) => Promise<T> | T, ms: number, what: string): Promise<T> {
    const api = this.#raw();
    if (api === undefined || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return await this.within(job(api), ms, what);
  }

  start(base: string, load?: GlueLoader, files = { glue: this.app.glue, wasm: this.app.wasm }): Promise<void> {
    if (this.starting !== undefined) return this.starting;
    this.canvas.lang = editorLanguage();
    this.set("loading");
    this.starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        if (load === undefined) throw new Error(NO_LOADER);
        const mod = await load(files.glue);
        await mod.default({ module_or_path: new URL(files.wasm, root).href });
        const limit = this.o.startMs ?? PHOTO_START_MS;
        const deadline = Date.now() + limit;
        const up = () => this.#readySeen && this.#raw() !== undefined;
        while (this.status === "loading" && !up() && Date.now() < deadline) await sleep(50);
        if (this.status !== "loading") return;
        if (!up()) throw new Error(`${this.app.title} didn't start in ${Math.round(limit / 1000)} s`);
        if (this.#theme) sendTheme(this.canvas, this.app.id, this.#theme);
        this.set("ready");
      } catch (e) {
        this.error = msg(e);
        this.set("failed");
      }
    })();
    return this.starting;
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    const answer = await this.#ask((api) => {
      switch (method) {
        case "commands": return api.commands();
        case "docInspect": return api.execute("document.inspect", args[0] ?? {});
        case "uiInspect": return api.request("ui.inspect", args[0] ?? {});
        case "screenshot": return api.screenshot({});
        case "execute": return api.execute(String(args[0]), args[1] ?? {});
        case "request": return api.request(String(args[0]), args[1] ?? {});
      }
    }, PHOTO_CALL_MS, method);
    if (method === "execute" || method === "request") void this.snapshot().catch(() => undefined);
    return answer;
  }

  /** The open documents by their names. Their places in the list are no identity: a close moves the ones after it. */
  async #documents(ms: number): Promise<{ docs: DocRef[]; at: number }> {
    const s = await this.#ask((api) => api.execute("session.inspect", {}), ms, "session.inspect") as { active?: unknown; documents?: unknown } | null;
    const list = (Array.isArray(s?.documents) ? s!.documents : []) as { name?: unknown; path?: unknown; dirty?: unknown }[];
    const docs = list.map((d): DocRef => ({ names: [d.name, d.path].filter((n): n is string => typeof n === "string" && n !== ""), dirty: d.dirty === true }));
    return { docs, at: typeof s?.active === "number" ? s.active : -1 };
  }

  protected async read(ms: number, _full: boolean): Promise<Snapshot> {
    const { docs, at } = await this.#documents(ms);
    const active = docs[at];
    if (active !== undefined && this.#unwritten !== undefined) active.dirty = true;
    return { docs, ...(active !== undefined ? { active } : {}), via: "session.inspect" };
  }

  protected async sendOpen(name: string, bytes: Uint8Array): Promise<void> {
    (this.doc.getElementById(this.app.canvasId) ?? this.canvas).dispatchEvent(new CustomEvent(`${this.app.id}:open`, { detail: { name, bytes } }));
    this.#unwritten = undefined;
  }

  protected async closeShown(force: boolean, ms: number): Promise<{ threw?: string; answer: string }> {
    try {
      return { answer: JSON.stringify(await this.#ask((api) => api.execute("file.close", { save: force ? "discard" : "ask" }), ms, "file.close")) ?? "" };
    } catch (e) {
      return { threw: msg(e), answer: "" };
    }
  }

  givesCopies(): Promise<boolean> { return knowsCopies(this.#ask((api) => api.request("file.saveCopy", {}), PHOTO_CALL_MS, "file.saveCopy")); }

  protected async produce(format: string, name: string, _own: boolean, aside?: true): Promise<Uint8Array> {
    const a = this.app;
    if (aside === true) {
      const got = new Promise<Uint8Array>((take) => void (this.#take = take));
      try {
        // (The merged picture other programs read isn't in it: the layers are all there, and it is made sooner.)
        const said = await this.#ask((api) => api.request("file.saveCopy", { path: asideName(format), maximizeCompatibility: false }), PHOTO_SAVE_MS, "file.saveCopy");
        return checkedCopy(format, said, await this.within(got, this.o.eventMs ?? SAVE_EVENT_MS, "the copy"));
      } finally {
        this.#take = undefined;
      }
    }
    if (!a.copies.includes(format) && !a.exports.includes(format)) throw new Error(`${a.title} doesn't write .${format} files`);
    const file = extOf(name) === format ? baseName(name) : withExt(name, format);
    const before = await this.#documents(SNAPSHOT_MS);
    const got = new Promise<Uint8Array>((take) => void (this.#take = (bytes) => { this.#handed = this.#unwritten; take(bytes); }));
    try {
      const said = await this.#ask((api) => api.request("app.save", { path: file }), PHOTO_SAVE_MS, "app.save") as { ok?: unknown; error?: unknown } | null;
      if (said?.ok === false) throw new Error(String(said.error ?? "the editor didn't save"));
      const bytes = await this.within(got, this.o.eventMs ?? SAVE_EVENT_MS, "the saved file");
      if (!looksLike(format, bytes)) throw new Error(`the editor's file isn't a .${format} file, so nothing was written`);
      // The editor may call the document by the file it just gave: with the same documents open, it is the same one.
      const after = await this.#documents(SNAPSHOT_MS);
      if (after.at === before.at && after.docs.length === before.docs.length) for (const n of after.docs[after.at]?.names ?? []) this.bound?.names.add(nameKey(n));
      return bytes;
    } finally {
      this.#take = undefined;
    }
  }

  protected async afterSaved(): Promise<void> {
    if (this.#unwritten === this.#handed) this.#unwritten = undefined;
  }
}

/** The editors of this document, one per app, for the document's life (a module starts once per document). */
const editors = new Map<string, BaseEditor>();
/** `reload` starts the frame again through its parent (`useRestartFrame`). The document must not reload itself: its address is good for
 *  one load, so the reload is refused and races the new address its parent is sent, and the panel could be left with no editor. */
export function editorFor(app: CreativeApp, reload: () => void): BaseEditor {
  let e = editors.get(app.id);
  if (e === undefined) {
    const o = { reload };
    editors.set(app.id, (e = app.id === "vectorcraft" ? new VectorEditor(app, document, o) : app.id === "figcraft" ? new FigEditor(app, document, o) : app.id === "photocraft" ? new PhotoEditor(app, document, o) : new PdfEditor(app, document, o)));
  }
  return e;
}
