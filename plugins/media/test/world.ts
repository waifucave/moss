// A fake FilmCraft (its page API and canvas events, as the real one behaves at the points that matter: a project opened from a File at
// /projects/<name>, media registered at /files/<name> and recorded by that path, `media.status`, `media.relink`, a save handed over as
// a `filmcraft:save` event), a disk, and a world: the real editor class, PanelController, Frames and tools joined by a fake channel.
import { acceptChannels, type FilePickResult } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakePiecedWrites, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { PanelController } from "../client/controller";
import { FilmEditor } from "../client/editor";
import { KeptCopies } from "../../office/host/kept-store";
import { Frames } from "../host/frames";
import { servePanel } from "../host/index";
import { runTool, type ToolDeps } from "../host/tools";
import { appById } from "../shared/apps";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Item { id: number; name: string; path: string }

/** A project file as the fake reads and writes it: the editor's own paths for its media (`/files/<name>`), as the real web build records them. */
export function projectFile(items: { name: string; path: string }[], clips = 1): Uint8Array {
  return enc.encode(JSON.stringify({ format: "filmcraft.project", schema_version: 19, project: { clips, items: Object.fromEntries(items.map((m, i) => [String(i + 1), { name: m.name, path: m.path }])) } }));
}
export const clipsIn = (b: Uint8Array): number => (JSON.parse(dec.decode(b)) as { project: { clips: number } }).project.clips;

