// Which of a tab's painted frames go to the view the person sees it in (`viewport.ts`): none before the view's page listens (what is sent
// then is lost, and a still page paints once), the first one whole, and at most a few on their way at a time.

/** More frames than this on their way: the page has fallen behind, so the next one is skipped and the one after it goes whole. */
const ON_THEIR_WAY = 3;

export class ViewFrames {
  #ready = false;
  #whole = false;
  #seq = 0;
  readonly #sent = new Set<number>();

  /** `begin`: the view may draw its tab from the start: tell the page, and ask the tab to paint. */
  constructor(private readonly begin: () => void) {}

  /** The view's page listens. `tab`: one is shown already. */
  loaded(tab: boolean): void {
    this.#ready = true;
    if (tab) this.shown();
  }

  /** A tab is shown; before the page listens it begins then. */
  shown(): void {
    if (!this.#ready) return;
    this.#whole = true;
    this.#sent.clear();
    this.begin();
  }

  /** What to do with a frame just painted: nothing, or send it under this number, `whole` or only what changed. */
  next(): { seq: number; whole: boolean } | undefined {
    if (!this.#ready) return undefined;
    if (this.#sent.size > ON_THEIR_WAY) {
      this.#whole = true;
      return undefined;
    }
    const whole = this.#whole;
    this.#whole = false;
    this.#sent.add(++this.#seq);
    return { seq: this.#seq, whole };
  }

  /** The page has drawn it. */
  drew(seq: number): void { this.#sent.delete(seq); }
}
