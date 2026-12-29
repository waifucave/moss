// One editor in this frame's document, in the editors' "page host mode": a canvas of ours (`<app>_canvas`,
// `data-host="page"`), its listeners on it before the editor's module starts, and the module loaded from the plugin's
// download through the layer runtime's `downloads.import` (`glueLoaderOf`), its wasm from `base`. A module starts once per
// document, so the canvas and the editor are kept here for the document's life and moved into whichever element shows
// them. What the editor hands over (`<app>:save`) is ours only while we asked for it; anything else is held for the
// person's Save as… and never written over the open file.
import type { DownloadsApi } from "@waifucave/moss-plugin-sdk";
import { routeSaveEvent, type SaveEvent } from "../shared/save";
import { extOf, nameKey, withExt, type OfficeApp } from "../shared/apps";
import { bind, closeCalls, DIFFERENT_DOCUMENT, describeSnapshot, isBound, isGone, judgeOpen, readSnapshot, switchCall, type Bound, type DocRef, type Snapshot } from "./identity";
import { sendTheme, type EditorTheme } from "./craft-theme";
import { editorLanguage } from "../../../vendor/craft/language";

export type EditorStatus = "idle" | "loading" | "ready" | "failed";

export interface HeldFile { name: string; bytes: Uint8Array; saveAs?: boolean }

/** What came of handing the editor a file: it shows it as a document of its own (`opened`), or why that isn't known. */
export type OpenResult = { opened: true } | { opened: false; reason: string };

/** What the panel needs of an editor (tests give a fake). */
export interface EditorLike {
  readonly app: OfficeApp;
  readonly status: EditorStatus;
  readonly error?: string;
  /** The editor's own unsaved flag, as it last said. */
  readonly dirty: boolean;
  /** The open document's name, as the panel last handed it or saved it. */
  readonly name?: string;
  /** `files`: the glue module and wasm by name, when they aren't the app's own (`OfficeApp.glue`, `wasm`): MOSS's build. */
  start(base: string, load?: GlueLoader, files?: EditorFiles): Promise<void>;
  /** MOSS's look for an editor of MOSS's build (its `theme` host message), sent now when it is ready and again after
   *  every `ready`. */
  setTheme?(theme: EditorTheme): void;
  /** Before the start, what of its own chrome the editor leaves out: `none` its title row and File tab (MOSS's toolbar stands in),
   *  `notitlebar` its title row only (the panel's bar names the file). */
  setChrome?(chrome: EditorChrome): void;
  /** Puts the canvas in `el` (the panel's stage). */
  attach(el: HTMLElement): void;
  call(method: "commands" | "docInspect" | "uiInspect" | "execute" | "request" | "screenshot", args: unknown[]): Promise<unknown>;
  /** Hands the editor a file and answers only once the editor's own list of documents shows it, as a document it didn't
   *  hold before, and as the one it shows. Until then nothing about the open document (its name) changes. */
  open(name: string, bytes: Uint8Array, discard?: boolean): Promise<OpenResult>;
  /** Takes the document the editor shows now as the one the panel's Save writes (after a Save as…, or a copy that became
   *  the document's file), going by `name` too. */
  bindActive(name: string): Promise<void>;
  /** The document's bytes in `format`, through the editor's own Save when its name already has that format (so the
   *  editor counts it as saved), else as a copy. */
  save(format: string): Promise<{ name: string; bytes: Uint8Array }>;
  /** The document's bytes in `format` as a copy named `name`: the document keeps its own file. */
  /** A copy of the shown document under `name`. With `confirm`, the shown document must first be the one Office opened. With
   *  `becomes`, the document is that file from now on: the editor counts it as saved as it stands. */
  copy(format: string, name: string, confirm?: boolean, becomes?: boolean): Promise<{ name: string; bytes: Uint8Array }>;
  /** Tells the editor the file was stored under `name` (the shared contract's `saved`). */
  saved(name: string): void;
  /** The document's file has another name now; what is open, and whether it is saved, stays as it is. */
  renamed(name: string): void;
  onChange(fn: () => void): () => void;
  /** The canvas it draws on: the Quiet strip asks for what is out of sight, and reads what shows, there. */
  readonly canvas?: HTMLCanvasElement;
  /** The active cell's format each time it changes (an editor of MOSS's build says it; others never call). */
  onFormat?(fn: (format: CellFormat) => void): () => void;
  /** A file the editor handed over that nobody asked for (its own Save, Save As or an export). */
  onHeld(fn: (file: HeldFile) => void): () => void;
}

