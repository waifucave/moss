// Fake editors (their page API and canvas events, as the real ones behave at the points that matter), a disk, and a world:
// the real editor classes, PanelController, Frames and tools joined by a fake channel.
import { acceptChannels, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakePiecedWrites, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { FigEditor, PdfEditor, PhotoEditor, VectorEditor, type BaseEditor } from "../client/editor";
import { Frames } from "../host/frames";
import { heldBy, servePanel } from "../host/index";
import { Photo, type Runner } from "../host/photo";
import { KeptCopies } from "../../office/host/kept-store";
import { runTool, type ToolDeps } from "../host/tools";
import { appById, type AppId, type CreativeApp } from "../shared/apps";

const enc = new TextEncoder();
const dec = new TextDecoder();
export const pdfFile = (text: string) => enc.encode(`%PDF-1.4\n${text}`);
export const svgFile = (text: string) => enc.encode(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">${text}</svg>`);
export const rawFile = (text: string) => enc.encode(text);
/** A .figcraft or a .fig as the editor writes them: a ZIP archive (its first bytes), here holding the text. */
export const zipFile = (text: string) => enc.encode(`PK\x03\x04${text}`);
/** A picture or a .psd by its beginning, holding the text. */
export const photoFile = (format: string, text: string): Uint8Array => {
  const start: Record<string, number[]> = { png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], jpg: [0xff, 0xd8, 0xff, 0xe0], jpeg: [0xff, 0xd8, 0xff, 0xe0], psd: [0x38, 0x42, 0x50, 0x53, 0, 1] };
  return Uint8Array.from([...(start[format] ?? []), ...enc.encode(text)]);
};
export const textOf = (b: Uint8Array | undefined): string | undefined => (b === undefined ? undefined : dec.decode(b));
/** The content a fake keeps of a file: whatever follows the magic or the svg tag. */
export const contentOf = (b: Uint8Array): string => dec.decode(b).replace(/^PK\x03\x04/, "").replace(/^%PDF-1\.4\n/, "").replace(/^<\?xml[^>]*\?><svg[^>]*>/, "").replace(/<\/svg>$/, "");

interface Doc { id: number; title: string; content: string; dirty: boolean }
export type Mode = "shown" | "ignore";

abstract class FakeBase {
  docs: Doc[] = [];
  active = 0;
  mode: Mode = "shown";
  /** A close the editor refuses, whatever the document holds. */
  refuseClose = false;
  openDelay = 2;
  #next = 1;
  constructor(readonly app: CreativeApp, readonly canvas: HTMLCanvasElement) {}
  add(title: string, content: string): Doc {
    const d = { id: this.#next++, title, content, dirty: false };
    this.docs.push(d);
    this.active = d.id;
    return d;
  }
  get shown(): Doc | undefined { return this.docs.find((d) => d.id === this.active); }
  edit(text: string): void {
    const d = this.shown!;
    d.content += text;
    d.dirty = true;
  }
  protected removeShown(): void {
    this.docs = this.docs.filter((d) => d.id !== this.active);
    this.active = this.docs.length > 0 ? this.docs[this.docs.length - 1]!.id : 0;
  }
  protected landed(name: string, bytes: Uint8Array): void {
    if (this.mode === "ignore") return;
    setTimeout(() => this.add(name, contentOf(bytes)), this.openDelay);
  }
}

export class FakeVector extends FakeBase {
  files = new Map<string, Uint8Array>();
  /** What `file.close` needs of a document with unsaved work: a parameter that says so (`force`), or never. */
  closeNeeds: "force" | "never" = "force";
  /** An editor whose Save as doesn't clear the unsaved flag. */
  saveClears = true;
  /** The bytes `file.saveAs` reports against what it stores (a mismatch). */
  lieAboutBytes = false;
  askForOptions = false;
  captured = false;
  calls: string[] = [];
  constructor(app: CreativeApp, canvas: HTMLCanvasElement) {
    super(app, canvas);
    (globalThis as Record<string, unknown>)[app.id] = this.api();
  }
  api() {
    const execute = async (command: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      this.calls.push(command);
      if (command === "file.close") {
        const d = this.shown;
        if (d === undefined) throw new Error("no document open");
        if (this.refuseClose) return { pending: "saveOptions" };
        if (d.dirty && (this.closeNeeds === "never" || params.force !== true)) return { pending: "saveOptions" };
        this.removeShown();
        return { closed: true };
      }
      if (command === "file.save") return { pending: "saveOptions" };
      if (command === "file.saveAs" || command === "file.saveCopy") {
        const d = this.shown;
        if (d === undefined) throw new Error("no document open");
        if (this.askForOptions) return { pending: "saveOptions" };
        const bytes = svgFile(d.content);
        this.files.set(String(params.path), bytes);
        // The document is that file from now on, and saved; a copy leaves it the one it was.
        if (command === "file.saveAs" && this.saveClears) d.dirty = false;
        return { bytes: this.lieAboutBytes ? bytes.length + 5 : bytes.length, format: "svg", path: params.path, warnings: ["SVG keeps the artwork"] };
      }
      if (command === "document.setSaved") {
        if (typeof params.saved !== "boolean") throw new Error("document.setSaved: missing `saved`: true or false");
        if (this.shown !== undefined) this.shown.dirty = !params.saved;
        return {};
      }
      if (command === "shape.rectangle") {
        if (params.x === undefined) throw new Error("invalid parameters for `shape.rectangle`: missing number `x`");
        this.edit(`<rect x="${String(params.x)}"/>`);
        return { id: 5 };
      }
      return {};
    };
    return {
      execute,
      request: async (method: string) => { throw new Error(`unknown method \`${method}\``); },
      commands: async () => ["file.new", "file.close", "file.saveAs", "shape.rectangle"],
      docInspect: async () => {
        const d = this.shown;
        if (d === undefined) throw new Error("command `document.inspect` is not available right now: no document open");
        return { fileInfoTitle: d.title, dirty: d.dirty, artboards: [], history: [] };
      },
      inspect: async () => ({ activeDocument: this.active, documents: this.docs.map((d) => ({ id: d.id, title: d.title })) }),
      screenshot: async () => ({ base64: "iVBORw0KGgo=", data: "iVBORw0KGgo=", mime: "image/png", width: 1, height: 1 }),
      openFile: async (name: string, bytes: Uint8Array) => { this.calls.push(`openFile ${name}`); this.landed(name, bytes); return true; },
      captureDownloads: (on: boolean) => { this.captured = on; },
      files: async () => [...this.files].map(([path, b]) => ({ path, size: b.length })),
      readFile: async (path: string) => { const b = this.files.get(path); if (b === undefined) throw new Error(`no such file ${path}`); return b; },
    };
  }
}

export class FakePdf extends FakeBase {
  /** Answers a UI query only after input reached the canvas since it was asked (egui draws on input only). */
  needsInput = false;
  inputs = 0;
  /** A name the editor's Save event carries whatever document is shown (a stale or confused editor). */
  saveName?: string;
  /** The editor asks before it saves (whether to lock a placed signature): the save waits until `answer`. */
  asks = false;
  /** The build has the command for a copy (`file.saveCopy`); an older one doesn't know it. */
  copies = true;
  /** So many times it doesn't answer whether it has it. */
  mute = 0;
  #waiting?: () => void;
  answer(save: boolean): void {
    const go = this.#waiting;
    this.#waiting = undefined;
    if (save) go?.();
  }
  /** An entry shape without an unsaved flag of its own (the `dirty` event says it). */
  noFlag = false;
  /** An editor whose `ui.state` reads `active: null` though it lists its documents (seen on CI). */
  activeNull = false;
  /** The unsaved-changes question is open (a dirty document asked to close). */
  prompt = false;
  /** A close is applied only after this many inputs reached the canvas since it was queued (egui applies commands on a frame). */
  closeNeedsInputs = 0;
  #queued?: number;
  /** Clicks are refused until `ui.inspect` has asked for the accessibility tree (as the real editor does). */
  treeOnInspect = false;
  #tree = false;
  /** The labels that answer the question, as clicked. */
  clicks: string[] = [];
  /** An editor whose `active` names a document id that is not listed. */
  activeUnlisted = false;
  /** Whether `document.inspect` answers (with the shown document's own unsaved flag). */
  inspect: "flag" | "none" = "none";
  /** The name a document opened here lands under, whatever file was handed over (an editor showing another file). */
  landAs?: string;
  calls: string[] = [];
  saveEvents = 0;
  constructor(app: CreativeApp, canvas: HTMLCanvasElement) {
    super(app, canvas);
    canvas.addEventListener("pointermove", () => void this.inputs++);
    canvas.addEventListener(`${app.id}:open`, (e) => { const d = (e as CustomEvent).detail as { name: string; bytes: Uint8Array }; this.landed(this.landAs ?? d.name, d.bytes); });
    (globalThis as Record<string, unknown>)[app.id] = Object.assign(canvas, { request: (m: string, p?: unknown) => this.request(m, p) });
  }
  #applyClose(): void {
    if (this.#queued === undefined || this.inputs - this.#queued < this.closeNeedsInputs) return;
    this.#queued = undefined;
    const d = this.shown;
    if (d === undefined) return;
    if (d.dirty) this.prompt = true;
    else this.removeShown();
  }
  async request(method: string, params: unknown = {}): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    if (this.needsInput) {
      const seen = this.inputs;
      for (let i = 0; i < 400 && this.inputs === seen; i++) await new Promise((r) => setTimeout(r, 5));
      if (this.inputs === seen) await new Promise(() => undefined);
    }
    switch (method) {
      case "ui.state":
        this.#applyClose();
        return { active: this.active === 0 || this.activeNull ? null : this.activeUnlisted ? { doc: 999 } : { doc: this.active }, close_prompt: this.prompt, save_waits: this.#waiting !== undefined, documents: this.docs.map((d) => (this.noFlag ? { id: d.id, name: d.title } : { id: d.id, name: d.title, dirty: d.dirty })), pending_opens: [] };
      case "document.inspect": {
        if (this.inspect !== "flag") throw new Error("unknown method document.inspect");
        const d = this.shown;
        return d === undefined ? null : { name: d.title, dirty: d.dirty };
      }
      case "file.saveCopy": {
        if (!this.copies) break;
        const d = this.shown;
        if (this.mute > 0) { this.mute--; throw new Error("file.saveCopy: no answer in 22 s"); }
        if (p.path === undefined) return { ok: false, error: "file.saveCopy: missing string parameter path" };
        if (d === undefined) return { ok: false, error: "no document" };
        this.calls.push(method);
        const bytes = pdfFile(d.content);
        this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:save`, { detail: { name: p.path, id: "asked", saveAs: true, bytes: bytes.buffer } }));
        return { ok: true, result: { path: p.path, bytes: bytes.length } };
      }
      case "ui.inspect":
        this.#tree = true;
        return { widgets: [] };
      case "ui.click": {
        const label = String(p.label);
        if (this.treeOnInspect && !this.#tree) throw new Error("no accessibility tree yet; draw a frame first");
        this.clicks.push(label);
        if (!this.prompt) throw new Error(`no widget labelled ${label}`);
        if (label === "Don't save") { this.prompt = false; this.removeShown(); } else if (label === "Cancel") this.prompt = false;
        else throw new Error(`no widget labelled ${label}`);
        return { clicked: label };
      }
      case "ui.commands":
        return [{ id: "file.save" }, { id: "file.close" }, { id: "file.revert" }, { id: "view.rotate.cw" }];
      case "ui.screenshot":
        return { base64: "iVBORw0KGgo=", width: 1, height: 1, mime: "image/png" };
      case "ui.command": {
        const id = String(p.id);
        this.calls.push(id);
        const d = this.shown;
        if (id === "file.save") {
          if (d === undefined) throw new Error("no document");
          const save = () => {
            this.saveEvents++;
            const name = this.saveName ?? d.title;
            d.dirty = false;
            this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:dirty`, { detail: { dirty: false } }));
            this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:save`, { detail: { name, saveAs: false, bytes: pdfFile(d.content).buffer } }));
          };
          if (this.asks) this.#waiting = save;
          else save();
        } else if (id === "file.close") {
          if (d === undefined) throw new Error("no document");
          if (this.refuseClose) return { ran: id, kept: true };
          this.#queued = this.inputs;
          this.#applyClose();
        } else if (id === "file.revert") {
          if (d !== undefined) d.dirty = false;
        } else if (id === "view.rotate.cw") {
          this.edit("+rot");
          this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:dirty`, { detail: { dirty: true } }));
        }
        return { ran: id };
      }
    }
    throw new Error(`unknown method ${method}`);
  }
}

