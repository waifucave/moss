// How a thread comes and goes, as in the system's Messages: its messages leave their places in the chat and gather over the message box, one that stands
// too high comes down, the ones from further up or down come in from there, and the rest of the chat goes soft. Closed, each goes back to where it
// stands in the chat then.
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)", OPEN = 480, CLOSE = 380, STEP = 320;
const PIECE = ".bubble, .bubble-gone, .ask, .attachment, .basic-reply, .reply-files__picture";

export class ThreadMotion {
  /** Where each stood in the thread when it was last drawn. */
  #tops = new Map<string, number>();
  #closing = false;
  readonly #still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  constructor(readonly chat: HTMLElement, readonly box: HTMLElement, readonly ground: HTMLElement) {}

  #row(of: HTMLElement, id: string): HTMLElement | undefined { return [...of.querySelectorAll<HTMLElement>("[data-message]")].find((e) => e.dataset.message === id); }
  /** A message's first bubble: the line over it is in the chat alone. */
  #piece(row: HTMLElement): HTMLElement { return row.querySelector<HTMLElement>(PIECE) ?? row; }
  /** From its place in the thread to its place in the chat; none where it isn't there. */
  #way(id: string, row: HTMLElement): number | undefined {
    const there = this.#row(this.chat, id);
    if (there === undefined) return undefined;
    const from = this.#piece(there).getBoundingClientRect(), to = this.#piece(row).getBoundingClientRect(), page = this.chat.getBoundingClientRect();
    // One far away comes from just outside the page.
    return Math.min(Math.max(from.top, page.top - to.height - 24), page.bottom + 24) - to.top;
  }
  #hide(ids: readonly string[]): void { for (const id of ids) this.#row(this.chat, id)?.setAttribute("data-in-thread", ""); }
  #remember(ids: readonly string[]): void {
    this.#tops = new Map(ids.flatMap((id) => { const row = this.#row(this.box, id); return row === undefined ? [] : [[id, row.offsetTop - this.box.scrollTop] as const]; }));
  }

  open(ids: readonly string[], lift?: { id: string; by: number }): void {
    const ways = ids.map((id) => { const row = this.#row(this.box, id), way = row && this.#way(id, row); return [row, way === undefined ? undefined : way + (lift?.id === id ? lift.by : 0)] as const; });
    this.#hide(ids);
    this.#remember(ids);
    if (this.#still) return;
    this.ground.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN * 0.7, easing: "ease-out" });
    this.box.querySelector(".messages__time")?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], { duration: OPEN });
    for (const [row, way] of ways) row?.animate(way === undefined ? [{ opacity: 0, translate: "0 24px" }, { opacity: 1, translate: "0 0" }] : [{ translate: `0 ${way}px` }, { translate: "0 0" }], { duration: OPEN, easing: EASE });
  }

  /** After it was drawn again. */
  settle(ids: readonly string[]): void {
    if (this.#closing) return;
    const was = this.#tops;
    this.#hide(ids);
    this.#remember(ids);
    if (this.#still || was.size === 0) return;
    for (const [id, top] of this.#tops) {
      const row = this.#row(this.box, id)!, before = was.get(id);
      if (before === undefined) row.animate([{ opacity: 0, translate: "0 28px" }, { opacity: 1, translate: "0 0" }], { duration: STEP, easing: EASE });
      // On top of a movement that still goes on.
      else if (before !== top) row.animate([{ translate: `0 ${before - top}px` }, { translate: "0 0" }], { duration: STEP, easing: EASE, composite: "add" });
    }
  }

  close(done: () => void): void {
    if (this.#closing) return;
    this.#closing = true;
    if (this.#still) { done(); return; }
    const how = { duration: CLOSE, easing: EASE, fill: "forwards" } as const, moves: Animation[] = [];
    for (const id of this.#tops.keys()) {
      const row = this.#row(this.box, id), way = row && this.#way(id, row);
      if (row !== undefined) moves.push(row.animate(way === undefined ? [{ opacity: 0, translate: "0 24px" }] : [{ translate: `0 ${way}px` }], how));
    }
    for (const el of [this.ground, ...this.box.querySelectorAll(".messages__time, .status-line")]) moves.push(el.animate([{ opacity: 0 }], { ...how, duration: el === this.ground ? CLOSE : CLOSE / 2 }));
    void Promise.allSettled(moves.map((m) => m.finished)).then(done);
  }

  /** Their places in the chat are theirs again, and the lines over them come back. */
  end(): void {
    for (const row of this.chat.querySelectorAll<HTMLElement>("[data-in-thread]")) {
      row.removeAttribute("data-in-thread");
      if (!this.#still) row.querySelector(".said-quote")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    }
  }
}
