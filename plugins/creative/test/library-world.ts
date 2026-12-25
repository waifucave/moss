// The Photo library with fakes: a fake editor (its photos, its backup, its restore, its `dirty` reports), a real controller, the real
// host half (frames, backup store, tools) joined by a fake channel, and a disk.
import { acceptChannels } from "@waifucave/moss-plugin-sdk";
import { fakeApi, fakeFiles as fakeSdkFiles, fakeStreams } from "@waifucave/moss-plugin-sdk/ui/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryController } from "../client/library";
import { RestoreNotStarted, type LightLike, type LightStatus, type PhotoRow } from "../client/light";
import { Frames } from "../host/frames";
import { servePanel } from "../host/index";
import { BackupStore } from "../host/library";
import { runTool, type ToolDeps } from "../host/tools";
import { LIBRARY } from "../shared/library";
import { disk } from "./world";

const enc = new TextEncoder();
const dec = new TextDecoder();
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const made: string[] = [];
export const tmpDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), "photo-library-test-"));
  made.push(d);
  return d;
};
/** Removes the folders this run of the tests made (each by its own exact path). */
export const cleanTmp = (): void => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
};

/** A backup the fake writes: a zip's first bytes then the photos as JSON, padded to `size`. */
export const fakeZip = (photos: PhotoRow[], size = 0): Uint8Array => {
  const body = enc.encode(`PK\x03\x04${JSON.stringify(photos)}`);
  if (body.length >= size) return body;
  const out = new Uint8Array(size);
  out.set(body);
  return out;
};
const photosOf = (zip: Uint8Array): PhotoRow[] => JSON.parse(dec.decode(zip.subarray(4)).replace(/\0+$/, "")) as PhotoRow[];

/** A zip's first bytes then zeros: exactly `n` bytes. */
export const padZip = (n: number): Uint8Array => {
  const out = new Uint8Array(n);
  out.set(enc.encode("PK\x03\x04"));
  return out;
};

export const samples = (): PhotoRow[] => Array.from({ length: 24 }, (_, i) => ({ id: i + 1, fileName: `sample-${i + 1}.jpg` }));

