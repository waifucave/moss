// The photo library's editor in this frame's document: LightCraft in its "page host mode" (a canvas of ours with `data-host="page"`; its
// messages are DOM events: `lightcraft:ready`, `:failed`, `:dirty`, `:save` heard on the window in the capture phase, `:open` sent to the
// canvas) and its page API (`window.lightcraft.command(id, json)`). A module starts once per document, so the editor and its canvas live
// for the document's life. Everything the editor hands out (an export, the library's backup) arrives as a `lightcraft:save` event and is
// kept here for the caller, never downloaded. Loosely typed on purpose: it only reads what the editor answers.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { commandKey, sendTheme, type EditorTheme } from "../../../vendor/craft/host-theme";
import { LIBRARY, magicOf } from "../shared/library";
import { toBytes, type GlueLoader } from "./editor";
import { editorLanguage } from "../../../vendor/craft/language";

export type LightStatus = "idle" | "loading" | "ready" | "failed";

export interface PhotoRow { id: number; fileName: string; width?: number; height?: number; edited?: boolean; format?: string }

/** What the library panel needs of its editor (tests give a fake). */
export interface LightLike {
  readonly status: LightStatus;
  /** The editor's canvas, where it says what shows and hears what is asked of it (./quiet). */
  readonly canvas?: HTMLCanvasElement;
  readonly error?: string;
  start(base: string, load?: GlueLoader, files?: { glue: string; wasm: string; font?: string }): Promise<void>;
  setTheme?(theme: EditorTheme): void;
  attach(el: HTMLElement): void;
  /** One of the editor's own commands, answered as JSON. */
  command(id: string, params?: unknown, ms?: number): Promise<any>;
  /** The library's photos (at most `limit`) and how many it holds. */
  photos(limit: number): Promise<{ total: number; photos: PhotoRow[] }>;
  /** Adds a photo (a copy inside the library) and answers its row once the library lists it. */
  add(name: string, bytes: Uint8Array): Promise<PhotoRow>;
  /** One photo exported in a format: the file's bytes. */
  exportPhoto(id: number, ext: string): Promise<Uint8Array>;
  /** The library's backup zip, made now. */
  backup(): Promise<Uint8Array>;
  /** The name of the library folder the editor works in (`library`, or `library-restored-<ms>` after a restore). */
  activeLibrary(): Promise<string | undefined>;
  /** Whether the library the editor opened was just made (it is empty, nothing of the person's in it yet). */
  isNew(): Promise<boolean>;
  /** Runs the editor's own restore from a backup's bytes: both stand-ins armed for this one restore; the frame reloads after it. */
  restore(bytes: Uint8Array, o: { answerConfirm: boolean }): Promise<void>;
  /** `dirty` as the editor reports it: true while a change isn't yet written to its storage, false once it is. */
  onDirty(fn: (dirty: boolean) => void): () => void;
  onChange(fn: () => void): () => void;
  /** Files the editor hands out by itself (an export of its own window, a contact sheet), asked for by nobody here. */
  onFile?(fn: (file: { name: string; bytes: Uint8Array }) => void): () => void;
}

