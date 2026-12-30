// Copies of unsaved work, in a plugin's own data folder on this computer (`<home>/plugin-data/<id>/kept`: never synced, and gone with "Erase
// everything"): a folder for each document with what it is of and its newest copy, as Mochi Maker's, written beside the old one and put in its place
// whole, as the Photo library's backup. One of a private chat stays in memory. Used by the host halves of the editors (Office, Creative, Media,
// Whiteboard). The person's own file is only ever read here.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { Channel, FilesApi } from "@waifucave/moss-plugin-sdk";
import { KEPT_MAX, type KeptBy, type KeptFound, type KeptOf, type KeptToHost } from "../shared/kept-wire";

/** How long a copy waits for the person. */
export const KEPT_MS = 14 * 24 * 60 * 60_000;
/** All of a plugin's copies together, and how many: the oldest go first. */
export const KEPT_TOTAL = 256 * 1024 * 1024;
export const KEPT_MOST = 40;
/** How long one in memory outlives its panel: a page that stopped is back sooner. */
export const PRIVATE_MS = 60_000;

/** A file as it is now: what it holds (as `was` says it) and when it was last written. Undefined: there is none, or it can't be read. */
export type FileNow = (file: string) => Promise<{ held: string; at: number } | undefined>;

/** The same through MOSS's files, a piece at a time. */
export const fileNow = (files: () => Pick<FilesApi, "stat" | "readBytes">, piece = 4 * 1024 * 1024): FileNow => async (file) => {
  const st = await files().stat(file);
  if (st === null || st.type !== "file") return undefined;
  const hash = createHash("sha256");
  for (let at = 0; at < st.size; ) {
    const part = await files().readBytes(file, { offset: at, length: Math.min(piece, st.size - at) });
    if (part.length === 0) break;
    hash.update(part);
    at += part.length;
  }
  return { held: hash.digest("hex"), at: st.modifiedAt };
};

interface Kept extends KeptFound { size: number; copy?: string; bytes?: Uint8Array }

/** Who holds a copy: a channel, and the panel and tab behind it, which a new channel of the same ones takes over. */
interface Holder { channel?: Channel; by?: KeptBy }

const ID = /^[a-z0-9-]{8,64}$/;
/** Two spellings of one place (a Mac's and Windows' disks take both for one name, Linux' don't). */
const placeKey = (file: string): string => { const at = file.replace(/\\/g, "/").replace(/\/+/g, "/"); return process.platform === "linux" ? at : at.toLowerCase(); };
const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
const text = (v: unknown, max = 4096): string | undefined => (typeof v === "string" && v !== "" && v.length <= max ? v : undefined);

export class KeptCopies {
  readonly #kept = new Map<string, Kept>();
  /** The panel each copy is of, while it is there. */
  readonly #owner = new Map<string, Holder>();
  /** Copies a page took to open and hasn't said to stand. */
  readonly #opening = new Set<string>();
  #read?: Promise<void>;
  /** Copies that couldn't be read when they were looked at (a lock on Windows): looked at again the next time. */
  #unread: string[] | undefined;
  #tending?: ReturnType<typeof setInterval>;
  #line: Promise<unknown> = Promise.resolve();
  readonly #dir?: string;

  constructor(dataFolder: string | undefined, private readonly o: { now?: () => number; later?: (fn: () => void, ms: number) => void; total?: number; most?: number } = {}) {
    if (dataFolder !== undefined) this.#dir = join(dataFolder, "kept");
  }

  #now(): number { return (this.o.now ?? Date.now)(); }

