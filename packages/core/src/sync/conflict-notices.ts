// Tells the person which version was kept when the same item was changed on two of his computers while they were apart
// (lead L12, lane KS8). The record stream calls `onConflict(id, kept, dropped)`; the keys stream words its own notice
// (`keys.ts`), and the settings, the plugin list and the bots go through here, in the same sentence shape:
//   "Your <what> was changed on <A> and <B> at about the same time; the one from <A> is kept."
//
// A first pairing can clash many items at once, so within one stream the clashes that come in one burst with the same
// (kept, dropped) pair become ONE notice: "Your <a>, <b> and N more were changed on <A> and <B> at about the same time;
// the ones from <A> are kept." A burst is what arrives within `debounceMs` of the first (default 2 s); `stop()` and
// `flush()` say what is waiting at once. Which version wins is the stream's, never this file's.
import type { NoticeInput } from "../engine-notices/store";

export const CONFLICT_BURST_MS = 2_000;

export interface ConflictNotifierOptions {
  notices?: { add(input: NoticeInput): unknown };
  /** The notice's kind, one per area. */
  kind: string;
  /** A computer's name as the person knows it (the device registry's). */
  computerName(device: string): string;
  debounceMs?: number;
  /** How items are named in the sentence (default: as given). */
  words?: ConflictWords;
}

interface Group {
  kept: string;
  dropped: string;
  what: string[];
  where?: NoticeInput["where"];
  timer: ReturnType<typeof setTimeout>;
}

/** A device's computer name from the registry, as the keys' notice names it. */
export function computerNameIn(registry: { get(id: string): { computer?: string; name?: string } | undefined }, device: string): string {
  const d = registry.get(device);
  return d?.computer ?? d?.name ?? device;
}

/** How a stream names its items: `one` for a lone item, `many` for a list of them already joined ("a, b and 3 more"). */
export interface ConflictWords {
  one(what: string): string;
  many(list: string): string;
}

export function sayConflict(what: string[], a: string, b: string, words?: ConflictWords): string {
  if (what.length === 1) return `Your ${words ? words.one(what[0]!) : what[0]} was changed on ${a} and ${b} at about the same time; the one from ${a} is kept.`;
  const list = what.length === 2 ? `${what[0]} and ${what[1]}` : `${what[0]}, ${what[1]} and ${what.length - 2} more`;
  return `Your ${words ? words.many(list) : list} were changed on ${a} and ${b} at about the same time; the ones from ${a} are kept.`;
}

export class ConflictNotifier {
  readonly #o: ConflictNotifierOptions;
  readonly #groups = new Map<string, Group>();

  constructor(o: ConflictNotifierOptions) {
    this.#o = o;
  }

  /** One clash: `what` is the item as the person knows it; `kept` and `dropped` are the writers' device ids. */
  add(what: string, kept: string, dropped: string, where?: NoticeInput["where"]): void {
    if (this.#o.notices === undefined) return;
    const key = `${kept}\n${dropped}`;
    let g = this.#groups.get(key);
    if (g === undefined) {
      const timer = setTimeout(() => this.#flushOne(key), this.#o.debounceMs ?? CONFLICT_BURST_MS);
      (timer as { unref?: () => void }).unref?.();
      g = { kept, dropped, what: [], timer };
      this.#groups.set(key, g);
    }
    if (!g.what.includes(what)) g.what.push(what);
    g.where = g.what.length === 1 ? where : undefined;
  }

  /** Says everything waiting now. */
  flush(): void {
    for (const key of [...this.#groups.keys()]) this.#flushOne(key);
  }

  stop(): void {
    this.flush();
  }

  #flushOne(key: string): void {
    const g = this.#groups.get(key);
    if (g === undefined) return;
    this.#groups.delete(key);
    clearTimeout(g.timer);
    try {
      const a = this.#o.computerName(g.kept);
      const b = this.#o.computerName(g.dropped);
      // The notice store keeps one notice per (kind, where): the pair of computers is in `where`, so a burst with another
      // pair is a notice of its own and only a burst with the same pair says its own again.
      this.#o.notices?.add({ kind: this.#o.kind, text: sayConflict(g.what, a, b, this.#o.words), where: g.where ?? { computer: `${a} and ${b}` } });
    } catch {
      /* a notice that can't be posted never fails the sync */
    }
  }
}
