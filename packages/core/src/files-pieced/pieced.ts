// A pieced write (`files.writeBegin`, `files.writePiece`, `files.writeEnd`): a file bigger than one call carries,
// written in pieces and seen whole or not at all. The engine owns the write, so it is the same for a tree path (this
// computer's or another's) and a picked file (`grant:`):
//
// * Begin makes a temp sibling of the target (`.<name>.moss-write-<random>`, exclusive) in the target's folder, as the
//   caller, so the usual checks of a write there apply (the fence, a person's read rules, the grant's rights). The
//   handle it answers is the calling plugin's alone: another plugin's use of it is `not_found`.
// * A piece lands at its offset in the temp, one at a time per handle. An offset is at most the length written so far
//   (it continues the file or writes over a part already there): a gap is refused, never filled with zeros.
// * End with `commit` moves the temp over the target in one rename: a reader sees the old file or the whole new one.
//   Without `commit`, or when the commit fails, the temp is removed.
// * A handle with no piece for `idleMs` (ten minutes) is abandoned: its temp is removed. A plugin holds at most
//   PIECED_PER_PLUGIN open at once. A plugin stopped, switched off or removed loses its handles (`dropPluginPiecedWrites`),
//   and the engine's stop ends every one (`closeAllPiecedWrites`).
// * A crash leaves no stray temp on this computer for long: the temps open here are kept in a small record in the
//   engine's run folder (`<home>/run/pieced-writes.json`, the core's alone), and the next start removes those still there
//   (`usePiecedRecord`). A temp on another computer is removed when its handle ends or the engine stops; one left there by
//   a crash of this engine stays (that computer's engine never made it, so it doesn't know it).
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { ContractError } from "../contracts/common";
import { TREE_IO_MAX } from "../tree/holder";

/** How long a handle lives with no piece, by default. */
export const PIECED_IDLE_MS = 10 * 60_000;
/** Open pieced writes per plugin, at most. */
export const PIECED_PER_PLUGIN = 16;
/** The most one piece carries: what one tree write carries. */
export const PIECE_MAX = TREE_IO_MAX;

/** Where a pieced write's bytes go: a temp beside the target, made when the backend was made. */
export interface PiecedBackend {
  /** `bytes` at `offset` of the temp, written when it resolves. Until the commit the temp is nobody's file. */
  piece(offset: number, bytes: Uint8Array): Promise<void>;
  /** The temp, `length` bytes long and on the disk, over the target in one rename. */
  commit(length: number): Promise<void>;
  /** The temp removed. */
  abort(): Promise<void>;
  /** The temp's real path when it is on this computer's disk: kept in the record, so a crash's leftover goes at the next start. */
  local?: string;
}

interface Entry {
  pluginId: string;
  backend: PiecedBackend;
  written: number;
  last: number;
  /** Pieces and the end run one at a time per handle, in the order they came. */
  chain: Promise<unknown>;
  inFlight: number;
  ended: boolean;
}

export interface PiecedWritesOptions {
  idleMs?: number;
  now?: () => number;
  /** Whether a timer sweeps abandoned handles (a test calls `sweep` itself). Default true. */
  timer?: boolean;
}

/** Every store made, for the engine's stop and a plugin's going. */
const allStores = new Set<PiecedWrites>();

