// WHAT A MOUNTING COMPUTER KEEPS OF ANOTHER COMPUTER'S FILES, AND HOW IT IS TOLD TO LET GO (lane XC, the person's read rules).
// A mount's helper keeps attributes, listings and small files' data (the first 128 KiB of an open, a listing's inline data) so a
// read costs nothing more; the serving computer judges only the requests that reach it. A read rule the person adds there changes no
// file's stamp, so what the helper kept would still be served. Two bounds, both here and in the helpers:
//   * a rule changed on the serving computer: its engine tells every paired computer (`tree.readRules`, `computers/node.ts`), and
//     the engine of each computer that mounts it sends `mount.invalidate {all}` to every live mount of it, which drops everything
//     the helper kept (and the kernel's names and pages) before its next request is answered;
//   * a notice that never arrives (a link down and up again): the helper's kept data is asked for again after the contract's
//     `watchedMaxMs` (300 s), whatever its stamp; and a mount ends when its link does.
// What can't be recalled is what a process already read or mapped.
export class MountInvalidators {
  readonly #by = new Map<symbol, { computer: string; fn: () => void }>();

  /** Registers one live mount of `computer` (its way to tell its helper); returns the removal, to run when the mount ends. */
  add(computer: string, fn: () => void): () => void {
    const k = Symbol(computer);
    this.#by.set(k, { computer, fn });
    return () => { this.#by.delete(k); };
  }

  /** Every live mount of `computer` drops what its helper kept. Never throws; returns how many were told. */
  invalidate(computer: string): number {
    let told = 0;
    for (const m of [...this.#by.values()]) {
      if (m.computer !== computer) continue;
      try { m.fn(); told++; } catch { /* a helper that can't be told is gone or ending: its mount ends with it */ }
    }
    return told;
  }

  get size(): number { return this.#by.size; }
}

/** The one notification a computer sends the others when its read rules change (`tree.readRules`). It carries nothing a receiver
 *  trusts beyond "drop what you kept of me": a forged one can only make a mount ask again. */
export const READ_RULES_NOTICE = "tree.readRules";