/** The editor's own restore question was answered no (or it asked for no file): nothing started. */
export class RestoreNotStarted extends Error {}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 400);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function within<T>(p: Promise<T> | T, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([Promise.resolve(p), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s`)), ms)))]).finally(() => clearTimeout(timer));
}

export const LIGHT_START_MS = 120_000;
export const COMMAND_MS = 30_000;
export const ADD_MS = 30_000;
export const EXPORT_MS = 120_000;
export const NUDGE_MS = 500;
/** How long the editor has to write what it holds to its storage before a backup is made (the backup copies the stored files). */
export const FLUSH_MS = 25_000;

// ---- the two stand-ins for a restore ----------------------------------------------------------------------------------------
// The editor's restore asks the browser's `confirm()` and then opens a file input of its own: there is no other way to hand it a
// backup. Each stand-in is armed for exactly ONE restore and passes everything else to the original function.

export interface Arm { answerConfirm: boolean; name: string; bytes: Uint8Array; confirmed: boolean }

export interface StandInOptions {
  /** How long an armed restore waits for its confirm and its picker before it is let go. */
  armedMs?: number;
  /** Hands a file input the backup (tests stand in for the browser's file objects). */
  feed?: (input: HTMLInputElement, bytes: Uint8Array, name: string) => void;
}

const feedInput = (input: HTMLInputElement, bytes: Uint8Array, name: string): void => {
  const dt = new DataTransfer();
  dt.items.add(new File([bytes as BlobPart], name, { type: "application/zip" }));
  input.files = dt.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
};

export class StandIns {
  #armed?: Arm;
  #timer?: ReturnType<typeof setTimeout>;
  readonly #confirm: (m?: string) => boolean;
  readonly #click: (this: HTMLInputElement) => void;
  /** Counts, for tests: how many confirms and clicks were answered here and how many went to the originals. */
  readonly used = { confirm: 0, pick: 0, confirmThrough: 0, clickThrough: 0 };

  constructor(readonly win: { confirm: (m?: string) => boolean }, readonly proto: { click: (this: HTMLInputElement) => void }, readonly o: StandInOptions = {}) {
    this.#confirm = win.confirm.bind(win);
    this.#click = proto.click;
    const self = this;
    win.confirm = (m?: string): boolean => self.#onConfirm(m);
    proto.click = function (this: HTMLInputElement): void {
      self.#onClick(this);
    };
  }

  get armed(): boolean {
    return this.#armed !== undefined;
  }

  /** Arms the one restore: with `answerConfirm` the editor's confirm() is answered yes here (nobody is asked), else it is the real one. */
  arm(bytes: Uint8Array, o: { answerConfirm: boolean; name?: string }): void {
    if (this.#armed !== undefined) throw new Error("a restore is already armed");
    this.#armed = { answerConfirm: o.answerConfirm, name: o.name ?? "library-backup.zip", bytes, confirmed: false };
    this.#timer = setTimeout(() => this.disarm(), this.o.armedMs ?? 30_000);
  }

  disarm(): void {
    this.#armed = undefined;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #onConfirm(m?: string): boolean {
    const a = this.#armed;
    if (a === undefined || a.confirmed) {
      this.used.confirmThrough++;
      return this.#confirm(m);
    }
    a.confirmed = true;
    if (a.answerConfirm) {
      this.used.confirm++;
      return true;
    }
    // The person's own press: the editor's question is the real one, and a no ends this restore.
    const yes = this.#confirm(m);
    if (!yes) this.disarm();
    return yes;
  }

  #onClick(el: HTMLInputElement): void {
    const a = this.#armed;
    // Only the first file input after the restore's own confirm is the restore's picker.
    if (a === undefined || !a.confirmed || el.type !== "file") {
      this.used.clickThrough++;
      this.#click.call(el);
      return;
    }
    this.disarm();
    this.used.pick++;
    (this.o.feed ?? feedInput)(el, a.bytes, a.name);
  }
}

const standIns = new WeakMap<object, StandIns>();
/** The document's one pair of stand-ins (installed on first use). */
export function standInsFor(win: { confirm: (m?: string) => boolean } = globalThis as any, proto: { click: (this: HTMLInputElement) => void } = HTMLInputElement.prototype as any, o?: StandInOptions): StandIns {
  let s = standIns.get(win);
  if (s === undefined) standIns.set(win, (s = new StandIns(win, proto, o)));
  return s;
}

// ---- relative URLs --------------------------------------------------------------------------------------------------------

const netShim = new WeakMap<object, { base: string }>();
/** The editor starts its workers and fetches its files by a relative URL, which the plugin's page resolves against its own address (not
 *  the download's): a relative `Worker` or `fetch` URL is resolved against the download's base, once per document. */
export function installNetShim(base: string, win: any = globalThis): void {
  const root = new URL(base.endsWith("/") ? base : `${base}/`, typeof location === "undefined" ? "http://localhost/" : location.href).href;
  const had = netShim.get(win);
  if (had !== undefined) {
    had.base = root;
    return;
  }
  const state = { base: root };
  netShim.set(win, state);
  const rel = (s: string) => !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("/");
  const orig = win.fetch.bind(win);
  win.fetch = (input: any, init?: any) => (typeof input === "string" && rel(input) ? orig(new URL(input, state.base).href, init) : orig(input, init));
  const Orig = win.Worker;
  if (typeof Orig === "function") {
    win.Worker = new Proxy(Orig, {
      construct(target: any, args: any[], newTarget: any): object {
        const a = typeof args[0] === "string" && rel(args[0]) ? [new URL(args[0], state.base).href, ...args.slice(1)] : args;
        return Reflect.construct(target, a, newTarget);
      },
    });
  }
}

// ---- the editor -------------------------------------------------------------------------------------------------------------

interface Saved { name: string; bytes: Uint8Array }

export class LightEditor implements LightLike {
  status: LightStatus = "idle";
  error?: string;
  readonly canvas: HTMLCanvasElement;
  #starting?: Promise<void>;
  #ready = false;
  readonly #saves: Saved[] = [];
  readonly #failed: string[] = [];
  readonly #change = new Set<() => void>();
  readonly #dirty = new Set<(d: boolean) => void>();
  readonly #files = new Set<(file: Saved) => void>();
  /** The kind of file somebody here waits for: the next of that kind the editor hands out is theirs. Any other is the person's (they pressed the
   *  editor's own Export while the backup was being made); one of no known kind is taken too, so that the one who waits can say what is wrong with it. */
  #awaited?: string;
  #pending = 0;
  #nudge?: ReturnType<typeof setInterval>;
  #loading?: HTMLElement;
  #theme?: EditorTheme;

  constructor(readonly doc: Document = document, readonly o: { startMs?: number; nudgeMs?: number; standIns?: StandIns; window?: any } = {}) {
    const c = doc.createElement("canvas");
    c.id = LIBRARY.canvasId;
    c.className = "creative-canvas";
    c.tabIndex = 0;
    c.setAttribute("data-host", "page");
    c.setAttribute("data-chrome", "none");
    c.setAttribute("data-command-key", commandKey());
    this.canvas = c;
  }

  setTheme(value: EditorTheme): void {
    this.#theme = value;
    if (this.status === "ready") sendTheme(this.canvas, LIBRARY.id, value);
  }

  get #win(): any {
    return this.o.window ?? globalThis;
  }

  onChange(fn: () => void): () => void {
    this.#change.add(fn);
    return () => this.#change.delete(fn);
  }

  onDirty(fn: (dirty: boolean) => void): () => void {
    this.#dirty.add(fn);
    return () => this.#dirty.delete(fn);
  }

  #set(s: LightStatus): void {
    this.status = s;
    for (const fn of [...this.#change]) fn();
  }

  onFile(fn: (file: { name: string; bytes: Uint8Array }) => void): () => void {
    this.#files.add(fn);
    return () => this.#files.delete(fn);
  }

  attach(el: HTMLElement): void {
    if (this.canvas.parentElement !== el) el.append(this.canvas);
    if (this.#loading === undefined) {
      // The page's own loading note: the editor looks it up by its id and removes it once it runs.
      const loading = this.doc.createElement("div");
      loading.id = "lightcraft_loading";
      loading.style.cssText = "position:absolute;inset:0;pointer-events:none";
      this.#loading = loading;
      el.append(loading);
    }
  }

  #hear(): void {
    const w = this.#win;
    const hear = (type: string, fn: (d: any) => void) => w.addEventListener(`${LIBRARY.id}:${type}`, (e: Event) => fn((e as CustomEvent).detail), true);
    hear("ready", () => {
      this.#ready = true;
    });
    hear("failed", (d) => {
      const why = String(d?.error ?? d ?? "failed").slice(0, 300);
      this.#failed.push(why);
      if (!this.#ready) {
        this.error = why;
        this.#set("failed");
      }
    });
    hear("dirty", (d) => {
      for (const fn of [...this.#dirty]) fn(d?.dirty === true);
    });
    hear("save", (d) => {
      const file = { name: String(d?.name ?? "untitled"), bytes: toBytes(d?.bytes) ?? new Uint8Array() };
      if (this.#files.size === 0 || (this.#awaited !== undefined && ["", this.#awaited].includes(magicOf(file.bytes)))) this.#saves.push(file);
      else for (const fn of [...this.#files]) fn(file);
    });
  }

  /** The editor's frame loop draws on input: while a request waits, pointer input goes to its canvas. */
  #draw(): void {
    if (this.#pending++ === 0) {
      this.#nudge = setInterval(() => {
        const c = this.doc.getElementById(LIBRARY.canvasId) ?? this.canvas;
        c.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 120, clientY: 120, pointerType: "mouse" }));
      }, this.o.nudgeMs ?? NUDGE_MS);
    }
  }

  #rest(): void {
    if (--this.#pending === 0 && this.#nudge !== undefined) {
      clearInterval(this.#nudge);
      this.#nudge = undefined;
    }
  }

  start(base: string, load?: GlueLoader, files = { glue: LIBRARY.glue, wasm: LIBRARY.wasm, font: LIBRARY.font }): Promise<void> {
    if (this.#starting !== undefined) return this.#starting;
    this.canvas.lang = editorLanguage();
    this.#set("loading");
    this.#starting = (async () => {
      this.#draw();
      try {
        if (load === undefined) throw new Error("this version of MOSS can't load a downloaded editor into a plugin's panel (it has no downloads.import)");
        const w = this.#win;
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href).href;
        installNetShim(base, w);
        if (this.o.standIns === undefined) standInsFor(w);
        this.#hear();
        const mod: any = await load(files.glue);
        let font = new Uint8Array();
        try {
          const res = await fetch(new URL(files.font ?? LIBRARY.font, root).href);
          font = res.ok ? new Uint8Array(await res.arrayBuffer()) : font;
        } catch {
          // The page's own code goes on without its extra font.
        }
        const wasm = new URL(files.wasm, root).href;
        let module: WebAssembly.Module;
        try {
          module = await within(WebAssembly.compileStreaming(fetch(wasm)), 120_000, "compileStreaming");
        } catch {
          module = await within(fetch(wasm).then((x) => x.arrayBuffer()).then((ab) => WebAssembly.compile(ab)), 120_000, "compile");
        }
        w.lightcraftModule = module;
        await within(mod.default({ module_or_path: module }), 120_000, "init");
        w.lightcraft = { command: mod.command };
        mod.start(font);
        const deadline = Date.now() + (this.o.startMs ?? LIGHT_START_MS);
        while (this.status === "loading" && !(this.#ready && typeof w.lightcraft?.command === "function") && Date.now() < deadline) await sleep(50);
        if (this.status === "loading") {
          if (this.#ready) {
            this.#loading?.remove();
            if (this.#theme) sendTheme(this.canvas, LIBRARY.id, this.#theme);
            this.#set("ready");
          } else {
            this.error = `${LIBRARY.title} didn't start in ${Math.round((this.o.startMs ?? LIGHT_START_MS) / 1000)} s`;
            this.#set("failed");
          }
        }
      } catch (e) {
        this.error = msg(e);
        this.#set("failed");
      } finally {
        this.#rest();
      }
    })();
    return this.#starting;
  }

  #api(): { command(id: string, params: string): Promise<string> | string } {
    const a = this.#win.lightcraft;
    if (a === undefined || typeof a.command !== "function" || this.status !== "ready") throw new Error(`${LIBRARY.title}'s editor isn't ready`);
    return a;
  }

  async command(id: string, params: unknown = {}, ms = COMMAND_MS): Promise<any> {
    if (this.doc.hidden) throw new Error(`the ${LIBRARY.title} panel isn't showing, and its editor answers only while it shows`);
    const api = this.#api();
    this.#draw();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const raw = await within(Promise.resolve(api.command(id, JSON.stringify(params ?? {}))), ms, id);
          return JSON.parse(raw);
        } catch (e) {
          if (attempt < 3 && /still loading/i.test(msg(e))) {
            await sleep(1500);
            continue;
          }
          throw e;
        }
      }
    } finally {
      this.#rest();
    }
  }

  async photos(limit: number): Promise<{ total: number; photos: PhotoRow[] }> {
    const r = await this.command("catalog.query", { limit });
    const list: any[] = Array.isArray(r?.photos) ? r.photos : [];
    const photos = list.filter((p) => typeof p?.id === "number").map((p) => ({ id: p.id as number, fileName: String(p.fileName ?? ""), ...(typeof p.width === "number" ? { width: p.width } : {}), ...(typeof p.height === "number" ? { height: p.height } : {}), ...(typeof p.edited === "boolean" ? { edited: p.edited } : {}), ...(typeof p.format === "string" ? { format: p.format } : {}) }));
    return { total: typeof r?.total === "number" ? r.total : photos.length, photos };
  }

  async add(name: string, bytes: Uint8Array): Promise<PhotoRow> {
    if (this.doc.hidden) throw new Error(`the ${LIBRARY.title} panel isn't showing, and its editor answers only while it shows`);
    this.#api();
    const before = new Set((await this.photos(100_000)).photos.map((p) => p.id));
    const failedBefore = this.#failed.length;
    (this.doc.getElementById(LIBRARY.canvasId) ?? this.canvas).dispatchEvent(new CustomEvent(`${LIBRARY.id}:open`, { detail: { name, bytes } }));
    this.#draw();
    try {
      const until = Date.now() + ADD_MS;
      while (Date.now() < until) {
        if (this.#failed.length > failedBefore) throw new Error(`${LIBRARY.title} didn't take ${name}: ${this.#failed[this.#failed.length - 1]}`);
        const now = (await this.photos(100_000)).photos;
        const fresh = now.find((p) => !before.has(p.id));
        if (fresh !== undefined) return fresh;
        await sleep(250);
      }
    } finally {
      this.#rest();
    }
    throw new Error(`${LIBRARY.title} didn't list ${name} within ${ADD_MS / 1000} s (it may already be in the library)`);
  }

  async #awaitSave(from: number, ms: number, what: string): Promise<Saved> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (this.#saves.length > from) return this.#saves[this.#saves.length - 1]!;
      await sleep(50);
    }
    throw new Error(`${what}: the editor handed over no file in ${Math.round(ms / 1000)} s`);
  }

  /** The next file of this kind the editor hands out is the caller's (one waits at a time: the panel asks in turn). */
  async #handed(kind: string, ask: () => Promise<unknown>, ms: number, what: string): Promise<Saved> {
    const from = this.#saves.length;
    this.#awaited = kind;
    try {
      await ask();
      const got = await this.#awaitSave(from, ms, what);
      this.#saves.splice(0, this.#saves.length);
      return got;
    } finally {
      this.#awaited = undefined;
    }
  }

  async exportPhoto(id: number, ext: string): Promise<Uint8Array> {
    return (await this.#handed(ext, () => this.command("app.export", { path: `export.${ext}`, ids: [id] }, EXPORT_MS), 15_000, "export")).bytes;
  }

  async backup(): Promise<Uint8Array> {
    // The backup copies the files the editor has stored: wait until it has written what it holds.
    const until = Date.now() + FLUSH_MS;
    for (;;) {
      const s = await this.command("web.stats", {}, 10_000);
      if (s?.saveError) throw new Error(`the editor could not save to its storage: ${String(s.saveError).slice(0, 200)}`);
      if (s?.dirty !== true && s?.flushing !== true) break;
      if (Date.now() > until) throw new Error("the editor was still writing its storage");
      await sleep(250);
    }
    const got = await this.#handed("zip", () => this.command("file.backupLibrary", {}, 30_000), 120_000, "backup");
    if (magicOf(got.bytes) !== "zip") throw new Error("the editor's backup isn't a zip file");
    return got.bytes;
  }

  async activeLibrary(): Promise<string | undefined> {
    const s = await this.command("web.stats", {}, 15_000);
    return typeof s?.library === "string" ? s.library : undefined;
  }

  async isNew(): Promise<boolean> {
    const info = await this.command("library.info", {}, 15_000);
    return info?.load?.created === true;
  }

  async restore(bytes: Uint8Array, o: { answerConfirm: boolean }): Promise<void> {
    const s = this.o.standIns ?? standInsFor(this.#win);
    const picked = s.used.pick;
    s.arm(bytes, o);
    try {
      await this.command("file.restoreLibrary", {}, 20_000);
    } catch (e) {
      s.disarm();
      throw e;
    }
    // Both stand-ins let go with no file handed over: the editor's question was answered no (the person's own press), so nothing started.
    if (!s.armed && s.used.pick === picked) throw new RestoreNotStarted("the editor did not start the restore (its question was answered no)");
    // Its question was answered but no file input came (it asks for one right after): let both stand-ins go.
    const until = Date.now() + 10_000;
    while (s.armed && Date.now() < until) await sleep(50);
    if (s.armed) {
      s.disarm();
      throw new Error("the editor asked its question but never asked for the backup file");
    }
  }
}

/** The document's one library editor (a module starts once per document). */
let one: LightEditor | undefined;
export const lightEditor = (): LightEditor => (one ??= new LightEditor());
