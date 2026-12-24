// The copies a computer still has to remove after it was removed from the person's devices: which items, never a value. Kept in the
// home from before the first one is removed until the last one is gone, so a store that can't be written at that moment, or an
// engine that stops halfway, leaves none behind: what is left is tried again, and at the next start.
import { rmSync } from "node:fs";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";

/** One copy, with the stream's keyed digest of its value: an item the person changed here since is his own and stays. */
export interface LeftCopy { id: string; mac?: string }

/** `digest`'s answer for an item that is there with no record of where it came from. */
export const UNRECORDED = "unrecorded";

export interface LeftCopiesOptions {
  file: string;
  /** When this computer's record of `peer` was made: a later one is a new pairing, and its copies are wanted again. */
  pairingOf(peer: string): number | undefined;
  /** The digest of what is stored now; undefined when there is nothing, "" when the place holds something else, `UNRECORDED` for an item no
   *  record speaks of. Throws while it can't be read. */
  digest(id: string): Promise<string | undefined>;
  remove(id: string): Promise<void>;
  /** What the log calls an item (its id when not given). */
  nameOf?(id: string): string;
  log?(line: string): void;
}

export class LeftCopies {
  readonly #o: LeftCopiesOptions;
  readonly #items = new Map<string, LeftCopy>();
  #by: { peer: string; pairing: number } | undefined;
  #running: Promise<string[]> | undefined;

  constructor(o: LeftCopiesOptions) {
    this.#o = o;
    const saved = readJson(o.file) as { peer?: unknown; pairing?: unknown; items?: unknown } | undefined;
    if (typeof saved?.peer !== "string" || typeof saved.pairing !== "number" || !Array.isArray(saved.items)) return;
    this.#by = { peer: saved.peer, pairing: saved.pairing };
    for (const i of saved.items as { id?: unknown; mac?: unknown }[]) if (typeof i?.id === "string") this.#items.set(i.id, { id: i.id, ...(typeof i.mac === "string" ? { mac: i.mac } : {}) });
    this.#pairedAgain();
  }

  get size(): number { return this.#items.size; }
  /** The computer that removed this one. */
  get peer(): string | undefined { return this.#by?.peer; }

  /** Whether `id`, holding a value with this digest, is such a copy: never offered to another computer as this one's own. */
  has(id: string, mac: string): boolean {
    const c = this.#items.get(id);
    return c !== undefined && (c.mac === undefined || c.mac === mac);
  }

  /** `peer` removed this computer: these are to go. On the drive before it returns. */
  keep(peer: string, items: readonly LeftCopy[]): void {
    this.#by = { peer, pairing: this.#o.pairingOf(peer) ?? -1 };
    for (const i of items) this.#items.set(i.id, i);
    this.#save();
  }

  /** Removes what can be removed now; the ids removed. What fails, or is still there after it, stays for the next call. */
  remove(): Promise<string[]> {
    return this.#running ??= this.#remove().finally(() => { this.#running = undefined; });
  }

  async #remove(): Promise<string[]> {
    const removed: string[] = [];
    if (this.#pairedAgain()) return removed;
    for (const c of [...this.#items.values()]) {
      try {
        const now = await this.#o.digest(c.id);
        if (now === undefined || c.mac === undefined || now === c.mac) {
          await this.#o.remove(c.id);
          // Gone is what a read says, not what the store answered.
          const after = await this.#o.digest(c.id);
          if (after !== undefined && after !== "" && (c.mac === undefined || after === c.mac || after === UNRECORDED)) {
            // Its record went with the removal: what is there is still the copy.
            if (after === UNRECORDED) this.#items.set(c.id, { id: c.id });
            this.#o.log?.(`${this.#o.nameOf?.(c.id) ?? c.id} is still here after it was removed; it is tried again`);
            continue;
          }
          removed.push(c.id);
        }
        this.#items.delete(c.id);
      } catch (e) {
        const code = (e as { code?: unknown } | undefined)?.code;
        this.#o.log?.(`removing ${this.#o.nameOf?.(c.id) ?? c.id} after the revocation failed (${typeof code === "string" ? code.slice(0, 64) : e instanceof Error ? e.name : "error"}); it is tried again`);
      }
    }
    this.#save();
    return removed;
  }

  #pairedAgain(): boolean {
    const now = this.#by === undefined ? undefined : this.#o.pairingOf(this.#by.peer);
    if (now === undefined || now === this.#by!.pairing) return false;
    this.#items.clear();
    this.#save();
    return true;
  }

  #save(): void {
    if (this.#items.size === 0) return rmSync(this.#o.file, { force: true });
    writeJsonAtomic(this.#o.file, { v: 1, ...this.#by, items: [...this.#items.values()] }, { mode: 0o600 });
  }
}
