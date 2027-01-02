import { editorLanguage, kitText } from "@waifucave/moss-plugin-sdk/ui";
// The editor in this frame's document: FilmCraft in its page host mode (`data-host="page"` on its canvas: `filmcraft:ready`,
// `:failed`, `:dirty` and `:save` are heard on the canvas; `window.filmcraft` is its API and exists BEFORE the app runs, so only the
// ready event says it is running). The glue's `start(canvasId)` is called after its `init`. A module starts once per document, so
// each editor and its canvas are kept for the document's life and moved into whichever element shows them. Opens, saves, copies and
// exports run one at a time; an open is known from the editor's own answer (`openProject`'s path) and its report of the project
// (`project.inspect`), never from the call that handed the file over.
//
// Video's editor is this class. Motion's (EffectCraft, which has no ready event and hands renders over as downloads) is its own class in
// effect-editor.ts; the panel and the host half work on `EditorLike` and an `AppId`, and `editorFor` (editors.ts) picks the class.
import { sendTheme, type EditorTheme } from "../../../vendor/craft/host-theme";
import type { DownloadsApi } from "@waifucave/moss-plugin-sdk";
import { PointerNudge } from "../../../vendor/craft/nudge";
import { baseName, type MediaApp } from "../shared/apps";
import type { ExportKind } from "../shared/exports";
import { looksLike } from "../shared/save";

export type EditorStatus = "idle" | "loading" | "ready" | "failed";
export type OpenResult = { opened: true; missingMedia: number } | { opened: false; reason: string; unsaved?: true; restarting?: true };
export type CallMethod = "commands" | "inspect" | "execute" | "screenshot";

/** One media file of the open project, as the editor reports it. */
export interface MediaRow { item: number; name: string; path: string; status: string }

/** What the panel needs of an editor (tests give a fake). */
export interface EditorLike {
  readonly app: MediaApp;
  readonly status: EditorStatus;
  readonly error?: string;
  /** The shown project's own unsaved report, as last read. */
  readonly dirty: boolean;
  readonly name?: string;
  start(base: string, load?: GlueLoader, files?: EditorFiles): Promise<void>;
  attach(el: HTMLElement): void;
  call(method: CallMethod, args: unknown[]): Promise<unknown>;
  /** Hands the editor a project and answers only once the editor's own answer and report show it as the open project. Until then
   *  nothing about the open project changes. A project with unsaved changes is replaced only with `discard` (the panel starts the
   *  editor again to drop them). */
  open(name: string, bytes: Uint8Array, discard?: boolean): Promise<OpenResult>;
  /** The media of the open project and whether each is online. */
  mediaRows(): Promise<MediaRow[]>;
  /** Imports a file into the open project (the bytes are the editor's to read; the file they came from is never written). */
  importMedia(name: string, bytes: Uint8Array): Promise<{ path: string; items: number[] }>;
  /** Links a project item to a file the editor holds (`path`), and says whether it is online now. */
  relink(item: number, path: string): Promise<{ online: boolean; why?: string }>;
  /** Takes out the items an import made (the project's own item for the file is the one linked). */
  dropImported(items: number[]): Promise<void>;
  /** Takes the project as it is now as the clean one: what the panel loaded for it (the media it linked) isn't the person's edit. */
  settle(): Promise<void>;
  /** Starts the editor frame again (see BaseEditor.restart). */
  restart(afterMs?: number): void;
  /** The shown project's bytes as the editor saves it in place, only if the editor shows the project the panel opened. */
  save(): Promise<{ name: string; bytes: Uint8Array }>;
  /** A copy of the project (Save a Copy), named `name`. `aside`: one that becomes no file of the project (plugins/office/client/kept.ts). */
  copy(name: string, aside?: true): Promise<{ name: string; bytes: Uint8Array }>;
  /** One export file of the active sequence (Motion: of the active composition; `resolution` is full, half, third or quarter). */
  exportAs(kind: ExportKind, o?: { resolution?: string }): Promise<{ name: string; bytes: Uint8Array }>;
  /** The project was stored under `name`: the editor's report is read again and its own file is that. */
  saved(name: string): Promise<void>;
  /** The document's file has another name now; what is open, and whether it is saved, stays as it is. */
  renamed(name: string): void;
  /** Takes the shown project as the one the panel's saves are of (after a Save as…). */
  bindActive(): Promise<void>;
  refresh(): Promise<void>;
  onChange(fn: () => void): () => void;
  /** The canvas it draws on: the Quiet strip asks for what is out of sight, and reads what shows, there. */
  readonly canvas?: HTMLCanvasElement;
  /** MOSS's look for an editor in the Quiet style, sent when it is ready and again with every change. */
  setTheme?(theme: EditorTheme): void;
  /** A file the editor handed over that nobody asked for: what the person exported in it. Kept for their Save as…, never written by itself. */
  onHeld?(fn: (file: HeldFile) => void): () => void;
  /** The editor's own Save was chosen in the editor (its command search has one): it writes nothing, and the editor calls the project saved. */
  onOwnSave(fn: () => void): () => void;
}