export class FakeFilm {
  path?: string;
  name = "Untitled";
  revision = 1;
  dirty = false;
  clips = 0;
  items: Item[] = [];
  registry = new Map<string, Uint8Array>();
  files = new Map<string, Uint8Array>();
  calls: string[] = [];
  /** What a command does; a row puts its own in its place. */
  execute!: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
  #nextItem = 1;
  constructor(readonly canvas: HTMLCanvasElement) {
    (globalThis as Record<string, unknown>).filmcraft = this.api();
  }
  #bump(): void {
    this.revision++;
    this.dirty = true;
    this.canvas.dispatchEvent(new CustomEvent("filmcraft:dirty", { detail: { dirty: true } }));
  }
  #serialize(): Uint8Array {
    return projectFile(this.items.map((m) => ({ name: m.name, path: m.path })), this.clips);
  }
  #saveEvent(name: string, bytes: Uint8Array): void {
    this.canvas.dispatchEvent(new CustomEvent("filmcraft:save", { detail: { name, saveAs: false, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } }));
  }
  api() {
    this.execute = async (command: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      this.calls.push(command);
      switch (command) {
        case "project.inspect":
          return { activeSequence: 1, dirty: this.dirty, name: this.name, ...(this.path !== undefined ? { path: this.path } : {}), revision: this.revision };
        case "media.status":
          return this.items.map((m) => ({ item: m.id, name: m.name, path: m.path, status: this.registry.has(m.path) ? "online" : "missing" }));
        case "media.relink": {
          const m = this.items.find((x) => x.id === params.item);
          if (m === undefined || !this.registry.has(String(params.path))) throw new Error("not found");
          m.path = String(params.path);
          this.#bump();
          return { relinked: [m.id] };
        }
        case "project.delete":
          this.items = this.items.filter((m) => !(params.items as number[]).includes(m.id));
          return {};
        case "sequence.inspect":
          return { video: [{ items: Array.from({ length: this.clips }, (_, i) => ({ clip: i })) }], settings: { width: 64, height: 48 } };
        case "file.newSequenceFromClip":
          this.clips = 1;
          this.#bump();
          return { sequence: 2 };
        case "sequence.addEdit":
          if (this.clips === 0) throw new Error("command `sequence.addEdit` is not available right now: no clip");
          this.clips++;
          this.#bump();
          return { cuts: this.clips };
        case "file.save": {
          if (this.path === undefined) throw new Error("no path");
          const bytes = this.#serialize();
          this.dirty = false;
          this.canvas.dispatchEvent(new CustomEvent("filmcraft:dirty", { detail: { dirty: false } }));
          this.files.set(this.path, bytes);
          this.#saveEvent(this.path.slice(this.path.lastIndexOf("/") + 1), bytes);
          return { backup: null, bytes: bytes.length, path: this.path };
        }
        case "file.saveCopy": {
          const bytes = this.#serialize();
          const p = String(params.path);
          this.files.set(p, bytes);
          this.#saveEvent(p.slice(p.lastIndexOf("/") + 1), bytes);
          return { path: p };
        }
        case "file.exportMedia": {
          if (params.format === "h264") throw new Error("encode: invalid configuration: cannot build the 1-thread pool: operation not supported on this platform");
          this.files.set(String(params.path), enc.encode("GIF89a-fake"));
          return { job: 1, path: params.path };
        }
        case "export.formats":
          return [];
        case "file.exportEdl":
          this.files.set(String(params.path), enc.encode("TITLE: fake"));
          return { bytes: 11, path: params.path, report: [] };
        case "jobs.list":
          return [{ id: 1, finished: true, status: "Done" }];
        default:
          return {};
      }
    };
    return {
      execute: (command: string, params?: Record<string, unknown>) => this.execute(command, params),
      request: async (method: string) => { throw new Error(`unknown method \`${method}\``); },
      commands: async () => ["file.save", "sequence.addEdit"],
      uiInspect: async () => ({ activeSequence: 1 }),
      screenshot: async () => ({ data: "iVBORw0KGgo=", pngBase64: "iVBORw0KGgo=", width: 1, height: 1 }),
      importFiles: async (files: File[]) => {
        const paths: string[] = [];
        const ids: number[] = [];
        for (const f of files) {
          const p = `/files/${f.name}`;
          this.registry.set(p, new Uint8Array(await f.arrayBuffer()));
          this.files.set(p, this.registry.get(p)!);
          const item = { id: this.#nextItem++, name: f.name, path: p };
          this.items.push(item);
          ids.push(item.id);
          paths.push(p);
        }
        this.#bump();
        return { items: ids, errors: [], paths };
      },
      openProject: async (file: File) => {
        const text = dec.decode(new Uint8Array(await file.arrayBuffer()));
        const j = JSON.parse(text) as { project: { clips: number; items: Record<string, { name: string; path: string }> } };
        this.path = `/projects/${file.name}`;
        this.name = file.name.replace(/\.fcproj$/, "");
        this.clips = j.project.clips;
        this.items = Object.entries(j.project.items).map(([id, m]) => ({ id: Number(id), name: m.name, path: m.path }));
        this.#nextItem = this.items.length + 1;
        this.dirty = false;
        this.revision = 2;
        const missing = this.items.filter((m) => !this.registry.has(m.path)).length;
        return { path: this.path, missingMedia: missing, schemaVersion: 19 };
      },
      files: () => [...this.files].map(([path, b]) => ({ path, size: b.length, kind: "memory" })),
      readFile: async (path: string) => {
        const b = this.files.get(path);
        if (b === undefined) throw new Error(`${path}: not found`);
        return b;
      },
    };
  }
}

/** The disk the host half reads and writes (the pieced-write fake). */
export function disk(initial: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store);
  const reads: string[] = [];
  return {
    store,
    reads,
    stat: async (path: string) => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as never) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      reads.push(path);
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
    writeBegin: pieced.writeBegin,
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
  };
}

export const live: PanelController[] = [];

export interface World {
  ctl: PanelController;
  editor: FilmEditor;
  film: FakeFilm;
  fs: ReturnType<typeof disk>;
  frames: Frames;
  streams: ReturnType<typeof fakeStreams>;
  /** The hands are off the project for a while: its copy is made. */
  rest(): Promise<void>;
  reloads: number;
  /** `late`: the press came too late for MOSS's picker. */
  picks: { save?: FilePickResult; late?: boolean; /** What Import… is given, and the files whose permission still holds. */ open?: string[]; held?: Record<string, Uint8Array> };
  tool(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }>;
  /** With `holdReady`: lets the editor start (it says ready a moment later) and waits until the panel's frame is ready. */
  release(): Promise<void>;
}

