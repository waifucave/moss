// One editor in this frame's document, in the editors' "page host mode": a canvas of ours (`<app>_canvas`,
// `data-host="page"`), its listeners on it before the editor's module starts, and the module loaded from the plugin's
// download through the layer runtime's `downloads.import` (`glueLoaderOf`), its wasm from `base`. A module starts once per
// document, so the canvas and the editor are kept here for the document's life and moved into whichever element shows
// them. What the editor hands over (`<app>:save`) is ours only while we asked for it; anything else is held for the
// person's Save as… and never written over the open file.
import type { DownloadsApi } from "@waifucave/moss-plugin-sdk";
import { routeSaveEvent, type SaveEvent } from "../shared/save";
import { withExt, type OfficeApp } from "../shared/apps";

export type EditorStatus = "idle" | "loading" | "ready" | "failed";

export interface HeldFile { name: string; bytes: Uint8Array; saveAs?: boolean }

/** What the panel needs of an editor (tests give a fake). */
export interface EditorLike {
  readonly app: OfficeApp;
  readonly status: EditorStatus;
  readonly error?: string;
  /** The editor's own unsaved flag, as it last said. */
  readonly dirty: boolean;
  /** The open document's name, as the panel last handed it or saved it. */
  readonly name?: string;
  start(base: string, load?: GlueLoader): Promise<void>;
  /** Puts the canvas in `el` (the panel's stage). */
  attach(el: HTMLElement): void;
  call(method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot", args: unknown[]): Promise<unknown>;
  open(name: string, bytes: Uint8Array): void;
  /** The document's bytes in `format`, through the editor's own Save when its name already has that format (so the
   *  editor counts it as saved), else as a copy. */
  save(format: string): Promise<{ name: string; bytes: Uint8Array }>;
  /** The document's bytes in `format` as a copy named `name`: the document keeps its own file. */
  copy(format: string, name: string): Promise<{ name: string; bytes: Uint8Array }>;
  /** Tells the editor the file was stored under `name` (the shared contract's `saved`). */
  saved(name: string): void;
  onChange(fn: () => void): () => void;
  /** A file the editor handed over that nobody asked for (its own Save, Save As or an export). */
  onHeld(fn: (file: HeldFile) => void): () => void;
}

/** How long a Save waits for the file the editor hands over. */
export const SAVE_EVENT_MS = 15_000;
/** The most an editor's Save or copy takes here, every step bounded: one call and its file, twice at most (a Save that
 *  falls back to a copy). The panel's own write comes after it (WRITE_MS); a bot's OfficeSave waits longer than both. */
export const EDITOR_SAVE_MAX_MS = 2 * (22_000 + 15_000);
/** An editor call's limit here: under the host half's relay limit (25 s), itself under the editors' own 30 s. */
export const CALL_MS = 22_000;

type CraftApi = {
  request(method: string, params?: unknown): Promise<unknown>;
  execute(command: string, params?: unknown): Promise<unknown>;
  commands(): Promise<unknown>;
  docInspect(params?: unknown): Promise<unknown>;
  uiInspect(params?: unknown): Promise<unknown>;
  screenshot(params?: unknown): Promise<unknown>;
};

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 400);

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}