export interface HeldFile { name: string; bytes: Uint8Array }

/** A project or what an editor keeps for itself (an autosave, the backup beside an upgraded project) is no export. */
const OWN_FILES = /\.(fcproj|ecproj|json|bak|tmp)$/i;
export const isExport = (name: string): boolean => /\.[a-z0-9]+$/i.test(name) && !OWN_FILES.test(name);

export const CALL_MS = 22_000;
export const SAVE_EVENT_MS = 15_000;
export const OPEN_CONFIRM_MS = 18_000;
export const OPEN_CONFIRM_PER_MB_MS = 3_000;
export const OPEN_CONFIRM_MAX_MS = 120_000;
export const SNAPSHOT_MS = 4_000;
export const EXPORT_MS = 120_000;
export const START_MS = 60_000;
/** How often an idle, showing panel reads its project's unsaved report. */
export const WATCH_MS = 2_000;
/** While a request waits, input is sent to the canvas this often: its frame loop draws only on input. */
export const NUDGE_MS = 250;

export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 400);

export function within<T>(p: Promise<T> | T, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([Promise.resolve(p), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The bytes in whatever an editor hands back (bytes, a buffer, a base64 string, or an object holding one). */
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

/** The build's own names for its glue module and wasm (`moss-editor.json`); left out, the app's. */
export interface EditorFiles { glue: string; wasm: string }

/** Loads the editor's glue module by its path inside the download (the layer runtime's `downloads.import`). */
export type GlueLoader = (glueFile: string) => Promise<{ default(o: { module_or_path: string }): Promise<unknown>; start?: (canvasId: string) => Promise<unknown> | unknown }>;

export function glueLoaderOf(api: { readonly downloads?: Partial<Pick<DownloadsApi, "import">> }, app: MediaApp): GlueLoader | undefined {
  const downloads = api.downloads;
  if (typeof downloads?.import !== "function") return undefined;
  return async (glueFile) => (await downloads.import!(app.id, glueFile)) as unknown as Awaited<ReturnType<GlueLoader>>;
}
export const NO_LOADER = "this version of MOSS can't load a downloaded editor into a plugin's panel (it has no downloads.import)";

/** FilmCraft loads its audio worklet by a relative URL, which the plugin's page resolves against its own address (not the download's):
 *  without this the worklet never loads. Only a relative URL is rewritten, once per document. */
const shimmed = new WeakMap<object, { root: string }>();
export function installWorkletShim(base: string, proto: { addModule: (url: string | URL, options?: unknown) => Promise<void> } | undefined = (globalThis as { AudioWorklet?: { prototype: { addModule: (url: string | URL, options?: unknown) => Promise<void> } } }).AudioWorklet?.prototype, href = typeof location === "undefined" ? "http://localhost/" : location.href): void {
  if (proto === undefined || typeof proto.addModule !== "function") return;
  const root = new URL(base.endsWith("/") ? base : `${base}/`, href).href;
  const had = shimmed.get(proto);
  if (had !== undefined) {
    had.root = root;
    return;
  }
  const state = { root };
  shimmed.set(proto, state);
  const orig = proto.addModule;
  proto.addModule = function (this: unknown, url: string | URL, options?: unknown): Promise<void> {
    const s = String(url);
    const rel = !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("/");
    return orig.call(this, rel ? new URL(s, state.root).href : url, options);
  };
}

interface ProjectInfo { path?: string; name?: string; dirty?: boolean; revision?: number }

type FilmApi = {
  execute(command: string, params?: unknown): Promise<unknown>;
  commands(): Promise<unknown>;
  request(method: string, params?: unknown): Promise<unknown>;
  uiInspect(): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
  importFiles(files: File[]): Promise<{ items?: unknown; errors?: unknown; paths?: unknown }>;
  openProject(file: File): Promise<{ path?: string; missingMedia?: number }>;
  readFile(path: string): Promise<unknown>;
  files(): unknown;
};

interface Asked { names: ReadonlySet<string>; take(bytes: Uint8Array): void }

const lower = (s: string) => s.trim().toLowerCase();

export class FilmEditor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  readonly canvas: HTMLCanvasElement;
  readonly #extras: HTMLElement[];
  #starting?: Promise<void>;
  /** The project the panel opened (or saved as): the editor's path for it. */
  #bound?: string;
  /** The revision taken as the clean one (what the panel itself loaded). */
  #clean?: number;
  /** The revision the last copy was made of: once that copy is the project's file, this revision is saved, whatever the editor says. */
  #copied?: number;
  /** The project the panel saved under a name is one the editor has no file for. */
  #nameless = false;
  #reported = false;
  #asked?: Asked;
  #busy = 0;
  readonly #nudge: PointerNudge;
  #watch?: ReturnType<typeof setInterval>;
  #line: Promise<unknown> = Promise.resolve();
  #copies = 0;
  readonly #change = new Set<() => void>();
  readonly #held = new Set<(f: HeldFile) => void>();
  #theme?: EditorTheme;
  readonly #ownSave = new Set<() => void>();

  constructor(readonly app: MediaApp, protected readonly doc: Document = document, protected readonly o: { confirmMs?: number; pollMs?: number; watchMs?: number; startMs?: number; nudgeMs?: number; reload?: () => void } = {}) {
    const c = doc.createElement("canvas");
    c.id = app.canvasId;
    c.className = "media-canvas";
    c.tabIndex = 0;
    c.setAttribute("data-host", "page");
    this.canvas = c;
    this.#nudge = new PointerNudge(doc, () => doc.getElementById(app.canvasId) ?? this.canvas, o.nudgeMs ?? NUDGE_MS);
    // The elements the editor's own page has around its canvas (it removes the loading note once it runs and says why it stopped in the other).
    const loading = doc.createElement("div");
    loading.id = `${app.id}_loading`;
    loading.style.cssText = "position:absolute;inset:0;pointer-events:none;font:12px system-ui;opacity:0.6";
    loading.textContent = kitText("moss.kit.editor.loading");
    const stopped = doc.createElement("div");
    stopped.id = `${app.id}_stopped`;
    stopped.hidden = true;
    const detail = doc.createElement("p");
    detail.id = `${app.id}_stopped_detail`;
    stopped.append(detail);
    this.#extras = [loading, stopped];
    const id = app.id;
    c.addEventListener(`${id}:ready`, () => {
      this.#set("ready");
      if (this.#theme !== undefined) sendTheme(this.canvas, id, this.#theme);
    });
    c.addEventListener(`${id}:failed`, (e) => {
      this.error = String(((e as CustomEvent).detail as { error?: unknown } | undefined)?.error ?? "the editor couldn't start");
      this.#set("failed");
    });
    c.addEventListener(`${id}:dirty`, (e) => {
      this.#reported = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true;
      void this.#readDirty();
    });
    c.addEventListener(`${id}:save`, (e) => this.#onSave((e as CustomEvent).detail));
  }

  #set(s: EditorStatus): void {
    this.status = s;
    if (s === "ready") this.#startWatch();
    this.#tell();
  }

  #tell(): void {
    for (const fn of [...this.#change]) fn();
  }

  onChange(fn: () => void): () => void {
    this.#change.add(fn);
    return () => this.#change.delete(fn);
  }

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
    const ms = this.o.watchMs ?? WATCH_MS;
    if (ms <= 0 || this.#watch !== undefined) return;
    this.#watch = setInterval(() => {
      if (this.doc.hidden || this.#busy > 0 || this.status !== "ready") return;
      void this.refresh();
    }, ms);
  }

  #api(): FilmApi {
    const a = (globalThis as unknown as Record<string, FilmApi | undefined>)[this.app.id];
    if (a === undefined || typeof a.execute !== "function" || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  /** Its frame loop draws only on input, and its queries and commands are answered on a frame: while any request waits, pointer input
   *  goes to the canvas every NUDGE_MS (a resize event alone doesn't do it). */
  async #ask<T>(run: (api: FilmApi) => Promise<T> | T, ms: number, what: string): Promise<T> {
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

  execute(command: string, params: unknown = {}, ms = CALL_MS): Promise<unknown> {
    return this.#ask((a) => a.execute(command, params), ms, command);
  }

  start(base: string, load?: GlueLoader, files?: EditorFiles): Promise<void> {
    if (this.#starting !== undefined) return this.#starting;
    this.canvas.lang = editorLanguage();
    this.#set("loading");
    this.#starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        if (load === undefined) throw new Error(NO_LOADER);
        installWorkletShim(base);
        const mod = await load(files?.glue ?? this.app.glue);
        await mod.default({ module_or_path: new URL(files?.wasm ?? this.app.wasm, root).href });
        // The glue's `start(canvasId)` runs the app and resolves when it is running: the ready event is what says so.
        if (typeof mod.start !== "function") throw new Error("the editor's glue has no start()");
        void Promise.resolve(mod.start(this.app.canvasId)).catch((e: unknown) => {
          if (this.status === "ready") return;
          this.error = msg(e);
          this.#set("failed");
        });
        const deadline = Date.now() + (this.o.startMs ?? START_MS);
        while (this.status === "loading" && Date.now() < deadline) await sleep(100);
        if (this.status === "loading") {
          this.error = `${this.app.title} didn't start in ${Math.round((this.o.startMs ?? START_MS) / 1000)} s`;
          this.#set("failed");
        }
        for (const el of this.#extras) if (el.id.endsWith("_loading")) el.remove();
      } catch (e) {
        this.error = msg(e);
        this.#set("failed");
      }
    })();
    return this.#starting;
  }

  restart(afterMs = 1000): void {
    setTimeout(() => (this.o.reload ?? (() => location.reload()))(), afterMs);
  }

  async call(method: CallMethod, args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    this.#api();
    let answer: unknown;
    switch (method) {
      case "commands":
        answer = await this.#ask((a) => a.commands(), CALL_MS, "commands");
        break;
      case "inspect": {
        const what = typeof args[0] === "string" ? args[0] : "project";
        if (what === "ui") answer = await this.#ask((a) => a.uiInspect(), CALL_MS, "ui.inspect");
        else if (what === "files") answer = await this.#ask((a) => a.files(), CALL_MS, "files");
        else if (what === "sequence") answer = await this.execute("sequence.inspect", {});
        else if (what === "clips") {
          // The active sequence's tracks with how many items each holds: short, where the sequence's own dump is long.
          const seq = (await this.execute("sequence.inspect", {})) as { id?: unknown; name?: unknown; video?: unknown; audio?: unknown } | null;
          const tracks = (v: unknown) => (Array.isArray(v) ? v.map((t) => ({ name: (t as { name?: unknown } | null)?.name, items: Array.isArray((t as { items?: unknown } | null)?.items) ? ((t as { items: unknown[] }).items.length) : 0 })) : []);
          const video = tracks(seq?.video);
          answer = { sequence: seq?.id, name: seq?.name, video, audio: tracks(seq?.audio), videoItems: video.reduce((n, t) => n + t.items, 0) };
        } else if (what === "exports") {
          // What the editor lists (its own word: it lists H.264 as available and then can't encode it), short.
          const list = (await this.execute("export.formats", {})) as unknown;
          const rows = Array.isArray(list) ? list : [];
          answer = rows.map((r) => { const o = (r ?? {}) as Record<string, unknown>; return `${String(o.id)}:${String(o.extension)}${o.available === false ? ":unavailable" : ""}${o.imageSequence === true ? ":sequence" : ""}`; });
        } else if (what === "head") {
          // The first 32 bytes of a file the editor holds (hex and printable text): what a file is, without its contents.
          const b = toBytes(await this.#ask((a) => a.readFile(String(args[1] ?? "")), CALL_MS, "readFile"));
          const h = (b ?? new Uint8Array()).subarray(0, 32);
          answer = { path: args[1], size: b?.length ?? 0, hex: [...h].map((x) => x.toString(16).padStart(2, "0")).join(" "), text: [...h].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : ".")).join("") };
        } else if (what === "media") {
          // Short: each media file's own line, none of the editor's identity and proxy fields.
          const rows = await this.mediaRows();
          answer = { project: await this.#project(), media: rows };
        }
        else answer = { project: await this.execute("project.inspect", {}), media: await this.execute("media.status", {}) };
        break;
      }
      case "screenshot":
        answer = await this.#ask((a) => a.screenshot({}), CALL_MS, "screenshot");
        break;
      case "execute":
        answer = await this.execute(String(args[0]), args[1] ?? {});
        void this.refresh();
        break;
    }
    return answer;
  }

  async #project(ms = SNAPSHOT_MS): Promise<ProjectInfo> {
    const r = (await this.execute("project.inspect", {}, ms)) as Record<string, unknown> | null;
    const s = (k: string) => (typeof r?.[k] === "string" ? (r[k] as string) : undefined);
    return { ...(s("path") !== undefined ? { path: s("path")! } : {}), ...(s("name") !== undefined ? { name: s("name")! } : {}), ...(typeof r?.dirty === "boolean" ? { dirty: r.dirty } : {}), ...(typeof r?.revision === "number" ? { revision: r.revision } : {}) };
  }

  /** The unsaved report: the project's own, unless it still stands at the revision the panel took as the clean one. */
  #isDirty(p: ProjectInfo): boolean {
    const d = p.dirty ?? this.#reported;
    return d && !(this.#clean !== undefined && p.revision === this.#clean);
  }

  async #readDirty(): Promise<void> {
    try {
      const p = await this.#project();
      const now = this.#isDirty(p);
      if (now !== this.dirty) {
        this.dirty = now;
        this.#tell();
      }
    } catch {
      // Not ready, or not answering: the last report stands.
    }
  }

  async refresh(): Promise<void> {
    if (this.status !== "ready") return;
    await this.#readDirty();
  }

  async settle(): Promise<void> {
    const p = await this.#project();
    this.#clean = p.revision;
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

  open(name: string, bytes: Uint8Array, discard = false): Promise<OpenResult> {
    return this.#inLine(() => this.#open(name, bytes, discard));
  }

  async #open(name: string, bytes: Uint8Array, discard: boolean): Promise<OpenResult> {
    const title = this.app.title;
    const no = (reason: string): OpenResult => ({ opened: false, reason: `${reason}; the open project is unchanged` });
    if (this.doc.hidden) return no(`the ${title} panel isn't showing, and its editor answers only while it shows`);
    if (this.status !== "ready") return no(`${title}'s editor isn't ready`);
    let before: ProjectInfo;
    try {
      before = await this.#project();
    } catch (e) {
      return no(`${title} didn't say which project it holds, so the open couldn't be confirmed and wasn't tried (${msg(e)})`);
    }
    if (this.#isDirty(before)) {
      const was = before.name ?? before.path ?? "the open project";
      // The editor asks the person about unsaved work, and its question cannot be answered through its API: it is started again in a fresh frame.
      if (discard) return { opened: false, reason: `${title} restarts to drop the changes to ${was}`, restarting: true };
      return { opened: false, reason: `${was} has unsaved changes`, unsaved: true };
    }
    const file = new File([bytes as BlobPart], name === "" ? "Untitled.fcproj" : name.replace(/[\\/]/g, "_"));
    const total = this.o.confirmMs ?? Math.min(OPEN_CONFIRM_MAX_MS, OPEN_CONFIRM_MS + Math.ceil(bytes.length / 1_048_576) * OPEN_CONFIRM_PER_MB_MS);
    let res: { path?: string; missingMedia?: number };
    try {
      res = (await this.#ask((a) => a.openProject(file), total, "openProject")) ?? {};
    } catch (e) {
      return no(`${title} refused ${name}: ${msg(e)}`);
    }
    if (typeof res.path !== "string") return no(`${title} didn't say where it opened ${name}`);
    let after: ProjectInfo;
    try {
      after = await this.#project();
    } catch (e) {
      return no(`${title} didn't confirm ${name} as the open project (${msg(e)})`);
    }
    if (after.path !== res.path) return no(`${title} shows ${after.path ?? "no project"}, not ${name}`);
    this.#bound = res.path;
    this.#nameless = false;
    this.#clean = after.revision;
    this.name = name;
    this.dirty = this.#isDirty(after);
    this.#tell();
    return { opened: true, missingMedia: typeof res.missingMedia === "number" ? res.missingMedia : 0 };
  }

  async mediaRows(): Promise<MediaRow[]> {
    const r = await this.execute("media.status", {});
    const list = Array.isArray(r) ? r : [];
    return list.flatMap((x): MediaRow[] => {
      const o = x as Record<string, unknown> | null;
      return o !== null && typeof o === "object" && typeof o.item === "number" ? [{ item: o.item, name: typeof o.name === "string" ? o.name : "", path: typeof o.path === "string" ? o.path : "", status: typeof o.status === "string" ? o.status : "unknown" }] : [];
    });
  }

  async importMedia(name: string, bytes: Uint8Array): Promise<{ path: string; items: number[] }> {
    const file = new File([bytes as BlobPart], baseName(name));
    const r = await this.#ask((a) => a.importFiles([file]), this.o.confirmMs ?? OPEN_CONFIRM_MAX_MS, "importFiles");
    const errors = Array.isArray(r?.errors) ? (r.errors as unknown[]).map(String) : [];
    const paths = Array.isArray(r?.paths) ? (r.paths as unknown[]).filter((p): p is string => typeof p === "string") : [];
    const items = Array.isArray(r?.items) ? (r.items as unknown[]).filter((n): n is number => typeof n === "number") : [];
    if (paths[0] === undefined || (errors.length > 0 && items.length === 0)) throw new Error(`${this.app.title} didn't import ${baseName(name)}${errors.length > 0 ? `: ${errors.join("; ").slice(0, 200)}` : ""}`);
    return { path: paths[0], items };
  }

  async dropImported(items: number[]): Promise<void> {
    if (items.length > 0) await this.execute("project.delete", { items });
  }

  async relink(item: number, path: string): Promise<{ online: boolean; why?: string }> {
    try {
      await this.execute("media.relink", { item, path, relinkOthers: false });
    } catch (e) {
      return { online: false, why: msg(e) };
    }
    const rows = await this.mediaRows().catch(() => [] as MediaRow[]);
    const row = rows.find((x) => x.item === item);
    return row?.status === "online" ? { online: true } : { online: false, why: `the editor reports it ${row?.status ?? "unknown"} after linking` };
  }

  /** The project the panel opened must be the one shown: else a save would be of another project's content. */
  async #assertBound(): Promise<string> {
    const b = this.#bound;
    if (b === undefined) throw new Error(`${this.app.title} didn't confirm which project it shows, so nothing was written.`);
    let shown: ProjectInfo;
    try {
      shown = await this.#project();
    } catch {
      throw new Error(`${this.app.title} didn't say which project it is showing, so nothing was written.`);
    }
    if (shown.path !== b) throw new Error("The editor is showing a different project than the one this would save over: nothing was written.");
    return b;
  }

  /** Runs `run`, then waits for the file the editor hands over under one of `names` (its `filmcraft:save` event), else reads `readBack`. */
  async #produce(names: string[], run: () => Promise<unknown>, readBack: (answer: unknown) => string | undefined): Promise<Uint8Array> {
    let take!: (b: Uint8Array) => void;
    const got = new Promise<Uint8Array>((r) => (take = r));
    this.#asked = { names: new Set(names.map(lower)), take: (b) => take(b) };
    try {
      const answer = await run();
      const path = readBack(answer);
      const deadline = Date.now() + SAVE_EVENT_MS;
      let bytes: Uint8Array | undefined;
      while (bytes === undefined && Date.now() < deadline) {
        const early = await Promise.race([got, sleep(this.o.pollMs ?? 250).then(() => undefined)]);
        if (early !== undefined && early.length > 0) {
          bytes = early;
          break;
        }
        if (path !== undefined) {
          const b = toBytes(await this.#ask((a) => a.readFile(path), CALL_MS, "readFile").catch(() => undefined));
          if (b !== undefined && b.length > 0) bytes = b;
        }
      }
      if (bytes === undefined) throw new Error(`${this.app.title} gave no file${path !== undefined ? ` at ${path}` : ""}`);
      return bytes;
    } finally {
      this.#asked = undefined;
    }
  }

  #onSave(detail: unknown): void {
    const d = (detail ?? {}) as { name?: unknown; bytes?: unknown };
    const bytes = toBytes(d.bytes) ?? new Uint8Array();
    const asked = this.#asked;
    const name = baseName(String(d.name ?? ""));
    if (bytes.length === 0) return;
    // Only a file that was asked for is taken; an export is held for the person's Save as…; anything else (an autosave, the schema backup
    // beside an upgraded project) is dropped. Nothing is written by itself. The project's own file is the person's save also while a copy is asked for.
    if (asked !== undefined && asked.names.has(lower(String(d.name ?? "")))) asked.take(bytes);
    else if (isExport(name)) for (const fn of [...this.#held]) fn({ name, bytes });
    else if (this.dirty && this.#bound !== undefined && lower(name) === lower(baseName(this.#bound))) void this.#ownSaved();
  }

  /** The project's own file was handed over unasked: a save, if the editor calls the project saved now (an autosave doesn't). */
  async #ownSaved(): Promise<void> {
    const p = await this.#project().catch(() => undefined);
    if (p?.dirty === false) for (const fn of [...this.#ownSave]) fn();
  }

  save(): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      // A new project saved under a name has no file in the editor: it goes on being handed over as a copy.
      if (this.#nameless && (await this.#project().catch(() => undefined))?.path === undefined) return this.#copyOf(this.name ?? this.app.untitled);
      const path = await this.#assertBound();
      const name = baseName(path);
      const bytes = await this.#produce([name], () => this.execute("file.save", {}, SAVE_EVENT_MS), (a) => ((a as { path?: unknown } | null)?.path as string | undefined) ?? path);
      // The project must still be the bound one after the editor's save.
      if (this.#bound !== undefined) await this.#assertBound();
      if (!looksLike("fcproj", bytes)) throw new Error("the editor's file isn't a .fcproj project, so nothing was written");
      return { name, bytes };
    });
  }

  copy(name: string, aside?: true): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      if (this.#bound !== undefined) await this.#assertBound();
      const made = await this.#copyOf(name);
      if (aside === true) this.#copied = undefined;
      return made;
    });
  }

  async #copyOf(name: string): Promise<{ name: string; bytes: Uint8Array }> {
    const file = `${++this.#copies}-${baseName(name)}`;
    const at = `/copies/${file}`;
    const bytes = await this.#produce([file], () => this.execute("file.saveCopy", { path: at }, SAVE_EVENT_MS), (a) => ((a as { path?: unknown } | null)?.path as string | undefined) ?? at);
    if (this.#bound !== undefined) await this.#assertBound();
    if (!looksLike("fcproj", bytes)) throw new Error("the editor's file isn't a .fcproj project, so nothing was written");
    this.#copied = await this.#project().then((p) => p.revision, () => undefined);
    return { name, bytes };
  }

  exportAs(kind: ExportKind): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
      const file = `export-${++this.#copies}.${kind.ext}`;
      const at = `/exports/${file}`;
      const run = async (): Promise<unknown> => {
        if (kind.via === "command") return this.execute(kind.command!, { path: at }, SAVE_EVENT_MS);
        const started = (await this.execute("file.exportMedia", { format: kind.id, path: at, range: "entire" }, SAVE_EVENT_MS)) as { job?: unknown } | null;
        // The export is a job: waited for through the editor's own job list.
        const job = typeof started?.job === "number" ? started.job : undefined;
        const until = Date.now() + EXPORT_MS;
        while (job !== undefined && Date.now() < until) {
          const list = (await this.execute("jobs.list", {}).catch(() => null)) as { jobs?: unknown } | unknown[] | null;
          const jobs = Array.isArray(list) ? list : Array.isArray((list as { jobs?: unknown } | null)?.jobs) ? ((list as { jobs: unknown[] }).jobs) : [];
          const j = jobs.find((x) => (x as { id?: unknown } | null)?.id === job) as { finished?: unknown; status?: unknown; result?: { error?: unknown } } | undefined;
          if (j?.finished === true) {
            if (typeof j.result?.error === "string") throw new Error(`the export failed: ${j.result.error}`);
            break;
          }
          await sleep(this.o.pollMs ?? 250);
        }
        return { path: at };
      };
      const bytes = await this.#produce([file], run, (a) => ((a as { path?: unknown } | null)?.path as string | undefined) ?? at);
      return { name: file, bytes };
    });
  }

  renamed(name: string): void {
    this.name = name;
    this.#tell();
  }

  async saved(name: string): Promise<void> {
    this.name = name;
    this.#clean = this.#copied;
    this.#copied = undefined;
    await this.#readDirty();
    this.#tell();
  }

  async bindActive(): Promise<void> {
    try {
      const p = await this.#project();
      if (p.path !== undefined) this.#bound = p.path;
      this.#nameless = p.path === undefined;
    } catch {
      // The binding stays as it was.
    }
  }
}