/** A panel (real controller and editor) and the host half (real frames and tools), joined by a fake channel. */
export async function world(files: Record<string, Uint8Array>, o: { holdReady?: boolean; sequenceFrom?: string; /** Another page of a world that is there: its engine half goes on. */ of?: World; tab?: string; picks?: World["picks"]; /** In no session, as in MOSS's file tabs. */ aside?: { awaits: boolean } } = {}): Promise<World> {
  const app = appById("filmcraft")!;
  const streams = o.of?.streams ?? fakeStreams();
  const fs = o.of?.fs ?? disk(files);
  const frames = o.of?.frames ?? new Frames();
  const copies = new KeptCopies(undefined), clock = { skew: 0 };
  if (o.of === undefined) acceptChannels({ streams: streams.host }, "media", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, () => frames, copies);
  });
  const picks: World["picks"] = o.picks ?? {};
  // `holdReady`: the editor does not start until `release()`, so the panel's frame is there but not ready (a project opened then waits).
  let go!: () => void;
  const gate = o.holdReady === true ? new Promise<void>((r) => { go = r; }) : Promise.resolve();
  const w = { reloads: 0 } as { reloads: number };
  const editor = new FilmEditor(app, document, { confirmMs: 700, pollMs: 5, watchMs: 0, startMs: 700, nudgeMs: 10, reload: () => void w.reloads++ });
  const film = new FakeFilm(editor.canvas);
  const api = fakeApi({
    pluginId: "media",
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ stat: fs.stat, readBytes: fs.readBytes, pickSave: async () => { if (picks.late === true) throw new Error("files.pickSave goes only right after the user's own key press or click"); return picks.save ?? { cancelled: true }; }, pickOpen: async () => (picks.open === undefined ? { cancelled: true } : { grants: picks.open.map((name) => ({ token: `g-${name}`, name, kind: "file", access: "read", size: 5 })) }) as never,
      url: (t) => { const b = picks.held?.[t.slice(2)]; return b === undefined ? "http://127.0.0.1:9/gone" : `data:application/octet-stream;base64,${Buffer.from(b).toString("base64")}`; } }),
  });
  const ctl = new PanelController({ api, app, ...(o.aside !== undefined ? { aside: o.aside } : {}), session: "s1", sequenceFrom: o.sequenceFrom, editor, reconnectMs: 5, now: () => Date.now() + clock.skew, bundle: async () => ({
    base: "http://localhost/_p/media/editors/filmcraft-web/", version: app.version, files: { glue: app.glue, wasm: app.wasm },
    load: (async () => ({ default: async () => undefined, start: () => void gate.then(() => setTimeout(() => editor.canvas.dispatchEvent(new Event("filmcraft:ready")), 2)) })) as never,
  }) });
  if (o.tab !== undefined || o.aside !== undefined) ctl.setPlace(o.tab, false);
  live.push(ctl);
  await ctl.init();
  const untilReady = async () => {
    for (let i = 0; i < 400 && frames.list("filmcraft")[0]?.state?.ready !== true; i++) await new Promise((r) => setTimeout(r, 5));
    if (frames.list("filmcraft")[0]?.state?.ready !== true) throw new Error("the panel never became ready");
  };
  if (o.holdReady !== true) await untilReady();
  else for (let i = 0; i < 400 && frames.list("filmcraft")[0] === undefined; i++) await new Promise((r) => setTimeout(r, 5));
  const deps: ToolDeps = { frames, files: fs, downloads: { status: async () => ({ state: "ready", size: 1 }) }, timeoutMs: 3_000, saveTimeoutMs: 3_000, restartWaitMs: 300 };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(deps, name, args);
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  const rest = async () => { clock.skew += 30_000; for (let i = 0; i < 400 && ctl.view.kept !== "current"; i++) await new Promise((r) => setTimeout(r, 10)); if (ctl.view.kept !== "current") throw new Error("no copy was made"); };
  return { ctl, editor, film, fs, frames, streams, rest, get reloads() { return w.reloads; }, picks, tool, release: async () => { go?.(); await untilReady(); } } as World;
}
