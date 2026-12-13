// Fake editors (their page API and canvas events, as the real ones behave at the points that matter), a disk, and a world:
// the real editor classes, PanelController, Frames and tools joined by a fake channel.
import { acceptChannels, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakePiecedWrites, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { PdfEditor, VectorEditor, type BaseEditor } from "../client/editor";
import { Frames } from "../host/frames";
import { servePanel } from "../host/index";
import { runTool, type ToolDeps } from "../host/tools";
import { appById, type AppId, type CreativeApp } from "../shared/apps";

const enc = new TextEncoder();
const dec = new TextDecoder();
export const pdfFile = (text: string) => enc.encode(`%PDF-1.4\n${text}`);
export const svgFile = (text: string) => enc.encode(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">${text}</svg>`);
export const rawFile = (text: string) => enc.encode(text);
export const textOf = (b: Uint8Array | undefined): string | undefined => (b === undefined ? undefined : dec.decode(b));
/** The content a fake keeps of a file: whatever follows the magic or the svg tag. */
const contentOf = (b: Uint8Array): string => dec.decode(b).replace(/^%PDF-1\.4\n/, "").replace(/^<\?xml[^>]*\?><svg[^>]*>/, "").replace(/<\/svg>$/, "");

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
  /** An editor whose `document.setSaved` doesn't clear the unsaved flag. */
  setSavedWorks = true;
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
      if (command === "file.saveAs") {
        const d = this.shown;
        if (d === undefined) throw new Error("no document open");
        if (this.askForOptions) return { pending: "saveOptions" };
        const bytes = svgFile(d.content);
        this.files.set(String(params.path), bytes);
        return { bytes: this.lieAboutBytes ? bytes.length + 5 : bytes.length, format: "svg", path: params.path, warnings: ["SVG keeps the artwork"] };
      }
      if (command === "document.setSaved") {
        if (this.setSavedWorks && this.shown !== undefined) this.shown.dirty = false;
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
        return { active: this.active === 0 || this.activeNull ? null : this.activeUnlisted ? { doc: 999 } : { doc: this.active }, close_prompt: this.prompt, documents: this.docs.map((d) => (this.noFlag ? { id: d.id, name: d.title } : { id: d.id, name: d.title, dirty: d.dirty })), pending_opens: [] };
      case "document.inspect": {
        if (this.inspect !== "flag") throw new Error("unknown method document.inspect");
        const d = this.shown;
        return d === undefined ? null : { name: d.title, dirty: d.dirty };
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
          this.saveEvents++;
          const name = this.saveName ?? d.title;
          d.dirty = false;
          this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:dirty`, { detail: { dirty: false } }));
          this.canvas.dispatchEvent(new CustomEvent(`${this.app.id}:save`, { detail: { name, saveAs: false, bytes: pdfFile(d.content).buffer } }));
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
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
  };
}

export const live: PanelController[] = [];

export interface World {
  app: CreativeApp;
  ctl: PanelController;
  editor: BaseEditor;
  craft: FakeVector | FakePdf;
  fs: ReturnType<typeof disk>;
  frames: Frames;
  picks: { save?: FilePickResult; open?: { name: string; token: string; size: number } };
  tool(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }>;
}

/** A panel (real controller and editor) and the host half (real frames and tools), joined by a fake channel. */
export async function world(appId: AppId, files: Record<string, Uint8Array>, o: { needsInput?: boolean; nudgeMs?: number; reload?: () => void; keepReplyMs?: number } = {}): Promise<World> {
  const app = appById(appId)!;
  const streams = fakeStreams();
  const fs = disk(files);
  const frames = new Frames();
  acceptChannels({ streams: streams.host }, "creative", (ch, meta) => {
    if (o.keepReplyMs !== undefined) {
      // A host that answers the panel's "keep" slowly.
      const on = ch.on.bind(ch);
      (ch as { on: unknown }).on = (h: (msg: unknown, bytes: Uint8Array | undefined, reply: ((m: unknown) => Promise<void>) | undefined) => void) =>
        on((msg: unknown, bytes: Uint8Array | undefined, reply: ((m: unknown) => Promise<void>) | undefined) =>
          h(msg, bytes, (msg as { op?: string }).op === "keep" && reply !== undefined ? async (m: unknown) => { await new Promise((r) => setTimeout(r, o.keepReplyMs)); await reply(m); } : reply));
    }
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs);
  });
  const picks: World["picks"] = {};
  const opts = { confirmMs: 700, pollMs: 5, watchMs: 0, startMs: 700, nudgeMs: o.nudgeMs ?? 10, ...(o.reload !== undefined ? { reload: o.reload } : {}) };
  const editor = appId === "vectorcraft" ? new VectorEditor(app, document, opts) : new PdfEditor(app, document, opts);
  const craft = appId === "vectorcraft" ? new FakeVector(app, editor.canvas) : new FakePdf(app, editor.canvas);
  if (craft instanceof FakePdf && o.needsInput === true) craft.needsInput = true;
  const api = fakeApi({
    pluginId: "creative",
    downloads: {
      status: async () => ({ state: "ready", size: app.size, base: `http://localhost/_x/creative/${appId}/` }),
      list: async () => [], fetch: async () => ({ base: "x" }),
      read: (async () => { throw new Error("no read"); }) as never,
      program: (async () => { throw new Error("no program"); }) as never,
      import: (async () => ({ default: async () => void (appId === "pdfcraft" ? editor.canvas.dispatchEvent(new Event(`${appId}:ready`)) : undefined) })) as never,
    },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ pickSave: async () => picks.save ?? { cancelled: true }, pickOpen: async () => (picks.open === undefined ? { cancelled: true } : ({ grants: [picks.open] } as never)), url: (t) => `https://files.invalid/${t}` }),
  });
  const ctl = new PanelController({ api, app, session: "s1", editor, reconnectMs: 5 });
  live.push(ctl);
  await ctl.init();
  for (let i = 0; i < 400 && frames.list(appId)[0]?.state?.ready !== true; i++) await new Promise((r) => setTimeout(r, 5));
  if (frames.list(appId)[0]?.state?.ready !== true) throw new Error("the panel never became ready");
  const deps: ToolDeps = { frames, files: fs, downloads: { status: async () => ({ state: "ready", size: 1 }) }, timeoutMs: 3_000, saveTimeoutMs: 3_000 };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(deps, name, args);
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  return { app, ctl, editor, craft, fs, frames, picks, tool };
}