export class PiecedWrites {
  readonly #entries = new Map<string, Entry>();
  /** Handles being made (their temp not yet there), per plugin, counted against the cap. */
  readonly #opening = new Map<string, number>();
  /** Ended handles whose temp isn't settled yet. */
  readonly #settling = new Set<Entry>();
  readonly #idleMs: number;
  readonly #now: () => number;
  readonly #timerOn: boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(o: PiecedWritesOptions = {}) {
    this.#idleMs = o.idleMs ?? PIECED_IDLE_MS;
    this.#now = o.now ?? Date.now;
    this.#timerOn = o.timer ?? true;
    allStores.add(this);
  }

  /** The temps open on this computer's disk, for the record. */
  localTemps(): string[] {
    return [...this.#entries.values(), ...this.#settling].flatMap((e) => (e.backend.local === undefined ? [] : [e.backend.local]));
  }

  /** How many handles are open (a test's). */
  get size(): number {
    return this.#entries.size;
  }

  /** A new handle for `pluginId`, once `make` has made its temp. */
  async begin(pluginId: string, make: () => Promise<PiecedBackend>): Promise<string> {
    const open = [...this.#entries.values()].filter((e) => e.pluginId === pluginId).length + (this.#opening.get(pluginId) ?? 0);
    if (open >= PIECED_PER_PLUGIN) throw new ContractError("refused", `${pluginId} has ${PIECED_PER_PLUGIN} pieced writes open; end one first`);
    this.#opening.set(pluginId, (this.#opening.get(pluginId) ?? 0) + 1);
    let backend: PiecedBackend;
    try {
      backend = await make();
    } finally {
      const n = (this.#opening.get(pluginId) ?? 1) - 1;
      if (n <= 0) this.#opening.delete(pluginId);
      else this.#opening.set(pluginId, n);
    }
    const handle = `pw_${randomUUID()}`;
    this.#entries.set(handle, { pluginId, backend, written: 0, last: this.#now(), chain: Promise.resolve(), inFlight: 0, ended: false });
    this.#arm();
    if (backend.local !== undefined) await writeRecord();
    return handle;
  }

  /** `bytes` at `offset`; the length written so far after it. */
  async piece(pluginId: string, handle: string, offset: number, bytes: Uint8Array): Promise<{ written: number }> {
    const e = this.#own(pluginId, handle);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new ContractError("invalid", "a piece's offset is a whole number, 0 or more");
    if (bytes.length > PIECE_MAX) throw new ContractError("invalid", `a piece carries at most ${PIECE_MAX} bytes`);
    e.inFlight++;
    e.last = this.#now();
    try {
      return await this.#queue(e, async () => {
        if (e.ended) throw new ContractError("not_found", `no pieced write ${handle}`);
        if (offset > e.written) throw new ContractError("invalid", `a piece at ${offset} leaves a gap: ${e.written} bytes are written so far`);
        await e.backend.piece(offset, bytes);
        e.written = Math.max(e.written, offset + bytes.length);
        return { written: e.written };
      });
    } finally {
      e.inFlight--;
      e.last = this.#now();
    }
  }

  /** `commit`: the temp over the target; otherwise, or when that fails, the temp removed. The handle ends either way. */
  async end(pluginId: string, handle: string, commit: boolean): Promise<void> {
    const e = this.#own(pluginId, handle);
    await this.#queue(e, async () => {
      if (e.ended) throw new ContractError("not_found", `no pieced write ${handle}`);
      this.#forget(handle, e);
      try {
        if (!commit) return await e.backend.abort();
        try {
          // Cut to the length the pieces wrote: a piece that failed after part of it landed leaves nothing past it.
          await e.backend.commit(e.written);
        } catch (err) {
          await e.backend.abort().catch(() => {});
          throw err;
        }
      } finally { await this.#settled(e); }
    });
  }

  /** Ends every handle with no piece for the lifetime (none with a piece under way); how many it ended. */
  async sweep(now = this.#now()): Promise<number> {
    return this.#abortAll([...this.#entries.entries()].filter(([, e]) => e.inFlight === 0 && now - e.last >= this.#idleMs));
  }

  /** A plugin's handles ended and their temps removed (it stopped, was switched off or removed); how many. */
  async dropPlugin(pluginId: string): Promise<number> {
    return this.#abortAll([...this.#entries.entries()].filter(([, e]) => e.pluginId === pluginId));
  }

  /** Every handle ended and its temp removed (the engine stopping). */
  async close(): Promise<void> {
    await this.#abortAll([...this.#entries.entries()]);
  }

  async #abortAll(ending: [string, Entry][]): Promise<number> {
    for (const [handle, e] of ending) {
      this.#forget(handle, e);
      // After a piece under way, if any: the temp goes once nothing writes it.
      await this.#queue(e, () => e.backend.abort()).catch(() => {});
      await this.#settled(e);
    }
    return ending.length;
  }

  #forget(handle: string, e: Entry): void {
    e.ended = true;
    this.#entries.delete(handle);
    this.#disarmIfIdle();
    this.#settling.add(e);
  }

  /** An ended handle's temp is gone or in the file's place: it leaves the record (kept there until then, so a stop
   *  that couldn't wait for it leaves it for the next start). */
  async #settled(e: Entry): Promise<void> {
    this.#settling.delete(e);
    if (e.backend.local !== undefined) await writeRecord();
  }

  #own(pluginId: string, handle: unknown): Entry {
    const e = typeof handle === "string" ? this.#entries.get(handle) : undefined;
    // Another plugin's handle is no handle of this one's.
    if (e === undefined || e.pluginId !== pluginId || e.ended) throw new ContractError("not_found", `no pieced write ${String(handle)}`);
    return e;
  }

  #queue<T>(e: Entry, fn: () => Promise<T>): Promise<T> {
    const run = e.chain.then(fn, fn);
    e.chain = run.catch(() => {});
    return run;
  }

  #arm(): void {
    if (!this.#timerOn || this.#timer !== undefined) return;
    this.#timer = setInterval(() => void this.sweep(), Math.max(1_000, Math.min(this.#idleMs, 60_000)));
    (this.#timer as { unref?: () => void }).unref?.();
  }

  #disarmIfIdle(): void {
    if (this.#entries.size > 0 || this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

/** Every store's handles of `pluginId` ended (the plugin stopped, switched off or removed). */
export async function dropPluginPiecedWrites(pluginId: string): Promise<number> {
  let n = 0;
  for (const s of allStores) n += await s.dropPlugin(pluginId);
  return n;
}

/** Every store's handles ended and their temps removed: the engine's stop, which waits at most `ms` for them (a temp
 *  on another computer that doesn't answer is left; one on this disk stays in the record for the next start). */
export async function closeAllPiecedWrites(ms = 5_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  try {
    await Promise.race([Promise.all([...allStores].map((s) => s.close())).then(() => undefined), late]);
  } finally { clearTimeout(timer); }
}

// ---- the record of temps on this disk (a crash's leftovers) -----------------------------------------------------

/** A temp's name as `piecedTempName` makes it: nothing else is ever removed from the record. */
const TEMP_NAME = /^\..+\.moss-write-[0-9a-f]{16}$/s;
let recordFile: string | undefined;

/** The record lives in `runDir` (the engine's run folder) from now on; the temps a previous run left, as it recorded
 *  them, are removed first (a plain file with a temp's name only; a link or anything else stays). How many went. */
export function usePiecedRecord(runDir: string): number {
  recordFile = join(runDir, "pieced-writes.json");
  let left: unknown;
  try { left = JSON.parse(readFileSync(recordFile, "utf8")); } catch { left = undefined; }
  let removed = 0;
  const temps = typeof left === "object" && left !== null && Array.isArray((left as { temps?: unknown }).temps) ? (left as { temps: unknown[] }).temps : [];
  for (const t of temps.slice(0, 4096)) {
    if (typeof t !== "string" || !isAbsolute(t) || !TEMP_NAME.test(basename(t))) continue;
    try {
      if (!lstatSync(t).isFile()) continue;
      unlinkSync(t);
      removed++;
    } catch { /* gone already */ }
  }
  void writeRecord();
  return removed;
}

/** The record as it is now: every store's temps on this disk. Written off the engine's main thread (a rename over a file
 *  can wait for a busy disk), one write after another, so the last one holds what is so now. */
let recorded: Promise<void> = Promise.resolve();
function writeRecord(): Promise<void> {
  const file = recordFile;
  if (file === undefined) return Promise.resolve();
  recorded = recorded.then(async () => {
    const temps = [...allStores].flatMap((s) => s.localTemps());
    try {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: 1, temps }));
      await rename(tmp, file);
    } catch (err) {
      console.error(`[files] the pieced writes' record wasn't written: ${(err as Error).message}`);
    }
  });
  return recorded;
}

/** One store per folder tree (per engine): the routes are made again for each call, the handles outlive them. */
const stores = new WeakMap<object, PiecedWrites>();
export function piecedWritesFor(owner: object): PiecedWrites {
  let s = stores.get(owner);
  if (s === undefined) stores.set(owner, (s = new PiecedWrites()));
  return s;
}

/** The temp's name beside `name`: hidden, marked as MOSS's, unguessable; the name's part kept short enough that the
 *  whole stays under the 255-byte limit of a name. */
export function piecedTempName(name: string): string {
  const chars = [...name];
  while (Buffer.byteLength(chars.join("")) > 160) chars.pop();
  const kept = chars.join("");
  return `.${kept}.moss-write-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}
