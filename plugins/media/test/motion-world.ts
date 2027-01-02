// A fake EffectCraft (the glue's exports as the web build gives them: `request` with `engine.execute` / `ui.menu.invoke`, `addFile`,
// `saveToBrowser`, `readFile`, `files`, `info`, `removeStored`, and `start()`), as it behaves at the points that matter: a project opened by
// `addFile` of a .ecproj, a project.summary with its path, dirty flag and undo list, a project's footage recorded as `Footage` items,
// a render queue whose item finishes after a moment and hands its file over as a download of a blob (and keeps it in the file table), and
// an H.264 render that fails with the build's own error. And the world: the real EffectEditor, PanelController, Frames and tools joined
// by a fake channel, as world.ts does for Video.
import { acceptChannels, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { EffectEditor } from "../client/effect-editor";
import { KeptCopies } from "../../office/host/kept-store";
import { Frames } from "../host/frames";
import { servePanel } from "../host/index";
import { runTool, type ToolDeps } from "../host/tools";
import { appById } from "../shared/apps";
import { disk, live } from "./world";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Item { id: number; name: string; type: "Folder" | "Comp" | "Footage" | "Solid"; path?: string; missing?: boolean }

/** A project file as the fake reads and writes it: the editor's own top-level keys (`savedBy`, `schema`, `items` as a map by id). */
export function projectText(items: Item[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    savedBy: "0.26.0", activeComp: items.find((i) => i.type === "Comp")?.id ?? null, openComps: [], schema: 2, settings: { bit_depth: "Bpc8" },
    items: Object.fromEntries(items.map((i) => [String(i.id), { id: i.id, name: i.name, label: "Aqua", comment: "", parent: null, kind: i.type === "Footage" ? { type: "Footage", path: i.path ?? `/${i.name}`, kind: "Still", missing: i.missing === true } : { type: i.type } }])),
    next_id: items.length + 1, ...extra,
  }, null, 1);
}
export const projectFile = (items: Item[], extra: Record<string, unknown> = {}): Uint8Array => enc.encode(projectText(items, extra));
/** A project with one composition and nothing else: no footage. */
export const blankProject = (comps = 1): Uint8Array => projectFile(Array.from({ length: comps }, (_, i) => ({ id: i + 1, name: i === 0 ? "Comp 1" : `Comp ${i + 1}`, type: "Comp" as const })));
/** A project that records one footage item (a still that isn't there: the build never relinks, so it opens missing). */
export const footageProject = (): Uint8Array => projectFile([{ id: 1, name: "Comp 1", type: "Comp" }, { id: 2, name: "Clip.png", type: "Footage", path: "Clip.png", missing: false }]);

export const GIF = enc.encode("GIF89a-the-render");
export const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

interface QueueItem { id: number; compName: string; format: string; outputPath: string; statusLabel: string; last_output?: string; last_timing?: { wall_seconds: number }; logPath: string }

export interface FakeOptions {
  /** Whether a save to a path makes it the editor's own path (a "save as"). */
  rebinds?: boolean;
  /** Whether the editor's own dirty flag clears on a save to the browser. */
  clearsDirty?: boolean;
  /** How long a render takes. */
  renderMs?: number;
  /** Whether the render queue takes an `output` path. */
  takesOutput?: boolean;
}

export class FakeEffect {
  path?: string;
  dirty = false;
  items: Item[] = [{ id: 1, name: "Comp 1", type: "Comp" }];
  undo: string[] = [];
  table = new Map<string, Uint8Array>();
  queue: QueueItem[] = [];
  calls: string[] = [];
  starts = 0;
  inspectAfter = 0;
  #next = 10;
  #nextQueue = 1;
  constructor(readonly o: FakeOptions = {}) {}