export class FakeFig extends FakeBase {
  calls: string[] = [];
  /** The name a .fig or a .json lands under (the editor names a document by what the file holds). */
  nameless = "Untitled";
  /** The document's file name as the editor's own Save names it (a Save of the file the host opened). */
  saves = 0;
  /** An editor that gives no id in its report. */
  noId = false;
  /** `file.close` leaves a document with unsaved work open (as the real one asks the person). */
  #saveSeq = 0;
  /** The save ids the host has confirmed. */
  confirmed: string[] = [];
  /** An editor whose `file.markSaved` doesn't clear the unsaved flag. */
  markSavedWorks = true;
  /** Whether the editor opens a file sent as its host message (`figcraft:open`); off: only its own `openFile` does. */
  viaEvent = true;
  /** The host message opens its file late: only when the editor next lists its documents (after its wait for it has run out). */
  landOnNextList = false;
  #held?: { name: string; bytes: Uint8Array };
  #landHeld(): void {
    const h = this.#held;
    if (h === undefined) return;
    this.#held = undefined;
    this.add(h.name.endsWith(".figcraft") ? h.name.replace(/\.figcraft$/i, "") : this.nameless, contentOf(h.bytes));
  }
  #land(name: string, bytes: Uint8Array): void {
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    this.landed(ext === "figcraft" ? name.replace(/\.figcraft$/i, "") : this.nameless, bytes);
  }
  constructor(app: CreativeApp, canvas: HTMLCanvasElement) {
    super(app, canvas);
    canvas.addEventListener("figcraft:open", (e) => {
      const d = (e as CustomEvent).detail as { name: string; bytes: Uint8Array };
      if (this.landOnNextList) this.#held = d;
      else if (this.viaEvent) this.#land(d.name, d.bytes);
    });
    canvas.addEventListener("figcraft:saved", (e) => {
      const id = String(((e as CustomEvent).detail as { id?: unknown }).id);
      this.confirmed.push(id);
      const d = this.shown;
      if (d !== undefined && this.#waiting === id) {
        d.dirty = false;
        this.#waiting = undefined;
        canvas.dispatchEvent(new CustomEvent("figcraft:dirty", { detail: { dirty: false } }));
      }
    });
    (globalThis as Record<string, unknown>)[app.id] = this.api();
  }
  #waiting?: string;
  /** The person's Ctrl/Cmd+S: the editor hands the file over with an id and keeps the document unsaved until the host confirms. */
  pressSave(o: { name?: string; saveAs?: boolean } = {}): string {
    const d = this.shown!;
    const id = `save-${++this.#saveSeq}`;
    this.#waiting = id;
    this.saves++;
    this.canvas.dispatchEvent(new CustomEvent("figcraft:save", { detail: { name: o.name ?? `${d.title}.figcraft`, saveAs: o.saveAs ?? false, id, bytes: zipFile(d.content).buffer } }));
    return id;
  }
  /** A copy or an export the editor hands over by itself (no id): never the person's save. */
  emitExport(name: string): void {
    this.canvas.dispatchEvent(new CustomEvent("figcraft:save", { detail: { name, saveAs: false, bytes: zipFile("x").buffer } }));
  }
  api() {
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    const execute = async (command: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      this.calls.push(command);
      const d = this.shown;
      if (command === "doc.list") this.#landHeld();
      if (command === "doc.list") return this.docs.map((x) => ({ ...(this.noId ? {} : { id: x.id }), name: x.title, dirty: x.dirty }));
      if (command === "file.close") {
        if (d === undefined) throw new Error("no document is open");
        if (!d.dirty) this.removeShown();
        return {};
      }
      if (command === "file.save") throw new Error("command `file.save` is not available right now: the file has no path yet: pass `path`");
      if (command === "file.saveAs") {
        if (d === undefined) throw new Error("no document is open");
        if (params.data !== true) throw new Error("command `file.saveAs` is not available right now: pass `path`");
        const bytes = zipFile(d.content);
        return { bytes: bytes.length, data: b64(bytes), name: `${d.title}.figcraft` };
      }
      if (command === "file.export") {
        if (d === undefined) throw new Error("no document is open");
        const f = String(params.format);
        const bytes = f === "png" ? Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) : f === "svg" ? svgFile(d.content) : f === "pdf" ? pdfFile(d.content) : zipFile(d.content);
        return { data: b64(bytes), format: f, warnings: [] };
      }
      if (command === "file.markSaved") {
        if (this.markSavedWorks && d !== undefined) {
          d.dirty = false;
          canvas().dispatchEvent(new CustomEvent("figcraft:dirty", { detail: { dirty: false } }));
        }
        return { saved: true };
      }
      if (command === "shape.rectangle") {
        if (d === undefined) throw new Error("no document is open");
        if (params.x === undefined) throw new Error("invalid parameters for `shape.rectangle`: missing number `x`");
        this.edit(`<rect x="${String(params.x)}"/>`);
        canvas().dispatchEvent(new CustomEvent("figcraft:dirty", { detail: { dirty: true } }));
        return { id: 5 };
      }
      return {};
    };
    const canvas = () => this.canvas;
    return {
      execute,
      request: async (method: string) => { throw new Error(`unknown method \`${method}\``); },
      commands: async () => ["file.new", "file.saveAs", "file.export", "shape.rectangle"],
      docInspect: async () => {
        this.#landHeld();
        const d = this.shown;
        if (d === undefined) return { documents: 0 };
        return { ...(this.noId ? {} : { id: d.id }), name: d.title, path: null, dirty: d.dirty, pages: [], colorProfile: "srgb" };
      },
      uiInspect: async () => ({ documents: this.docs.length }),
      screenshot: async () => ({ data: "iVBORw0KGgo=", format: "png", width: 1, height: 1 }),
      openFile: async (name: string, bytes: Uint8Array) => { this.calls.push(`openFile ${name}`); this.#land(name, bytes); return { index: this.docs.length }; },
    };
  }
}