/** The active cell's format as the editor tells it (`<app>:format`): what MOSS's toolbar shows as pressed. */
export interface CellFormat { bold?: boolean; italic?: boolean; underline?: boolean; align?: string; wrap?: boolean; font?: string; size?: number }

/** How long a Save waits for the file the editor hands over. */
export const SAVE_EVENT_MS = 15_000;
/** How long the editor's own Save may take where only its word "saved" is wanted. */
export const COUNT_SAVED_MS = 3_000;
/** The most an editor's Save or copy takes here, every step bounded: one call and its file, twice at most (a Save that
 *  falls back to a copy). The panel's own write comes after it (WRITE_MS); a bot's OfficeSave waits longer than both. */
export const EDITOR_SAVE_MAX_MS = 2 * (22_000 + 15_000);
/** An editor call's limit here: under the host half's relay limit (25 s), itself under the editors' own 30 s. */
export const CALL_MS = 22_000;
/** How long an open waits for the editor to show a small file; each MB more adds OPEN_CONFIRM_PER_MB_MS, up to
 *  OPEN_CONFIRM_MAX_MS. The host half's open relay (OPEN_RELAY_MS) is longer than the most. */
export const OPEN_CONFIRM_MS = 18_000;
export const OPEN_CONFIRM_PER_MB_MS = 3_000;
export const OPEN_CONFIRM_MAX_MS = 120_000;
/** How long the editor is given to close the document an open replaces. */
export const CLOSE_MS = 10_000;
/** How long one read of the editor's documents may take, and how often an open looks again. */
export const SNAPSHOT_MS = 4_000;
export const OPEN_POLL_MS = 250;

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

/** What of its own chrome an editor of MOSS's build leaves out (its `data-chrome`); undefined: all of it drawn. */
export type EditorChrome = "none" | "notitlebar" | undefined;

/** An editor build's files by name. */
export interface EditorFiles { glue: string; wasm: string }

export class Editor implements EditorLike {
  status: EditorStatus = "idle";
  error?: string;
  dirty = false;
  name?: string;
  readonly canvas: HTMLCanvasElement;
  #starting?: Promise<void>;
  #asked: { format: string; copy: boolean; names?: ReadonlySet<string>; take(e: SaveEvent & { bytes: Uint8Array }): void; other(): void } | undefined;
  /** The document Office opened (or saved as): what the editor must show for a Save to write its file. */
  #bound?: Bound;
  #late = false;
  #drop?: () => void;
  #copyNo = 0;
  /** The format of the file the shown document was opened from (none: a new document). */
  #file?: string;
  #binding?: Promise<void>;
  /** One Save or copy at a time: the next waits for the one before. */
  #line: Promise<unknown> = Promise.resolve();
  readonly #change = new Set<() => void>();
  readonly #held = new Set<(f: HeldFile) => void>();
  readonly #format = new Set<(f: CellFormat) => void>();
  /** The active cell's format last told. */
  format: CellFormat | undefined;
  #theme?: EditorTheme;

