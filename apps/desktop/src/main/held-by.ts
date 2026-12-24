// Who said that the person holds something (`held-press.ts`), and in which window: a document that goes in the middle of a press (its tab closed, its
// view taken off the window, its process ended, another document loaded in its frame) says no end itself, and a card would stay behind the full
// panel. While anything is held, each of them is looked at a few times a second, and what is left by one that has gone is let go here.

export const HELD_LOOK_MS = 250;

interface Holder { window: number; there: () => boolean }

export class HeldBy {
  readonly #by = new Map<string, Holder>();
  #timer: ReturnType<typeof setInterval> | undefined;

  /** `say` tells a window's shell, at each change: something is held in it, or nothing any more. */
  constructor(private readonly say: (window: number, held: boolean) => void, private readonly everyMs = HELD_LOOK_MS) {}

  /** A document (`who`) said it is held in, or that it is no more; `there` says whether that very document still stands in the window. */
  said(who: string, window: number, held: boolean, there: () => boolean): void {
    if (!held) { this.gone(who); return; }
    const before = this.#in(window);
    this.gone(who, window);
    this.#by.set(who, { window, there });
    if (!before) this.say(window, true);
    this.#timer ??= setInterval(() => this.look(), this.everyMs);
  }

  /** The document went, or another took its place. (`but`: not said for that window, where it holds anew.) */
  gone(who: string, but?: number): void {
    const h = this.#by.get(who);
    if (h === undefined) return;
    this.#by.delete(who);
    if (h.window !== but && !this.#in(h.window)) this.say(h.window, false);
    if (this.#by.size === 0) { clearInterval(this.#timer); this.#timer = undefined; }
  }

  look(): void {
    for (const [who, h] of [...this.#by]) {
      let there = false;
      try { there = h.there(); } catch { /* it is gone */ }
      if (!there) this.gone(who);
    }
  }

  #in(window: number): boolean {
    return [...this.#by.values()].some((h) => h.window === window);
  }
}