  /** One after another: a drop never overtakes the copy before it. */
  #serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#line.then(job, job);
    this.#line = run.catch(() => undefined);
    return run;
  }

  /** What an earlier run left. A copy cut short is no copy. */
  #load(): Promise<void> {
    return (this.#read ??= (async () => {
      const dir = this.#dir;
      if (dir === undefined) return;
      for (const id of this.#unread?.splice(0) ?? await readdir(dir).catch((e: unknown) => { if (!missing(e)) this.#read = undefined; return [] as string[]; })) {
        if (!ID.test(id) || this.#kept.has(id)) continue;
        let meta: string;
        try {
          meta = await readFile(join(dir, id, "meta.json"), "utf8");
        } catch (e) {
          if (missing(e)) await rm(join(dir, id), { recursive: true, force: true }).catch(() => undefined);
          else { (this.#unread ??= []).push(id); this.#read = undefined; }
          continue;
        }
        try {
          const m = JSON.parse(meta) as Kept;
          if (typeof m.at !== "number" || typeof m.size !== "number" || text(m.app) === undefined || text(m.name) === undefined || !/^copy-\d+$/.test(m.copy ?? "")) throw new Error("not a copy");
          this.#kept.set(id, { ...m, id });
        } catch {
          await rm(join(dir, id), { recursive: true, force: true }).catch(() => undefined);
        }
      }
      await this.#prune();
    })());
  }

  /** From the start of the plugin on: copies nobody comes back for go when their time is up, whether or not an editor is opened. */
  tend(): void {
    const look = () => void this.#serial(async () => { await this.#load(); await this.#prune(); }).catch(() => undefined);
    look();
    this.#tending ??= setInterval(look, 12 * 60 * 60_000);
    (this.#tending as { unref?(): void }).unref?.();
  }
  end(): void { clearInterval(this.#tending); this.#tending = undefined; }

  async #forget(id: string): Promise<void> {
    this.#opening.delete(id);
    this.#owner.delete(id);
    if (this.#kept.delete(id) && this.#dir !== undefined) await rm(join(this.#dir, id), { recursive: true, force: true }).catch(() => undefined);
  }

  /** Old ones go, then the oldest until the rest fits; one a panel is working on stays. */
  async #prune(but?: string): Promise<void> {
    const now = this.#now();
    for (const k of [...this.#kept.values()]) if (now - k.at > KEPT_MS && !this.#owner.has(k.id)) await this.#forget(k.id);
    const oldest = [...this.#kept.values()].sort((a, b) => a.at - b.at);
    let total = oldest.reduce((n, k) => n + k.size, 0), count = oldest.length;
    for (const k of oldest) {
      if (total <= (this.o.total ?? KEPT_TOTAL) && count <= (this.o.most ?? KEPT_MOST)) return;
      if (k.id === but || this.#owner.has(k.id)) continue;
      total -= k.size;
      count--;
      await this.#forget(k.id);
    }
  }

  async save(id: string, of: KeptOf, bytes: Uint8Array, disk: boolean): Promise<number> {
    if (!ID.test(id)) throw new Error("not a copy's name");
    if (bytes.length === 0 || bytes.length > KEPT_MAX) throw new Error("this document is too large to keep a copy of");
    await this.#load();
    const dir = this.#dir, was = this.#kept.get(id), at = Math.max(this.#now(), (was?.at ?? 0) + 1);
    const of_: KeptOf = { app: of.app, name: of.name, ...(of.tab !== undefined ? { tab: of.tab } : {}), ...(of.file !== undefined ? { file: of.file } : {}), ...(of.was !== undefined ? { was: of.was } : {}), ...(of.target !== undefined ? { target: of.target } : {}) };
    const next: Kept = { ...of_, id, at, size: bytes.length };
    if (!disk || dir === undefined) {
      if (was?.copy !== undefined) await this.#forget(id);
      this.#kept.set(id, { ...next, bytes });
      await this.#prune(id);
      return at;
    }
    const own = join(dir, id), copy = `copy-${at}`;
    await mkdir(own, { recursive: true });
    try {
      await writeFile(join(own, `${copy}.part`), bytes, { mode: 0o600 });
      await rename(join(own, `${copy}.part`), join(own, copy));
      await writeFile(join(own, "meta.json.part"), JSON.stringify({ ...next, copy }), { mode: 0o600 });
      await rename(join(own, "meta.json.part"), join(own, "meta.json"));
    } catch (e) {
      // The one before it stays whole.
      for (const f of [`${copy}.part`, copy, "meta.json.part"]) await rm(join(own, f), { force: true }).catch(() => undefined);
      throw e;
    }
    this.#kept.set(id, { ...next, copy });
    if (was?.copy !== undefined) await rm(join(own, was.copy), { force: true }).catch(() => undefined);
    await this.#prune(id);
    return at;
  }

  /** Another panel is working on this copy. The page before this one in its own tab isn't another, though it may not be gone yet. */
  #others(id: string, who: Holder | undefined): boolean {
    const has = this.#owner.get(id);
    if (has === undefined || (who?.channel !== undefined && has.channel === who.channel)) return false;
    return !(who?.by !== undefined && has.by !== undefined && (has.by.panel === who.by.panel || (has.by.tab !== undefined && has.by.tab === who.by.tab)));
  }

  /** The newest copy of what is asked for, with what the person must know of it: that its file changed since is said, and never a reason to let it go. */
  async find(by: { app: string; tab?: string; file?: string; fresh?: true; id?: string; not?: string }, who: Holder | undefined, now: FileNow): Promise<KeptFound | undefined> {
    await this.#load();
    await this.#prune();
    const file = by.file === undefined ? undefined : placeKey(by.file);
    const of = [...this.#kept.values()].filter((k) => k.app === by.app && k.id !== by.not && !this.#others(k.id, who) && (by.id !== undefined ? k.id === by.id : by.tab !== undefined ? k.tab === by.tab
      : (file !== undefined ? k.file !== undefined && placeKey(k.file) === file : by.fresh === true && k.file === undefined && k.tab === undefined)));
    for (const k of of.sort((a, b) => b.at - a.at)) {
      // Taken away with its conversation.
      if (k.copy !== undefined && this.#dir !== undefined && await stat(join(this.#dir, k.id, k.copy)).then(() => false, missing)) {
        await this.#forget(k.id);
        continue;
      }
      const is = k.file === undefined ? undefined : await now(k.file).catch(() => undefined);
      const { size: _s, copy: _c, bytes: _b, ...found } = k;
      return { ...found, ...(is !== undefined && (k.was !== undefined ? is.held !== k.was : is.at > k.at) ? { changed: true as const } : {}), ...(this.#opening.has(k.id) ? { stopped: true as const } : {}) };
    }
    return undefined;
  }

  async read(id: string): Promise<Uint8Array> {
    await this.#load();
    const k = this.#kept.get(id);
    if (k?.bytes !== undefined) return k.bytes;
    if (k?.copy === undefined || this.#dir === undefined) throw new Error("this copy isn't there any more");
    return new Uint8Array(await readFile(join(this.#dir, id, k.copy)));
  }

  /** `id` is this panel's document from now on. When the panel goes, a copy in memory goes too, a while later. */
  #own(id: string, channel: Channel, by: KeptBy | undefined): void {
    const was = this.#owner.get(id);
    this.#owner.set(id, { channel, ...(by !== undefined ? { by } : {}) });
    if (was?.channel === channel) return;
    channel.onClose(() => {
      if (this.#owner.get(id)?.channel !== channel) return;
      this.#owner.delete(id);
      const later = this.o.later ?? ((fn: () => void, ms: number) => { (setTimeout(fn, ms) as { unref?(): void }).unref?.(); });
      if (this.#kept.get(id)?.copy === undefined) later(() => { if (!this.#owner.has(id) && this.#kept.get(id)?.copy === undefined) this.#kept.delete(id); }, PRIVATE_MS);
    });
  }

  /** The panel on `channel` has just written its document to a file, and named the copy of it: that goes, whether or not the panel is still there to say so. */
  async saved(channel: Channel, id: unknown): Promise<void> {
    if (typeof id !== "string") return;
    await this.#serial(async () => {
      await this.#load();
      if (!this.#others(id, { channel })) await this.#forget(id);
    }).catch(() => undefined);
  }

  /** A panel's own request over its channel. */
  serve(channel: Channel, m: KeptToHost, bytes: Uint8Array | undefined, reply: { (msg: unknown, bytes?: Uint8Array): Promise<void>; fail(text: string): Promise<void> }, now: FileNow): Promise<void> {
    return this.#serial(async () => {
      try {
        const panel = text(m.by?.panel, 64), tab = text(m.by?.tab), by = panel === undefined ? undefined : { panel, ...(tab !== undefined ? { tab } : {}) };
        const who: Holder = { channel, ...(by !== undefined ? { by } : {}) };
        switch (m.op) {
          case "kept-save": {
            const app = text(m.of?.app, 64), name = text(m.of?.name, 512);
            if (bytes === undefined || app === undefined || name === undefined) throw new Error("no copy came");
            if (this.#others(m.id, who)) return void (await reply({ taken: true }));
            const at = await this.save(m.id, { ...m.of, app, name }, bytes, m.disk === true);
            this.#own(m.id, channel, by);
            this.#opening.delete(m.id);
            return void (await reply({ at }));
          }
          case "kept-find":
            return void (await reply({ kept: (await this.find(m, who, now)) ?? null }));
          case "kept-read": {
            if (this.#others(m.id, who)) throw new Error("another panel has this copy open");
            const got = await this.read(m.id);
            this.#own(m.id, channel, by);
            this.#opening.add(m.id);
            return void (await reply({ ok: true }, got));
          }
          case "kept-hold": {
            await this.#load();
            const there = this.#kept.has(m.id) && !this.#others(m.id, who);
            if (there) {
              this.#own(m.id, channel, by);
              this.#opening.delete(m.id);
            }
            return void (await reply({ there }));
          }
          case "kept-drop":
            await this.#load();
            if (!this.#others(m.id, who)) await this.#forget(m.id);
            return void (await reply({ ok: true }));
        }
      } catch (e) {
        await reply.fail(e instanceof Error ? e.message : String(e));
      }
    });
  }
}