export class FakeLight implements LightLike {
  status: LightStatus = "idle";
  error?: string;
  list: PhotoRow[];
  created: boolean;
  /** The library folder the editor works in. */
  library = "library";
  log: string[] = [];
  exposure = new Map<number, number>();
  failBackup?: string;
  failRestore?: string;
  /** The editor's own question answered no. */
  noAnswer = false;
  backupSize = 0;
  restores: { bytes: Uint8Array; answerConfirm: boolean }[] = [];
  backups = 0;
  #next = 100;
  readonly #dirty = new Set<(d: boolean) => void>();
  readonly #change = new Set<() => void>();
  /** What a restore does to the frame: nothing (the test goes on in the same document). */
  constructor(o: { photos?: PhotoRow[]; created?: boolean } = {}) {
    this.list = o.photos ?? samples();
    this.created = o.created ?? true;
  }
  async start(): Promise<void> {
    this.log.push("start");
    this.status = "ready";
    for (const f of [...this.#change]) f();
  }
  attach(): void {}
  onDirty(fn: (d: boolean) => void): () => void { this.#dirty.add(fn); return () => this.#dirty.delete(fn); }
  readonly #file = new Set<(f: { name: string; bytes: Uint8Array }) => void>();
  onFile(fn: (f: { name: string; bytes: Uint8Array }) => void): () => void { this.#file.add(fn); return () => this.#file.delete(fn); }
  /** The editor's own window exports. */
  handOut(name: string, bytes: Uint8Array): void { for (const f of [...this.#file]) f({ name, bytes }); }
  onChange(fn: () => void): () => void { this.#change.add(fn); return () => this.#change.delete(fn); }
  /** The editor's own `lightcraft:dirty` reports. */
  changed(): void {
    for (const f of [...this.#dirty]) f(true);
    for (const f of [...this.#dirty]) f(false);
  }
  async command(id: string, params: any = {}): Promise<any> {
    this.log.push(id);
    if (id === "photo.inspect") {
      const p = this.list.find((x) => x.id === (params.id ?? this.list[0]?.id));
      if (p === undefined) throw new Error(`no such photo ${params.id}`);
      return { id: p.id, fileName: p.fileName, width: 640, height: 480, deleted: false, history: this.exposure.has(p.id) ? ["Exposure"] : [], develop: { light: { exposure: this.exposure.get(p.id) ?? 0 } } };
    }
    if (id === "develop.set") {
      for (const pid of params.ids ?? []) {
        this.exposure.set(pid, params.values["light.exposure"]);
        const p = this.list.find((x) => x.id === pid);
        if (p !== undefined) p.edited = true;
      }
      this.changed();
      return null;
    }
    return { ok: true, id };
  }
  async photos(limit: number): Promise<{ total: number; photos: PhotoRow[] }> {
    this.log.push("photos");
    return { total: this.list.length, photos: this.list.slice(0, limit).map((p) => ({ ...p })) };
  }
  async add(name: string, bytes: Uint8Array): Promise<PhotoRow> {
    if (bytes.length === 0) throw new Error("empty");
    const row = { id: this.#next++, fileName: name, width: 640, height: 480 };
    this.list.push(row);
    this.changed();
    return row;
  }
  async exportPhoto(_id: number, ext: string): Promise<Uint8Array> {
    const heads: Record<string, number[]> = { jpg: [0xff, 0xd8, 0xff, 0xe0], png: [0x89, 0x50, 0x4e, 0x47], tif: [0x49, 0x49, 0x2a, 0], webp: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50] };
    return Uint8Array.from([...heads[ext]!, 1, 2, 3]);
  }
  async backup(): Promise<Uint8Array> {
    this.backups++;
    if (this.failBackup !== undefined) throw new Error(this.failBackup);
    return fakeZip(this.list, this.backupSize);
  }
  async isNew(): Promise<boolean> { return this.created; }
  /** Reads of the active library that fail before one answers. */
  failReads = 0;
  async activeLibrary(): Promise<string> {
    if (this.failReads-- > 0) throw new Error("the editor didn't answer");
    return this.library;
  }
  async restore(bytes: Uint8Array, o: { answerConfirm: boolean }): Promise<void> {
    this.log.push("restore");
    this.restores.push({ bytes, answerConfirm: o.answerConfirm });
    if (this.noAnswer) throw new RestoreNotStarted("the editor did not start the restore (its question was answered no)");
    if (this.failRestore !== undefined) throw new Error(this.failRestore);
    this.list = photosOf(bytes);
    this.created = false;
    this.library = `library-restored-${Date.now()}`;
  }
}

export interface LibraryWorld {
  ctl: LibraryController;
  light: FakeLight;
  frames: Frames;
  store: BackupStore;
  dir: string;
  fs: ReturnType<typeof disk>;
  guard: Map<string, string>;
  confirms: string[];
  answer: { confirm: boolean };
  /** `asked`: how often the save or folder picker was asked for. */
  picks: { save?: unknown; open?: unknown; folder?: unknown; asked?: number };
  tool(name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }>;
  /** Waits until the host half knows the panel as ready (its editor up and its library the person's). */
  ready(): Promise<void>;
}

export const live: LibraryController[] = [];

export async function libraryWorld(o: { dir?: string; light?: FakeLight; files?: Record<string, Uint8Array>; debounceMs?: number; guard?: Map<string, string>; reloadWaitMs?: number; downloaded?: boolean; waitReady?: boolean; existing?: Set<string> } = {}): Promise<LibraryWorld> {
  const dir = o.dir ?? tmpDir();
  const light = o.light ?? new FakeLight();
  const streams = fakeStreams();
  const fs = disk(o.files ?? {});
  const frames = new Frames();
  const store = new BackupStore(dir);
  acceptChannels({ streams: streams.host }, "creative", (ch, meta) => {
    if (frames.add(ch, meta ?? ch.meta) !== undefined) servePanel(ch, () => fs, () => store);
  });
  const picks: LibraryWorld["picks"] = {};
  const guard = o.guard ?? new Map<string, string>();
  const api = fakeApi({
    pluginId: "creative",
    downloads: {
      status: async () => (o.downloaded === false ? { state: "absent", size: LIBRARY.size } : { state: "ready", size: LIBRARY.size, base: `http://localhost/_x/creative/${LIBRARY.id}/` }),
      list: async () => [], fetch: async () => ({ base: `http://localhost/_x/creative/${LIBRARY.id}/` }),
      read: (async () => { throw new Error("no read"); }) as never,
      program: (async () => { throw new Error("no program"); }) as never,
      import: (async () => ({ default: async () => undefined })) as never,
    },
    host: { call: async () => ({ ok: true }) as never, on: () => () => undefined },
    streams: streams.frame(),
    files: fakeSdkFiles({ stat: (async (t: string) => (o.existing?.has(t) ? { path: t, type: "file", size: 5, modifiedAt: 0, executable: false } : null)) as never, pickSave: async () => ((picks.asked = (picks.asked ?? 0) + 1), picks.save ?? { cancelled: true }) as never, pickOpen: async () => (picks.open ?? { cancelled: true }) as never, pickFolder: async () => ((picks.asked = (picks.asked ?? 0) + 1), picks.folder ?? { cancelled: true }) as never, url: (t) => `https://files.invalid/${t}` }),
  });
  const ctl = new LibraryController({ api, editor: light, session: "s1", reconnectMs: 5, debounceMs: o.debounceMs ?? 40, reloadWaitMs: o.reloadWaitMs ?? 30, readAgainMs: 5, guard: { getItem: (k) => guard.get(k) ?? null, setItem: (k, v) => void guard.set(k, v), removeItem: (k) => void guard.delete(k) } });
  live.push(ctl);
  const confirms: string[] = [];
  const answer = { confirm: true };
  const deps: ToolDeps = { frames, files: fs, downloads: { status: async () => ({ state: o.downloaded === false ? "absent" : "ready", size: 1 }) as never }, timeoutMs: 3_000, saveTimeoutMs: 3_000, library: { store, confirm: async (t) => { confirms.push(t); return answer.confirm; } } };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(deps, name, args);
    return { text: (r.content[0] as { text: string }).text, error: r.isError === true };
  };
  const ready = async () => {
    for (let i = 0; i < 600 && frames.list(LIBRARY.id)[0]?.state?.ready !== true; i++) await sleep(5);
    if (frames.list(LIBRARY.id)[0]?.state?.ready !== true) throw new Error("the Photo library panel never became ready");
  };
  await ctl.init();
  if (o.waitReady !== false) await ready();
  return { ctl, light, frames, store, dir, fs, guard, confirms, answer, picks, tool, ready };
}
