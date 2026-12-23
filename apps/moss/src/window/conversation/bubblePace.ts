// A bot's bubbles are shown one after the other, however fast they come: the first at once, and between two of them a short pause, so
// that one is seen to follow the other and there is time to look at it. What isn't a bubble keeps its place between them. When many
// wait the pauses get shorter: the last one is never far behind the finished answer. Nothing that waits is ever held back for good:
// `all` hands it over at once. Pure: the clock (ms) goes in, what to show now and when to look again comes out. The phones hold the
// same rules (`BubblePace.swift`, `BubblePace.kt`).

/** The pause (ms), here only. After a long bubble it is up to `long` times as long; `most`: how far a bubble may be behind. */
export const PACE = { pause: 500, long: 1.5, most: 2_500 } as const;
/** So many letters are a long bubble. */
const LONG = 280;

/** The pause after a bubble of `letters`, when `waiting` more are there and the first of them had waited for `behind` by then. */
export function pause(letters: number, waiting: number, behind: number): number {
  const own = PACE.pause * (1 + (PACE.long - 1) * Math.min(1, letters / LONG));
  return Math.min(own, Math.max(0, PACE.most - behind) / Math.max(1, waiting));
}

export class BubblePace<T> {
  #waiting: { item: T; letters: number; at: number }[] = [];
  #last: { letters: number; at: number } | undefined;

  /** `letters`: how many the bubble brings; 0: it isn't one. */
  come(item: T, letters: number, now: number): void { this.#waiting.push({ item, letters, at: now }); }

  look(now: number): { show: T[]; next?: number } {
    const show: T[] = [];
    for (let head = this.#waiting[0]; head !== undefined; head = this.#waiting[0]) {
      if (head.letters > 0) {
        if (this.#last !== undefined) {
          const due = this.#last.at + pause(this.#last.letters, this.#waiting.filter((w) => w.letters > 0).length, Math.max(0, this.#last.at - head.at));
          if (now < due) return { show, next: due - now };
        }
        this.#last = { letters: head.letters, at: now };
      }
      show.push(head.item);
      this.#waiting.shift();
    }
    return { show };
  }

  /** Everything that waits; the next bubble comes at once. */
  all(): T[] { this.#last = undefined; return this.#waiting.splice(0).map((w) => w.item); }
}