  constructor(readonly app: OfficeApp, private readonly doc: Document = document, private readonly o: { confirmMs?: number; pollMs?: number } = {}) {
    const c = doc.createElement("canvas");
    c.id = `${app.id}_canvas`;
    c.setAttribute("data-host", "page");
    c.className = "office-canvas";
    c.tabIndex = 0;
    const id = app.id;
    c.addEventListener(`${id}:ready`, () => {
      this.#set("ready");
      this.#sendTheme();
    });
    c.addEventListener(`${id}:failed`, (e) => {
      this.error = String(((e as CustomEvent).detail as { error?: unknown } | undefined)?.error ?? "the editor couldn't start");
      this.#set("failed");
    });
    c.addEventListener(`${id}:dirty`, (e) => {
      this.dirty = ((e as CustomEvent).detail as { dirty?: unknown } | undefined)?.dirty === true;
      if (this.dirty) this.#changedSince = true;
      this.#heard++;
      this.#tell();
    });
    c.addEventListener(`${id}:save`, (e) => this.#onSave((e as CustomEvent).detail));
    c.addEventListener(`${id}:format`, (e) => {
      const d = (e as CustomEvent).detail;
      if (d === null || typeof d !== "object") return;
      this.format = d as CellFormat;
      for (const fn of [...this.#format]) fn(this.format);
    });
    this.canvas = c;
  }

  setTheme(theme: EditorTheme): void {
    this.#theme = theme;
    if (this.status === "ready") this.#sendTheme();
  }

  #sendTheme(): void {
    const t = this.#theme;
    if (t === undefined) return;
    sendTheme(this.canvas, this.app.id, t);
  }

  setChrome(chrome: EditorChrome): void {
    if (chrome !== undefined) this.canvas.setAttribute("data-chrome", chrome);
    else this.canvas.removeAttribute("data-chrome");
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

  onFormat(fn: (format: CellFormat) => void): () => void {
    this.#format.add(fn);
    if (this.format !== undefined) fn(this.format);
    return () => this.#format.delete(fn);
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
    if (this.#drop !== undefined) return this.#drop();
    const asked = this.#asked;
    // While we wait for our own Save or copy, a file in the format asked is ours; anything else (an export the person
    // or a bot made meanwhile, a new deck's own format) is held for the person's Save as…, as any other is. A Save of
    // another document than the one Office opened is neither: the Save is stopped (see `save`).
    const route = routeSaveEvent(e, asked);
    if (asked !== undefined && route === "use") {
      asked.take(e);
      return;
    }
    if (asked !== undefined && route === "other") {
      asked.other();
      return;
    }
    // The file of a save of ours that was given up waiting for: a copy was written in its place.
    if (this.#late && asked === undefined) {
      this.#late = false;
      return;
    }
    for (const fn of [...this.#held]) fn({ name: e.name, bytes: e.bytes, ...(e.saveAs !== undefined ? { saveAs: e.saveAs } : {}) });
  }

  attach(el: HTMLElement): void {
    if (this.canvas.parentElement !== el) el.append(this.canvas);
  }

  start(base: string, load?: GlueLoader, files?: EditorFiles): Promise<void> {
    if (this.#starting !== undefined) return this.#starting;
    this.canvas.lang = editorLanguage();
    this.#set("loading");
    this.#starting = (async () => {
      try {
        const root = new URL(base.endsWith("/") ? base : `${base}/`, location.href);
        const wasm = new URL(files?.wasm ?? this.app.wasm, root).href;
        if (load === undefined) throw new Error(NO_LOADER);
        const mod = await load(files?.glue ?? this.app.glue);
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
    const answer = await within(fn.apply(api, args), CALL_MS, `${this.app.title}: ${method}`);
    // A bot's file or window command (File > New, a close, a switch) may change which document is shown, and an editor says
    // so by its list, not always by a `dirty` event: the panel's unsaved state follows the shown document.
    if ((method === "execute" || method === "request") && typeof args[0] === "string" && /^(file|window|view)\./.test(args[0])) void this.#snapshot().catch(() => undefined);
    return answer;
  }

  /** One call into the editor's page API, bounded. */
  #askWithin(method: "execute" | "request" | "docInspect" | "uiInspect", args: unknown[], ms: number): Promise<unknown> {
    const api = this.#api();
    const fn = api[method] as (...a: unknown[]) => Promise<unknown>;
    return within(fn.apply(api, args), Math.max(500, ms), `${this.app.title}: ${method}`);
  }

  /** Whether the editor said "changed" since it last handed its file over: that change is in no file yet. */
  #changedSince = false;
  /** How many times the editor said by an event whether the shown document is changed. */
  #heard = 0;

  async #snapshot(ms = SNAPSHOT_MS): Promise<Snapshot> {
    for (let again = 2; ; again--) {
      const heard = this.#heard;
      const s = await readSnapshot(this.app.id, (method, args) => this.#askWithin(method, args, ms));
      // An event that came while the answer was on its way is the newer word: a change the person made just then would read as saved, and
      // the editor says "changed" once only. So it is asked again.
      if (heard === this.#heard) this.#syncDirty(s);
      if (heard === this.#heard || again === 0) return s;
    }
  }

  /** The panel's unsaved state is the shown document's, as the editor's own list says it: a `dirty` event only says the last
   *  change, and an editor that replaced or switched documents (an open, a close, a new one) may not say a clean one is shown. */
  #syncDirty(s: Snapshot): void {
    const d = s.active?.dirty;
    if (typeof d === "boolean" && d !== this.dirty) {
      this.dirty = d;
      this.#tell();
    }
  }

  open(name: string, bytes: Uint8Array, discard = false): Promise<OpenResult> {
    return this.#inLine(() => this.#open(name, bytes, discard));
  }

  /** The editor takes a file by an event that answers nothing, and may put the document BESIDE the one shown, so the open
   *  is known only from the editor's own list of documents: a document it didn't hold before, called `name`, that it
   *  shows (made the shown one by the editor's own switch where it is beside). Anything less is no open. */
  async #open(name: string, bytes: Uint8Array, discard: boolean): Promise<OpenResult> {
    const title = this.app.title;
    let closed: string | undefined;
    const no = (reason: string): OpenResult => ({ opened: false, reason: `${reason}; ${closed === undefined ? "the open document is unchanged" : `${closed} was closed in the editor first (its file on disk is as it was last saved), and the panel's file name and where it saves are unchanged`}` });
    if (this.doc.hidden) return no(`the ${title} panel isn't showing, and its editor answers only while it shows`);
    if (this.status !== "ready") return no(`${title}'s editor isn't ready`);
    const total = this.o.confirmMs ?? Math.min(OPEN_CONFIRM_MAX_MS, OPEN_CONFIRM_MS + Math.ceil(bytes.length / 1_048_576) * OPEN_CONFIRM_PER_MB_MS);
    const deadline = Date.now() + total;
    const left = () => Math.min(SNAPSHOT_MS, deadline - Date.now());
    let before: Snapshot;
    try {
      before = await this.#snapshot(left()).catch(async (e: unknown) => {
        // WordCraft starts with nothing open, and then its list is a refusal: the panel makes a blank document a moment later, and a
        // file that is only looked at comes before any is there. The file takes the blank one's place.
        if (this.app.id !== "wordcraft" || this.#bound !== undefined) throw e;
        await this.#blank();
        return this.#snapshot(left());
      });
    } catch (e) {
      return no(`${title} didn't say which documents it holds, so the open couldn't be confirmed and wasn't tried (${msg(e)})`);
    }
    // The document Office opened before, if the editor still holds it: the one this open replaces.
    const prev = this.#bound;
    // (Where the editor gives ids, the document with the bound id; DeckCraft has none, and can close only the one it shows.)
    const replaced = prev === undefined ? undefined : prev.key !== undefined ? before.docs.find((d) => d.key === prev.key) : isBound(prev, before.active) ? before.active : undefined;
    // WordCraft puts a file it is handed in the place of a blank document nobody has used, and otherwise doesn't show it
    // (a second open beside the first never appeared), so the document Office opened is closed first, by the editor's own
    // close (which refuses unsaved work unless the open was asked to discard it), and a blank one made for the file to take.
    // DeckCraft is the same, except that its close never asks (so only a clean document, or one the open discards, is closed)
    // and that a close it won't do leaves the open to go on: it shows the second one beside the first.
    if (replaced !== undefined && (this.app.id === "wordcraft" || this.app.id === "deckcraft")) {
      const strict = this.app.id === "wordcraft";
      const was = replaced.title ?? replaced.path ?? "the open document";
      if (!strict && replaced.dirty === true && !discard) {
        this.#keep(`${was} has unsaved changes, so it was left open in ${title} beside ${name}`);
      } else {
        const done = await this.#close(replaced, discard);
        let now: Snapshot | undefined;
        try {
          now = await this.#snapshot(left());
        } catch {
          now = undefined;
        }
        // Still there, or the close failed and the list can't say: the document is taken to be there.
        const there = now === undefined ? done.threw !== undefined : !isGone(replaced, before, now);
        if (there && strict) return no(`${title} didn't close ${was} to make room (${(done.threw ?? done.answer).replace(/\s+/g, " ").slice(0, 160)}), so ${name} wasn't opened`);
        if (there) {
          this.#keep(`${title} didn't close ${was} (${(done.threw ?? done.answer).replace(/\s+/g, " ").slice(0, 160)}), so it is left open beside ${name}`);
        } else {
          closed = was;
          // A list that can't be read after the close is an editor with nothing open.
          before = now ?? { docs: [], via: "after the close" };
          if (before.docs.length === 0) {
            await this.#blank();
            try {
              before = await this.#snapshot(left());
            } catch {
              // The blank one is read as the file lands in it.
            }
          }
        }
      }
    }
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:open`, { detail: { name, bytes } }));
    let after: Snapshot | undefined;
    let why = "";
    let switches = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? OPEN_POLL_MS));
      try {
        after = await this.#snapshot(left());
        const j = judgeOpen(before, after, name);
        if ("confirmed" in j) {
          this.#bound = bind(j.confirmed, name);
          this.#binding = undefined;
          this.name = name;
          this.#file = extOf(name);
          this.#tell();
          // GridCraft shows a second workbook in a window of its own and keeps the first: the replaced one is closed now, by
          // its own window, the shown one staying as it is.
          if (replaced !== undefined && this.app.id === "gridcraft" && replaced.key !== j.confirmed.key) await this.#closeBeside(replaced, j.confirmed, before, discard, name);
          return { opened: true };
        }
        if ("hidden" in j && switches < 3) {
          switches++;
          const call = switchCall(this.app.id, j.hidden);
          if (call !== undefined) await this.#askWithin(call.method, call.args, left());
        }
      } catch (e) {
        why = msg(e);
      }
    }
    return no(`${title} didn't show ${name} as a new open document within ${Math.round(total / 1000)} s, so it wasn't opened (before: ${describeSnapshot(before)}; after: ${describeSnapshot(after)}${why !== "" ? `; ${why}` : ""})`);
  }

  /** Has the editor make a blank document, for a file to take the place of. */
  async #blank(): Promise<void> {
    await this.#askWithin("execute", ["file.new", {}], CLOSE_MS).catch(() => this.#askWithin("request", ["file.new", {}], CLOSE_MS)).catch(() => undefined);
  }

  /** Closes `d` by the editor's own close, trying its calls in turn; says what it threw or answered (a refusal reads as either). */
  async #close(d: DocRef, force: boolean): Promise<{ threw?: string; answer: string }> {
    let threw: string | undefined;
    let answer = "";
    for (const c of closeCalls(this.app.id, d, force)) {
      try {
        answer = JSON.stringify(await this.#askWithin(c.method, c.args, CLOSE_MS)) ?? "";
        threw = undefined;
        break;
      } catch (e) {
        threw = msg(e);
      }
    }
    return { ...(threw !== undefined ? { threw } : {}), answer };
  }

  /** A document the editor was left holding that Office meant to close: said in the console, and the open goes on. */
  #keep(why: string): void {
    console.warn(`[office] ${why}`);
  }

  /** After GridCraft shows the new workbook: closes the one Office had open (forced only when the open discards unsaved work,
   *  and never asked of the editor when it has some and the open doesn't), and makes the new one the shown one again if the
   *  close moved the editor off it. A close the editor won't do leaves both open, the new one shown. */
  async #closeBeside(old: DocRef, shown: DocRef, before: Snapshot, discard: boolean, name: string): Promise<void> {
    const was = old.title ?? old.path ?? "the open document";
    if (old.dirty === true && !discard) return this.#keep(`${was} has unsaved changes, so it was left open in ${this.app.title} beside ${name}`);
    try {
      const done = await this.#close(old, discard);
      const now = await this.#snapshot();
      if (!isGone(old, before, now)) this.#keep(`${this.app.title} didn't close ${was} (${(done.threw ?? done.answer).replace(/\s+/g, " ").slice(0, 160)}), so it is left open beside ${name}`);
      if (now.active === undefined || now.active.key !== shown.key) {
        const call = switchCall(this.app.id, shown);
        if (call !== undefined) await this.#askWithin(call.method, call.args, SNAPSHOT_MS);
        await this.#snapshot();
      }
    } catch (e) {
      this.#keep(`${was} was left open in ${this.app.title} beside ${name} (${msg(e)})`);
    }
  }

  renamed(name: string): void {
    this.name = name;
    this.#bound?.names.add(nameKey(name));
    this.#tell();
  }

  saved(name: string): void {
    this.name = name;
    this.#bound?.names.add(nameKey(name));
    this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:saved`, { detail: { name } }));
    // What was written is what the editor handed over: a change made while it was being written is still to be saved.
    this.dirty = this.#changedSince;
    this.#tell();
  }

  bindActive(name: string): Promise<void> {
    const run = (async () => {
      try {
        const s = await this.#snapshot();
        this.#bound = bind(s.active, name);
      } catch {
        // The editor didn't say: the document stays bound as it was, now going by this name too.
        this.#bound?.names.add(nameKey(name));
      }
    })();
    this.#binding = run;
    return run;
  }

  /** The shown document must be the one Office opened: else the editor's save would be of another file's content. */
  async #assertBound(): Promise<void> {
    await this.#binding;
    const b = this.#bound;
    if (b === undefined) throw new Error(`${this.app.title} didn't confirm which document it shows, so nothing was written.`);
    let shown: Snapshot;
    try {
      shown = await this.#snapshot();
    } catch {
      throw new Error(`${this.app.title} didn't say which document it is showing, so nothing was written.`);
    }
    if (!isBound(b, shown.active)) throw new Error(DIFFERENT_DOCUMENT);
  }

  /** Runs `act` while waiting for the file it makes the editor hand over in `format`. With `names` (a Save of the open
   *  file), a file that names another document comes back as `{ other: true }`. */
  async #handed(format: string, copy: boolean, act: () => Promise<unknown>, names?: ReadonlySet<string>): Promise<{ name: string; bytes: Uint8Array } | { other: true } | undefined> {
    let take!: (e: { name: string; bytes: Uint8Array }) => void;
    let other!: () => void;
    const got = new Promise<{ name: string; bytes: Uint8Array } | { other: true }>((r) => {
      take = r;
      other = () => r({ other: true });
    });
    this.#late = false;
    this.#asked = { format, copy, ...(names !== undefined ? { names } : {}), take: (e) => { this.#changedSince = false; take({ name: e.name, bytes: e.bytes }); }, other };
    this.#changedSince = false;
    try {
      const answer = await act();
      const direct = bytesOfAnswer(answer);
      if (direct !== undefined) return { name: this.name ?? `${this.app.untitled}.${format}`, bytes: direct };
      return await within(got, SAVE_EVENT_MS, `${this.app.title}: the saved file`);
    } catch {
      this.#late = true;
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
      // The one document Office opened must be the one shown, and the file the editor hands over must be named for it:
      // a mismatch stops the Save here (it never falls through to a copy of whatever the editor shows).
      await this.#assertBound();
      // A document the editor opened from a file of this format is handed over by the editor's own Save, and counts as saved there.
      // A new one, or one opened in another format, the editor would hand over under a name of its own: a copy is written.
      const own = this.#file === format && this.name !== undefined && this.name.toLowerCase().endsWith(`.${format}`);
      if (!own) await this.#countAsSaved();
      if (own) {
        const names = new Set([...(this.#bound?.names ?? []), nameKey(this.name!)]);
        const r = await this.#handed(format, false, () => this.call("execute", ["file.save", {}]), names);
        if (r !== undefined && "other" in r) throw new Error(DIFFERENT_DOCUMENT);
        if (r !== undefined) return r;
        // The Save handed nothing over in time: a copy is made instead, of the document confirmed again here.
        await this.#assertBound();
      }
      return this.#copy(format, withExt(this.name ?? this.app.untitled, format));
    });
  }

  /** The editor's own Save, its file dropped: the editor then calls the document as it stands saved, and says so at the next change.
   *  For a document it has no file of this format for, whose bytes come as a copy, which alone leaves it calling the document
   *  changed for good. The panel keeps it unsaved until its own write is done. */
  async #countAsSaved(): Promise<void> {
    if (!this.dirty) return;
    let took!: () => void;
    const got = new Promise<void>((r) => (took = r));
    this.#drop = took;
    try {
      await this.call("execute", ["file.save", {}]);
      await within(got, COUNT_SAVED_MS, "the editor's own save");
    } catch {
      // It says "changed" once too often, then: nothing is lost by it.
    } finally {
      this.#drop = undefined;
    }
  }

  copy(format: string, name: string, confirm = false, becomes = false): Promise<{ name: string; bytes: Uint8Array }> {
    return this.#inLine(async () => {
      if (becomes) await this.#countAsSaved();
      // A copy under the open document's own name may be written over its file: the shown document must be that one.
      if (confirm || this.#bound?.names.has(nameKey(name))) await this.#assertBound();
      return this.#copy(format, name);
    });
  }

  async #copy(format: string, name: string): Promise<{ name: string; bytes: Uint8Array }> {
    this.#api();
    const r = this.app.id === "wordcraft"
      // Its copy may not go by the open document's name, and the file is written under `name` here: a name of ours for the handover.
      ? await this.#handed(format, true, () => this.call("execute", ["file.saveAs", { path: `MOSS copy ${++this.#copyNo}.${format}`, copy: true }]))
      : await this.#handed(format, true, () => this.call("execute", ["file.saveBytes", { format }]));
    if (r === undefined || "other" in r) throw new Error(`${this.app.title}'s editor didn't hand over a .${format} file`);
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

export { bundledBase, findBundled, type Bundled, type BundledManifest } from "../../../vendor/craft/bundle";

/** The editors of this document, one per app, for the document's life (a module starts once per document). */
const editors = new Map<string, Editor>();
export function editorFor(app: OfficeApp): Editor {
  let e = editors.get(app.id);
  if (e === undefined) editors.set(app.id, (e = new Editor(app)));
  return e;
}
