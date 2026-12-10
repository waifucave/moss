// A file the panel sends in pieces (`exportData`): one page call can't write more than about a megabyte, so a big export
// reaches the host half as base64 pieces in order, which it keeps and writes in one go on the last. Bounded: only a file
// an export request named is taken (its path must match), one at a time per scope, pieces strictly in order, the whole
// file at most MAX_EXPORT_BYTES, and a half-sent file is dropped when no piece comes for IDLE_MS.
import type { Scope } from "../shared/contract";

export const MAX_EXPORT_BYTES = 256 * 1024 * 1024;
export const IDLE_MS = 30_000;
const PIECE_MAX_CHARS = 64 * 1024;

export type UploadAnswer = { ok: true; bytes?: number } | { ok: false; error: string };
interface Open { scope: Scope; path: string; next: number; parts: Buffer[]; bytes: number; timer: ReturnType<typeof setTimeout> }

export class Uploads {
  readonly #open = new Map<string, Open>();
  readonly #write: () => ((path: string, data: Uint8Array) => Promise<void>) | undefined;
  readonly #max: number;
  readonly #idle: number;
  readonly #onPiece: (id: string) => void;

  constructor(write: () => ((path: string, data: Uint8Array) => Promise<void>) | undefined, o: { max?: number; idleMs?: number; onPiece?: (id: string) => void } = {}) {
    this.#write = write;
    this.#max = o.max ?? MAX_EXPORT_BYTES;
    this.#idle = o.idleMs ?? IDLE_MS;
    this.#onPiece = o.onPiece ?? (() => {});
  }

  /** An export request went out: pieces for `id` at `path` are now taken. A file of the same scope still coming is dropped. */
  expect(id: string, scope: Scope, path: string): void {
    const key = "session" in scope ? `s:${scope.session}` : `b:${scope.bot}`;
    for (const [other, u] of this.#open) if (("session" in u.scope ? `s:${u.scope.session}` : `b:${u.scope.bot}`) === key) this.drop(other);
    this.#open.set(id, { scope, path, next: 0, parts: [], bytes: 0, timer: setTimeout(() => this.drop(id), this.#idle) });
  }

  drop(id: string): void {
    const u = this.#open.get(id);
    if (u === undefined) return;
    clearTimeout(u.timer);
    this.#open.delete(id);
  }

  dropAll(): void {
    for (const id of [...this.#open.keys()]) this.drop(id);
  }

  has(id: string): boolean {
    return this.#open.has(id);
  }

  async piece(args: unknown): Promise<UploadAnswer> {
    const a = (args ?? {}) as { id?: unknown; path?: unknown; seq?: unknown; last?: unknown; data?: unknown };
    if (typeof a.id !== "string") return { ok: false, error: "a piece of a file must name its export" };
    const u = this.#open.get(a.id);
    if (u === undefined) return { ok: false, error: "no export is waiting for this file (it may have timed out)" };
    const fail = (error: string): UploadAnswer => { this.drop(a.id as string); return { ok: false, error }; };
    if (a.path !== u.path) return fail("the file's path is not the one the export asked for");
    if (typeof a.seq !== "number" || !Number.isInteger(a.seq) || a.seq !== u.next) return fail("a piece of the file came out of order, so it was dropped");
    if (typeof a.data !== "string" || a.data.length > PIECE_MAX_CHARS || typeof a.last !== "boolean") return fail("a piece of the file was not valid");
    const bytes = Buffer.from(a.data, "base64");
    if (u.bytes + bytes.length > this.#max) return fail(`the file is bigger than ${this.#max >= 1024 * 1024 ? `${Math.round(this.#max / (1024 * 1024))} MB` : `${this.#max} bytes`}`);
    u.parts.push(bytes);
    u.bytes += bytes.length;
    u.next++;
    clearTimeout(u.timer);
    this.#onPiece(a.id);
    if (a.last !== true) {
      u.timer = setTimeout(() => this.drop(a.id as string), this.#idle);
      return { ok: true };
    }
    const write = this.#write();
    const all = Buffer.concat(u.parts);
    this.drop(a.id);
    if (write === undefined) return { ok: false, error: "this plugin has no file access here" };
    try {
      await write(u.path, new Uint8Array(all.buffer, all.byteOffset, all.length));
    } catch (e) {
      return { ok: false, error: `the file could not be written: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
    }
    return { ok: true, bytes: all.length };
  }
}