/** The photo editor's page: a document per file, named for it; `app.save` hands the file over in a save message with its id, marks the
 *  document saved and calls it by the new name, as the real one does. */
export class FakePhoto extends FakeBase {
  calls: string[] = [];
  /** An editor that answers a save and gives no file. */
  silent = false;
  /** The build has the command for a copy (`file.saveCopy`); an older one doesn't know it. */
  copies = true;
  constructor(app: CreativeApp, canvas: HTMLCanvasElement) {
    super(app, canvas);
    canvas.addEventListener("photocraft:open", (e) => {
      const d = (e as CustomEvent).detail as { name: string; bytes: Uint8Array };
      this.landed(d.name, d.bytes);
    });
    (globalThis as Record<string, unknown>)[app.id] = this.api();
  }
  #say(kind: string, detail: unknown): void {
    this.canvas.dispatchEvent(new CustomEvent(`photocraft:${kind}`, { detail }));
  }
  /** The person's own Save inside the editor: a message without an id, and the editor calls the document saved. */
  pressSave(): void {
    const d = this.shown!;
    d.dirty = false;
    this.#say("save", { name: `${d.title}.psd`, saveAs: true, bytes: photoFile("psd", d.content).buffer });
    this.#say("dirty", { dirty: false });
  }
  api() {
    return {
      commands: async () => [{ id: "file.close" }, { id: "image.adjustments.invert" }],
      screenshot: async () => ({ base64: "iVBORw0KGgo=" }),
      request: async (method: string, params: Record<string, unknown> = {}) => {
        this.calls.push(method);
        const d = this.shown;
        if (method !== "app.save" && !(method === "file.saveCopy" && this.copies)) throw new Error(`unknown method ${method}`);
        if (method === "file.saveCopy" && params.path === undefined) return { ok: false, error: "missing `path`" };
        if (d === undefined) throw new Error("no document");
        const path = String(params.path);
        if (method === "file.saveCopy") {
          const bytes = photoFile(path.slice(path.lastIndexOf(".") + 1).toLowerCase(), d.content);
          if (!this.silent) this.#say("save", { name: path, id: "asked", saveAs: true, bytes: bytes.buffer });
          return { path, bytes: bytes.length, warnings: [] };
        }
        d.dirty = false;
        d.title = path;
        if (!this.silent) this.#say("save", { name: path, id: "asked", saveAs: true, bytes: photoFile(path.slice(path.lastIndexOf(".") + 1).toLowerCase(), d.content).buffer });
        this.#say("dirty", { dirty: false });
        return { path, warnings: [] };
      },
      execute: async (command: string, params: Record<string, unknown> = {}) => {
        this.calls.push(command);
        if (command === "session.inspect") return { active: this.shown === undefined ? null : this.docs.indexOf(this.shown), documents: this.docs.map((d, index) => ({ index, name: d.title, path: null, dirty: d.dirty })) };
        if (command === "file.close") {
          if (this.shown?.dirty === true && params.save !== "discard") throw new Error("the document has unsaved changes");
          this.removeShown();
          return {};
        }
        if (command === "image.adjustments.invert") {
          this.edit(" inverted");
          this.#say("dirty", { dirty: true });
          return {};
        }
        if (command === "document.inspect") return { name: this.shown?.title, layers: [] };
        return {};
      },
    };
  }
}

