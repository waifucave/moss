// The files the library keeps on this environment: what a bot or session attached to a message, and what the person attached. A copy made at
// the sending, so the original may change; each content once, however often it was sent. `<home>/library/`, which a bot reads as the rest of the home and only the engine writes:
//
//   files/<ab>/<sha256>   the contents
//   kept.jsonl            what was kept, handed on to the main environment, and deleted (one line each, the last word on an id counts)
//   incoming/             what is still being copied
//
// The main environment holds them for good; any other only until the main one has them (`index.ts`).
import { randomBytes, createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { KeptFileId } from "@waifucave/moss-protocol";

/** The largest file the library takes, and what it leaves free on the disk. */
export const KEPT_FILE_MAX = 1024 ** 3;
export const KEPT_LEAVES_FREE = 5 * 1024 ** 3;
const HASH_CHUNK = 1024 * 1024;

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
/** One sending of a file. */
export const Kept = z.object({
  id: KeptFileId, name: z.string().min(1).max(255), size: z.number().int().nonnegative(), at: z.number().finite(), sha: Sha,
  /** Who attached it, in which conversation, and the environment it was sent on. */
  by: z.enum(["session", "person"]), session: z.string().max(256).optional(), bot: z.string().max(128).optional(), from: z.string().max(200),
});
export type Kept = z.infer<typeof Kept>;
/** One whose copy isn't finished: the original as it was at the sending, to begin again from after a restart. */
const Copying = Kept.omit({ sha: true }).extend({ /** None: it was being brought from another environment, and isn't begun again. */ of: z.object({ path: z.string(), mtimeMs: z.number() }).optional() });
type Copying = z.infer<typeof Copying>;
const Gone = z.object({ id: KeptFileId, at: z.number() });
const Line = z.union([z.object({ kept: Kept }), z.object({ copying: Copying }), z.object({ gone: Gone }), z.object({ drop: KeptFileId })]);

export type NotKept = "large" | "full" | "missing";
export interface Taking {
  /** A file here, or what writes one that lies on another environment into the place it is given. */
  from: { path: string; /** Why this session may not read it, judged at its real place. */ refused?(real: string): Promise<string | undefined> } | { size: number; fill(part: string): Promise<void> };
  name: string; by: Kept["by"]; session?: string; bot?: string;
}
export const newKeptId = (): string => `file_${randomBytes(16).toString("hex")}`;

export class KeptStore {
  readonly #kept = new Map<string, Kept>();
  readonly #copying = new Map<string, { of: Copying; done: Promise<Kept | undefined> }>();
  readonly #gone = new Map<string, number>();
  readonly ready: Promise<void>;
  /** Being taken, by the id that was given for it. */
  readonly #begun = new Map<string, Promise<void>>();
  #writing: Promise<void> = Promise.resolve();
  /** One at a time: a content coming in with its record, and one leaving with its last. */
  #turn: Promise<unknown> = Promise.resolve();
  readonly #dir: string;
  constructor(private readonly o: { home: string; self(): string; now(): number; /** Tests: what is free on the disk. */ free?(): Promise<number>; /** What is held changed; `more`: there is something new. */ changed?(more: boolean): void; log?(line: string): void }) {
    this.#dir = join(o.home, "library");
    this.ready = this.#load().catch((err: unknown) => { this.#log(`what it holds couldn't be read: ${said(err)}`); });
  }

  /** Keeps a file as it is now. The copy is waited for up to `waitMs`; one that takes longer goes on behind. */
  take(t: Taking, waitMs = 8_000, id = newKeptId()): Promise<{ id: string } | { why: NotKept }> {
    const taking = this.#take(t, waitMs, id);
    const begun = taking.then(() => {}, () => {}).finally(() => { this.#begun.delete(id); });
    this.#begun.set(id, begun);
    return taking;
  }

  async #take(t: Taking, waitMs: number, id: string): Promise<{ id: string } | { why: NotKept }> {
    await this.ready;
    const path = "path" in t.from ? await realpath(t.from.path).catch(() => undefined) : undefined;
    const real = path === undefined ? undefined : await stat(path).catch(() => undefined);
    if ("path" in t.from && (!real?.isFile() || await t.from.refused?.(path!) !== undefined)) return { why: "missing" };
    const st = { size: "size" in t.from ? t.from.size : real!.size };
    if (st.size > KEPT_FILE_MAX) return { why: "large" };
    if (!(await this.room(st.size))) return { why: "full" };
    const of: Copying = { id, name: t.name.slice(0, 255), size: st.size, at: this.o.now(), by: t.by, from: this.o.self(), ...(t.session === undefined ? {} : { session: t.session }), ...(t.bot === undefined ? {} : { bot: t.bot }), ...("path" in t.from ? { of: { path: t.from.path, mtimeMs: real!.mtimeMs } } : {}) };
    if (!(await this.#write({ copying: of }))) return { why: "full" };
    const done = this.#copy(of, "fill" in t.from ? t.from.fill : undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((r) => { timer = setTimeout(() => r("late"), waitMs); });
    const got = await Promise.race([done, late]).finally(() => clearTimeout(timer));
    return got === undefined ? { why: (await this.room(st.size)) ? "missing" : "full" } : { id };
  }

  /** Whether `size` more bytes leave enough free. */
  async room(size: number): Promise<boolean> {
    try {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      const free = this.o.free === undefined ? await statfs(this.#dir).then((s) => Number(s.bavail) * Number(s.bsize)) : await this.o.free();
      return free - size >= KEPT_LEAVES_FREE;
    } catch { return false; }
  }

  get(id: string): Kept | undefined { return this.#kept.get(id); }
  isGone(id: string): boolean { return this.#gone.has(id); }
  /** What is held whole, the newest first. */
  list(): Kept[] { return [...this.#kept.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1)); }
  gone(): { id: string; at: number }[] { return [...this.#gone].map(([id, at]) => ({ id, at })); }
  /** Still being copied here. */
  copying(): number { return this.#copying.size; }
  /** The space the contents take, each once. */
  bytes(): number {
    const seen = new Map<string, number>();
    for (const k of this.#kept.values()) seen.set(k.sha, k.size);
    return [...seen.values()].reduce((a, b) => a + b, 0);
  }
  pathOf(k: Kept): string { return join(this.#dir, "files", k.sha.slice(0, 2), k.sha); }
  has(sha: string): boolean { for (const k of this.#kept.values()) if (k.sha === sha) return true; return false; }

  /** One held here, waiting for its copy when that is under way. */
  async find(id: string): Promise<Kept | undefined> { await this.ready; await this.#begun.get(id); return this.#kept.get(id) ?? await this.#copying.get(id)?.done; }

  /** One another environment kept whose content is here already. */
  async add(k: Kept): Promise<boolean> {
    await this.ready;
    return this.#inTurn(async () => !this.#gone.has(k.id) && this.has(k.sha) && await this.#keep(k));
  }

  /** Where a content coming from another environment is put together, and how much of it is there from before. */
  async part(sha: string): Promise<{ path: string; has: number }> {
    const dir = join(this.#dir, "incoming"), path = join(dir, `${Sha.parse(sha)}.part`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return { path, has: (await stat(path).catch(() => undefined))?.size ?? 0 };
  }

  /** A content that came whole: taken only if it is what its record says. */
  async receive(k: Kept, part: string): Promise<boolean> {
    await this.ready;
    if (this.#gone.has(k.id) || (await stat(part)).size !== k.size || (await shaOf(part)) !== k.sha) { await rm(part, { force: true }); return false; }
    return this.#place(k, part);
  }

  /** The person deleted these. The content goes with the last id that has it. */
  async remove(ids: readonly string[], at = this.o.now()): Promise<void> {
    await this.ready;
    for (const id of ids) {
      if (this.#gone.has(id)) continue;
      this.#gone.set(id, at);
      await this.#write({ gone: { id, at } });
      await this.#let(id);
    }
    if (ids.length > 0) this.o.changed?.(true);
  }

  /** The main environment has these, or knows they are deleted: nothing of them stays here. */
  async handedOn(ids: readonly string[]): Promise<void> {
    for (const id of ids) { this.#gone.delete(id); await this.#write({ drop: id }); await this.#let(id); }
    if (ids.length > 0) this.o.changed?.(false);
  }

  async read(k: Kept, offset: number, max: number): Promise<Buffer> {
    const h = await open(this.pathOf(k), "r");
    try { const buf = Buffer.alloc(Math.max(0, Math.min(max, k.size - offset))); return buf.subarray(0, (await h.read(buf, 0, buf.length, offset)).bytesRead); } finally { await h.close(); }
  }

  async close(): Promise<void> { await this.#turn; await this.#writing; }

  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(fn);
    this.#turn = done.catch(() => {});
    return done;
  }

  #let(id: string): Promise<void> {
    return this.#inTurn(async () => {
      const k = this.#kept.get(id);
      this.#kept.delete(id);
      if (k !== undefined && !this.has(k.sha)) await rm(this.pathOf(k), { force: true }).catch(() => {});
    });
  }

  #copy(c: Copying, fill?: (part: string) => Promise<void>): Promise<Kept | undefined> {
    const done = (async () => {
      const part = join(this.#dir, "incoming", c.id);
      try {
        await mkdir(join(this.#dir, "incoming"), { recursive: true, mode: 0o700 });
        // (A disk that can share the content does: such a copy takes no time and no space.)
        if (fill !== undefined) await fill(part); else await copyFile(c.of!.path, part, constants.COPYFILE_FICLONE);
        await chmod(part, 0o600);
        const { of: _of, ...rest } = c;
        const k: Kept = { ...rest, size: (await stat(part)).size, sha: await shaOf(part) };
        if (this.#gone.has(c.id)) { await rm(part, { force: true }); return undefined; }
        return (await this.#place(k, part)) ? k : undefined;
      } catch (err) {
        this.#log(`a file wasn't kept: ${said(err)}`);
        await rm(part, { force: true }).catch(() => {});
        await this.#write({ drop: c.id });
        return undefined;
      } finally { this.#copying.delete(c.id); }
    })();
    this.#copying.set(c.id, { of: c, done });
    return done;
  }

  /** A content into its place, with its record. */
  async #place(k: Kept, part: string): Promise<boolean> {
    const h = await open(part, "r+");
    try { await h.sync(); } finally { await h.close(); }
    return this.#inTurn(async () => {
      const at = this.pathOf(k);
      if ((await stat(at).catch(() => undefined))?.size === k.size) await rm(part, { force: true });
      else { await mkdir(join(at, ".."), { recursive: true, mode: 0o700 }); await rename(part, at); }
      return this.#keep(k);
    });
  }

  async #keep(k: Kept): Promise<boolean> {
    if (!(await this.#write({ kept: k }))) return false;
    this.#kept.set(k.id, k);
    this.o.changed?.(true);
    return true;
  }

  #write(line: z.input<typeof Line>): Promise<boolean> {
    const wrote = this.#writing.then(async () => {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      const h = await open(join(this.#dir, "kept.jsonl"), "a", 0o600);
      // (On the disk before another environment lets go of its copy.)
      try { await h.appendFile(`${JSON.stringify(line)}\n`); await h.sync(); } finally { await h.close(); }
    });
    this.#writing = wrote.catch(() => {});
    return wrote.then(() => true, (err: unknown) => { this.#log(`the record wasn't written: ${said(err)}`); return false; });
  }

  async #load(): Promise<void> {
    const file = join(this.#dir, "kept.jsonl"), text = await readFile(file, "utf8").catch(() => "");
    if (text === "") return;
    const copying = new Map<string, Copying>();
    let lines = 0;
    for (const raw of text.split("\n")) {
      if (raw === "") continue;
      lines++;
      let line: z.infer<typeof Line>;
      try { line = Line.parse(JSON.parse(raw)); } catch { continue; } // (one cut off when the engine ended)
      if ("copying" in line) copying.set(line.copying.id, line.copying);
      else if ("kept" in line) { copying.delete(line.kept.id); this.#kept.set(line.kept.id, line.kept); }
      else if ("gone" in line) { copying.delete(line.gone.id); this.#kept.delete(line.gone.id); this.#gone.set(line.gone.id, line.gone.at); }
      else { copying.delete(line.drop); this.#kept.delete(line.drop); this.#gone.delete(line.drop); }
    }
    for (const [id, k] of this.#kept) if ((await stat(this.pathOf(k)).catch(() => undefined))?.size !== k.size) this.#kept.delete(id);
    // What came in part from another environment goes on; the rest of that folder is begun again.
    for (const name of await readdir(join(this.#dir, "incoming")).catch(() => [])) if (!name.endsWith(".part")) await rm(join(this.#dir, "incoming", name), { force: true }).catch(() => {});
    if (lines > 200 && lines > 2 * (this.#kept.size + this.#gone.size)) {
      const now: z.input<typeof Line>[] = [...[...this.#kept.values()].map((kept) => ({ kept })), ...this.gone().map((gone) => ({ gone })), ...[...copying.values()].map((c) => ({ copying: c }))];
      await writeFile(`${file}.new`, now.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
      await rename(`${file}.new`, file);
    }
    // One whose copy the engine's end cut off: made again while the original is what it was at the sending.
    for (const c of copying.values()) {
      const st = c.of === undefined ? undefined : await stat(c.of.path).catch(() => undefined);
      if (st?.isFile() && st.size === c.size && st.mtimeMs === c.of!.mtimeMs) void this.#copy(c); else await this.#write({ drop: c.id });
    }
  }

  #log(line: string): void { this.o.log?.(`library files: ${line}`); }
}

const said = (err: unknown): string => (err instanceof Error ? (err as { code?: string }).code ?? err.message : String(err));

async function shaOf(path: string): Promise<string> {
  const h = await open(path, "r"), hash = createHash("sha256"), buf = Buffer.alloc(HASH_CHUNK);
  try {
    for (;;) {
      const { bytesRead } = await h.read(buf, 0, buf.length, null);
      if (bytesRead === 0) return hash.digest("hex");
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally { await h.close(); }
}
