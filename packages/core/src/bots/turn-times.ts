// When a bot's turn said something, for the engine's log: one line at its end, in numbers only, none of its words. It tells
// whether an answer reached whoever followed it while it was written, or all at once.
const MOST = 40;

export class TurnTimes {
  readonly #began: number;
  #letters: number | undefined;
  #pieces = 0;
  #chars = 0;
  #toolsDone: number | undefined;
  #answer: number | undefined;
  #bubbles: { at: number; to: number }[] = [];

  constructor(private readonly now: () => number) { this.#began = now(); }

  /** Letters of the answer came from the model. */
  wrote(chars: number): void { this.#letters ??= this.now(); this.#pieces++; this.#chars += chars; }
  /** Whole bubbles went out to `to` followers. */
  bubble(to: number): void { if (this.#bubbles.length < MOST) this.#bubbles.push({ at: this.now(), to }); }
  toolDone(): void { this.#toolsDone = this.now(); }
  /** An answer is complete. */
  answered(): void { this.#answer = this.now(); }

  line(followers: number): string {
    const s = (at: number | undefined): string => at === undefined ? "-" : ((at - this.#began) / 1000).toFixed(1);
    return `turn over after ${s(this.now())} s: last tool done ${s(this.#toolsDone)}, first letters ${s(this.#letters)} (${this.#chars} in ${this.#pieces} pieces), `
      + `bubbles ${this.#bubbles.length === 0 ? "-" : this.#bubbles.map((b) => `${s(b.at)}>${b.to}`).join(" ")}, answer whole ${s(this.#answer)}, followers ${followers}`;
  }
}