/** The bytes in an answer that carries them as base64 (`file.saveBytes`'s), whatever the field is called. */
export function bytesOfAnswer(r: unknown): Uint8Array | undefined {
  const v = r as Record<string, unknown> | null | undefined;
  const b64 = typeof r === "string" ? r : typeof v?.base64 === "string" ? v.base64 : typeof v?.data === "string" ? v.data : typeof v?.bytes === "string" ? v.bytes : undefined;
  if (b64 === undefined || b64 === "") return undefined;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

export class Editor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  readonly canvas: HTMLCanvasElement;
  #starting?: Promise<void>;
  #asked: { format: string; copy: boolean; take(e: SaveEvent & { bytes: Uint8Array }): void } | undefined;
  /** One Save or copy at a time: the next waits for the one before. */
  #line: Promise<unknown> = Promise.resolve();
  readonly #change = new Set<() => void>();
  readonly #held = new Set<(f: HeldFile) => void>();

  constructor(readonly app: OfficeApp, private readonly doc: Document = document) {
    const c = doc.createElement("canvas");
    c.id = `${app.id}_canvas`;
    c.setAttribute("data-host", "page");
    c.className = "office-canvas";
    c.tabIndex = 0;
    const id = app.id;
    c.addEventListener(`${id}:ready`, () => this.#set("ready"));
    c.addEventListener(`${id}:failed`, (e) => {
      this.error = String(((e as CustomEvent).detail as { error?: unknown } | undefined)?.error ?? "the editor couldn't start");
      this.#set("failed");
    });
    c.addEventListener(`${id}:dirty`, (e) => {
      this.dirty = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true;
      this.#tell();
    });
    c.addEventListener(`${id}:save`, (e) => this.#onSave((e as CustomEvent).detail));
    this.canvas = c;
  }

  #set(s: EditorStatus): void {
    this.status = s;
    this.#tell();
  }

  #tell(): void {
    for (const fn of [...this.#change]) fn();
  }

  onChange(fn: () => void): () => void {
    this.#change.add(fn);
    return () => this.#change.delete(fn);
  }

  onHeld(fn: (file: HeldFile) => void): () => void {
    this.#held.add(fn);
    return () => this.#held.delete(fn);
  }

  #onSave(detail: unknown): void {
    const d = (detail ?? {}) as { name?: unknown; bytes?: unknown; saveAs?: unknown };
    const raw = d.bytes;
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw instanceof Uint8Array ? raw : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array();
    const e: SaveEvent & { bytes: Uint8Array } = { name: String(d.name ?? "untitled"), size: bytes.length, bytes, ...(typeof d.saveAs === "boolean" ? { saveAs: d.saveAs } : {}) };
    const asked = this.#asked;
    // While we wait for our own Save or copy, a file in the format asked is ours; anything else (an export the person
    // or a bot made meanwhile, a new deck's own format) is held for the person's Save as…, as any other is.
    if (asked !== undefined && routeSaveEvent(e, asked) === "use") {
      asked.take(e);
      return;
    }
    for (const fn of [...this.#held]) fn({ name: e.name, bytes: e.bytes, ...(e.saveAs !== undefined ? { saveAs: e.saveAs } : {}) });
  }

  attach(el: HTMLElement): void {
    if (this.canvas.parentElement !== el) el.append(this.canvas);
  }

  start(base: string, load?: GlueLoader): Promise<void> {
    if (this.#starting !== undefined) return this.#starting;
    this.#set("loading");
    this.#starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        const wasm = new URL(this.app.wasm, root).href;
        if (load === undefined) throw new Error(NO_LOADER);
        const mod = await load(this.app.glue);
        await mod.default({ module_or_path: wasm });
        // Ready arrives while init runs; one that never comes is said after a while.
        const deadline = Date.now() + 120_000;
        while (this.status === "loading" && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
        if (this.status === "loading") {
          this.error = "the editor didn't start in 2 minutes";
          this.#set("failed");
        }
      } catch (e) {
        this.error = msg(e);
        this.#set("failed");
      }
    })();
    return this.#starting;
  }

  #api(): CraftApi {
    const a = (globalThis as unknown as Record<string, CraftApi | undefined>)[this.app.id];
    if (a === undefined || this.status !== "ready") throw new Error(`${this.app.title}'s editor isn't ready`);
    return a;
  }

  async call(method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot", args: unknown[]): Promise<unknown> {
    if (this.doc.hidden) throw new Error(`the ${this.app.title} panel isn't showing, and its editor answers only while it shows`);
    const api = this.#api();
    const fn = api[method] as (...a: unknown[]) => Promise<unknown>;
    return within(fn.apply(api, args), CALL_MS, `${this.app.title}: ${method}`);
  }

  open(name: string, bytes: Uint8Array): void {
    this.name = name;
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:open`, { detail: { name, bytes } }));
    this.#tell();
  }

  saved(name: string): void {
    this.name = name;
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:saved`, { detail: { name } }));
    this.#tell();
  }

  /** Runs `act` while waiting for the file it makes the editor hand over in `format`. */
  async #handed(format: string, copy: boolean, act: () => Promise<unknown>): Promise<{ name: string; bytes: Uint8Array } | undefined> {
    let take!: (e: { name: string; bytes: Uint8Array }) => void;
    const got = new Promise<{ name: string; bytes: Uint8Array }>((r) => (take = r));
    this.#asked = { format, copy, take: (e) => take({ name: e.name, bytes: e.bytes }) };
    try {
      const answer = await act();
      const direct = bytesOfAnswer(answer);
      if (direct !== undefined) return { name: this.name ?? `${this.app.untitled}.${format}`, bytes: direct };
      return await within(got, SAVE_EVENT_MS, `${this.app.title}: the saved file`);
    } catch {
      return undefined;
    } finally {
      this.#asked = undefined;
    }
  }

  /** Runs `job` after the Save or copy before it. */
  #inLine<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#line.then(job, job);
    this.#line = run.catch(() => undefined);
    return run;
  }

  save(format: string): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      this.#api();
      const own = this.name !== undefined && this.name.toLowerCase().endsWith(`.${format}`);
      if (own) {
        const r = await this.#handed(format, false, () => this.call("execute", ["file.save", {}]));
        if (r !== undefined) return r;
      }
      return this.#copy(format, withExt(this.name ?? this.app.untitled, format));
    });
  }

  copy(format: string, name: string): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(() => this.#copy(format, name));
  }

  async #copy(format: string, name: string): Promise<{ name: string; bytes: Uint8Array }> {
    this.#api();
    const r = this.app.id === "wordcraft"
      ? await this.#handed(format, true, () => this.call("execute", ["file.saveAs", { path: name, copy: true }]))
      : await this.#handed(format, true, () => this.call("execute", ["file.saveBytes", { format }]));
    if (r === undefined) throw new Error(`${this.app.title}'s editor didn't hand over a .${format} file`);
    return { name, bytes: r.bytes };
  }
}

/** Loads the editor's glue module, a file of the plugin's own ready download, by its path inside it: the layer
 *  runtime's `downloads.import` (a built plugin client may not load a module by URL itself). */
export type GlueLoader = (glueFile: string) => Promise<{ default(o: { module_or_path: string }): Promise<unknown> }>;

/** The loader for `app` from a component's plugin API, or undefined on a MOSS whose runtime has no `downloads.import`. */
export function glueLoaderOf(api: { readonly downloads?: Partial<Pick<DownloadsApi, "import">> }, app: OfficeApp): GlueLoader | undefined {
  const downloads = api.downloads;
  if (typeof downloads?.import !== "function") return undefined;
  return async (glueFile) => (await downloads.import!(app.id, glueFile)) as unknown as Awaited<ReturnType<GlueLoader>>;
}
export const NO_LOADER = "this version of MOSS can't load a downloaded editor into a plugin's panel (it has no downloads.import)";

/** The editors of this document, one per app, for the document's life (a module starts once per document). */
const editors = new Map<string, Editor>();
export function editorFor(app: OfficeApp): Editor {
  let e = editors.get(app.id);
  if (e === undefined) editors.set(app.id, (e = new Editor(app)));
  return e;
}