  #edit(label: string): void {
    this.dirty = true;
    this.undo.push(label);
  }
  serialize(): Uint8Array {
    return projectFile(this.items, { sig: this.undo.length });
  }
  #summary() {
    return {
      path: this.path ?? null, dirty: this.dirty, bitDepth: "8 bpc", activeComp: this.items.find((i) => i.type === "Comp")?.id ?? null, time: 0, selectedLayers: [], undo: [...this.undo],
      items: this.items.map((i) => ({ id: i.id, name: i.name, type: i.type === "Comp" ? "Composition" : i.type === "Footage" ? "Image" : i.type, label: "Aqua", parent: null, missing: i.missing === true })),
    };
  }
  async #render(item: QueueItem, bytes: Uint8Array | undefined, error?: string): Promise<void> {
    await new Promise((r) => setTimeout(r, this.o.renderMs ?? 20));
    if (bytes === undefined) {
      item.statusLabel = "Failed";
      const log = enc.encode(`EffectCraft Render Log\\nItem: #${item.id}\\nResult: Failed\\nError: ${error ?? "unknown"} Renderer: GPU\\n`);
      this.table.set(item.logPath, log);
      this.#download(item.logPath.slice(1), log);
      return;
    }
    this.table.set(item.last_output = item.outputPath, bytes);
    item.last_timing = { wall_seconds: 0.02 };
    item.statusLabel = "Done";
    this.#download(item.outputPath.slice(1), bytes);
  }
  /** What the editor does with a render: a click on an anchor with `download` and a blob URL. */
  #download(name: string, bytes: Uint8Array): void {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const a = document.createElement("a");
    a.href = url;
    a.setAttribute("download", name.split("/").pop() ?? name);
    a.click();
  }

  glue() {
    const execute = async (command: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      this.calls.push(command);
      switch (command) {
        case "project.summary": return this.#summary();
        case "comp.new":
          this.items.push({ id: this.#next++, name: String(params.name ?? "Comp"), type: "Comp" });
          this.#edit("New Composition");
          return { id: this.#next - 1 };
        case "comp.info": {
          const c = this.items.find((i) => i.type === "Comp");
          return { id: c?.id, name: c?.name, width: 64, height: 36, layers: [{ id: 1 }, { id: 2 }] };
        }
        case "app.capabilities": return { version: "0.26.0", export: ["H264", "Gif", "WebM"] };
        case "renderQueue.render": {
          const item = this.queue.find((q) => q.last_timing === undefined && q.statusLabel === "Queued");
          if (item !== undefined) {
            item.statusLabel = "Rendering";
            void this.#render(item, item.format === "gif" ? GIF : item.format === "webm" ? WEBM : undefined, "encode: invalid configuration: cannot build the 1-thread pool: operation not supported on this platform");
          }
          return { rendering: true };
        }
        case "renderQueue.list": return { items: this.queue, rendering: false };
        case "renderQueue.remove": {
          this.queue = this.queue.filter((q) => q.id !== params.item);
          this.#edit("Remove from Render Queue");
          return { remaining: this.queue.length };
        }
        // Save a Copy: the project stays the one it is, and as unsaved as it is.
        case "file.saveCopy": {
          const at = String(params.path), bytes = this.serialize();
          this.table.set(at, bytes);
          this.#download(at, bytes);
          return { path: at, bytes: bytes.length };
        }
        case "renderQueue.stop": return { stopped: true };
        default: return {};
      }
    };
    const request = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      if (method === "engine.execute") return execute(String(params.command), (params.params ?? {}) as Record<string, unknown>);
      if (method === "engine.commands") return ["file.save", "comp.new", "renderQueue.add"];
      if (method === "ui.inspect") {
        if (this.inspectAfter > 0) {
          this.inspectAfter--;
          await new Promise(() => undefined);
        }
        return { panels: [] };
      }
      if (method === "ui.screenshot") return { png: "iVBORw0KGgo=" };
      if (method === "ui.menu.invoke" && (params.id as string) === "renderQueue.add") {
        const p = (params.params ?? {}) as Record<string, unknown>;
        if (p.output !== undefined && this.o.takesOutput === false) throw new Error("renderQueue.add: unknown parameter `output`");
        const comp = this.items.find((i) => i.type === "Comp");
        const id = this.#nextQueue++;
        const outputPath = typeof p.output === "string" ? p.output : `/${comp?.name ?? "Comp"}.${p.format === "webm" ? "webm" : p.format === "h264" ? "mp4" : String(p.format)}`;
        this.queue.push({ id, compName: comp?.name ?? "", format: String(p.format), outputPath, statusLabel: "Queued", logPath: `/${comp?.name ?? "Comp"}_RenderLog.txt` });
        this.#edit("Add to Render Queue");
        return { id, compName: comp?.name, frames: 3 };
      }
      throw new Error(`unknown method \`${method}\``);
    };
    return {
      default: async () => undefined,
      start: async () => {
        this.starts++;
        await new Promise((r) => setTimeout(r, 2));
      },
      request,
      files: () => [...this.table].map(([path, b]) => ({ path, size: b.length })),
      readFile: async (path: string) => {
        const b = this.table.get(path);
        if (b === undefined) throw new Error(`${path}: not found`);
        return b;
      },
      addFile: async (name: string, bytes: Uint8Array) => {
        const path = `/${name}`;
        this.table.set(path, bytes);
        if (/\.ecproj$/i.test(name)) {
          const j = JSON.parse(dec.decode(bytes)) as { items: Record<string, { id: number; name: string; kind: { type: Item["type"]; path?: string } }> };
          this.items = Object.values(j.items).map((i) => ({ id: i.id, name: i.name, type: i.kind.type, ...(i.kind.type === "Footage" ? { path: i.kind.path, missing: true } : {}) }));
          this.path = path;
          this.dirty = false;
          this.undo = [];
        } else {
          this.items.push({ id: this.#next++, name, type: "Footage", path, missing: false });
          this.#edit("Import Footage");
        }
        return path;
      },
      info: () => ({ version: "0.26.0", restored: false, backend: "BrowserWebGpu" }),
      saveToBrowser: async (path?: string) => {
        const p = path ?? this.path ?? "/Untitled.ecproj";
        const bytes = this.serialize();
        this.table.set(p, bytes);
        if (this.o.rebinds !== false) this.path = p;
        if (this.o.clearsDirty !== false) this.dirty = false;
        return { path: p, bytes: bytes.length };
      },
      listStored: async () => ({ files: [] }),
      removeStored: async (path: string) => void this.table.delete(path),
      flush: async () => undefined,
    };
  }
}

export interface MotionWorld {
  ctl: PanelController;
  editor: EffectEditor;
  fake: FakeEffect;
  fs: ReturnType<typeof disk>;
  frames: Frames;
  streams: ReturnType<typeof fakeStreams>;
  /** The hands are off the project for a while: its copy is made. */
  rest(): Promise<void>;
  picks: { save?: FilePickResult };
  tool(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }>;
}

/** A Motion panel (real controller and editor) and the host half (real frames and tools), joined by a fake channel. */
export async function motionWorld(files: Record<string, Uint8Array>, o: FakeOptions = {}, extraDeps: Partial<ToolDeps> = {}, w: { /** Another page of a world that is there: its engine half goes on. */ of?: MotionWorld; tab?: string } = {}): Promise<MotionWorld> {
  const app = appById("effectcraft")!;
  const streams = w.of?.streams ?? fakeStreams();
  const fs = w.of?.fs ?? disk(files);
  const frames = w.of?.frames ?? new Frames();
  const copies = new KeptCopies(undefined), clock = { skew: 0 };
  if (w.of === undefined) acceptChannels({ streams: streams.host }, "media", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, () => frames, copies);
  });
  const picks: MotionWorld["picks"] = {};
  const fake = new FakeEffect(o);
  const editor = new EffectEditor(app, document, { startMs: 2_000, pollMs: 5, watchMs: 0, nudgeMs: 10, openMs: 2_000, renderMs: 2_000, handOverMs: 500, compile: async () => ({}), reload: () => undefined });
  const api = fakeApi({
    pluginId: "media",
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ pickSave: async () => picks.save ?? { cancelled: true }, pickOpen: async () => ({ cancelled: true }) as never, url: (t) => `https://files.test/${t}` }),
  });
  const ctl = new PanelController({ api, app, session: "s1", editor, reconnectMs: 5, now: () => Date.now() + clock.skew, bundle: async () => ({ base: "http://localhost/_p/media/editors/effectcraft-web/", version: app.version, files: { glue: app.glue, wasm: app.wasm }, load: (async () => fake.glue()) as never }) });
  if (w.tab !== undefined) ctl.setPlace(w.tab, false);
  live.push(ctl);
  await ctl.init();
  for (let i = 0; i < 600 && frames.list("effectcraft")[0]?.state?.ready !== true; i++) await new Promise((r) => setTimeout(r, 5));
  if (frames.list("effectcraft")[0]?.state?.ready !== true) throw new Error(`the panel never became ready (${editor.status}: ${editor.error ?? "no error"})`);
  const deps: ToolDeps = { frames, files: fs, downloads: { status: async () => ({ state: "ready", size: 1 }) }, timeoutMs: 3_000, saveTimeoutMs: 5_000, restartWaitMs: 300, ...extraDeps };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(deps, name, { app: "motion", ...args });
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  const rest = async () => { clock.skew += 30_000; for (let i = 0; i < 400 && ctl.view.kept !== "current"; i++) await new Promise((r) => setTimeout(r, 10)); if (ctl.view.kept !== "current") throw new Error("no copy was made"); };
  return { ctl, editor, fake, fs, frames, picks, tool, streams, rest };
}
