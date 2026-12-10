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
//   PIECED_PER_PLUGIN open at once.
import { randomUUID } from "node:crypto";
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
  /** `bytes` at `offset` of the temp, on the disk when it resolves. */
  piece(offset: number, bytes: Uint8Array): Promise<void>;
  /** The temp, `length` bytes long, over the target in one rename. */
  commit(length: number): Promise<void>;
  /** The temp removed. */
  abort(): Promise<void>;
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

export class PiecedWrites {
  readonly #entries = new Map<string, Entry>();
  /** Handles being made (their temp not yet there), per plugin, counted against the cap. */
  readonly #opening = new Map<string, number>();
  readonly #idleMs: number;
  readonly #now: () => number;
  readonly #timerOn: boolean;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(o: PiecedWritesOptions = {}) {
    this.#idleMs = o.idleMs ?? PIECED_IDLE_MS;
    this.#now = o.now ?? Date.now;
    this.#timerOn = o.timer ?? true;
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
      e.ended = true;
      this.#entries.delete(handle);
      this.#disarmIfIdle();
      if (!commit) return e.backend.abort();
      try {
        await e.backend.commit(e.written);
      } catch (err) {
        await e.backend.abort().catch(() => {});
        throw err;
      }
    });
  }

  /** Ends every handle with no piece for the lifetime (none with a piece under way); how many it ended. */
  async sweep(now = this.#now()): Promise<number> {
    const stale = [...this.#entries.entries()].filter(([, e]) => e.inFlight === 0 && now - e.last >= this.#idleMs);
    for (const [handle, e] of stale) {
      e.ended = true;
      this.#entries.delete(handle);
      await this.#queue(e, () => e.backend.abort()).catch(() => {});
    }
    this.#disarmIfIdle();
    return stale.length;
  }

  /** Every handle ended and its temp removed (the engine stopping). */
  async close(): Promise<void> {
    await this.sweep(Number.POSITIVE_INFINITY);
    for (const [handle, e] of [...this.#entries.entries()]) {
      e.ended = true;
      this.#entries.delete(handle);
      await this.#queue(e, () => e.backend.abort()).catch(() => {});
    }
    this.#disarmIfIdle();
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