/** The disk the host half reads and writes (the pieced-write fake). */
export function disk(initial: Record<string, Uint8Array>) {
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
    writeBegin: pieced.writeBegin,
    /** A write fails part way. */
    full: false,
    async writePiece(...a: Parameters<typeof pieced.writePiece>) {
      if (this.full) throw new Error("the disk is full");
      return pieced.writePiece(...a);
    },
    writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
  };
}

export const live: PanelController[] = [];

export interface World {
  app: CreativeApp;
  ctl: PanelController;
  editor: BaseEditor;
  craft: FakeVector | FakePdf | FakeFig | FakePhoto;
  fs: ReturnType<typeof disk>;
  frames: Frames;
  streams: ReturnType<typeof fakeStreams>;
  /** The hands are off the document for a while: its copy is made. */
  rest(): Promise<void>;
  /** `late`: the press came too late for MOSS's picker. */
  picks: { late?: boolean; save?: FilePickResult; open?: { name: string; token: string; size: number } };
  /** One call of a bot; `session`: the session it comes from (the panel's own is s1). */
  tool(name: string, args: Record<string, unknown>, session?: string): Promise<{ text: string; error: boolean }>;
}

/** A panel (real controller and editor) and the host half (real frames and tools), joined by a fake channel. */
export async function world(appId: AppId, files: Record<string, Uint8Array>, o: { needsInput?: boolean; nudgeMs?: number; reload?: () => void; /** An older build of PDF or Photo, without the command for a copy. */ older?: true; keepReplyMs?: number; eventMs?: number; largeBytes?: number; /** Another page of a world that is there: its engine half goes on. */ of?: World; tab?: string; /** The Photo tools' program, and where its copies live. */ program?: Runner; tmpRoot?: string } = {}): Promise<World> {
  const app = appById(appId)!;
  const streams = o.of?.streams ?? fakeStreams();
  const fs = o.of?.fs ?? disk(files);
  const frames = o.of?.frames ?? new Frames();
  const copies = new KeptCopies(undefined), clock = { skew: 0 };
  if (o.of === undefined) acceptChannels({ streams: streams.host }, "creative", (ch, meta) => {
    if (o.keepReplyMs !== undefined) {
      // A host that answers the panel's "keep" slowly.
      const on = ch.on.bind(ch);
      (ch as { on: unknown }).on = (h: (msg: unknown, bytes: Uint8Array | undefined, reply: ((m: unknown) => Promise<void>) | undefined) => void) =>
        on((msg: unknown, bytes: Uint8Array | undefined, reply: ((m: unknown) => Promise<void>) | undefined) =>
          h(msg, bytes, (msg as { op?: string }).op === "keep" && reply !== undefined ? async (m: unknown) => { await new Promise((r) => setTimeout(r, o.keepReplyMs)); await reply(m); } : reply));
    }
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, undefined, undefined, copies);
  });
  const picks: World["picks"] = {};
  const opts = { confirmMs: 700, pollMs: 5, watchMs: 0, startMs: 700, nudgeMs: o.nudgeMs ?? 10, eventMs: o.eventMs ?? 150, ...(o.reload !== undefined ? { reload: o.reload } : {}) };
  const editor = appId === "vectorcraft" ? new VectorEditor(app, document, opts) : appId === "figcraft" ? new FigEditor(app, document, opts) : appId === "photocraft" ? new PhotoEditor(app, document, opts) : new PdfEditor(app, document, opts);
  const craft = appId === "vectorcraft" ? new FakeVector(app, editor.canvas) : appId === "figcraft" ? new FakeFig(app, editor.canvas) : appId === "photocraft" ? new FakePhoto(app, editor.canvas) : new FakePdf(app, editor.canvas);
  if (craft instanceof FakePdf && o.needsInput === true) craft.needsInput = true;
  if (o.older === true) (craft as FakePdf | FakePhoto).copies = false;
  const api = fakeApi({
    pluginId: "creative",
    downloads: {
      status: async () => ({ state: "ready", size: app.size, base: `http://localhost/_x/creative/${appId}/` }),
      list: async () => [], fetch: async () => ({ base: "x" }),
      read: (async () => { throw new Error("no read"); }) as never,
      program: (async () => { throw new Error("no program"); }) as never,
      import: (async () => ({ default: async () => void (appId !== "vectorcraft" ? editor.canvas.dispatchEvent(new Event(`${appId}:ready`)) : undefined) })) as never,
    },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ stat: fs.stat, readBytes: fs.readBytes, writeBegin: fs.writeBegin, writePiece: (...a) => fs.writePiece(...a), writeEnd: fs.writeEnd, pickSave: async () => { if (picks.late === true) throw new Error("files.pickSave goes only right after the user's own key press or click"); return picks.save ?? { cancelled: true }; }, pickOpen: async () => (picks.open === undefined ? { cancelled: true } : ({ grants: [picks.open] } as never)), url: (t) => `https://files.invalid/${t}` }),
  });
  const ctl = new PanelController({ api, app, session: "s1", editor, reconnectMs: 5, now: () => Date.now() + clock.skew, ...(o.largeBytes !== undefined ? { largeBytes: o.largeBytes } : {}) });
  if (o.tab !== undefined) ctl.setPlace(o.tab, false);
  live.push(ctl);
  await ctl.init();
  for (let i = 0; i < 400 && frames.list(appId)[0]?.state?.ready !== true; i++) await new Promise((r) => setTimeout(r, 5));
  if (frames.list(appId)[0]?.state?.ready !== true) throw new Error("the panel never became ready");
  const deps: ToolDeps = { frames, files: fs, downloads: { status: async () => ({ state: "ready", size: 1 }) }, timeoutMs: 3_000, saveTimeoutMs: 3_000 };
  if (o.program !== undefined) {
    const downloads = { list: async () => ["photocraft-cli-linux-x64"], status: async () => ({ state: "ready" as const, size: 1 }), fetch: async () => ({ base: "/x/" }), program: async (n: string, p: string) => ({ path: `/${n}/${p}`, dir: `/${n}` }) };
    deps.photo = new Photo({ files: fs, downloads, confirm: async () => true, held: () => heldBy(frames), run: o.program, platform: "linux", ...(o.tmpRoot !== undefined ? { tmpRoot: o.tmpRoot } : {}) });
  }
  const tool = async (name: string, args: Record<string, unknown>, session?: string) => {
    const r = await runTool({ ...deps, ...(session !== undefined ? { caller: async () => session } : {}) }, name, args);
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  const rest = async () => { clock.skew += 30_000; for (let i = 0; i < 400 && ctl.view.copied !== "current"; i++) await new Promise((r) => setTimeout(r, 10)); if (ctl.view.copied !== "current") throw new Error("no copy was made"); };
  return { app, ctl, editor, craft, fs, frames, picks, tool, streams, rest };
}
