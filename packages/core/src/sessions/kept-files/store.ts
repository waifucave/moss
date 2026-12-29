// The files the library keeps on this environment: what a bot or session attached to a message, and what the person attached. A copy made at
// the sending, so the original may change; each content once, however often it was sent. `<home>/library/`, which a bot reads as the rest of the home and only the engine writes:
//
//   files/<ab>/<sha256>   the contents
//   kept.jsonl            what was kept, handed on to the main environment, deleted, and found damaged (one line each, the last word counts)
//   incoming/             what is still being copied
//
// The main environment holds them for good; any other only until the main one has them (`index.ts`).
import { randomBytes, createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { KEPT_FILE_MAX, KeptFileId } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { fsWriteIo } from "../../file-writes";
import { during } from "../../loop-watch";

/** The largest file the library takes, and what it leaves free on the disk. */
export const KEPT_LEAVES_FREE = 5 * 1024 ** 3;
const HASH_CHUNK = 1024 * 1024;

const Sha = z.string().regex(/^[0-9a-f]{64}$/);
/** One sending of a file. */
export const Kept = z.looseObject({
  id: KeptFileId, name: z.string().min(1).max(255), size: z.number().int().nonnegative(), at: z.number().finite(), sha: Sha,
  /** Who attached it, in which conversation, and the environment it was sent on. */
  by: z.string().min(1).max(64), session: z.string().max(256).optional(), bot: z.string().max(128).optional(), from: z.string().max(200),
});
export type Kept = z.infer<typeof Kept>;
/** One whose copy isn't finished: the original as it was at the sending, to begin again from after a restart. */
const Copying = Kept.omit({ sha: true }).extend({ /** None: it was being brought from another environment, and isn't begun again. */ of: z.object({ path: z.string(), mtimeMs: z.number() }).optional() });
type Copying = z.infer<typeof Copying>;
const Gone = z.object({ id: KeptFileId, at: z.number() });
const COPY_LOOKED_FOR_MS = 30 * 86_400_000;
const Line = z.union([z.object({ kept: Kept }), z.object({ copying: Copying }), z.object({ gone: Gone }), z.object({ drop: KeptFileId }),
  /** A content that isn't what its record says any more, and one that is again. */ z.object({ damaged: Sha }), z.object({ mended: Sha })]);

export type NotKept = "large" | "full" | "missing";
export interface Taking {
  /** A file here, or what writes one that lies on another environment into the place it is given. */
  from: { path: string; /** Why this session may not read it, judged at its real place. */ refused?(real: string): Promise<string | undefined> } | { size: number; fill(part: string): Promise<void> };
  name: string; by: "session" | "person"; session?: string; bot?: string;
}
export const newKeptId = (): string => `file_${randomBytes(16).toString("hex")}`;

/** How a kept content is looked at and read whole, so a test can fail one as a disk does. */
export const keptDisk = { stat: (path: string) => stat(path, { bigint: true }), sha: (path: string): Promise<string> => shaOf(path) };

export class KeptStore {
  readonly #kept = new Map<string, Kept>();
  readonly #copying = new Map<string, { of: Copying; done: Promise<Kept | undefined> }>();
  readonly #gone = new Map<string, number>();
  /** The contents that aren't what their records say (or aren't there): neither opened nor handed on. */
  readonly #damaged = new Set<string>();
  /** When a content was last found to be what its record says: how it stood on the disk then. */
  readonly #sound = new Map<string, string>();
  readonly ready: Promise<void>;
  /** Being taken, by the id that was given for it. */
  readonly #begun = new Map<string, Promise<void>>();
  #writing: Promise<void> = Promise.resolve();
  /** After an interrupted append, the next record must start on its own line. */
  #needsNewline = false;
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

  /** The same, and content this session gave under this name before keeps the id it has, while this environment knows it. */
  async takeOnce(t: Taking, waitMs?: number): Promise<{ id: string } | { why: NotKept }> {
    const got = await this.take(t, waitMs), k = "id" in got ? this.#kept.get(got.id) : undefined;
    const had = k === undefined ? undefined : this.list().findLast((x) => x.id !== k.id && x.sha === k.sha && x.name === k.name && x.session === k.session && x.by === k.by);
    if (k === undefined || had === undefined) return got;
    await this.handedOn([k.id]);
    return { id: had.id };
  }

  /** Whether `size` more bytes leave enough free. */
  async room(size: number): Promise<boolean> {
    try {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      const free = this.o.free === undefined ? await statfs(this.#dir).then((s) => Number(s.bavail) * Number(s.bsize)) : await this.o.free();
      return free - size >= KEPT_LEAVES_FREE;
    } catch { return false; }
  }

  get(id: string): Kept | undefined { const k = this.#kept.get(id); return k === undefined || this.#damaged.has(k.sha) ? undefined : k; }
  isGone(id: string): boolean { return this.#gone.has(id); }
  /** What is held whole, the newest first. */
  list(): Kept[] { return this.#all().filter((k) => !this.#damaged.has(k.sha)); }
  /** What was held and is damaged. */
  damaged(): Kept[] { return this.#all().filter((k) => this.#damaged.has(k.sha)); }
  #all(): Kept[] { return [...this.#kept.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1)); }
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
  has(sha: string): boolean { return !this.#damaged.has(sha) && this.#held(sha); }
  #held(sha: string): boolean { for (const k of this.#kept.values()) if (k.sha === sha) return true; return false; }

  /** One held here, waiting for its copy when that is under way. */
  async find(id: string): Promise<Kept | undefined> { await this.ready; await this.#begun.get(id); return this.get(id) ?? await this.#copying.get(id)?.done; }

  /** Looks at a content that couldn't be handed on: whether it is still what its record says. One that isn't is damaged from now on. */
  async check(k: Kept): Promise<boolean> {
    if (this.#damaged.has(k.sha)) return false;
    const whole = await this.#whole(k);
    if (whole === undefined) return true; // couldn't check the sending disk now, leave it for the next offer
    if (!whole && this.get(k.id) !== undefined) await this.#spoiled(k.sha);
    return whole;
  }

  /** Whether a content lies there in its size; undefined when the disk can't say now, which is no word that it is damaged. */
  async #sized(k: Kept): Promise<boolean | undefined> {
    try { return (await keptDisk.stat(this.pathOf(k))).size === BigInt(k.size); } catch (err) { return lost(err) ? false : undefined; }
  }

  /** A record alone doesn't prove we can let the sender discard its copy. Reuse a
   *  previous check only while the same file is still there and unchanged. */
  async #whole(k: Kept): Promise<boolean | undefined> {
    try {
      const st = await keptDisk.stat(this.pathOf(k));
      if (st.size !== BigInt(k.size)) return false;
      const stamp = `${st.ino}:${st.mtimeNs}:${st.ctimeNs}`;
      if (this.#sound.get(k.sha) === stamp) return true;
      if (await keptDisk.sha(this.pathOf(k)) !== k.sha) return false;
      this.#sound.set(k.sha, stamp);
      return true;
    } catch (err) {
      return lost(err) ? false : undefined;
    }
  }

  async #spoiled(sha: string): Promise<void> {
    this.#damaged.add(sha);
    this.#log(`${this.damaged().filter((k) => k.sha === sha).map((k) => k.id).join(", ")}: damaged on this disk, so it can't be opened or copied any more`);
    await this.#write({ damaged: sha });
    this.o.changed?.(false);
  }

  /** One another environment kept whose content is here already. */
  async add(k: Kept): Promise<boolean> {
    await this.ready;
    return this.#inTurn(async () => {
      if (this.#gone.has(k.id) || !this.has(k.sha)) return false;
      const whole = await this.#whole(k);
      if (whole === false) await this.#spoiled(k.sha);
      if (!whole) return false;
      return this.get(k.id)?.sha === k.sha || await this.#keep(k);
    });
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
    try {
      for (const id of ids) await this.#inTurn(async () => {
        if (this.#gone.has(id)) return;
        if (!(await this.#write({ gone: { id, at } }))) throw new ContractError("failed", "The Library couldn't save the deletion. Try again.");
        this.#gone.set(id, at);
        await this.#let(id);
      });
    } finally { if (ids.length > 0) this.o.changed?.(true); }
  }

  /** The main environment has these, or knows they are deleted: nothing of them stays here. */
  async handedOn(ids: readonly string[], deletions: readonly string[] = []): Promise<void> {
    try {
      for (const id of [...ids, ...deletions]) await this.#inTurn(async () => {
        // A receipt for an earlier offer of the file doesn't cover a deletion made meanwhile.
        if (this.#gone.has(id) && !deletions.includes(id)) return;
        if (!(await this.#write({ drop: id }))) throw new ContractError("failed", "The Library couldn't save the handover.");
        this.#gone.delete(id);
        await this.#let(id);
      });
    } finally { if (ids.length > 0 || deletions.length > 0) this.o.changed?.(false); }
  }

  async read(k: Kept, offset: number, max: number): Promise<Buffer> {
    const h = await open(this.pathOf(k), "r");
    try { const buf = Buffer.alloc(Math.max(0, Math.min(max, k.size - offset))); return buf.subarray(0, (await h.read(buf, 0, buf.length, offset)).bytesRead); } finally { await h.close(); }
  }

  async close(): Promise<void> { await this.ready; await this.#turn; await this.#writing; }

  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(fn);
    this.#turn = done.catch(() => {});
    return done;
  }

  /** Inside the same turn as the journal entry that let this id go. */
  async #let(id: string): Promise<void> {
    const k = this.#kept.get(id);
    this.#kept.delete(id);
    if (k !== undefined && !this.#held(k.sha)) { this.#damaged.delete(k.sha); this.#sound.delete(k.sha); await this.#clear(k); }
  }

  /** A content nobody has any more. False: the system still holds it (on Windows a file somebody reads), and the next start takes it away. */
  #clear(k: Kept): Promise<boolean> {
    return rm(this.pathOf(k), { force: true }).then(() => true, (err: unknown) => { this.#log(`${k.id} was let go and its content couldn't be removed yet: ${said(err)}`); return false; });
  }

  #copy(c: Copying, fill?: (part: string) => Promise<void>): Promise<Kept | undefined> {
    const done = during("library: keep a file", async () => {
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
        await this.#inTurn(async () => {
          if (!this.#gone.has(c.id)) await this.#write({ drop: c.id });
        });
        return undefined;
      } finally { this.#copying.delete(c.id); }
    });
    this.#copying.set(c.id, { of: c, done });
    return done;
  }

  /** A content into its place, with its record. */
  async #place(k: Kept, part: string): Promise<boolean> {
    const h = await open(part, "r+");
    try { await h.sync(); } finally { await h.close(); }
    return this.#inTurn(async () => {
      if (this.#gone.has(k.id)) { await rm(part, { force: true }); return false; }
      const at = this.pathOf(k);
      if (!this.#damaged.has(k.sha) && await this.#whole(k)) await rm(part, { force: true });
      else { await mkdir(join(at, ".."), { recursive: true, mode: 0o700 }); await rename(part, at); }
      // (The same content came again: those that were damaged are whole with it.)
      if (this.#damaged.has(k.sha)) {
        if (!(await this.#write({ mended: k.sha }))) return false;
        this.#damaged.delete(k.sha);
      }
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
      try {
        const prefix = this.#needsNewline ? "\n" : "";
        this.#needsNewline = true;
        await h.appendFile(`${prefix}${JSON.stringify(line)}\n`);
        this.#needsNewline = false;
        await h.sync();
      } finally { await h.close(); }
    });
    this.#writing = wrote.catch(() => {});
    return wrote.then(() => true, (err: unknown) => { this.#log(`the record wasn't written: ${said(err)}`); return false; });
  }

  async #load(): Promise<void> {
    // There from the start: a new folder in the home changes what every bot's commands may write, so the first file a person sent began each bot's
    // runtime anew, and the bot read its whole conversation again before it answered.
    await mkdir(this.#dir, { recursive: true, mode: 0o700 }).catch(() => {});
    const file = join(this.#dir, "kept.jsonl"), text = await readFile(file, "utf8").catch(() => "");
    if (text === "") return;
    this.#needsNewline = !text.endsWith("\n");
    const copying = new Map<string, Copying>();
    /** Let go of by a line of the record, by content. */
    const left = new Map<string, Kept>();
    const letGo = (id: string) => { copying.delete(id); const k = this.#kept.get(id); if (k !== undefined) left.set(k.sha, k); this.#kept.delete(id); };
    let lines = 0, understood = true;
    for (const raw of text.split("\n")) {
      if (raw === "") continue;
      lines++;
      let line: z.infer<typeof Line>;
      try {
        const value = JSON.parse(raw);
        const parsed = Line.safeParse(value);
        // Keep the journal in order if compaction would discard a new kind of operation or field.
        if (!parsed.success) { understood = false; continue; }
        line = parsed.data;
        if (!Bun.deepEquals(value, line)) understood = false;
      } catch { continue; } // one cut off when the engine ended
      if ("copying" in line) copying.set(line.copying.id, line.copying);
      else if ("kept" in line) { copying.delete(line.kept.id); this.#kept.set(line.kept.id, line.kept); }
      else if ("damaged" in line) this.#damaged.add(line.damaged);
      else if ("mended" in line) this.#damaged.delete(line.mended);
      else if ("gone" in line) { letGo(line.gone.id); this.#gone.set(line.gone.id, line.gone.at); }
      else { letGo(line.drop); this.#gone.delete(line.drop); }
    }
    for (const sha of this.#damaged) if (!this.#held(sha)) this.#damaged.delete(sha);
    for (const k of this.#kept.values()) if (!this.#damaged.has(k.sha) && await this.#sized(k) === false) await this.#spoiled(k.sha);
    // What came in part from another environment goes on; the rest of that folder is begun again.
    for (const name of await readdir(join(this.#dir, "incoming")).catch(() => [])) if (!name.endsWith(".part")) await rm(join(this.#dir, "incoming", name), { force: true }).catch(() => {});
    // One that was let go of and is still there (the engine ended between the two, or the system held the file): gone now. Only what the record itself let go
    // of, never a content it doesn't know; and while one stays, the record keeps the line that says so.
    let cleared = true;
    for (const k of left.values()) if (!this.#held(k.sha) && !(await this.#clear(k))) cleared = false;
    if (understood && cleared && lines > 200 && lines > 2 * (this.#kept.size + this.#gone.size)) {
      const now: z.input<typeof Line>[] = [...[...this.#kept.values()].map((kept) => ({ kept })), ...this.gone().map((gone) => ({ gone })), ...[...this.#damaged].map((damaged) => ({ damaged })), ...[...copying.values()].map((c) => ({ copying: c }))];
      // On the drive before it takes the old one's place, so a power cut leaves one of the two whole. Where that can't be, the long one stays.
      try {
        await writeFile(`${file}.new`, now.map((l) => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 });
        await fsWriteIo.flush!(`${file}.new`, "file");
        await rename(`${file}.new`, file);
        this.#needsNewline = false;
        await fsWriteIo.flush!(this.#dir, "folder").catch((err: unknown) => this.#log(`the record's folder wasn't flushed: ${said(err)}`));
      } catch (err) {
        this.#log(`the record wasn't made shorter: ${said(err)}`);
        await rm(`${file}.new`, { force: true }).catch(() => {});
      }
    }
    // One whose copy the engine's end cut off: made again while the original is what it was at the sending. An original that isn't there now can be on
    // a disk or an environment that isn't connected yet: it is looked for again at the next start, for a month.
    for (const c of copying.values()) {
      const st = c.of === undefined ? undefined : await stat(c.of.path).catch(() => undefined);
      if (c.of !== undefined && st === undefined && this.o.now() - c.at < COPY_LOOKED_FOR_MS) continue;
      if (st?.isFile() && st.size === c.size && st.mtimeMs === c.of!.mtimeMs) void this.#copy(c); else await this.#write({ drop: c.id });
    }
  }

  #log(line: string): void { this.o.log?.(`library files: ${line}`); }
}

/** Whether an error says that a content isn't there: ENOENT alone. Every other one is taken as passing (EIO: a drive that dropped out or is slow to come
 *  back, EACCES and EPERM: a program that holds the file, EMFILE, EBUSY, ELOOP), as it says that the disk didn't answer, not what the file holds, and a
 *  content marked as damaged stays so until it is sent again. One the disk never reads again stays listed: opening it says the disk's error, and it is
 *  offered to the main environment again and again, so nothing lets go of it. */
const lost = (err: unknown): boolean => (err as { code?: string }).code === "ENOENT";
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
